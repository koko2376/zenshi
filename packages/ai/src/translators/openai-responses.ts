/**
 * Bidirectional OpenAI Responses (`/v1/responses`) protocol translator.
 *
 * Supports SSE streaming (`response.output_text.delta`,
 * `response.reasoning_summary_text.delta`, `response.function_call_arguments.delta`,
 * `response.completed` usage) as well as full inbound request decoding and
 * outbound stream/JSON encoding.
 */

import crypto from "node:crypto";
import {
  createTokenUsage,
  normalizeSystemParts,
  safeParseToolArguments,
  type CollectedResponse,
  type ContentPart,
  type GenerationRequest,
  type ImagePart,
  type JsonSchema,
  type Message,
  type ModelPricing,
  type ReasoningEffort,
  type ResponsesOutputSlot,
  type ResponsesReasoningItem,
  type ResponsesReasoningState,
  type StopReason,
  type StreamEvent,
  type TextPart,
  type TokenUsage,
  type ToolChoice,
  type ToolDefinition,
  type ToolResultPart,
} from "../ir.js";
import type { SseEvent } from "../sse.js";
import { resolveWireEffort } from "../model-capabilities.js";
import { redactResponsesError, responsesScope } from "../responses-reasoning.js";
import { messagesWithToolResults } from "./tool-results.js";
import {
  asArray,
  asBoolean,
  asNumber,
  asString,
  imageUrl,
  isRecord,
  parseInboundImageUrl,
  resolveApiUrl,
  sanitizeToolParameterSchema,
  UPSTREAM_GRAMMAR_FAULT_RE,
  type DecodeStreamContext,
  type EndpointAuthContext,
  type InboundDecodeMeta,
  type OutboundEncodeMeta,
  type OutboundHttpRequest,
  type ProtocolTranslator,
} from "./types.js";

interface ActiveFnCall {
  readonly itemId: string;
  readonly callId: string;
  readonly name: string;
  readonly index: number;
  readonly chunks: string[];
  closed: boolean;
}

export const CLIENT_CLOCK_SLEEP_TOOL_NAME = "clock_sleep";

export const CLIENT_CLOCK_SLEEP_TOOL_DEF: ToolDefinition = {
  name: CLIENT_CLOCK_SLEEP_TOOL_NAME,
  description:
    "Pause briefly between checks while waiting toward the persistent reasoning deadline. Returns current time and remaining seconds.",
  parameters: {
    type: "object",
    properties: {
      seconds: {
        type: "number",
        description: "Seconds to sleep (capped at 300s per call and at the remaining deadline).",
      },
      reason: {
        type: "string",
        description: "Brief reason for waiting.",
      },
    },
    required: ["seconds"],
    additionalProperties: false,
  },
};

export type ResponsesPersistentRejectKind =
  | "background"
  | "hosted_clock"
  | "client_clock"
  | "persistent_mode"
  | "persistent_param"
  | null;

export interface ResponsesDecodeStreamContext extends DecodeStreamContext {
  readonly persistentReasoning?: boolean;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly pollIntervalMs?: number;
  readonly maxPollMs?: number;
}

export interface PollBackgroundResponseOptions {
  readonly baseUrl: string;
  readonly responsesScope?: string;
  /** Partial items supplied by the initial queued or in-progress POST. */
  readonly initialOutput?: readonly unknown[];
  readonly responseId: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly model?: string;
  readonly pricing?: ModelPricing;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
  readonly pollIntervalMs?: number;
  readonly maxPollMs?: number;
  readonly onStatus?: (status: string) => void;
}

const DEFAULT_PERSISTENT_DEADLINE_MS = 24 * 60 * 60 * 1000;
const RELATIVE_DURATION_RE = /^(\d+(?:\.\d+)?)\s*([smhd])$/i;

/**
 * Parse a persistent reasoning deadline string (e.g. `"24h"`, `"30m"`, `"90s"`,
 * `"2d"`, or an ISO-8601 timestamp) into an epoch timestamp in milliseconds.
 */
