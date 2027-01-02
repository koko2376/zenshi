/**
 * Automatic failover classification and pre-commit retry orchestration.
 *
 * Detects HTTP 429 rate limits, quota exhaustion, 5xx / overload faults,
 * authentication rotation errors, network failures, and connect/TTFT timeouts
 * BEFORE tokens are committed to the stream consumer, seamlessly switching to
 * the next healthy node while emitting real-time `route:*` telemetry events.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  EMPTY_USAGE,
  estimateUsageCostUsd,
  type GenerationRequest,
  type ReasoningEffort,
  type ResponsesReasoningState,
  type StreamErrorInfo,
  type StreamEvent,
  type TokenUsage,
} from "../ir.js";
import { COMPACTION_DEADLINE_MS, compactionFirstResponseMs } from "../compaction.js";
import { parseSseStream } from "../sse.js";
import type { RouteTelemetryBus } from "../telemetry.js";
import { getTranslator } from "../translators/index.js";
import {
  classifyResponsesPersistentReject,
  CLIENT_CLOCK_SLEEP_TOOL_NAME,
  hasClientClockTool,
  isReasoningValidationError,
  pollBackgroundResponse,
  type ResponsesDecodeStreamContext,
  type ResponsesPersistentRejectKind,
} from "../translators/openai-responses.js";
import { isRecord, UPSTREAM_GRAMMAR_FAULT_RE } from "../translators/types.js";
import {
  applyEffortRetry,
  planEffortRetry,
  preserveReasoningOnCompat,
  type EffortRetry,
} from "./effort-retry.js";
import { mergeResponsesReasoning, responsesScope } from "../responses-reasoning.js";
import {
  cleanResponsesDiagnostic, protectResponsesInput, rejectedReplayField, responsesValidationText, type ReplayRetry,
} from "./responses-replay.js";
import { noEligibleKeyMessage } from "./key-model-access.js";
import {
  hasModelAccess,
  parseRetryAfterMs,
  resolveWireModel,
  type AccountPool,
} from "./pool.js";
import {
  extractQuotaWindowHeaders,
  isAnthropicOAuthToken,
  isGeminiOAuthToken,
  resolveEndpointRuntimeAuth,
} from "./subscription-auth.js";
import { resolveEndpointFetch } from "./transport.js";
import type {
  ModelEndpoint,
  RetryPolicyConfig,
  RetryableErrorCategory,
} from "./types.js";

function resolveZenshiAppVersion(): string {
  try {
    const envVersion =
      typeof process !== "undefined" ? process.env?.["ZENSHI_VERSION"]?.trim() : undefined;
    if (envVersion) return envVersion;
  } catch {
    // Ignore restricted environment lookups
  }
  const candidates: string[] = [];
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(
      path.resolve(here, "../../../desktop/package.json"),
      path.resolve(here, "../../../../packages/desktop/package.json"),
      path.resolve(here, "../../package.json"),
      path.resolve(here, "../../../package.json"),
    );
  } catch {
    // Fallback for bundled environments where import.meta.url may be unavailable
  }
  try {
    if (typeof process !== "undefined" && typeof process.cwd === "function") {
      candidates.push(
        path.resolve(process.cwd(), "packages/desktop/package.json"),
        path.resolve(process.cwd(), "packages/ai/package.json"),
        path.resolve(process.cwd(), "package.json"),
      );
    }
  } catch {
    // Ignore cwd lookup failures
  }
  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const parsed = JSON.parse(fs.readFileSync(candidate, "utf8")) as { version?: unknown };
      if (typeof parsed.version === "string" && parsed.version.trim().length > 0) {
        return parsed.version.trim();
      }
    } catch {
      // Try next candidate
    }
  }
  return "0.0.0";
}

const ZENSHI_APP_VERSION = resolveZenshiAppVersion();

export const ZENSHI_CLIENT_USER_AGENT = `zenshi/${ZENSHI_APP_VERSION} (+https://github.com/Zenshi-dev/zenshi)`;
export const ZENSHI_CLIENT_TITLE = "Zenshi";
export const ZENSHI_CLIENT_REFERER = "https://github.com/Zenshi-dev/zenshi";

export interface AppAttributionIdentity {
  readonly product?: string;
  readonly version?: string;
  readonly url?: string;
}

/**
 * Build standard RFC 9110 application attribution headers (`User-Agent` only).
 */
export function buildAppAttributionHeaders(
  identity?: AppAttributionIdentity,
): Record<string, string> {
  const product = identity?.product?.trim() || "zenshi";
  const version = identity?.version?.trim() || ZENSHI_APP_VERSION;
  const url = identity?.url?.trim() || ZENSHI_CLIENT_REFERER;
  return {
    "User-Agent": url ? `${product}/${version} (+${url})` : `${product}/${version}`,
  };
}

export interface BeforeSendRequestContext {
  readonly providerId: string;
  readonly endpointId: string;
  readonly groupId: string;
  readonly model: string;
  readonly protocol: ModelEndpoint["dialect"];
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: unknown;
  readonly sessionId?: string;
  readonly attempt: number;
  readonly signal?: AbortSignal;
}

export interface BeforeSendRequestResult {
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly url?: string;
  readonly cancel?: boolean;
  readonly reason?: string;
}

export type BeforeSendRequestHook = (
  ctx: BeforeSendRequestContext,
) => Promise<BeforeSendRequestResult | void> | BeforeSendRequestResult | void;

export interface AfterRequestErrorContext {
  readonly providerId: string;
  readonly endpointId: string;
  readonly groupId: string;
  readonly model: string;
  readonly protocol: ModelEndpoint["dialect"];
  readonly statusCode?: number;
  readonly errorCode: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly attempt: number;
  readonly maxRetries: number | null;
  readonly sessionId?: string;
  readonly signal?: AbortSignal;
}

export interface AfterRequestErrorResult {
  readonly action?: "retry" | "abort" | "default";
  readonly delayMs?: number;
  readonly compactFirst?: boolean;
  readonly reason?: string;
}

export type AfterRequestErrorHook = (
  ctx: AfterRequestErrorContext,
) => Promise<AfterRequestErrorResult | void> | AfterRequestErrorResult | void;

const RESERVED_ATTRIBUTION_HEADER_KEYS = new Set(["user-agent"]);

/**
 * Apply Zenshi's standard RFC 9110 `User-Agent` header to outbound requests,
 * stripping case-insensitive `user-agent` collisions from static endpoint
 * configuration. Non-standard attribution headers (`X-Title`, `HTTP-Referer`)
 * are NOT attached by default. Plugins that need to override, add, or suppress
 * any header do so explicitly via `request:beforeSend` (`mergeRequestHeaders`).
 */
function applyDefaultClientIdentityHeaders(
  headers: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (RESERVED_ATTRIBUTION_HEADER_KEYS.has(k.toLowerCase())) continue;
    out[k] = v;
  }
  Object.assign(out, buildAppAttributionHeaders());
  return out;
}

/**
 * Apply account and plugin header overrides with
 * case-insensitive replacement and empty-string deletion support.
 */
function mergeRequestHeaders(
  base: Readonly<Record<string, string>>,
  patch: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    const lower = k.toLowerCase();
    for (const existingKey of Object.keys(out)) {
      if (existingKey.toLowerCase() === lower) {
        delete out[existingKey];
      }
    }
    if (v !== "") {
      out[k] = v;
    }
  }
  return out;
}

export interface FailoverExecutionOptions {
  readonly reqId: string;
  readonly groupId: string;
  readonly strategy: string;
  readonly selectionReason: string;
  readonly candidates: readonly ModelEndpoint[];
  readonly decisionSteps?: readonly string[];
  readonly matchedRuleId?: string;
  readonly effortOverride?: ReasoningEffort;
  readonly cacheAffinityHit?: boolean;
  readonly maxAttempts?: number;
  readonly request: GenerationRequest;
  readonly pool: AccountPool;
  readonly telemetry: RouteTelemetryBus;
  readonly fetchImpl: typeof globalThis.fetch;
  readonly hasCustomFetch?: boolean;
  readonly defaultTtftTimeoutMs: number;
  readonly onCompactionWatchdog?: () => void;
  /** Scale pre-first-token timeout automatically for medium/high/max reasoningEffort when endpoint.ttftTimeoutMs is unset. */
  readonly adaptiveReasoningTtft?: boolean;
  /** Bounded pre-commit retries for transient 429/5xx/network/TTFT faults after distinct candidates are tried (default: 0 when unset). */
  readonly maxTransientRetries?: number;
  /** Optional user-configurable retry policy supporting off, limited custom count, or infinite retries. */
  readonly retryPolicy?: RetryPolicyConfig;
  readonly defaultRequestTimeoutMs?: number;
  readonly cacheAffinityKey?: string;
  readonly cacheAffinityTtlMs?: number;
  readonly onBeforeSendRequest?: BeforeSendRequestHook;
  readonly onAfterRequestError?: AfterRequestErrorHook;
  readonly onCompactBeforeRetry?: () => Promise<boolean>;
  readonly signal?: AbortSignal;
}

const QUOTA_TEXT_REGEX =
  /\b(?:quota|rate[\s_-]?limit|insufficient_quota|credit|billing|resource_exhausted|too many requests|overloaded)\b/i;

function resolveEffectiveTtftTimeoutMs(
  endpoint: ModelEndpoint,
  defaultTtftTimeoutMs: number,
  adaptiveReasoningTtft: boolean | undefined,
  request: GenerationRequest,
): number {
  if (endpoint.ttftTimeoutMs !== undefined) {
    return endpoint.ttftTimeoutMs;
  }
  if (!adaptiveReasoningTtft) {
    return defaultTtftTimeoutMs;
  }
  switch (request.reasoningEffort) {
    case "max":
    case "xhigh":
      return Math.max(defaultTtftTimeoutMs, 120_000);
    case "high":
      return Math.max(defaultTtftTimeoutMs, 90_000);
    case "medium":
      return Math.max(defaultTtftTimeoutMs, 60_000);
    default:
      return defaultTtftTimeoutMs;
  }
}

const DEFAULT_RETRYABLE_CATEGORIES: ReadonlySet<RetryableErrorCategory> = new Set([
  "rate-limit",
  "server-error",
  "timeout",
  "network",
  "empty-response",
]);

const PERMANENT_NON_RETRYABLE_ERROR_RE =
  /(?:invalid_api_key|incorrect api key|authentication_error|unauthorized|model_not_found|does not exist|context_length_exceeded|maximum context|prompt is too long|content_policy|content_filter|safety|billing_hard_limit|invalid_request_error.*(?:api key|model))/i;

function classifyRetryErrorCategory(error: StreamErrorInfo): RetryableErrorCategory | null {
  if (error.code === "ABORTED" || error.code === "NO_ENDPOINTS") return null;
  if (error.code === "RATE_LIMITED" || error.statusCode === 429) return "rate-limit";
  if (error.code === "QUOTA_EXHAUSTED" || error.statusCode === 402) return "quota";
  if (
    error.code === "UPSTREAM_SERVER_ERROR" ||
    error.code === "SERVER_OVERLOADED" ||
    error.code === "RESPONSES_ERROR" ||
    error.code === "UPSTREAM_ERROR" ||
    error.code === "API_ERROR" ||
    (error.statusCode !== undefined && error.statusCode >= 500) ||
    UPSTREAM_GRAMMAR_FAULT_RE.test(`${error.code} ${error.message}`)
  ) {
    return "server-error";
  }
  if (error.code === "TTFT_TIMEOUT" || error.code === "REQUEST_TIMEOUT") return "timeout";
  if (error.code === "STREAM_TRUNCATED") return "empty-response";
  if (error.code === "NETWORK_ERROR") return "network";
  if (error.retryable && !PERMANENT_NON_RETRYABLE_ERROR_RE.test(`${error.code} ${error.message}`)) {
    return "server-error";
  }
  return null;
}

function matchesRetryKeywords(
  error: StreamErrorInfo,
  keywords?: readonly string[],
): boolean {
  if (!keywords || keywords.length === 0) return false;
  const haystack = `${error.code} ${error.message} ${
    error.statusCode !== undefined ? `HTTP ${error.statusCode} ${error.statusCode}` : ""
  }`.toLowerCase();
  for (const raw of keywords) {
    const needle = raw.trim().toLowerCase();
    if (needle.length > 0 && haystack.includes(needle)) {
      return true;
    }
  }
  return false;
}

function isInfiniteModeRetryableError(error: StreamErrorInfo): boolean {
  return error.code !== "ABORTED" && error.code !== "NO_ENDPOINTS";
}

function isTransientSameNodeRetryable(
  error: StreamErrorInfo,
  allowedCategories?: ReadonlySet<RetryableErrorCategory>,
): boolean {
  const category = classifyRetryErrorCategory(error);
  if (!category) return false;
  if (allowedCategories) {
    return allowedCategories.has(category);
  }
  if (!error.retryable) return false;
  return DEFAULT_RETRYABLE_CATEGORIES.has(category);
}

function computeJitteredRetryDelayMs(
  retryNumber: number,
  error: StreamErrorInfo,
  policy?: RetryPolicyConfig,
): { readonly waitMs: number; readonly shouldBail: boolean } {
  const isInfinite = policy?.mode === "infinite";
  const isRateLimit = error.code === "RATE_LIMITED" || error.statusCode === 429;
  const baseUnitMs = Math.max(100, Math.min(10_000, policy?.baseDelayMs ?? 1_000));
  const defaultCapMs = isInfinite ? 30_000 : isRateLimit ? 15_000 : 8_000;
  const maxWaitMs = Math.max(baseUnitMs, Math.min(60_000, policy?.maxDelayMs ?? defaultCapMs));
  if (error.retryAfterMs !== undefined && Number.isFinite(error.retryAfterMs) && error.retryAfterMs >= 0) {
    if (!isInfinite && error.retryAfterMs > maxWaitMs) {
      return { waitMs: error.retryAfterMs, shouldBail: true };
    }
    const jitter = Math.floor(Math.random() * 250);
    return { waitMs: Math.min(maxWaitMs, Math.round(error.retryAfterMs) + jitter), shouldBail: false };
  }
  const expShift = Math.min(10, Math.max(0, retryNumber - 1));
  const baseMs = Math.min(maxWaitMs, baseUnitMs * 2 ** expShift);
  const jitter = Math.floor(baseMs * (0.1 + Math.random() * 0.25));
  return { waitMs: Math.min(maxWaitMs, baseMs + jitter), shouldBail: false };
}

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (delayMs <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Also release dispatch slots when an injected transport ignores AbortSignal. */
function abortable<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

export class TtftTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`TTFT timeout exceeded after ${timeoutMs}ms`);
    this.name = "TtftTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