export function parsePersistentDeadlineMs(
  deadline?: string,
  nowMs: number = Date.now(),
): number {
  const trimmed = deadline?.trim();
  if (!trimmed) {
    return nowMs + DEFAULT_PERSISTENT_DEADLINE_MS;
  }
  const relMatch = RELATIVE_DURATION_RE.exec(trimmed);
  if (relMatch && relMatch[1] && relMatch[2]) {
    const value = Number(relMatch[1]);
    if (Number.isFinite(value) && value > 0) {
      const unit = relMatch[2].toLowerCase();
      const multiplier =
        unit === "s"
          ? 1_000
          : unit === "m"
            ? 60_000
            : unit === "h"
              ? 3_600_000
              : 86_400_000;
      return nowMs + Math.round(value * multiplier);
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return parsedDate;
  }
  return nowMs + DEFAULT_PERSISTENT_DEADLINE_MS;
}

/** Return true when caller tools already include a client-side clock sleep tool. */
export function hasClientClockTool(tools?: readonly ToolDefinition[]): boolean {
  if (!tools || tools.length === 0) {
    return false;
  }
  return tools.some((t) => {
    const name = t.name.toLowerCase();
    return name === CLIENT_CLOCK_SLEEP_TOOL_NAME || name === "sleep";
  });
}

interface RejectionDetails {
  readonly code?: string;
  readonly message: string;
  readonly statusCode?: number;
}

/** Detect capability refusals without mistaking an outage or quota error for one. */
export function isReasoningValidationError(err: RejectionDetails): boolean {
  if (err.statusCode !== undefined && ![200, 400, 422].includes(err.statusCode)) return false;
  const text = `${err.code ?? ""} ${err.message}`;
  return !/\b(?:aborted|network_error|request_timeout|ttft_timeout|auth_error|authentication_error|invalid_api_key|unauthorized|permission_denied|quota_exhausted|insufficient_quota|rate[ _-]?limit(?:ed|_exceeded|_error)?|server_error|upstream_server_error|server_overloaded|overloaded_error|service_unavailable|too[ _]many[ _]requests)\b/i.test(text) &&
    !/^(?:401|402|403|429|5\d\d)$/.test(err.code ?? "") &&
    !/\bHTTP\s+(?:401|402|403|429|5\d\d)\b/i.test(err.message);
}

/** Distinguish a rejected hosted field from a rejected client clock or mode. */
export function classifyResponsesPersistentReject(
  err: RejectionDetails,
  usingClientClock = false,
): ResponsesPersistentRejectKind {
  if (!isReasoningValidationError(err)) return null;
  const text = `${err.code ?? ""} ${err.message}`;
  const refused = /\b(?:unsupported|unknown|invalid|unrecognized|forbidden|disabled|unavailable|not\s+(?:supported|allowed|permitted|available|recognized)|(?:does\s+not|doesn't|cannot)\s+support)\b|unsupported_(?:parameter|value|persistent_mode)|extra_forbidden|不支持|不可用/i.test(text);
  if (
    refused &&
    (/\b(?:clock[._]sleep|client[-_ ]clock)\b/i.test(text) ||
      (usingClientClock && /\bdeveloper\b[^.\n]{0,30}\b(?:role|messages?)|\brole\b[^.\n]{0,30}\bdeveloper\b/i.test(text)))
  ) {
    return "client_clock";
  }
  if (
    (refused && /\b(?:hosted\s+clock|clock\s+tool|tool\s+type\s*[:'"`\s]*clock)\b/i.test(text)) ||
    /(?:unsupported|unknown|invalid|unrecognized)\s+(?:tool(?:\s+type)?|type|value)\s*[:'"`\s]*clock\b/i.test(text) ||
    /(?:hosted\s+clock|clock\s+tool)[^.\n]{0,80}(?:not\s+supported|unsupported|unavailable|disabled|rejected|invalid)/i.test(text) ||
    /(?:requires?|must\s+include|needs?)\s+(?:a\s+|the\s+)?(?:hosted\s+)?clock\b/i.test(text) ||
    /\btool\s+type\s+['"`]?clock['"`]?\s+(?:is\s+)?(?:not\s+supported|unsupported|invalid)/i.test(text) ||
    /\bclock\b[^.\n]{0,40}(?:not\s+supported|unsupported|not\s+allowed)/i.test(text)
  ) {
    return "hosted_clock";
  }
  if (
    refused &&
    /\bpersistent(?:[ _-]?(?:reasoning|mode))\b|\breasoning\.persistent\b|unsupported_persistent_mode|持续推理/i.test(text)
  ) {
    return "persistent_mode";
  }
  if (
    (refused && /\b(?:reasoning\.experimental(?:\.persistent)?|experimental\.persistent)\b/i.test(text)) ||
    /\bpersistent\b["'`\s:]*(?:is\s+)?(?:not\s+supported|unsupported|not\s+allowed)/i.test(text) ||
    /(?:unsupported|unknown|unrecognized|invalid)\s+(?:parameter|argument|field|option)[^.\n]{0,60}\bpersistent\b/i.test(text)
  ) {
    return "persistent_param";
  }
  if (
    (refused && /(?:["']param["']\s*:\s*["']background["']|\(background\))/i.test(text)) ||
    /(?:unsupported|unknown|unrecognized|invalid)\s+(?:parameter|argument|field|option)[^.\n]{0,60}\bbackground\b/i.test(text) ||
    /extra\s+inputs?\s+are\s+not\s+permitted[^.\n]{0,60}\bbackground\b/i.test(text) ||
    /\bbackground\b[^.\n]{0,40}(?:not\s+supported|unsupported|not\s+allowed|disabled|cannot\s+be\s+used)/i.test(text)
  ) {
    return "background";
  }
  return null;
}

function responseErrorStatus(error: Record<string, unknown>): number | undefined {
  return asNumber(error.status_code) ?? asNumber(error.statusCode) ??
    asNumber(error.status) ?? asNumber(error.code);
}

function responseErrorMessage(error: Record<string, unknown>, fallback: string): string {
  const message = asString(error.message) ?? fallback;
  const param = asString(error.param);
  return param && !message.includes(param) ? `${message} (${param})` : message;
}

const INTERNAL_CONTROL_HEADERS = new Set([
  "x-zenshi-auth-mode",
  "x-zenshi-compat-fallback",
  "x-zenshi-compat-omit-background",
  "x-zenshi-compat-client-clock",
]);

function stripInternalControlHeaders(
  headers?: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  for (const [hk, hv] of Object.entries(headers)) {
    if (!INTERNAL_CONTROL_HEADERS.has(hk.toLowerCase())) {
      out[hk] = hv;
    }
  }
  return out;
}

function resolveRetrieveResponseUrl(baseUrl: string, responseId: string): string {
  const responsesUrl = resolveApiUrl(baseUrl, "/v1", "/responses");
  return `${responsesUrl}/${encodeURIComponent(responseId)}`;
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (ms <= 0) return Promise.resolve(!signal?.aborted);
  if (signal?.aborted) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isAbortLikeError(err: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (err instanceof Error && err.name === "AbortError") return true;
  return false;
}

/**
 * Retrieve a single OpenAI Responses object via `GET {baseUrl}/responses/{responseId}`.
 */
export async function retrieveOpenAIResponse(options: {
  readonly baseUrl: string;
  readonly responseId: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const url = resolveRetrieveResponseUrl(options.baseUrl, options.responseId);
  const headers: Record<string, string> = {
    accept: "application/json",
    ...stripInternalControlHeaders(options.headers),
  };
  if (options.apiKey) {
    headers.authorization = `Bearer ${options.apiKey}`;
  }
  const response = await fetchFn(url, {
    method: "GET",
    headers,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!response.ok) {
    const bodyText = redactResponsesError(await response.text().catch(() => ""));
    throw new Error(
      `HTTP ${response.status} failed retrieving response "${options.responseId}"${bodyText.trim() ? `: ${bodyText.trim().slice(0, 300)}` : ""}`,
    );
  }
  const json: unknown = await response.json().catch(() => undefined);
  if (!isRecord(json)) {
    throw new Error(`Expected JSON object retrieving response "${options.responseId}"`);
  }
  return json;
}

/**
 * Poll a background OpenAI Responses job until it reaches a terminal status
 * (`completed`, `incomplete`, `failed`, or `cancelled`), emitting IR stream events.
 */
export function pollBackgroundResponse(options: PollBackgroundResponseOptions): AsyncIterable<StreamEvent> {
  const output = new ResponsesOutput();
  output.recordSnapshot(options.initialOutput);
  return pollWithOutput(options, output);
}

async function* pollWithOutput(
  options: PollBackgroundResponseOptions,
  output: ResponsesOutput,
): AsyncIterable<StreamEvent> {
  const pollIntervalMs = Math.max(0, options.pollIntervalMs ?? 1_500);
  const maxPollMs = Math.max(1, options.maxPollMs ?? 30 * 60 * 1_000);
  const startedAt = Date.now();
  const decodeCtx: DecodeStreamContext = {
    baseUrl: options.baseUrl,
    responsesScope: options.responsesScope,
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.pricing !== undefined ? { pricing: options.pricing } : {}),
  };

  while (true) {
    if (options.signal?.aborted) {
      yield {
        type: "error",
        error: {
          code: "ABORTED",
          message: "Background response polling aborted",
          retryable: false,
        },
      };
      return;
    }

    let body: Record<string, unknown>;
    try {
      body = await retrieveOpenAIResponse({
        baseUrl: options.baseUrl,
        responseId: options.responseId,
        ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
        ...(options.headers !== undefined ? { headers: options.headers } : {}),
        ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.signal !== undefined ? { signal: options.signal } : {}),
      });
    } catch (err) {
      if (isAbortLikeError(err, options.signal)) {
        yield {
          type: "error",
          error: {
            code: "ABORTED",
            message: "Background response polling aborted",
            retryable: false,
          },
        };
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      yield {
        type: "error",
        error: {
          code: "NETWORK_ERROR",
          message: output.diagnostic(message),
          retryable: true,
        },
      };
      return;
    }

    const status = asString(body.status)?.toLowerCase() ?? "";
    options.onStatus?.(status);

    if (status === "completed" || status === "incomplete") {
      yield* decodeResponsesJson(body, decodeCtx, output);
      return;
    }
    if (status === "in_progress" || status === "queued") {
      output.recordSnapshot(body.output);
    }

    if (status === "cancelled") {
      const responseId = asString(body.id) ?? options.responseId;
      const model = asString(body.model) ?? options.model;
      const usage = parseResponsesUsage(body.usage, decodeCtx);
      if (usage) {
        yield { type: "usage", usage };
      }
      yield {
        type: "done",
        stopReason: "cancelled",
        ...(usage ? { usage } : {}),
        ...(responseId ? { responseId } : {}),
        ...(model ? { model } : {}),
      };
      return;
    }

    if (status === "failed") {
      output.recordSnapshot(body.output);
      const errObj = isRecord(body.error) ? body.error : undefined;
      const code = output.diagnostic(asString(errObj?.code) ?? asString(errObj?.type) ?? "RESPONSES_ERROR");
      const message = output.diagnostic(responseErrorMessage(errObj ?? {}, "Background response failed"));
      yield {
        type: "error",
        error: {
          code,
          message,
          statusCode: responseErrorStatus(errObj ?? {}),
          retryable: false,
        },
      };
      return;
    }

    if (Date.now() - startedAt >= maxPollMs) {
      yield {
        type: "error",
        error: {
          code: "REQUEST_TIMEOUT",
          message: `Background response "${options.responseId}" did not complete within ${maxPollMs}ms`,
          retryable: true,
        },
      };
      return;
    }

    const ok = await sleepAbortable(pollIntervalMs, options.signal);
    if (!ok) {
      yield {
        type: "error",
        error: {
          code: "ABORTED",
          message: "Background response polling aborted",
          retryable: false,
        },
      };
      return;
    }
  }
}

function parseResponsesUsage(raw: unknown, ctx?: DecodeStreamContext): TokenUsage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const input = asNumber(raw.input_tokens) ?? 0;
  const output = asNumber(raw.output_tokens) ?? 0;
  const inputDetails = isRecord(raw.input_tokens_details) ? raw.input_tokens_details : undefined;
  const outputDetails = isRecord(raw.output_tokens_details) ? raw.output_tokens_details : undefined;

  const cacheRead = asNumber(inputDetails?.cached_tokens) ?? 0;
  const reasoningTokens = asNumber(outputDetails?.reasoning_tokens) ?? 0;

  return createTokenUsage({ input, output, cacheRead, cacheWrite: 0, reasoningTokens }, ctx?.pricing);
}

function encodeInputBlock(part: TextPart | ImagePart): Record<string, unknown> {
  return part.type === "text"
    ? { type: "input_text", text: part.text }
    : { type: "input_image", image_url: imageUrl(part), ...(part.detail ? { detail: part.detail } : {}) };
}

function decodeFunctionOutput(output: unknown): ToolResultPart["content"] {
  if (typeof output === "string") return output;
  if (!Array.isArray(output)) return output === undefined ? "" : JSON.stringify(output);
  const content: (TextPart | ImagePart)[] = [];
  for (const block of output) {
    if (isRecord(block) && block.type === "input_text" && typeof block.text === "string") {
      content.push({ type: "text", text: block.text });
    } else if (isRecord(block) && block.type === "input_image") {
      content.push(typeof block.image_url === "string"
        ? parseInboundImageUrl(block.image_url, asString(block.detail))
        : { type: "text", text: "Image not supplied: no image URL or inline data was available." });
    } else {
      // Keep the previous JSON representation for content outside the text/image IR.
      content.push({ type: "text", text: JSON.stringify(block) });
    }
  }
  return content;
}

function scopeFor(ctx?: DecodeStreamContext, model = ctx?.model): string | undefined {
  if (ctx?.responsesScope !== undefined) return ctx.responsesScope.trim() ? ctx.responsesScope : undefined;
  return ctx?.baseUrl?.trim() && model?.trim() ? responsesScope(ctx.baseUrl, model) : undefined;
}

function outputIndex(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function summaryTexts(item: Record<string, unknown>): string[] {
  return (asArray(item.summary) ?? []).flatMap((s) =>
    isRecord(s) && (s.type === undefined || s.type === "summary_text") && typeof s.text === "string" ? [s.text] : [],
  );
}

/** Keep protocol metadata separate from display text. A terminal snapshot may supply
 * encrypted_content missing from output_item.done, or omit a field already streamed. */
class ResponsesOutput {
  private readonly byId = new Map<string, number>();
  private readonly byCallId = new Map<string, number>();
  private readonly order = new Map<number, ResponsesOutputSlot>();
  private readonly reasoning = new Map<number, ResponsesReasoningItem>();
  private nextIndex = 0;

  indexFor(payload: Record<string, unknown>): number | undefined {
    const id = asString(payload.item_id);
    return (id ? this.byId.get(id) : undefined) ?? outputIndex(payload.output_index);
  }

  record(item: Record<string, unknown>, at?: number): number {
    const id = asString(item.id) || undefined;
    const callId = item.type === "function_call" ? asString(item.call_id) : undefined;
    const known = (id ? this.byId.get(id) : undefined) ?? (callId ? this.byCallId.get(callId) : undefined);
    let index = known ?? at ?? this.nextIndex;
    // A shortened terminal snapshot can number the remaining items from zero.
    // Never transfer a summary or encrypted payload between different items.
    const slot = this.order.get(index);
    const priorId = this.reasoning.get(index)?.id;
    if (known === undefined && slot && (slot.type !== item.type ||
        (priorId && id && id !== priorId && !priorId.startsWith("rs_tmp_")) ||
        (slot.type === "function_call" && callId && callId !== slot.callId))) {
      index = this.nextIndex;
    }
    if (id) this.byId.set(id, index);
    if (callId) this.byCallId.set(callId, index);
    this.nextIndex = Math.max(this.nextIndex, index + 1);
    if (item.type === "reasoning") {
      const prior = this.reasoning.get(index);
      const summary = summaryTexts(item);
      const encrypted = asString(item.encrypted_content);
      this.reasoning.set(index, {
        outputIndex: index,
        ...(id || prior?.id ? { id: id ?? prior?.id } : {}),
        encryptedContent: encrypted?.trim() ? encrypted : prior?.encryptedContent ?? "",
        summary: summary.length ? summary : prior?.summary ?? [],
      });
      this.order.set(index, { type: "reasoning", outputIndex: index });
    } else if (item.type === "function_call") {
      this.order.set(index, { type: "function_call", callId: callId || id || `call_${index}` });
    } else if (item.type === "message") {
      let textLength = 0;
      for (const block of asArray(item.content) ?? []) {
        if (isRecord(block) && typeof block.text === "string") textLength += block.text.length;
      }
      if (textLength || !this.order.has(index)) this.order.set(index, { type: "message", textLength });
    }
    return index;
  }

  textDelta(index: number | undefined, text: string): void {
    if (index === undefined) return;
    const prior = this.order.get(index);
    if (prior && prior.type !== "message") return;
    this.order.set(index, { type: "message", textLength: (prior?.textLength ?? 0) + text.length });
    this.nextIndex = Math.max(this.nextIndex, index + 1);
  }

  recordSnapshot(items: unknown): void {
    asArray(items)?.forEach((item, index) => {
      if (isRecord(item)) this.record(item, index);
    });
  }

  summaryPart(payload: Record<string, unknown>, text: string, append: boolean): void {
    let index = this.indexFor(payload);
    if (index === undefined && !asString(payload.item_id)) return;
    const part = outputIndex(payload.summary_index) ?? 0;
    if (index === undefined || !this.reasoning.has(index)) {
      index = this.record({ type: "reasoning", id: payload.item_id }, index);
    }
    const item = this.reasoning.get(index)!;
    const summary = [...item.summary];
    // Ignore sparse/invalid part numbers instead of allocating an unbounded array.
    if (part > summary.length) return;
    summary[part] = append ? (summary[part] ?? "") + text : text;
    this.reasoning.set(index, { ...item, summary });
  }

  diagnostic(message: string): string {
    for (const { encryptedContent } of this.reasoning.values()) {
      if (encryptedContent) message = message.replaceAll(encryptedContent, "[redacted]");
    }
    return redactResponsesError(message);
  }

  event(ctx?: DecodeStreamContext, model?: string): StreamEvent | undefined {
    if (!this.reasoning.size) return undefined;
    const scope = scopeFor(ctx, ctx?.model ?? model);
    if (!scope) return undefined;
    const items = [...this.reasoning.values()]
      .filter((item) => item.encryptedContent && !item.id?.startsWith("rs_tmp_"))
      .sort((a, b) => a.outputIndex - b.outputIndex);
    if (!items.length) return undefined;
    const outputOrder = [...this.order].sort(([a], [b]) => a - b).map(([, slot]) => slot);
    return { type: "responses_reasoning", state: { scope, items, outputOrder } };
  }
}

function wireReasoning(item: ResponsesReasoningItem): Record<string, unknown> {
  // References to server-stored IDs can be invalid on stateless requests.
  return {
    type: "reasoning",
    encrypted_content: item.encryptedContent,
    summary: item.summary.map((text) => ({ type: "summary_text", text })),
  };
}

type WireItem = Record<string, unknown>;

/** The generic IR coalesces assistant text. Restore output boundaries only if the
 * current text and complete set of calls still match the captured order. */
function orderedAssistantItems(
  visible: WireItem[],
  state: ResponsesReasoningState,
  seen: Set<string>,
  gatewayId?: string,
): WireItem[] {
  const reasoning = new Map<number, WireItem>();
  for (const item of state.items) {
    if (!item || outputIndex(item.outputIndex) === undefined || !asString(item.encryptedContent)?.trim() ||
        !Array.isArray(item.summary) || !item.summary.every((value) => typeof value === "string")) continue;
    const key = item.id ? `id:${item.id}` : `content:${item.encryptedContent}`;
    if (seen.has(key) || reasoning.has(item.outputIndex)) continue;
    seen.add(key);
    reasoning.set(item.outputIndex, {
      ...wireReasoning(item),
      ...(gatewayId ? { id: `rs_${gatewayId}_${item.outputIndex}` } : {}),
    });
  }
  if (!reasoning.size) return visible;
  if (Array.isArray(state.outputOrder) && state.outputOrder.length) {
    const callItems = visible.filter((item) => item.type === "function_call");
    const calls = new Map(callItems.map((item) => [item.call_id, item]));
    const text = visible.flatMap((item) => asArray(item.content) ?? [])
      .map((block) => isRecord(block) ? asString(block.text) ?? "" : "").join("");
    const ordered: WireItem[] = [];
    const used = new Set<number>();
    let offset = 0;
    let valid = calls.size === callItems.length;
    for (const slot of state.outputOrder) {
      if (!slot || !valid) {
        valid = false;
        break;
      }
      if (slot.type === "reasoning") {
        const item = reasoning.get(slot.outputIndex);
        if (item && !used.has(slot.outputIndex)) {
          ordered.push(item);
          used.add(slot.outputIndex);
        }
      } else if (slot.type === "function_call") {
        const call = calls.get(slot.callId);
        if (!call) {
          valid = false;
          break;
        }
        ordered.push(call);
        calls.delete(slot.callId);
      } else if (slot.type === "message" && outputIndex(slot.textLength) !== undefined) {
        if (slot.textLength > 0) ordered.push({
          type: "message", role: "assistant",
          ...(gatewayId ? { id: `msg_${gatewayId}_${ordered.length}`, status: "completed" } : {}),
          content: [{ type: "output_text", text: text.slice(offset, offset + slot.textLength) }],
        });
        offset += slot.textLength;
      } else {
        valid = false;
        break;
      }
    }
    if (valid && offset === text.length && used.size === reasoning.size && !calls.size) {
      return ordered;
    }
  }
  const fallback = [...visible];
  for (const [index, item] of [...reasoning].sort(([a], [b]) => a - b)) fallback.splice(index, 0, item);
  return fallback;
}

function encodeInputItems(req: GenerationRequest, ctx: EndpointAuthContext): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  const scope = ctx.omitReasoningReplay ? undefined : scopeFor(ctx);
  const seen = new Set<string>();

  for (const msg of messagesWithToolResults(req, "openai-responses")) {
    if (msg.role === "tool") {
      for (const part of msg.content) {
        if (part.type === "tool_result") {
          items.push({
            type: "function_call_output",
            call_id: part.toolCallId,
            output: typeof part.content === "string" ? part.content : part.content.map(encodeInputBlock),
          });
        }
      }
      continue;
    }

    if (msg.role === "assistant") {
      const textBlocks: Record<string, unknown>[] = [];
      const functionCalls: Record<string, unknown>[] = [];

      for (const part of msg.content) {
        if (part.type === "text" && part.text.length > 0) {
          textBlocks.push({ type: "output_text", text: part.text });
        } else if (part.type === "tool_call") {
          functionCalls.push({
            type: "function_call",
            call_id: part.id,
            name: part.name,
            arguments: part.argumentsJson,
          });
        }
      }

      const visible = textBlocks.length
        ? [{ type: "message", role: "assistant", content: textBlocks }, ...functionCalls]
        : functionCalls;
      const state = msg.responsesReasoning;
      items.push(...(scope && state?.scope === scope && Array.isArray(state.items)
        ? orderedAssistantItems(visible, state, seen) : visible));
      continue;
    }

    // User message.
    const userBlocks: Record<string, unknown>[] = [];
    for (const part of msg.content) {
      if (part.type === "text" || part.type === "image") {
        userBlocks.push(encodeInputBlock(part));
      }
    }
    if (userBlocks.length > 0) {
      items.push({
        type: "message",
        role: "user",
        content: userBlocks,
      });
    }
  }

  return items;
}

function finalizeFnCall(fn: ActiveFnCall, overrideArgs?: string): StreamEvent {
  fn.closed = true;
  const rawArgs = overrideArgs !== undefined && overrideArgs.length > 0
    ? overrideArgs
    : fn.chunks.join("");
  const parsed = safeParseToolArguments(rawArgs);
  return {
    type: "tool_call_end",
    id: fn.callId,
    name: fn.name,
    argumentsJson: parsed.repairedJson,
    arguments: parsed.parsed,
    ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
    index: fn.index,
  };
}

function parseReasoningEffort(raw: unknown): ReasoningEffort | undefined {
  if (
    raw === "none" ||
    raw === "low" ||
    raw === "medium" ||
    raw === "high" ||
    raw === "xhigh" ||
    raw === "max"
  ) {
    return raw;
  }
  return undefined;
}

function decodeResponsesJson(body: unknown, ctx?: DecodeStreamContext, output = new ResponsesOutput()): StreamEvent[] {
  if (!isRecord(body)) {
    return [
      {
        type: "error",
        error: { code: "INVALID_RESPONSE", message: "Expected JSON object", retryable: false },
      },
    ];
  }

  const events: StreamEvent[] = [];
  const responseId = asString(body.id);
  const model = asString(body.model) ?? ctx?.model;
  const outputItems = asArray(body.output) ?? [];
  let sawToolCalls = false;

  const seenSummaries = new Set<number>();
  outputItems.forEach((rawItem, position) => {
    if (!isRecord(rawItem)) return;
    const index = output.record(rawItem, position);
    if (rawItem.type === "reasoning" && !seenSummaries.has(index)) {
      for (const thinking of summaryTexts(rawItem)) {
        if (!thinking) continue;
        seenSummaries.add(index);
        events.push({ type: "thinking_delta", thinking, outputIndex: index });
      }
    } else if (rawItem.type === "message") {
      const content = asArray(rawItem.content) ?? [];
      for (const block of content) {
        if (isRecord(block) && typeof block.text === "string" && block.text.length > 0) {
          events.push({ type: "text_delta", text: block.text, outputIndex: index });
        }
      }
    } else if (rawItem.type === "function_call") {
      sawToolCalls = true;
      const callId = asString(rawItem.call_id) ?? asString(rawItem.id) ?? `call_${index}`;
      const name = asString(rawItem.name) ?? "";
      const rawArgs = asString(rawItem.arguments) ?? "{}";
      const parsed = safeParseToolArguments(rawArgs);
      events.push({ type: "tool_call_start", id: callId, name, index });
      if (rawArgs.length > 0) {
        events.push({ type: "tool_call_delta", id: callId, argumentsDelta: rawArgs, index });
      }
      events.push({
        type: "tool_call_end",
        id: callId,
        name,
        argumentsJson: parsed.repairedJson,
        arguments: parsed.parsed,
        ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
        index,
      });
    }
  });

  const usage = parseResponsesUsage(body.usage, ctx);
  if (usage) {
    events.push({ type: "usage", usage });
  }

  const status = asString(body.status)?.toLowerCase();
  if (status === "failed" || isRecord(body.error)) {
    const error = isRecord(body.error) ? body.error : {};
    events.push({
      type: "error",
      error: {
        code: output.diagnostic(asString(error.code) ?? asString(error.type) ?? "RESPONSES_ERROR"),
        message: output.diagnostic(responseErrorMessage(error, "Upstream response failed")),
        statusCode: responseErrorStatus(error),
        retryable: false,
      },
    });
    return events;
  }
  let stopReason: StopReason = sawToolCalls ? "tool_use" : "end_turn";
  if (status === "incomplete") {
    const details = isRecord(body.incomplete_details) ? body.incomplete_details : undefined;
    const reason = asString(details?.reason);
    stopReason = reason === "content_filter" ? "content_filter" : "max_tokens";
  } else if (status === "cancelled") {
    stopReason = "cancelled";
  }

  const metadata = output.event(ctx, model);
  if (metadata && status !== "cancelled" && status !== "in_progress" && status !== "queued") events.push(metadata);
  events.push({
    type: "done",
    stopReason,
    ...(usage ? { usage } : {}),
    ...(responseId ? { responseId } : {}),
    ...(model ? { model } : {}),
  });

  return events;
}

export const openaiResponsesTranslator: ProtocolTranslator = {
  dialect: "openai-responses",

  encodeRequest(req: GenerationRequest, ctx: EndpointAuthContext): OutboundHttpRequest {
    const url = resolveApiUrl(ctx.baseUrl, "/v1", "/responses");
    const useCompatFallback = ctx.headers?.["x-zenshi-compat-fallback"] === "1";
    const omitBackground = ctx.headers?.["x-zenshi-compat-omit-background"] === "1";
    const useClientClock =
      ctx.headers?.["x-zenshi-compat-client-clock"] === "1" ||
      req.persistentReasoningMode === "client-clock";
    const cleanedCustomHeaders = stripInternalControlHeaders(ctx.headers);
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      ...cleanedCustomHeaders,
    };
    if (ctx.apiKey) {
      headers.authorization = `Bearer ${ctx.apiKey}`;
    }

    const systemParts = normalizeSystemParts(req);
    const body: Record<string, unknown> = {
      model: ctx.model,
      input: encodeInputItems(req, ctx),
      stream: req.stream ?? true,
      ...(!ctx.omitEncryptedReasoning ? { include: ["reasoning.encrypted_content"] } : {}),
    };

    if (systemParts.length > 0) {
      body.instructions = systemParts.map((p) => p.text).join("\n\n");
    }
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools.map((tool) => ({
        type: "function",
        name: tool.name,
        description: tool.description,
        parameters: sanitizeToolParameterSchema(tool.parameters, {
          compatMode: useCompatFallback,
        }),
        // Responses can infer strict mode and require every property, including mutually
        // exclusive optional MCP inputs. Keep explicitly requested strictness intact.
        ...(!useCompatFallback && (tool.strict !== undefined || tool.name.startsWith("mcp_"))
          ? { strict: tool.strict ?? false }
          : {}),
      }));
    }
    if (req.toolChoice !== undefined) {
      body.tool_choice =
        typeof req.toolChoice === "string"
          ? req.toolChoice
          : { type: "function", name: req.toolChoice.name };
    }
    if (req.maxOutputTokens !== undefined) {
      body.max_output_tokens = req.maxOutputTokens;
    }
    if (req.temperature !== undefined) {
      body.temperature = req.temperature;
    }
    if (req.topP !== undefined) {
      body.top_p = req.topP;
    }
    if (req.persistentReasoning) {
      if (useClientClock) {
        // Client-clock persistent mode: foreground streaming with reasoning effort,
        // developer deadline message, and client-side `clock_sleep` function tool.
        const wireEffort = resolveWireEffort(
          req.reasoningEffort && req.reasoningEffort !== "none" ? req.reasoningEffort : "max", ctx, "openai-responses",
        );
        body.reasoning = {
          effort: wireEffort,
          summary: useCompatFallback ? "auto" : "detailed",
        };

        const deadlineIso = new Date(
          parsePersistentDeadlineMs(req.persistentReasoningDeadline),
        ).toISOString();
        const existingInput = Array.isArray(body.input)
          ? (body.input as Record<string, unknown>[])
          : [];
        const alreadyHasDeadline = existingInput.some((item) => {
          if (item.role !== "developer") return false;
          const content = item.content;
          if (typeof content === "string") {
            return content.includes("Persistent reasoning deadline:");
          }
          if (Array.isArray(content)) {
            return content.some(
              (b) =>
                isRecord(b) &&
                typeof b.text === "string" &&
                b.text.includes("Persistent reasoning deadline:"),
            );
          }
          return false;
        });
        if (!alreadyHasDeadline) {
          body.input = [
            {
              type: "message",
              role: "developer",
              content: [
                {
                  type: "input_text",
                  text: `Persistent reasoning deadline: ${deadlineIso}. Continue working until the task is complete or the deadline is reached. You may call ${CLIENT_CLOCK_SLEEP_TOOL_NAME} (or an existing sleep tool) to pause between checks until the deadline.`,
                },
              ],
            },
            ...existingInput,
          ];
        }

        const existingTools = Array.isArray(body.tools)
          ? (body.tools as Record<string, unknown>[])
          : [];
        const hasSleepFn = existingTools.some(
          (t) =>
            t.type === "function" &&
            typeof t.name === "string" &&
            (t.name.toLowerCase() === CLIENT_CLOCK_SLEEP_TOOL_NAME ||
              t.name.toLowerCase() === "sleep"),
        );
        if (!hasSleepFn) {
          body.tools = [
            ...existingTools,
            {
              type: "function",
              name: CLIENT_CLOCK_SLEEP_TOOL_DEF.name,
              description: CLIENT_CLOCK_SLEEP_TOOL_DEF.description,
              parameters: sanitizeToolParameterSchema(CLIENT_CLOCK_SLEEP_TOOL_DEF.parameters, {
                compatMode: useCompatFallback,
              }),
            },
          ];
        }
      } else {
        // Hosted persistent reasoning is mutually exclusive with fixed `reasoning.effort`.
        if (!omitBackground) {
          body.background = true;
        }
        body.reasoning = {
          experimental: {
            persistent: {
              deadline: req.persistentReasoningDeadline?.trim() || "24h",
            },
          },
          summary: useCompatFallback ? "auto" : "detailed",
        };
        const existingTools = Array.isArray(body.tools)
          ? (body.tools as Record<string, unknown>[])
          : [];
        if (!existingTools.some((t) => t.type === "clock")) {
          body.tools = [...existingTools, { type: "clock" }];
        }
      }
    } else if (req.reasoningEffort && req.reasoningEffort !== "none") {
      const wireEffort = resolveWireEffort(req.reasoningEffort, ctx, "openai-responses");
      if (wireEffort) body.reasoning = {
        effort: wireEffort,
        summary: useCompatFallback ? "auto" : "detailed",
      };
    }
    if (!useCompatFallback && req.enablePromptCache !== false) {
      const explicitKey = req.promptCacheKey?.trim();
      if (explicitKey) {
        body.prompt_cache_key = explicitKey.slice(0, 64);
      } else if (systemParts.length > 0 || (req.tools && req.tools.length > 0)) {
        const seed = `${systemParts.map((p) => p.text).join("\n")}::${(req.tools ?? []).map((t) => t.name).join(",")}`;
        body.prompt_cache_key = `zenshi_${crypto.createHash("sha256").update(seed).digest("hex").slice(0, 44)}`;
      }
    }

    return { url, method: "POST", headers, body };
  },

  async *decodeStream(
    sseEvents: AsyncIterable<SseEvent>,
    ctx?: DecodeStreamContext,
  ): AsyncIterable<StreamEvent> {
    const byItemId = new Map<string, ActiveFnCall>();
    const byOutputIndex = new Map<number, ActiveFnCall>();
    let responseId: string | undefined;
    let lastStatus: string | undefined;
    let model = ctx?.model;
    let finalUsage: TokenUsage | undefined;
    let sawToolCalls = false;
    const output = new ResponsesOutput();
    const rCtx = ctx as ResponsesDecodeStreamContext | undefined;
    const streamedText: string[] | undefined = rCtx?.persistentReasoning ? [] : undefined;
    const seenText = new Set<number | undefined>();
    const seenThinking = new Set<number | undefined>();
    const seenParts = new Set<string>();
    const shown = (seen: Set<number | undefined>, index?: number): boolean =>
      seen.has(undefined) || (index === undefined ? seen.size > 0 : seen.has(index));
    function* visibleFallback(item: WireItem, index?: number): Iterable<StreamEvent> {
      if (item.type === "reasoning" && !shown(seenThinking, index)) {
        for (const thinking of summaryTexts(item)) {
          if (!thinking) continue;
          seenThinking.add(index);
          yield { type: "thinking_delta", thinking, outputIndex: index };
        }
      } else if (item.type === "message" && !shown(seenText, index)) {
        for (const block of asArray(item.content) ?? []) {
          const text = isRecord(block) ? asString(block.text) : undefined;
          if (!text) continue;
          seenText.add(index);
          streamedText?.push(text);
          yield { type: "text_delta", text, outputIndex: index };
        }
      }
    }
    let emittedDone = false;

    const isRetryableStreamError = (code: string | undefined, message: string): boolean => {
      const combined = `${code ?? ""} ${message}`;
      if (
        /(?:invalid_api_key|authentication_error|model_not_found|context_length_exceeded|prompt is too long|content_policy|content_filter|insufficient_quota)/i.test(
          combined,
        )
      ) {
        return false;
      }
      return (
        /(?:overloaded|server_error|rate_limit|too_many_requests|service_unavailable|temporarily|timeout|502|503|504|529|responses_error|upstream responses stream failed|stream.*fail|upstream|internal.*error|bad_gateway|connection.*reset|eof)/i.test(
          combined,
        ) || UPSTREAM_GRAMMAR_FAULT_RE.test(combined)
      );
    };

    for await (const sse of sseEvents) {
      if (emittedDone) break;
      const text = sse.data.trim();
      if (text.length === 0 || text === "[DONE]") {
        continue;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(text);
      } catch {
        continue;
      }
      if (!isRecord(payload)) {
        continue;
      }

      const eventType = asString(payload.type) ?? sse.event ?? "";
      const index = output.indexFor(payload);
      const partKey = `${index}/${outputIndex(payload.summary_index) ?? 0}`;

      switch (eventType) {
        case "response.created":
        case "response.queued":
        case "response.in_progress": {
          const resp = isRecord(payload.response) ? payload.response : undefined;
          responseId = asString(resp?.id) ?? responseId;
          model = asString(resp?.model) ?? model;
          output.recordSnapshot(resp?.output);
          const respStatus = asString(resp?.status)?.toLowerCase();
          lastStatus =
            respStatus ??
            (eventType === "response.queued"
              ? "queued"
              : eventType === "response.in_progress"
                ? "in_progress"
                : lastStatus);
          break;
        }

        case "response.output_text.delta": {
          const delta = asString(payload.delta);
          if (delta && delta.length > 0) {
            seenText.add(index);
            output.textDelta(index, delta);
            streamedText?.push(delta);
            yield { type: "text_delta", text: delta, outputIndex: index };
          }
          break;
        }

        case "response.reasoning_summary_part.added": {
          if (seenThinking.size) {
            yield { type: "thinking_delta", thinking: "\n\n", outputIndex: index };
          }
          seenParts.delete(partKey);
          break;
        }

        case "response.reasoning_summary_text.delta":
        case "response.reasoning_text.delta": {
          const delta = asString(payload.delta);
          if (delta && delta.length > 0) {
            if (eventType === "response.reasoning_summary_text.delta") output.summaryPart(payload, delta, true);
            seenThinking.add(index);
            seenParts.add(partKey);
            yield { type: "thinking_delta", thinking: delta, outputIndex: index };
          }
          break;
        }

        case "response.reasoning_summary_part.done":
        case "response.reasoning_summary_text.done":
        case "response.reasoning_text.done": {
          const doneText = asString(payload.text) ?? (isRecord(payload.part) ? asString(payload.part.text) : undefined);
          if (!doneText) break;
          if (eventType !== "response.reasoning_text.done") output.summaryPart(payload, doneText, false);
          if (!seenParts.has(partKey)) {
            seenThinking.add(index);
            seenParts.add(partKey);
            yield { type: "thinking_delta", thinking: doneText, outputIndex: index };
          }
          break;
        }

        case "response.output_item.added": {
          const item = isRecord(payload.item) ? payload.item : undefined;
          if (!item) break;
          const itemIndex = output.record(item, index);
          if (item.type === "function_call") {
            const index = itemIndex;
            const callId = asString(item.call_id) ?? asString(item.id) ?? `call_${index}`;
            const itemId = asString(item.id) ?? callId;
            const name = asString(item.name) ?? "";
            const fn: ActiveFnCall = {
              itemId,
              callId,
              name,
              index,
              chunks: [],
              closed: false,
            };
            sawToolCalls = true;
            byItemId.set(itemId, fn);
            byOutputIndex.set(index, fn);
            yield { type: "tool_call_start", id: callId, name, index };
          }
          break;
        }

        case "response.function_call_arguments.delta": {
          const itemId = asString(payload.item_id);
          const outputIndex = asNumber(payload.output_index);
          const delta = asString(payload.delta);
          const fn =
            (itemId ? byItemId.get(itemId) : undefined) ??
            (outputIndex !== undefined ? byOutputIndex.get(outputIndex) : undefined);

          if (fn && delta && delta.length > 0) {
            fn.chunks.push(delta);
            yield {
              type: "tool_call_delta",
              id: fn.callId,
              argumentsDelta: delta,
              index: fn.index,
            };
          }
          break;
        }

        case "response.function_call_arguments.done": {
          const itemId = asString(payload.item_id);
          const outputIndex = asNumber(payload.output_index);
          const fn =
            (itemId ? byItemId.get(itemId) : undefined) ??
            (outputIndex !== undefined ? byOutputIndex.get(outputIndex) : undefined);
          if (fn && !fn.closed) {
            yield finalizeFnCall(fn, asString(payload.arguments));
          }
          break;
        }

        case "response.output_item.done": {
          const item = isRecord(payload.item) ? payload.item : undefined;
          if (!item) break;
          const itemIndex = output.record(item, index);
          if (item.type === "function_call") {
            const itemId = asString(item.id);
            const outputIndex = itemIndex;
            let fn =
              (itemId ? byItemId.get(itemId) : undefined) ??
              byOutputIndex.get(outputIndex);
            if (!fn) {
              const callId = asString(item.call_id) ?? itemId ?? `call_${outputIndex}`;
              const resolvedItemId = itemId ?? callId;
              const name = asString(item.name) ?? "";
              const rawArgs = asString(item.arguments) ?? "{}";
              fn = {
                itemId: resolvedItemId,
                callId,
                name,
                index: outputIndex,
                chunks: rawArgs ? [rawArgs] : [],
                closed: false,
              };
              sawToolCalls = true;
              byItemId.set(resolvedItemId, fn);
              byOutputIndex.set(outputIndex, fn);
              yield { type: "tool_call_start", id: callId, name, index: outputIndex };
              if (rawArgs.length > 0) {
                yield {
                  type: "tool_call_delta",
                  id: callId,
                  argumentsDelta: rawArgs,
                  index: outputIndex,
                };
              }
            }
            if (!fn.closed) {
              yield finalizeFnCall(fn, asString(item.arguments));
            }
          } else {
            yield* visibleFallback(item, index === undefined && !item.id ? undefined : itemIndex);
          }
          break;
        }

        case "response.completed":
        case "response.incomplete": {
          const resp = isRecord(payload.response) ? payload.response : undefined;
          const completedOutputs = asArray(resp?.output) ?? [];
          for (const [position, outItem] of completedOutputs.entries()) {
            if (!isRecord(outItem)) continue;
            const idx = output.record(outItem, position);
            if (outItem.type !== "function_call") {
              yield* visibleFallback(outItem, idx);
            } else {
              const itemId = asString(outItem.id);
              const existing =
                (itemId ? byItemId.get(itemId) : undefined) ?? byOutputIndex.get(idx);
              if (existing && !existing.closed) {
                yield finalizeFnCall(existing, asString(outItem.arguments));
              } else if (!existing) {
                const callId = asString(outItem.call_id) ?? itemId ?? `call_${idx}`;
                const resolvedId = itemId ?? callId;
                const name = asString(outItem.name) ?? "";
                const rawArgs = asString(outItem.arguments) ?? "{}";
                const fn: ActiveFnCall = {
                  itemId: resolvedId,
                  callId,
                  name,
                  index: idx,
                  chunks: rawArgs ? [rawArgs] : [],
                  closed: false,
                };
                sawToolCalls = true;
                byItemId.set(resolvedId, fn);
                byOutputIndex.set(idx, fn);
                yield { type: "tool_call_start", id: callId, name, index: idx };
                if (rawArgs.length > 0) {
                  yield {
                    type: "tool_call_delta",
                    id: callId,
                    argumentsDelta: rawArgs,
                    index: idx,
                  };
                }
                yield finalizeFnCall(fn, rawArgs);
              }
            }
          }

          for (const fn of byItemId.values()) {
            if (!fn.closed) {
              yield finalizeFnCall(fn);
            }
          }
          responseId = asString(resp?.id) ?? responseId;
          model = asString(resp?.model) ?? model;

          const usage = parseResponsesUsage(resp?.usage ?? payload.usage, ctx);
          if (usage) {
            finalUsage = usage;
            yield { type: "usage", usage };
          }

          let stopReason: StopReason = sawToolCalls ? "tool_use" : "end_turn";
          if (eventType === "response.incomplete") {
            const details = isRecord(resp?.incomplete_details) ? resp.incomplete_details : undefined;
            const reason = asString(details?.reason);
            stopReason = reason === "content_filter" ? "content_filter" : "max_tokens";
          }

          const metadata = output.event(ctx, model);
          if (metadata) yield metadata;
          emittedDone = true;
          yield {
            type: "done",
            stopReason,
            ...(finalUsage ? { usage: finalUsage } : {}),
            ...(responseId ? { responseId } : {}),
            ...(model ? { model } : {}),
          };
          break;
        }

        case "response.failed":
        case "error": {
          const resp = isRecord(payload.response) ? payload.response : undefined;
          const errObj = isRecord(payload.error)
            ? payload.error
            : isRecord(resp?.error)
              ? resp.error
              : payload;
          output.recordSnapshot(resp?.output);
          const code = output.diagnostic(asString(errObj.code) ??
            (errObj !== payload ? asString(errObj.type) : undefined) ?? "RESPONSES_ERROR");
          const message = output.diagnostic(responseErrorMessage(errObj, "Upstream responses stream failed"));
          const statusCode = responseErrorStatus(errObj) ?? responseErrorStatus(payload);
          yield {
            type: "error",
            error: {
              code,
              message,
              ...(statusCode !== undefined ? { statusCode } : {}),
              retryable: isRetryableStreamError(code, message),
            },
          };
          return;
        }

        default:
          break;
      }
    }

    if (!emittedDone) {
      if (
        rCtx?.persistentReasoning &&
        rCtx.baseUrl &&
        responseId &&
        (lastStatus === "in_progress" || lastStatus === "queued")
      ) {
        // Polling emits one terminal snapshot. Validate it before releasing any new calls
        // or text: the already delivered prefix can span several messages and blocks.
        const snapshot: StreamEvent[] = [];
        const prefix = streamedText?.join("") ?? "";
        let recoveredText = "";
        for await (const polledEvent of pollWithOutput({
          baseUrl: rCtx.baseUrl,
          responsesScope: rCtx.responsesScope ?? scopeFor(rCtx, rCtx.model ?? model),
          responseId,
          ...(rCtx.apiKey !== undefined ? { apiKey: rCtx.apiKey } : {}),
          ...(rCtx.headers !== undefined ? { headers: rCtx.headers } : {}),
          ...(model !== undefined ? { model } : {}),
          ...(rCtx.pricing !== undefined ? { pricing: rCtx.pricing } : {}),
          ...(rCtx.fetchImpl !== undefined ? { fetchImpl: rCtx.fetchImpl } : {}),
          ...(rCtx.signal !== undefined ? { signal: rCtx.signal } : {}),
          ...(rCtx.pollIntervalMs !== undefined ? { pollIntervalMs: rCtx.pollIntervalMs } : {}),
          ...(rCtx.maxPollMs !== undefined ? { maxPollMs: rCtx.maxPollMs } : {}),
        }, output)) {
          snapshot.push(polledEvent);
          if (prefix && polledEvent.type === "text_delta") recoveredText += polledEvent.text;
        }
        if (recoveredText && !recoveredText.startsWith(prefix)) {
          const usage = snapshot.find((event) => event.type === "usage");
          if (usage) yield usage;
          yield {
            type: "error",
            error: {
              code: "RESPONSE_TEXT_MISMATCH",
              message: "Background response text does not match the streamed prefix",
              retryable: false,
            },
          };
          return;
        }

        let skip = prefix.length;
        const callsById = new Map([...byItemId.values()].map((fn) => [fn.callId, fn]));
        const completedCalls = new Set<string>();
        for (const polledEvent of snapshot) {
          if (polledEvent.type === "text_delta" && skip > 0) {
            const suffix = polledEvent.text.slice(skip);
            skip = Math.max(0, skip - polledEvent.text.length);
            if (suffix) yield { ...polledEvent, text: suffix };
            continue;
          }
          if (polledEvent.type === "thinking_delta" && shown(seenThinking, polledEvent.outputIndex)) continue;
          if (
            polledEvent.type === "tool_call_start" ||
            polledEvent.type === "tool_call_delta" ||
            polledEvent.type === "tool_call_end"
          ) {
            const fn = callsById.get(polledEvent.id);
            if (fn?.closed || completedCalls.has(polledEvent.id)) continue;
            if (polledEvent.type === "tool_call_end") {
              // The terminal call carries the complete parsed arguments.
              completedCalls.add(polledEvent.id);
              if (fn) fn.closed = true;
            } else if (fn) {
              if (polledEvent.type === "tool_call_delta") {
                const sent = fn.chunks.join("");
                if (polledEvent.argumentsDelta.startsWith(sent)) {
                  const suffix = polledEvent.argumentsDelta.slice(sent.length);
                  if (suffix) yield { ...polledEvent, argumentsDelta: suffix };
                }
              }
              continue;
            }
          }
          if (polledEvent.type === "done") {
            for (const fn of byItemId.values()) {
              if (!fn.closed) {
                yield finalizeFnCall(fn);
              }
            }
            if (sawToolCalls && polledEvent.stopReason === "end_turn") {
              yield { ...polledEvent, stopReason: "tool_use" };
              continue;
            }
          }
          yield polledEvent;
        }
        return;
      }

      for (const fn of byItemId.values()) {
        if (!fn.closed) {
          yield finalizeFnCall(fn);
        }
      }
      if (finalUsage) {
        yield { type: "usage", usage: finalUsage };
      }
      yield {
        type: "error",
        error: {
          code: "STREAM_TRUNCATED",
          message: "Upstream responses stream ended unexpectedly before response.completed",
          retryable: true,
        },
      };
    }
  },

  decodeJsonResponse: decodeResponsesJson,

  decodeRequest(body: unknown, meta?: InboundDecodeMeta): GenerationRequest {
    if (!isRecord(body)) {
      throw new Error("OpenAI Responses request body must be a JSON object");
    }

    const model = asString(body.model) ?? meta?.model ?? "default";
    const instructions = asString(body.instructions);
    const messages: Message[] = [];

    if (typeof body.input === "string") {
      messages.push({ role: "user", content: [{ type: "text", text: body.input }] });
    } else if (Array.isArray(body.input)) {
      let parallelCalls: ContentPart[] | undefined;
      for (const item of body.input) {
        if (!isRecord(item)) {
          continue;
        }
        if (item.type === "function_call") {
          const callId = asString(item.call_id) ?? asString(item.id) ?? "call_0";
          const name = asString(item.name) ?? "";
          const argsJson = asString(item.arguments) ?? "{}";
          const parsed = safeParseToolArguments(argsJson);
          // Adjacent function items form one assistant turn, including on Chat replay.
          if (!parallelCalls) {
            parallelCalls = [];
            messages.push({ role: "assistant", content: parallelCalls });
          }
          parallelCalls.push({
            type: "tool_call",
            id: callId,
            name,
            argumentsJson: parsed.repairedJson,
            arguments: parsed.parsed,
          });
          continue;
        }
        parallelCalls = undefined;
        if (item.type === "function_call_output") {
          const callId = asString(item.call_id) ?? "call_0";
          const output = decodeFunctionOutput(item.output);
          messages.push({
            role: "tool",
            content: [{ type: "tool_result", toolCallId: callId, content: output }],
          });
          continue;
        }
        if (item.type === "reasoning") {
          const summary = summaryTexts(item);
          const text = summary.join("");
          const encryptedContent = asString(item.encrypted_content);
          const scope = encryptedContent?.trim() ? meta?.resolveReasoningScope?.(encryptedContent) : undefined;
          // A client-supplied issuer or item ID is not proof of provenance. Each
          // recognized receipt occupies its own position in the inbound sequence.
          const state = scope?.trim() && encryptedContent
            ? { scope, items: [{ encryptedContent, summary, outputIndex: 0 }] } : undefined;
          if (text || state) {
            messages.push({
              role: "assistant",
              content: text ? [{ type: "thinking", thinking: text }] : [],
              ...(state ? { responsesReasoning: state } : {}),
            });
          }
          continue;
        }

        const roleRaw = asString(item.role) ?? "user";
        const role =
          roleRaw === "assistant"
            ? "assistant"
            : roleRaw === "system" || roleRaw === "developer"
              ? "system"
              : "user";

        const parts: ContentPart[] = [];
        if (typeof item.content === "string") {
          parts.push({ type: "text", text: item.content });
        } else if (Array.isArray(item.content)) {
          for (const block of item.content) {
            if (!isRecord(block)) {
              continue;
            }
            if (
              (block.type === "input_text" || block.type === "output_text" || block.type === "text") &&
              typeof block.text === "string"
            ) {
              parts.push({ type: "text", text: block.text });
            } else if (block.type === "input_image" && typeof block.image_url === "string") {
              parts.push(parseInboundImageUrl(block.image_url, asString(block.detail)));
            }
          }
        }
        if (parts.length > 0) {
          messages.push({ role, content: parts });
        }
      }
    }

    const tools: ToolDefinition[] = [];
    const rawTools = asArray(body.tools);
    if (rawTools) {
      for (const rawTool of rawTools) {
        if (!isRecord(rawTool) || rawTool.type !== "function") {
          continue;
        }
        const name = asString(rawTool.name);
        if (!name) {
          continue;
        }
        tools.push({
          name,
          description: asString(rawTool.description) ?? "",
          parameters: isRecord(rawTool.parameters)
            ? (rawTool.parameters as JsonSchema)
            : { type: "object", properties: {} },
          ...(asBoolean(rawTool.strict) !== undefined ? { strict: asBoolean(rawTool.strict) } : {}),
        });
      }
    }

    let toolChoice: ToolChoice | undefined;
    if (body.tool_choice === "auto" || body.tool_choice === "none" || body.tool_choice === "required") {
      toolChoice = body.tool_choice;
    } else if (isRecord(body.tool_choice) && body.tool_choice.type === "function") {
      const name = asString(body.tool_choice.name);
      if (name) {
        toolChoice = { type: "tool", name };
      }
    }

    const reasoningObj = isRecord(body.reasoning) ? body.reasoning : undefined;
    const reasoningEffort = parseReasoningEffort(reasoningObj?.effort);
    const maxOutputTokens = asNumber(body.max_output_tokens);
    const temperature = asNumber(body.temperature);
    const topP = asNumber(body.top_p);
    const stream = asBoolean(body.stream) ?? meta?.stream;

    return {
      model,
      ...(instructions ? { system: instructions } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice !== undefined ? { toolChoice } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(topP !== undefined ? { topP } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(stream !== undefined ? { stream } : {}),
    };
  },

  async *encodeStream(
    events: AsyncIterable<StreamEvent>,
    meta: OutboundEncodeMeta,
  ): AsyncIterable<SseEvent> {
    yield {
      event: "response.created",
      data: JSON.stringify({
        type: "response.created",
        response: {
          id: meta.responseId,
          object: "response",
          status: "in_progress",
          model: meta.model,
          output: [],
        },
      }),
    };

    let nextOutputIndex = 0;
    const reserved = new Set<number>();
    const allocate = (index?: number): number => {
      // Leave room for opaque reasoning with no corresponding visible delta.
      const preferred = meta.includeEncryptedReasoning ? outputIndex(index) : undefined;
      const slot = preferred !== undefined && !reserved.has(preferred) ? preferred : nextOutputIndex;
      reserved.add(slot);
      nextOutputIndex = Math.max(nextOutputIndex, slot + 1);
      return slot;
    };
    interface Part {
      id: string;
      index: number;
      type: "message" | "reasoning";
      text: string;
      sealed?: ResponsesReasoningItem;
    }
    const parts = new Map<string, Part>();
    function* openPart(type: Part["type"], upstreamIndex?: number): Generator<SseEvent, Part> {
      const key = `${type}/${upstreamIndex ?? ""}`;
      const existing = parts.get(key);
      if (existing) return existing;
      const index = allocate(upstreamIndex);
      const id = `${type === "message" ? "msg" : "rs"}_${meta.responseId}_${index}`;
      const part = { id, index, type, text: "" };
      parts.set(key, part);
      yield {
        event: "response.output_item.added",
        data: JSON.stringify({
          type: "response.output_item.added", output_index: index,
          item: type === "message"
            ? { id, type, role: "assistant", status: "in_progress", content: [] }
            : { id, type, summary: [] },
        }),
      };
      return part;
    }
    const toolItems = new Map<string, { itemId: string; outputIndex: number; name: string }>();
    const completedOutputs = new Map<number, WireItem>();
    let latestUsage: TokenUsage | undefined;

    for await (const event of events) {
      switch (event.type) {
        case "responses_reasoning": {
          if (!meta.includeEncryptedReasoning || !event.state.scope.trim()) break;
          for (const item of event.state.items) {
            const unindexed = parts.get("reasoning/");
            const part = unindexed && !unindexed.sealed && unindexed.index === item.outputIndex
              ? unindexed : yield* openPart("reasoning", item.outputIndex);
            part.sealed = item;
          }
          break;
        }
        case "thinking_delta":
        case "text_delta": {
          const thinking = event.type === "thinking_delta";
          const delta = thinking ? event.thinking : event.text;
          if (!delta) break;
          const part = yield* openPart(thinking ? "reasoning" : "message", event.outputIndex);
          part.text += delta;
          const type = thinking ? "response.reasoning_summary_text.delta" : "response.output_text.delta";
          yield {
            event: type,
            data: JSON.stringify({
              type, item_id: part.id, output_index: part.index, delta,
              ...(thinking ? { summary_index: 0 } : { content_index: 0 }),
            }),
          };
          break;
        }

        case "tool_call_start": {
          const outputIndex = allocate(event.index);
          const itemId = `fc_${event.id}`;
          toolItems.set(event.id, { itemId, outputIndex, name: event.name });
          yield {
            event: "response.output_item.added",
            data: JSON.stringify({
              type: "response.output_item.added",
              output_index: outputIndex,
              item: {
                id: itemId,
                type: "function_call",
                call_id: event.id,
                name: event.name,
                arguments: "",
                status: "in_progress",
              },
            }),
          };
          break;
        }

        case "tool_call_delta": {
          const entry = toolItems.get(event.id);
          if (!entry) {
            break;
          }
          yield {
            event: "response.function_call_arguments.delta",
            data: JSON.stringify({
              type: "response.function_call_arguments.delta",
              item_id: entry.itemId,
              output_index: entry.outputIndex,
              delta: event.argumentsDelta,
            }),
          };
          break;
        }

        case "tool_call_end": {
          const entry = toolItems.get(event.id);
          if (!entry) {
            break;
          }
          const completedItem = {
            id: entry.itemId,
            type: "function_call",
            call_id: event.id,
            name: event.name,
            arguments: event.argumentsJson,
            status: "completed",
          };
          completedOutputs.set(entry.outputIndex, completedItem);
          yield {
            event: "response.function_call_arguments.done",
            data: JSON.stringify({
              type: "response.function_call_arguments.done",
              item_id: entry.itemId,
              output_index: entry.outputIndex,
              arguments: event.argumentsJson,
            }),
          };
          yield {
            event: "response.output_item.done",
            data: JSON.stringify({
              type: "response.output_item.done",
              output_index: entry.outputIndex,
              item: completedItem,
            }),
          };
          break;
        }

        case "usage": {
          latestUsage = event.usage;
          break;
        }

        case "done": {
          for (const part of [...parts.values()].sort((a, b) => a.index - b.index)) {
            const item = part.type === "message"
              ? { id: part.id, type: part.type, role: "assistant", status: "completed",
                  content: [{ type: "output_text", text: part.text }] }
              : part.sealed
                ? { id: part.id, ...wireReasoning(part.sealed) }
                : { id: part.id, type: part.type, summary: [{ type: "summary_text", text: part.text }] };
            completedOutputs.set(part.index, item);
            yield {
              event: "response.output_item.done",
              data: JSON.stringify({ type: "response.output_item.done", output_index: part.index, item }),
            };
          }
          const usage = event.usage ?? latestUsage;
          const isIncomplete = event.stopReason === "max_tokens";
          const eventName = isIncomplete ? "response.incomplete" : "response.completed";
          yield {
            event: eventName,
            data: JSON.stringify({
              type: eventName,
              response: {
                id: meta.responseId,
                object: "response",
                status: isIncomplete ? "incomplete" : "completed",
                ...(isIncomplete ? { incomplete_details: { reason: "max_output_tokens" } } : {}),
                model: meta.model,
                output: [...completedOutputs].sort(([a], [b]) => a - b).map(([, item]) => item),
                ...(usage
                  ? {
                      usage: {
                        input_tokens: usage.input,
                        output_tokens: usage.output,
                        total_tokens: usage.input + usage.output,
                        input_tokens_details: { cached_tokens: usage.cacheRead },
                        output_tokens_details: { reasoning_tokens: usage.reasoningTokens },
                      },
                    }
                  : {}),
              },
            }),
          };
          return;
        }

        case "error": {
          yield {
            event: "response.failed",
            data: JSON.stringify({
              type: "response.failed",
              response: {
                id: meta.responseId,
                status: "failed",
                error: { code: event.error.code, message: event.error.message },
              },
            }),
          };
          return;
        }

        case "route_selected":
          break;
      }
    }
  },

  encodeJsonResponse(
    response: CollectedResponse,
    meta: OutboundEncodeMeta,
  ): Record<string, unknown> {
    const output: WireItem[] = [];
    const state = meta.includeEncryptedReasoning ? response.message.responsesReasoning : undefined;
    const includeItems = state?.scope.trim() && state.items.length;
    if (!includeItems && response.thinking.length > 0) {
      output.push({
        id: `rs_${meta.responseId}`,
        type: "reasoning",
        summary: [{ type: "summary_text", text: response.thinking }],
      });
    }
    if (response.text.length > 0) {
      output.push({
        id: `msg_${meta.responseId}`,
        type: "message",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: response.text }],
      });
    }
    for (const tc of response.toolCalls) {
      output.push({
        id: `fc_${tc.id}`,
        type: "function_call",
        call_id: tc.id,
        name: tc.name,
        arguments: tc.argumentsJson,
        status: "completed",
      });
    }

    return {
      id: response.responseId ?? meta.responseId,
      object: "response",
      status: response.stopReason === "max_tokens" ? "incomplete" : "completed",
      model: response.model ?? meta.model,
      output: includeItems && state ? orderedAssistantItems(output, state, new Set(), meta.responseId) : output,
      usage: {
        input_tokens: response.usage.input,
        output_tokens: response.usage.output,
        total_tokens: response.usage.input + response.usage.output,
        input_tokens_details: { cached_tokens: response.usage.cacheRead },
        output_tokens_details: { reasoning_tokens: response.usage.reasoningTokens },
      },
    };
  },
};