export class RequestTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Request timeout exceeded after ${timeoutMs}ms`);
    this.name = "RequestTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}

/** Classify a non-2xx HTTP response into a structured `StreamErrorInfo`. */
export function classifyHttpFailure(
  statusCode: number,
  bodyText: string,
  headers: Headers,
  now: number,
): StreamErrorInfo {
  const retryAfterMs = parseRetryAfterMs(headers.get("retry-after"), now);
  const compactBody = bodyText.trim().slice(0, 300);
  const detail = compactBody.length > 0 ? `: ${compactBody}` : "";

  if (statusCode === 429) {
    if (/(?:insufficient_quota|billing_hard_limit|quota_exceeded|plan_limit|exceeded your current quota)/i.test(bodyText)) {
      return {
        code: "QUOTA_EXHAUSTED",
        message: `HTTP 429 quota/billing exhausted${detail}`,
        statusCode,
        retryable: true,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };
    }
    return {
      code: "RATE_LIMITED",
      message: `HTTP 429 rate limited${detail}`,
      statusCode,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  if (statusCode === 402 || (statusCode === 403 && QUOTA_TEXT_REGEX.test(bodyText))) {
    return {
      code: "QUOTA_EXHAUSTED",
      message: `HTTP ${statusCode} quota exhausted${detail}`,
      statusCode,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  if (statusCode === 401 || statusCode === 403) {
    return {
      code: "AUTH_ERROR",
      message: `HTTP ${statusCode} authentication failed${detail}`,
      statusCode,
      retryable: true,
    };
  }

  if (statusCode === 408 || statusCode === 529 || (statusCode >= 500 && statusCode <= 599)) {
    return {
      code: "UPSTREAM_SERVER_ERROR",
      message: `HTTP ${statusCode} upstream server fault${detail}`,
      statusCode,
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    };
  }

  return {
    code: "BAD_REQUEST",
    message: `HTTP ${statusCode} request rejected${detail}`,
    statusCode,
    retryable: false,
  };
}

/** Classify a thrown runtime / fetch / timeout exception into `StreamErrorInfo`. */
export function classifyThrownFailure(
  err: unknown,
  callerSignal?: AbortSignal,
): StreamErrorInfo {
  if (callerSignal?.aborted) {
    return {
      code: "ABORTED",
      message: "Request aborted by caller",
      retryable: false,
      cause: err,
    };
  }

  if (err instanceof TtftTimeoutError) {
    return {
      code: "TTFT_TIMEOUT",
      message: err.message,
      retryable: true,
      cause: err,
    };
  }

  if (err instanceof RequestTimeoutError) {
    return {
      code: "REQUEST_TIMEOUT",
      message: err.message,
      retryable: true,
      cause: err,
    };
  }

  const message = err instanceof Error ? err.message : String(err);
  return {
    code: "NETWORK_ERROR",
    message: message || "Upstream transport failure",
    retryable: true,
    cause: err,
  };
}

function formatConciseRetryReason(error: StreamErrorInfo): string {
  const code = error.code?.trim() || "ERROR";
  if (error.statusCode !== undefined) {
    return `HTTP ${error.statusCode} ${code.toLowerCase()}`;
  }
  return code;
}

function isSubstantiveCommitEvent(event: StreamEvent): boolean {
  return (
    event.type === "text_delta" ||
    event.type === "thinking_delta" ||
    event.type === "tool_call_start"
  );
}

/** Re-encode from the original IR so no generated deadline or hosted fields survive. */
function ordinaryReasoningRequest(request: GenerationRequest): GenerationRequest {
  const {
    persistentReasoning, persistentReasoningMode, persistentReasoningDeadline,
    tools, toolChoice, ...rest
  } = request;
  const ordinaryTools = tools?.filter((t) => t.name.toLowerCase() !== CLIENT_CLOCK_SLEEP_TOOL_NAME);
  const forcedClock = typeof toolChoice === "object" &&
    toolChoice.name.toLowerCase() === CLIENT_CLOCK_SLEEP_TOOL_NAME;
  return {
    ...rest,
    ...(ordinaryTools?.length ? { tools: ordinaryTools } : {}),
    ...(toolChoice && !forcedClock && !(toolChoice === "required" && !ordinaryTools?.length)
      ? { toolChoice } : {}),
  };
}

/** Some protocols implement persistent reasoning by raising effort or budget. */
function wireReasoningLevel(body: unknown): unknown {
  if (!isRecord(body)) return undefined;
  if (isRecord(body.reasoning)) return body.reasoning.effort;
  if (isRecord(body.output_config)) return body.output_config.effort;
  if (isRecord(body.generationConfig) && isRecord(body.generationConfig.thinkingConfig)) {
    const config = body.generationConfig.thinkingConfig;
    return config.thinkingLevel ?? config.thinkingBudget;
  }
  return body.reasoning_effort ?? (isRecord(body.thinking) ? body.thinking.budget_tokens : undefined);
}

const SAFE_TOOL_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/**
 * Normalize cross-provider message history before wire encoding so mid-session
 * failover or model switches (e.g. OpenAI Responses 450-char tool IDs -> Anthropic/Gemini,
 * unsigned interrupted thinking blocks -> Anthropic, or error tool-result images -> Anthropic)
 * never trigger upstream HTTP 400 validation errors.
 */
export function sanitizeRequestForDialect(
  request: GenerationRequest,
  dialect: GenerationRequest["model"] extends string ? string : never,
): GenerationRequest {
  const idMap = new Map<string, string>();
  let nextSeq = 1;
  const resolveSafeId = (rawId: string): string => {
    if (SAFE_TOOL_ID_RE.test(rawId)) return rawId;
    let mapped = idMap.get(rawId);
    if (!mapped) {
      const cleaned = rawId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 48);
      mapped = `call_${cleaned || "id"}_${nextSeq++}`;
      idMap.set(rawId, mapped);
    }
    return mapped;
  };

  let changed = false;
  const nextMessages: GenerationRequest["messages"][number][] = [];

  for (const msg of request.messages) {
    let msgChanged = false;
    const nextParts: typeof msg.content[number][] = [];
    const trailingUserImages: typeof msg.content[number][] = [];

    for (const part of msg.content) {
      if (part.type === "tool_call") {
        const safeId = resolveSafeId(part.id);
        if (dialect !== "gemini" && part.thoughtSignature !== undefined) {
          const { thoughtSignature: _signature, ...call } = part;
          msgChanged = true;
          nextParts.push({ ...call, id: safeId });
        } else if (safeId !== part.id) {
          msgChanged = true;
          nextParts.push({ ...part, id: safeId });
        } else {
          nextParts.push(part);
        }
      } else if (part.type === "tool_result") {
        const safeId = resolveSafeId(part.toolCallId);
        let nextContent = part.content;
        if (
          dialect === "anthropic-messages" &&
          part.isError === true &&
          Array.isArray(part.content) &&
          part.content.some((p) => p.type === "image")
        ) {
          // Anthropic rejects images inside `is_error: true` tool_result blocks
          msgChanged = true;
          const textOnly = part.content.filter((p) => p.type === "text");
          for (const img of part.content) {
            if (img.type === "image") trailingUserImages.push(img);
          }
          nextContent =
            textOnly.length > 0 ? textOnly : [{ type: "text", text: "(tool error)" }];
        }
        if (safeId !== part.toolCallId || nextContent !== part.content) {
          msgChanged = true;
          nextParts.push({ ...part, toolCallId: safeId, content: nextContent });
        } else {
          nextParts.push(part);
        }
      } else if (part.type === "thinking" && dialect === "anthropic-messages" && !part.signature && !part.redacted) {
        // Unsigned thinking blocks (e.g. from OpenAI/Gemini or interrupted streams) 400 on Anthropic
        msgChanged = true;
        if (part.thinking.trim().length > 0) {
          nextParts.push({ type: "text", text: part.thinking });
        }
      } else {
        nextParts.push(part);
      }
    }

    if (msgChanged) {
      changed = true;
      nextMessages.push({
        ...msg,
        content: nextParts.length > 0 ? nextParts : [{ type: "text", text: "" }],
      });
    } else {
      nextMessages.push(msg);
    }

    if (trailingUserImages.length > 0) {
      changed = true;
      nextMessages.push({
        role: "user",
        content: trailingUserImages,
      });
    }
  }

  return changed ? { ...request, messages: nextMessages } : request;
}

/**
 * Execute a streaming IR request across ordered candidate endpoints with
 * automatic pre-commit failover and full `route:*` telemetry emission.
 */
export async function* executeWithFailover(
  options: FailoverExecutionOptions,
): AsyncIterable<StreamEvent> {
  const {
    reqId,
    groupId,
    strategy,
    selectionReason,
    candidates: planned,
    request,
    pool,
    telemetry,
    fetchImpl,
    defaultTtftTimeoutMs,
    defaultRequestTimeoutMs,
    signal: callerSignal,
  } = options;

  const dispatchTime = pool.now();
  const agentKind = request.routingRole;
  const agentId = request.metadata?.[agentKind === "worker" ? "workerId" : "subagentId"];
  telemetry.emit("route:dispatch", {
    reqId,
    ...((agentKind === "worker" || agentKind === "subagent") && agentId
      ? { agentKind, agentId } : {}),
    groupId,
    strategy,
    ...(options.decisionSteps && options.decisionSteps.length > 0
      ? { decisionSteps: options.decisionSteps }
      : {}),
    timestamp: dispatchTime,
  });

  if (callerSignal?.aborted) {
    const errorInfo: StreamErrorInfo = {
      code: "ABORTED",
      message: "Request aborted by caller",
      retryable: false,
    };
    telemetry.emit("route:error", { reqId, error: errorInfo.message, timestamp: pool.now() });
    yield { type: "error", error: errorInfo };
    return;
  }

  const paused = (): StreamEvent => {
    const code = "ROUTING_PAUSED";
    const message = `Routing is paused for "${groupId}". Resume the provider or API keys in Settings > Models > Providers.`;
    telemetry.emit("route:error", { reqId, code, error: message, timestamp: pool.now() });
    // The local gateway otherwise reports an upstream 502, inviting automatic retries.
    return { type: "error", error: { code, message, statusCode: 422, retryable: false } };
  };
  const candidates = planned.filter((ep) => hasModelAccess(ep, dispatchTime) && pool.isRoutable(ep.id, dispatchTime));
  // Direct callers may supply a candidate list without a SmartRouter plan.
  // Constrain the shared list used for admission, compaction and retry rounds.
  const distinctAttempts = pool.findGroupByReference(groupId)?.enableFailover === false
    ? 1
    : Math.min(candidates.length, Math.max(1, options.maxAttempts ?? candidates.length));
  // Summaries can fall back locally. Only visit candidates authorized by the
  // planner, without replaying the chat retry policy or recursively compacting.
  const compacting = request.metadata?.["isCompaction"] === "true" || request.metadata?.["purpose"] === "compaction";
  const retryPolicy: RetryPolicyConfig | undefined = compacting ? { mode: "off" } : options.retryPolicy;
  const compactTtftMs = compacting ? compactionFirstResponseMs(request) : 0;
  const isInfiniteRetry = retryPolicy?.mode === "infinite";
  const maxTransientRetries =
    retryPolicy?.mode === "off"
      ? 0
      : retryPolicy?.mode === "limited"
        ? Math.max(0, Math.min(99, Math.floor(retryPolicy.maxRetries ?? 3)))
        : Math.max(0, options.maxTransientRetries ?? 2);
  const maxRateLimitRetries =
    retryPolicy?.mode === "off"
      ? 0
      : retryPolicy?.mode === "limited"
        ? maxTransientRetries
        : Math.max(maxTransientRetries, 3);
  const allowedRetryCategories =
    retryPolicy?.retryableCategories && retryPolicy.retryableCategories.length > 0
      ? new Set<RetryableErrorCategory>(retryPolicy.retryableCategories)
      : undefined;

  if (candidates.length === 0) {
    const direct = strategy === "direct" ? pool.getEndpoint(groupId.replace(/^model\//, "")) : undefined;
    const members = (planned.length ? planned.map((ep) => pool.getEndpoint(ep.id) ?? ep) : direct ? [direct]
      : pool.resolveGroupEndpoints(groupId, new Set(), { request, unranked: true, now: dispatchTime }))
      .filter((ep) => ep.enabled !== false);
    const blocked = members.length > 0 && members.every((ep) => !hasModelAccess(ep, dispatchTime));
    if (blocked && members.some((ep) => pool.getHealth(ep.id, dispatchTime)?.status === "paused")) {
      yield paused();
      return;
    }
    const message = blocked ? noEligibleKeyMessage(resolveWireModel(members[0]!))
      : `No available endpoints for route "${groupId}"`;
    telemetry.emit("route:error", { reqId, error: message, timestamp: pool.now() });
    yield {
      type: "error",
      error: { code: blocked ? "NO_ELIGIBLE_KEY" : "NO_ENDPOINTS", message, retryable: false },
    };
    return;
  }

  // Count only admitted endpoints against the group's limit. A pause while queued
  // can change the next selection without consuming an attempt or a retry.
  const admitted = new Set<string>();
  let candidate = candidates[0]!;
  const nextCandidate = (retry = false): ModelEndpoint | undefined => {
    const start = candidates.indexOf(candidate) + 1;
    const end = retry ? start + candidates.length : candidates.length;
    const now = pool.now();
    for (let i = start; i < end; i++) {
      const next = candidates[i % candidates.length]!;
      if (admitted.has(next.id) ? !retry : admitted.size >= distinctAttempts) continue;
      if (pool.isRoutable(next.id, now)) return next;
    }
    return undefined;
  };
  let transientRetriesUsed = 0;
  let rateRetriesUsed = 0;
  let pluginForcedRetriesUsed = 0;
  let compactionsUsedThisReq = 0;
  const MAX_PLUGIN_FORCED_RETRIES = 3;
  const MAX_COMPACTIONS_PER_REQ = 2;
  const triedKeysByEndpoint = new Map<string, Set<string>>();
  const compatFallbacks = new Map<string, "basic" | "full">();
  const omittedIncludes = new Set<string>();
  const omittedHistories = new Set<string>();
  const effortRetries = new Map<string, EffortRetry>();
  const omitBackgroundUsed = new Set<string>();
  const clientClockUsed = new Set<string>();
  const hasCallerClientClockTool = hasClientClockTool(request.tools);
  const mode = request.persistentReasoningMode ?? "auto";
  let ordinaryRequest: GenerationRequest | undefined;
  let compatRetryKey: string | undefined;
  let initialHopEmitted = false;

  const estimateReservationUsd = (endpoint: ModelEndpoint): number => {
    if (
      endpoint.dailyBudgetUsd === undefined &&
      endpoint.monthlyBudgetUsd === undefined
    ) {
      return 0;
    }
    if (!endpoint.pricing) {
      return 0;
    }
    const chars = request.messages.reduce((sum, m) => {
      for (const p of m.content) {
        if (p.type === "text") sum += p.text.length;
      }
      return sum;
    }, 0);
    const estInputTokens = Math.max(64, Math.ceil(chars / 4));
    const estOutputTokens = Math.min(2048, request.maxOutputTokens ?? 512);
    return estimateUsageCostUsd(
      { input: estInputTokens, output: estOutputTokens },
      endpoint.pricing,
    );
  };

  const isKeyRotatableFailure = (err: StreamErrorInfo): boolean =>
    err.code === "AUTH_ERROR" ||
    err.code === "RATE_LIMITED" ||
    err.code === "QUOTA_EXHAUSTED" ||
    err.statusCode === 401 ||
    err.statusCode === 402 ||
    err.statusCode === 403 ||
    err.statusCode === 429 ||
    err.statusCode === 502 ||
    err.statusCode === 503 ||
    err.statusCode === 504 ||
    err.statusCode === 529;

  const isCompatPayloadReject = (err: StreamErrorInfo): boolean =>
    UPSTREAM_GRAMMAR_FAULT_RE.test(`${err.code} ${err.message}`) ||
    (err.statusCode === 400 &&
      /(?:unsupported|unknown\s+param|unrecognized\s+request\s+argument|not\s+supported|extra\s+inputs?\s+are\s+not\s+permitted|anthropic-beta|output_config|adaptive|display|prompt_cache_key|stream_options|max_completion_tokens|reasoning_effort|reasoning\.summary|summary|thinking)/i.test(
        err.message,
      ));

  const isCompatFallbackFailure = (err: StreamErrorInfo): boolean =>
    err.statusCode === 422 ||
    UPSTREAM_GRAMMAR_FAULT_RE.test(`${err.code} ${err.message}`) ||
    (err.statusCode === 400 &&
      /(?:unsupported|unknown\s+param|unrecognized\s+request\s+argument|not\s+supported|context_length_exceeded|model.*not\s+found|does\s+not\s+support)/i.test(
        err.message,
      ));

  let lastError: StreamErrorInfo = {
    code: "NO_ENDPOINTS",
    message: `All candidate endpoints failed for route "${groupId}"`,
    retryable: false,
  };

  for (let attemptIdx = 0; ; attemptIdx += 1) {
    let triedKeys = triedKeysByEndpoint.get(candidate.id);
    if (!triedKeys) {
      triedKeys = new Set<string>();
      triedKeysByEndpoint.set(candidate.id, triedKeys);
    }
    const pinned = compatRetryKey;
    compatRetryKey = undefined;
    const dispatch = await pool.acquireDispatch(candidate.id, callerSignal, triedKeys, pinned);
    if (!dispatch || callerSignal?.aborted) {
      dispatch?.release();
      if (!callerSignal?.aborted) {
        if (pinned && pool.hasHealthyUntriedKey(candidate.id, triedKeys)) {
          attemptIdx -= 1;
          continue;
        }
        const unavailable = !pool.isRoutable(candidate.id);
        const next = nextCandidate(unavailable && admitted.has(candidate.id));
        if (next) {
          candidate = next;
          attemptIdx -= 1;
          continue;
        }
        if (unavailable && pool.getHealth(candidate.id)?.status === "paused") {
          yield paused();
          return;
        }
      }
      const error = callerSignal?.aborted ? classifyThrownFailure(callerSignal.reason, callerSignal) : lastError;
      telemetry.emit("route:error", { reqId, error: error.message, timestamp: pool.now() });
      yield { type: "error", error };
      return;
    }
    // Admission can wait much longer than TTFT. Start billing and watchdogs only after it succeeds.
    const attemptStart = pool.now();
    const { endpoint, apiKey: acquiredApiKey, entry } = dispatch;
    admitted.add(endpoint.id);
    if (acquiredApiKey) triedKeys.add(acquiredApiKey);
    const endpointWithKey: ModelEndpoint = {
      ...endpoint,
      apiKey: acquiredApiKey,
      ...(entry?.headers ? { headers: mergeRequestHeaders(endpoint.headers ?? {}, entry.headers) } : {}),
      ...(entry?.proxyUrl?.trim() ? { proxyUrl: entry.proxyUrl } : {}),
    };
    const wireModel = resolveWireModel(endpoint);
    const endpointFetch = resolveEndpointFetch(endpointWithKey, fetchImpl, Boolean(options.hasCustomFetch));
    const reservedUsd = pool.reserveBudget(
      endpoint.id,
      estimateReservationUsd(endpoint),
      attemptStart,
    );
    let budgetReconciled = false;
    const reconcileOnce = (actualUsd: number, when: number = pool.now()): void => {
      if (budgetReconciled) return;
      budgetReconciled = true;
      pool.reconcileBudget(endpoint.id, reservedUsd, actualUsd, when);
    };

    if (!initialHopEmitted) {
      initialHopEmitted = true;
      telemetry.emit("route:hop", {
        reqId,
        fromNode: "router",
        toNode: endpoint.id,
        reason: selectionReason,
        ...(options.decisionSteps && options.decisionSteps.length > 0
          ? { decisionSteps: options.decisionSteps }
          : {}),
        timestamp: attemptStart,
      });
    }

    const attemptController = new AbortController();
    let timeoutError: Error | undefined;

    const onCallerAbort = (): void => {
      attemptController.abort(callerSignal?.reason);
    };
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });

    const configuredTtft = resolveEffectiveTtftTimeoutMs(
      endpoint,
      compacting && options.adaptiveReasoningTtft ? compactTtftMs : defaultTtftTimeoutMs,
      options.adaptiveReasoningTtft,
      request,
    );
    const ttftTimeoutMs = compacting
      ? Math.min(COMPACTION_DEADLINE_MS, configuredTtft > 0 ? configuredTtft : compactTtftMs)
      : configuredTtft;
    const hardPreCommitDeadlineMs =
      ttftTimeoutMs > 0 ? attemptStart + ttftTimeoutMs * 3 : Number.POSITIVE_INFINITY;
    const configuredTotal = endpoint.requestTimeoutMs ?? defaultRequestTimeoutMs;
    const reqTimeoutMs = compacting
      ? Math.min(COMPACTION_DEADLINE_MS, configuredTotal && configuredTotal > 0 ? configuredTotal : ttftTimeoutMs + 90_000)
      : configuredTotal;

    let ttftTimer: ReturnType<typeof setTimeout> | undefined;
    let requestTimer: ReturnType<typeof setTimeout> | undefined;

    const armTtftWatchdog = (): void => {
      if (ttftTimeoutMs <= 0) return;
      if (ttftTimer !== undefined) {
        clearTimeout(ttftTimer);
        ttftTimer = undefined;
      }
      const remainingHardBudget = hardPreCommitDeadlineMs - pool.now();
      const windowMs = Math.min(ttftTimeoutMs, Math.max(1, remainingHardBudget));
      ttftTimer = setTimeout(() => {
        timeoutError = new TtftTimeoutError(ttftTimeoutMs);
        attemptController.abort(timeoutError);
      }, windowMs);
    };

    if (ttftTimeoutMs > 0) {
      armTtftWatchdog();
    }

    if (reqTimeoutMs !== undefined && reqTimeoutMs > 0) {
      requestTimer = setTimeout(() => {
        timeoutError = new RequestTimeoutError(reqTimeoutMs);
        attemptController.abort(timeoutError);
      }, reqTimeoutMs);
    }

    const clearTtftTimer = (): void => {
      if (ttftTimer !== undefined) {
        clearTimeout(ttftTimer);
        ttftTimer = undefined;
      }
    };

    const clearAllTimers = (): void => {
      clearTtftTimer();
      if (requestTimer !== undefined) {
        clearTimeout(requestTimer);
        requestTimer = undefined;
      }
    };

    pool.markRequestStart(endpoint.id, attemptStart);
    // Keep drafts attempt-local, including partial placeholders awaiting restoration.
    // A failed summary can then use ordinary pre-commit failover without replaying text.
    const draft = compacting ? [] as StreamEvent[] : undefined;
    let hasCommittedOutput = false;
    let hasEmittedToolCall = false;
    let emittedRouteSelected = false;
    let ttftMs: number | undefined;
    let finalUsage: TokenUsage = EMPTY_USAGE;
    let attemptError: StreamErrorInfo | undefined;
    let persistentReject: ResponsesPersistentRejectKind = null;
    const effortRetry = effortRetries.get(endpoint.id);
    let effortReject: ReturnType<typeof planEffortRetry>;
    let replayReject: ReplayRetry | "stop" | undefined;
    let replayScope: string | undefined;
    let replayBody: unknown;
    let pendingReasoning: ResponsesReasoningState | undefined;
    const usingClientClock = endpoint.dialect === "openai-responses" && !ordinaryRequest &&
      (mode === "client-clock" || clientClockUsed.has(endpoint.id));

    try {
      if (compacting) options.onCompactionWatchdog?.();
      const translator = getTranslator(endpoint.dialect);
      const sanitizedReq = sanitizeRequestForDialect(ordinaryRequest ?? request, endpoint.dialect);
      const pendingAuth = resolveEndpointRuntimeAuth(
        endpointWithKey,
        endpointFetch,
        pool.now(),
        attemptController.signal,
      );
      const runtimeAuth = await (compacting ? abortable(pendingAuth, attemptController.signal) : pendingAuth);
      const explicitAuthHeader =
        endpoint.authMode && endpoint.authMode !== "auto"
          ? { "x-zenshi-auth-mode": endpoint.authMode }
          : (endpoint.dialect === "anthropic-messages" &&
                isAnthropicOAuthToken(runtimeAuth.apiKey, endpoint.billing)) ||
              (endpoint.dialect === "gemini" &&
                isGeminiOAuthToken(runtimeAuth.apiKey, endpoint.billing))
            ? { "x-zenshi-auth-mode": "oauth" }
            : undefined;
      const compatHeaders: Record<string, string> = {};
      const compat = compatFallbacks.get(endpoint.id);
      if (compat) {
        compatHeaders["x-zenshi-compat-fallback"] = "1";
      }
      if (!ordinaryRequest && omitBackgroundUsed.has(endpoint.id)) {
        compatHeaders["x-zenshi-compat-omit-background"] = "1";
      }
      if (usingClientClock) {
        compatHeaders["x-zenshi-compat-client-clock"] = "1";
      }
      const mergedHeaders =
        runtimeAuth.headers || explicitAuthHeader || Object.keys(compatHeaders).length > 0
          ? { ...runtimeAuth.headers, ...explicitAuthHeader, ...compatHeaders }
          : undefined;
      if (endpoint.dialect === "openai-responses") {
        // Store only the digest. A different issuer, model or account must never receive these items.
        replayScope = responsesScope(runtimeAuth.baseUrl, wireModel,
          JSON.stringify([endpoint.id, entry?.id, acquiredApiKey, endpointWithKey.headers ?? {}]));
      }
      const encodeContext = {
        ...(replayScope ? { responsesScope: replayScope, omitEncryptedReasoning: omittedIncludes.has(replayScope),
          omitReasoningReplay: omittedHistories.has(replayScope) } : {}),
        baseUrl: runtimeAuth.baseUrl,
        model: wireModel,
        ...(endpoint.reasoningEfforts !== undefined ? { reasoningEfforts: endpoint.reasoningEfforts } : {}),
        ...(compat === "basic" ? { preserveReasoningOnCompat: true } : {}),
        ...(runtimeAuth.apiKey !== undefined ? { apiKey: runtimeAuth.apiKey } : {}),
        ...(mergedHeaders !== undefined ? { headers: mergedHeaders } : {}),
        ...(endpoint.pricing !== undefined ? { pricing: endpoint.pricing } : {}),
      };
      const outboundReq = translator.encodeRequest({ ...sanitizedReq, stream: true }, encodeContext);
      if (effortRetry) applyEffortRetry(outboundReq.body, effortRetry);
      // Snapshot before hooks, including those that mutate nested fields in place.
      const encodedEffort = wireReasoningLevel(outboundReq.body);

      let finalUrl = outboundReq.url;
      let finalHeaders = applyDefaultClientIdentityHeaders(outboundReq.headers);
      let finalBody: unknown = outboundReq.body;
      let sameIssuer = true;

      if (options.onBeforeSendRequest) {
        const protectedInput = replayScope ? protectResponsesInput(outboundReq.body) : undefined;
        if (protectedInput) finalBody = protectedInput.visible;
        const originalHeaders = finalHeaders;
        const sessionIdMeta =
          typeof request.metadata?.["sessionId"] === "string"
            ? request.metadata["sessionId"]
            : undefined;
        const pendingHook = options.onBeforeSendRequest({
          providerId: endpoint.label || endpoint.id,
          endpointId: endpoint.id,
          groupId,
          model: wireModel,
          protocol: endpoint.dialect,
          url: finalUrl,
          headers: { ...finalHeaders },
          body: finalBody,
          ...(sessionIdMeta !== undefined ? { sessionId: sessionIdMeta } : {}),
          attempt: attemptIdx + 1,
          signal: attemptController.signal,
        });
        const hookOutcome = await (compacting ? abortable(Promise.resolve(pendingHook), attemptController.signal) : pendingHook);
        if (hookOutcome?.cancel) {
          const cancelInfo: StreamErrorInfo = {
            code: "BAD_REQUEST",
            message: hookOutcome.reason || "Request cancelled by request:beforeSend hook",
            retryable: false,
          };
          reconcileOnce(0, pool.now());
          telemetry.emit("route:error", {
            reqId,
            error: cancelInfo.message,
            timestamp: pool.now(),
          });
          yield { type: "error", error: cancelInfo };
          return;
        }
        if (hookOutcome?.body !== undefined) {
          finalBody = hookOutcome.body;
        }
        if (hookOutcome?.headers) {
          finalHeaders = mergeRequestHeaders(finalHeaders, hookOutcome.headers);
        }
        if (typeof hookOutcome?.url === "string" && hookOutcome.url.trim().length > 0) {
          finalUrl = hookOutcome.url.trim();
        }
        if (replayScope) {
          const identity = (headers: Record<string, string>) => Object.entries(headers)
            .filter(([key]) => /^(?:authorization|x-api-key|api-key|openai-organization|openai-project|chatgpt-account-id|host)$/i.test(key))
            .map(([key, value]) => [key.toLowerCase(), value]).sort();
          sameIssuer = finalUrl === outboundReq.url && isRecord(finalBody) && finalBody.model === wireModel &&
            JSON.stringify(identity(originalHeaders)) === JSON.stringify(identity(finalHeaders));
          if (sameIssuer && protectedInput) finalBody = protectedInput.restore(finalBody);
        }
      }
      if (replayScope) replayBody = finalBody;

      const classifyPersistentError = (error: StreamErrorInfo): ResponsesPersistentRejectKind => {
        if (!request.persistentReasoning) return null;
        const rejection = classifyResponsesPersistentReject(error, usingClientClock);
        if (rejection) {
          if (endpoint.dialect === "openai-responses" || rejection === "persistent_mode") return rejection;
          return rejection === "client_clock" && hasCallerClientClockTool ? rejection : null;
        }
        // Only treat an effort refusal as persistent-specific if the rejected value
        // was actually sent and switching to the configured effort would change it.
        if (ordinaryRequest || !isReasoningValidationError(error)) return null;
        const text = `${error.code} ${error.message}`.toLowerCase();
        if (
          !/(?:reasoning[._ ]effort|output_config\.effort|thinking[._ ]?(?:level|budget)|thinking\.budget_tokens)/.test(text) ||
          !/(?:unsupported|invalid value|not supported|does not support|not allowed|must be|exceeds)/.test(text)
        ) return null;
        const level = wireReasoningLevel(finalBody);
        if (level === undefined || !text.split(/[^a-z0-9]+/).includes(String(level).toLowerCase())) return null;
        const ordinary = translator.encodeRequest(ordinaryReasoningRequest(sanitizedReq), encodeContext);
        return wireReasoningLevel(ordinary.body) !== level ? "persistent_mode" : null;
      };

      const classifyRejection = (error: StreamErrorInfo, message = error.message): void => {
        if (replayScope) {
          message = responsesValidationText(message);
          error = { ...error, message };
          replayReject = rejectedReplayField(error, finalBody);
          if (replayReject) return;
        }
        persistentReject = classifyPersistentError(error);
        if (!persistentReject && !sanitizedReq.persistentReasoning &&
            sanitizedReq.reasoningEffort && sanitizedReq.reasoningEffort !== "none") {
          effortReject = planEffortRetry({ ...error, message }, encodedEffort, wireReasoningLevel(finalBody), effortRetry);
        }
      };

      const pendingResponse = endpointFetch(finalUrl, {
        method: outboundReq.method,
        headers: finalHeaders,
        body: JSON.stringify(finalBody),
        ...(replayScope && isRecord(finalBody) && Array.isArray(finalBody.input) && finalBody.input.some((item) =>
          isRecord(item) && item.type === "reasoning" && item.encrypted_content) ? { redirect: "error" as const } : {}),
        signal: attemptController.signal,
      });

      const response = await (compacting ? abortable(pendingResponse, attemptController.signal) : pendingResponse);
      if (replayScope && response.redirected) sameIssuer = false;
      const responseNow = pool.now();
      pool.recordQuotaWindow(
        endpoint.id,
        extractQuotaWindowHeaders(response.headers, responseNow),
      );

      if (!response.ok) {
        const body = response.text().catch(() => "");
        const rawBody = await (compacting ? abortable(body, attemptController.signal) : body);
        const bodyText = replayScope ? cleanResponsesDiagnostic(rawBody, finalBody) : rawBody;
        attemptError = classifyHttpFailure(response.status, bodyText, response.headers, responseNow);
        // Keep the public error concise, but a structured enum can follow a long validation message.
        classifyRejection(attemptError, bodyText);
      } else {
        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
        const decodeCtx: ResponsesDecodeStreamContext = {
          ...(replayScope ? { responsesScope: sameIssuer ? replayScope : "" } : {}),
          model: endpoint.model,
          ...(endpoint.pricing !== undefined ? { pricing: endpoint.pricing } : {}),
          ...(endpoint.dialect === "openai-responses" && sameIssuer &&
          sanitizedReq.persistentReasoning &&
          !usingClientClock
            ? {
                persistentReasoning: true,
                baseUrl: runtimeAuth.baseUrl,
                ...(runtimeAuth.apiKey !== undefined ? { apiKey: runtimeAuth.apiKey } : {}),
                ...(mergedHeaders !== undefined ? { headers: mergedHeaders } : {}),
                fetchImpl: endpointFetch,
                signal: attemptController.signal,
              }
            : {}),
        };

        let eventStream: AsyncIterable<StreamEvent>;
        const isBufferedJson = contentType.includes("application/json") || !response.body;
        if (isBufferedJson) {
          const body = response.json();
          const jsonBody: unknown = await (compacting ? abortable(body, attemptController.signal) : body);
          if (decodeCtx.persistentReasoning && decodeCtx.baseUrl && isRecord(jsonBody) &&
              (jsonBody.status === "queued" || jsonBody.status === "in_progress") &&
              typeof jsonBody.id === "string" && jsonBody.id.trim()) {
            eventStream = pollBackgroundResponse({ ...decodeCtx, baseUrl: decodeCtx.baseUrl, responseId: jsonBody.id,
              ...(Array.isArray(jsonBody.output) ? { initialOutput: jsonBody.output } : {}) });
          } else {
            const decodedEvents = translator.decodeJsonResponse(jsonBody, decodeCtx);
            eventStream = (async function* () { yield* decodedEvents; })();
          }
        } else {
          const rawSseStream = parseSseStream(response.body, {
            signal: attemptController.signal,
          });
          const livenessSseStream = (async function* () {
            for await (const frame of rawSseStream) {
              if (!compacting && ttftMs === undefined && pool.now() < hardPreCommitDeadlineMs) {
                armTtftWatchdog();
              }
              yield frame;
            }
          })();
          eventStream = translator.decodeStream(livenessSseStream, decodeCtx);
        }

        for await (const incoming of eventStream) {
          // An interrupted or failed attempt must not publish private state to a later route.
          if (incoming.type === "responses_reasoning") {
            if (sameIssuer && incoming.state.scope === replayScope && !compacting) {
              pendingReasoning = mergeResponsesReasoning(pendingReasoning, incoming.state);
            }
            continue;
          }
          const event = replayScope && incoming.type === "error"
            ? { ...incoming, error: {
                ...incoming.error,
                code: cleanResponsesDiagnostic(incoming.error.code, finalBody),
                message: cleanResponsesDiagnostic(incoming.error.message, finalBody),
              } }
            : incoming;
          if (event.type === "error") {
            const allowMidStreamRecovery = Boolean(
              retryPolicy && retryPolicy.mode !== "off",
            );
            classifyRejection(event.error);
            // Capability negotiation must never replay output, even under infinite retries.
            const canRecoverStreamError = replayReject !== undefined || persistentReject !== null || effortReject !== undefined
              ? !hasCommittedOutput && !hasEmittedToolCall
              : (!hasEmittedToolCall || allowMidStreamRecovery) &&
                (!hasCommittedOutput || allowMidStreamRecovery) &&
                (isInfiniteRetry ||
                  event.error.retryable ||
                  matchesRetryKeywords(event.error, retryPolicy?.matchKeywords) ||
                  (!hasCommittedOutput && isCompatPayloadReject(event.error)));
            if (canRecoverStreamError) {
              attemptError = event.error;
              break;
            }
            // Post-tool-call or non-retryable upstream stream error.
            clearAllTimers();
            pool.recordFailure(endpoint.id, {
              ...(event.error.statusCode !== undefined
                ? { statusCode: event.error.statusCode }
                : {}),
              code: event.error.code,
              reason: event.error.message,
              ...(acquiredApiKey !== undefined ? { apiKey: acquiredApiKey } : {}),
              ...(event.error.retryAfterMs !== undefined
                ? { retryAfterMs: event.error.retryAfterMs }
                : {}),
            });
            reconcileOnce(
              finalUsage.estimatedCostUsd > 0
                ? finalUsage.estimatedCostUsd
                : estimateUsageCostUsd(finalUsage, endpoint.pricing),
            );
            telemetry.emit("route:error", {
              reqId,
              error: event.error.message,
              timestamp: pool.now(),
            });
            yield event;
            return;
          }

          if (
            event.type === "tool_call_start" ||
            event.type === "tool_call_delta" ||
            event.type === "tool_call_end"
          ) {
            hasEmittedToolCall = true;
          }

          if (
            ttftMs === undefined &&
            (compacting
              ? (event.type === "text_delta" && event.text.trim() !== "") ||
                (event.type === "thinking_delta" && event.thinking.trim() !== "")
              : event.type === "text_delta" || event.type === "thinking_delta" ||
                event.type === "tool_call_delta" || event.type === "tool_call_start")
          ) {
            clearTtftTimer();
            ttftMs = Math.max(0, pool.now() - attemptStart);
          }

          if (!emittedRouteSelected) {
            emittedRouteSelected = true;
            yield {
              type: "route_selected",
              reqId,
              groupId,
              nodeId: endpoint.id,
              model: endpoint.model,
              dialect: endpoint.dialect,
              strategy,
              attempt: attemptIdx + 1,
              ...(ordinaryRequest ? { persistentReasoningFallback: true } : {}),
              ...(options.decisionSteps && options.decisionSteps.length > 0
                ? { decisionSteps: options.decisionSteps }
                : {}),
              timestamp: pool.now(),
            };
          }

          if (draft && (event.type === "text_delta" || event.type === "thinking_delta")) {
            draft.push(event);
            continue;
          }
          if (isSubstantiveCommitEvent(event)) {
            hasCommittedOutput = true;
          }

          if (event.type === "usage") {
            finalUsage = event.usage;
          } else if (event.type === "done") {
            if (event.usage) {
              finalUsage = event.usage;
            }
            clearAllTimers();
            const completeTime = pool.now();
            const durationMs = Math.max(0, completeTime - attemptStart);
            const actualCost =
              finalUsage.estimatedCostUsd > 0
                ? finalUsage.estimatedCostUsd
                : estimateUsageCostUsd(finalUsage, endpoint.pricing);
            reconcileOnce(actualCost, completeTime);
            pool.recordSuccess(endpoint.id, durationMs, completeTime, {
              ...(ttftMs !== undefined ? { ttftMs } : {}),
              outputTokens: finalUsage.output,
              isBuffered: isBufferedJson,
              ...(acquiredApiKey !== undefined ? { apiKey: acquiredApiKey } : {}),
            });
            if (options.cacheAffinityKey) {
              pool.recordSessionAffinity(
                options.cacheAffinityKey,
                endpoint.id,
                options.cacheAffinityTtlMs ?? 300_000,
                completeTime,
              );
            }
            telemetry.emit("route:complete", {
              reqId,
              targetNode: endpoint.id,
              ttftMs: ttftMs ?? durationMs,
              durationMs,
              usage: finalUsage,
              timestamp: completeTime,
            });
            if (draft && (event.stopReason === "end_turn" || event.stopReason === "stop_sequence")) {
              yield* draft;
            }
            if (pendingReasoning?.items.length && event.stopReason !== "error" && event.stopReason !== "cancelled" &&
                event.stopReason !== "content_filter") {
              yield { type: "responses_reasoning", state: pendingReasoning };
            }
            yield event;
            return;
          }

          yield event;
        }

        // Stream ended without an explicit `done` or `error` frame: treat as truncated error
        // so mid-turn drops are never silently masked as completed `end_turn` turns.
        if (!attemptError) {
          clearAllTimers();
          attemptError = {
            code: "STREAM_TRUNCATED",
            message: `Upstream stream on "${endpoint.id}" ended unexpectedly before completion`,
            retryable: true,
          };
        }
      }
    } catch (err) {
      const effectiveErr = timeoutError ?? err;
      attemptError = classifyThrownFailure(effectiveErr, callerSignal);
      if (replayScope) attemptError = { ...attemptError, message: cleanResponsesDiagnostic(attemptError.message, replayBody) };
    } finally {
      clearAllTimers();
      callerSignal?.removeEventListener("abort", onCallerAbort);
      reconcileOnce(
        hasCommittedOutput || draft?.length
          ? finalUsage.estimatedCostUsd > 0
            ? finalUsage.estimatedCostUsd
            : estimateUsageCostUsd(finalUsage, endpoint.pricing)
          : 0,
      );
      pool.markRequestEnd(endpoint.id);
      // Set cooldown before waking waiters or emitting final activity for this key.
      if (attemptError && attemptError.code !== "ABORTED" && !replayReject && !persistentReject && !effortReject &&
          !(ordinaryRequest && (attemptError.statusCode === 400 || attemptError.statusCode === 422)) &&
          !(!hasCommittedOutput && !compatFallbacks.has(endpoint.id) && isCompatPayloadReject(attemptError))) {
        pool.recordFailure(endpoint.id, {
          statusCode: attemptError.statusCode,
          code: attemptError.code,
          reason: attemptError.message,
          apiKey: acquiredApiKey,
          retryAfterMs: attemptError.retryAfterMs,
        });
      }
      dispatch.release();
    }

    // Handle attempt failure.
    if (attemptError) {
      lastError = attemptError;

      // Negotiate only before output. Each change removes a rejected capability
      // while preserving the endpoint, account and configured ordinary effort.
      if ((persistentReject || effortReject || replayReject) && callerSignal?.aborted) {
        const error = classifyThrownFailure(callerSignal.reason, callerSignal);
        telemetry.emit("route:error", { reqId, error: error.message, timestamp: pool.now() });
        yield { type: "error", error };
        return;
      }
      if (replayScope && replayReject && replayReject !== "stop" && !hasCommittedOutput && !hasEmittedToolCall) {
        const disabled = replayReject === "include" ? omittedIncludes : omittedHistories;
        if (!disabled.has(replayScope)) {
          disabled.add(replayScope);
          telemetry.emit("route:hop", {
            reqId, fromNode: endpoint.id, toNode: endpoint.id,
            reason: `compat_retry:responses_${replayReject}`, timestamp: pool.now(),
          });
          compatRetryKey = acquiredApiKey;
          attemptIdx -= 1;
          continue;
        }
      }
      if (replayReject || effortReject === "stop") {
        telemetry.emit("route:error", { reqId, error: attemptError.message, timestamp: pool.now() });
        yield { type: "error", error: { ...attemptError, retryable: false } };
        return;
      }
      if ((effortReject || (persistentReject && !ordinaryRequest)) && !hasCommittedOutput && !hasEmittedToolCall) {
        let reason: string;
        if (effortReject) {
          effortRetries.set(endpoint.id, effortReject);
          reason = `compat_retry:reasoning_effort:${effortReject}`;
        } else if (
          persistentReject === "background" && !usingClientClock && !omitBackgroundUsed.has(endpoint.id)
        ) {
          omitBackgroundUsed.add(endpoint.id);
          reason = "compat_retry:omit_background";
        } else if (mode !== "auto") {
          const error = {
            ...attemptError,
            code: "UNSUPPORTED_PERSISTENT_MODE",
            message: `Endpoint "${endpoint.id}" rejected ${mode} persistent reasoning: ${attemptError.message}`,
            retryable: false,
          };
          telemetry.emit("route:error", { reqId, error: error.message, timestamp: pool.now() });
          yield { type: "error", error };
          return;
        } else if (
          !usingClientClock && hasCallerClientClockTool &&
          (persistentReject === "hosted_clock" || persistentReject === "persistent_param")
        ) {
          clientClockUsed.add(endpoint.id);
          reason = "compat_retry:client_clock_persistent";
        } else {
          ordinaryRequest = ordinaryReasoningRequest(request);
          reason = "compat_retry:ordinary_reasoning";
        }
        telemetry.emit("route:hop", {
          reqId,
          fromNode: endpoint.id,
          toNode: endpoint.id,
          reason,
          ...(attemptError.statusCode !== undefined ? { statusCode: attemptError.statusCode } : {}),
          timestamp: pool.now(),
        });
        compatRetryKey = acquiredApiKey;
        attemptIdx -= 1;
        continue;
      }

      // A rejected ordinary request cannot be repaired by resending it or changing models.
      if (
        ordinaryRequest &&
        (persistentReject || attemptError.statusCode === 400 || attemptError.statusCode === 422 ||
          /^(?:bad_request|invalid_request_error|invalid_argument|unsupported_parameter|unsupported_value)$/i.test(attemptError.code))
      ) {
        telemetry.emit("route:error", { reqId, error: attemptError.message, timestamp: pool.now() });
        yield { type: "error", error: { ...attemptError, retryable: false } };
        return;
      }

      // 0b. Automatic compatibility retry on the same endpoint (strips optional beta /
      //     output_config / prompt_cache_key / stream_options / max_completion_tokens / strict
      //     schema extensions on HTTP 400 rejects or mid-stream upstream grammar compiler crashes).
      if (
        !hasCommittedOutput &&
        persistentReject === null &&
        !compatFallbacks.has(endpoint.id) &&
        isCompatPayloadReject(attemptError)
      ) {
        compatFallbacks.set(endpoint.id, preserveReasoningOnCompat(attemptError) ? "basic" : "full");
        telemetry.emit("route:hop", {
          reqId,
          fromNode: endpoint.id,
          toNode: endpoint.id,
          reason:
            attemptError.statusCode !== undefined
              ? `compat_retry:http_${attemptError.statusCode}`
              : `compat_retry:${attemptError.code}`,
          ...(attemptError.statusCode !== undefined ? { statusCode: attemptError.statusCode } : {}),
          timestamp: pool.now(),
        });
        compatRetryKey = acquiredApiKey;
        attemptIdx -= 1;
        continue;
      }

      // 1. Rotate across healthy sibling API keys on the same endpoint before failing over.
      if (
        !hasCommittedOutput &&
        isKeyRotatableFailure(attemptError) &&
        pool.hasHealthyUntriedKey(endpoint.id, triedKeys, pool.now())
      ) {
        telemetry.emit("route:hop", {
          reqId,
          fromNode: endpoint.id,
          toNode: endpoint.id,
          reason: `key_rotation:${attemptError.code}`,
          ...(attemptError.statusCode !== undefined ? { statusCode: attemptError.statusCode } : {}),
          timestamp: pool.now(),
        });
        attemptIdx -= 1; // Retry same endpoint slot with next healthy key
        continue;
      }

      const nextEndpoint = !hasCommittedOutput && (attemptError.retryable || isCompatFallbackFailure(attemptError))
        ? nextCandidate() : undefined;
      if (nextEndpoint) {
        candidate = nextEndpoint;
        const failoverTime = pool.now();
        telemetry.emit("route:failover", {
          reqId,
          failedNode: endpoint.id,
          nextNode: nextEndpoint.id,
          ...(attemptError.statusCode !== undefined
            ? { statusCode: attemptError.statusCode }
            : {}),
          reason: attemptError.message,
          timestamp: failoverTime,
        });
        telemetry.emit("route:hop", {
          reqId,
          fromNode: endpoint.id,
          toNode: nextEndpoint.id,
          reason: isCompatFallbackFailure(attemptError)
            ? `compat_failover:http_${attemptError.statusCode}`
            : `failover:${attemptError.code}`,
          ...(attemptError.statusCode !== undefined ? { statusCode: attemptError.statusCode } : {}),
          timestamp: failoverTime,
        });
        continue;
      }

      let pluginAfterErrorAction: "retry" | "abort" | "default" = "default";
      let pluginRetryDelayOverrideMs: number | undefined;
      let pluginCompactFirst = false;
      let pluginAbortReason: string | undefined;

      const allowMidStreamRetry = Boolean(retryPolicy && retryPolicy.mode !== "off");

      if (
        (!hasCommittedOutput || allowMidStreamRetry) &&
        !callerSignal?.aborted &&
        options.onAfterRequestError
      ) {
        try {
          const hookRes = await options.onAfterRequestError({
            providerId: endpoint.id,
            endpointId: endpoint.id,
            groupId,
            model: resolveWireModel(endpoint),
            protocol: endpoint.dialect,
            ...(attemptError.statusCode !== undefined
              ? { statusCode: attemptError.statusCode }
              : {}),
            errorCode: attemptError.code,
            message: attemptError.message,
            retryable: attemptError.retryable,
            attempt: attemptIdx + 1,
            maxRetries: isInfiniteRetry ? null : maxTransientRetries,
            ...(request.metadata?.["sessionId"]
              ? { sessionId: request.metadata["sessionId"] }
              : {}),
            ...(callerSignal ? { signal: callerSignal } : {}),
          });
          if (hookRes) {
            if (hookRes.action === "retry" || hookRes.action === "abort" || hookRes.action === "default") {
              pluginAfterErrorAction = hookRes.action;
            }
            if (typeof hookRes.delayMs === "number" && Number.isFinite(hookRes.delayMs)) {
              pluginRetryDelayOverrideMs = Math.max(0, Math.min(60_000, Math.round(hookRes.delayMs)));
            }
            if (hookRes.compactFirst === true) {
              pluginCompactFirst = true;
            }
            if (typeof hookRes.reason === "string" && hookRes.reason.trim().length > 0) {
              pluginAbortReason = hookRes.reason.trim();
            }
          }
        } catch {
          // Guarded: faulty afterError plugin never disrupts host failover.
        }
      }

      if (pluginAfterErrorAction === "abort") {
        const abortedErr: StreamErrorInfo = pluginAbortReason
          ? { ...attemptError, retryable: false, message: `${attemptError.message} (${pluginAbortReason})` }
          : { ...attemptError, retryable: false };
        telemetry.emit("route:error", {
          reqId,
          error: abortedErr.message,
          timestamp: pool.now(),
        });
        yield { type: "error", error: abortedErr };
        return;
      }

      const isRateLimitErr =
        attemptError.code === "RATE_LIMITED" || attemptError.statusCode === 429;
      const keywordMatched = matchesRetryKeywords(attemptError, retryPolicy?.matchKeywords);
      const canRetryPluginForced =
        !compacting && pluginAfterErrorAction === "retry" &&
        (isInfiniteRetry || pluginForcedRetriesUsed < MAX_PLUGIN_FORCED_RETRIES);
      const canRetryByPolicy =
        isInfiniteRetry
          ? isInfiniteModeRetryableError(attemptError)
          : (isRateLimitErr
              ? rateRetriesUsed < maxRateLimitRetries
              : transientRetriesUsed < maxTransientRetries) &&
            (keywordMatched || isTransientSameNodeRetryable(attemptError, allowedRetryCategories));

      if (
        (!hasEmittedToolCall || allowMidStreamRetry) &&
        (!hasCommittedOutput || allowMidStreamRetry) &&
        (canRetryPluginForced || canRetryByPolicy) &&
        !callerSignal?.aborted
      ) {
        if (
          pluginCompactFirst &&
          options.onCompactBeforeRetry &&
          compactionsUsedThisReq < MAX_COMPACTIONS_PER_REQ
        ) {
          compactionsUsedThisReq += 1;
          try {
            await options.onCompactBeforeRetry();
          } catch {
            // Compaction failure is non-fatal; continue retry safely.
          }
        }

        const retryNumber = isInfiniteRetry
          ? transientRetriesUsed + rateRetriesUsed + 1
          : isRateLimitErr
            ? rateRetriesUsed + 1
            : transientRetriesUsed + 1;
        const retryBudget = isInfiniteRetry
          ? 0
          : canRetryPluginForced && !canRetryByPolicy
            ? MAX_PLUGIN_FORCED_RETRIES
            : isRateLimitErr
              ? maxRateLimitRetries
              : maxTransientRetries;
        const computed = computeJitteredRetryDelayMs(retryNumber, attemptError, retryPolicy);
        const waitMs =
          pluginRetryDelayOverrideMs !== undefined ? pluginRetryDelayOverrideMs : computed.waitMs;
        const shouldBail =
          pluginRetryDelayOverrideMs !== undefined || canRetryPluginForced
            ? false
            : computed.shouldBail;

        if (!shouldBail) {
          if (canRetryPluginForced && !canRetryByPolicy) {
            pluginForcedRetriesUsed += 1;
          }
          if (isRateLimitErr) {
            rateRetriesUsed += 1;
          } else {
            transientRetriesUsed += 1;
          }
          const retryTarget = nextCandidate(true);
          if (!retryTarget) {
            if (candidates.some((ep) => pool.getHealth(ep.id)?.status === "paused")) {
              yield paused();
            } else {
              telemetry.emit("route:error", { reqId, error: attemptError.message, timestamp: pool.now() });
              yield { type: "error", error: attemptError };
            }
            return;
          }
          candidate = retryTarget;
          const hopPayload = {
            reqId,
            fromNode: endpoint.id,
            toNode: retryTarget.id,
            reason: `transient_retry_${retryNumber}:${formatConciseRetryReason(attemptError)}`,
            errorCode: attemptError.code,
            attempt: retryNumber,
            maxAttempts: retryBudget,
            ...(isInfiniteRetry ? { infinite: true } : {}),
            ...(attemptError.statusCode !== undefined
              ? { statusCode: attemptError.statusCode }
              : {}),
            retryDelayMs: waitMs,
            timestamp: pool.now(),
          };
          telemetry.emit("route:hop", hopPayload);
          const okToProceed = await waitWithAbort(waitMs, callerSignal);
          if (!okToProceed) {
            const abortedInfo = classifyThrownFailure(callerSignal?.reason, callerSignal);
            telemetry.emit("route:error", {
              reqId,
              error: abortedInfo.message,
              timestamp: pool.now(),
            });
            yield { type: "error", error: abortedInfo };
            return;
          }
          // A new retry budget round may revisit accounts. Never fall back to an
          // unconfigured credential after exhausting the preceding round.
          triedKeysByEndpoint.clear();
          if (hasCommittedOutput || hasEmittedToolCall) {
            yield {
              type: "retry_reset",
              attempt: retryNumber,
              maxAttempts: retryBudget,
              reason: attemptError.message,
            };
          }
          continue;
        }
      }

      telemetry.emit("route:error", {
        reqId,
        error: attemptError.message,
        timestamp: pool.now(),
      });
      yield { type: "error", error: attemptError };
      return;
    }
  }

  telemetry.emit("route:error", {
    reqId,
    error: lastError.message,
    timestamp: pool.now(),
  });
  yield { type: "error", error: lastError };
}
