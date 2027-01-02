/**
 * Unified Internal Streaming Intermediate Representation (IR) for `@zenshi/ai`.
 *
 * Provides dialect-neutral message, tool, prompt-cache, reasoning, and streaming
 * event types along with helpers for usage calculation, response collection, and
 * resilient tool-argument JSON recovery.
 */

import { mergeResponsesReasoning } from "./responses-reasoning.js";

export type ProtocolDialect =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "gemini";

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";

export type PersistentReasoningMode = "auto" | "hosted" | "client-clock";

export type MessageRole = "system" | "user" | "assistant" | "tool";

export interface CacheControl {
  readonly type: "ephemeral";
  readonly ttl?: "5m" | "1h";
}

export interface TextPart {
  readonly type: "text";
  readonly text: string;
  readonly thoughtSignature?: string;
  readonly cacheControl?: CacheControl;
}

export type ImageSource =
  | {
      readonly type: "base64";
      readonly mediaType: string;
      readonly data: string;
    }
  | {
      readonly type: "url";
      readonly url: string;
    };

export interface ImagePart {
  readonly type: "image";
  readonly source: ImageSource;
  readonly detail?: "auto" | "low" | "high";
  readonly cacheControl?: CacheControl;
}

export interface ThinkingPart {
  readonly type: "thinking";
  readonly thinking: string;
  readonly signature?: string;
  readonly redacted?: boolean;
}

export interface ToolCallPart {
  readonly type: "tool_call";
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
  readonly arguments?: Readonly<Record<string, unknown>>;
  readonly thoughtSignature?: string;
}

export interface ToolResultPart {
  readonly type: "tool_result";
  readonly toolCallId: string;
  readonly name?: string;
  readonly content: string | readonly (TextPart | ImagePart)[];
  readonly isError?: boolean;
  readonly cacheControl?: CacheControl;
}

export type ContentPart =
  | TextPart
  | ImagePart
  | ThinkingPart
  | ToolCallPart
  | ToolResultPart;

export interface ResponsesReasoningItem {
  readonly encryptedContent: string;
  readonly summary: readonly string[];
  readonly outputIndex: number;
  /** Used locally for matching duplicate streamed and final items. */
  readonly id?: string;
}

export type ResponsesOutputSlot =
  | { readonly type: "message"; readonly textLength: number }
  | { readonly type: "function_call"; readonly callId: string }
  | { readonly type: "reasoning"; readonly outputIndex: number };

export interface ResponsesReasoningState {
  readonly scope: string;
  readonly items: readonly ResponsesReasoningItem[];
  readonly outputOrder?: readonly ResponsesOutputSlot[];
}

export interface Message {
  /** Private protocol state, excluded from text, summaries and provider-independent hooks. */
  readonly responsesReasoning?: ResponsesReasoningState;
  readonly role: MessageRole;
  readonly content: readonly ContentPart[];
  readonly name?: string;
  readonly cacheControl?: CacheControl;
}

export interface JsonSchema {
  readonly type?: string | readonly string[];
  readonly description?: string;
  readonly properties?: Readonly<Record<string, JsonSchema>>;
  readonly required?: readonly string[];
  readonly items?: JsonSchema;
  readonly enum?: readonly unknown[];
  readonly additionalProperties?: boolean | JsonSchema;
  readonly [key: string]: unknown;
}

export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonSchema;
  readonly strict?: boolean;
  readonly cacheControl?: CacheControl;
}

export type ToolChoice =
  | "auto"
  | "none"
  | "required"
  | { readonly type: "tool"; readonly name: string };

export type RoutingRole = "main" | "subagent" | "coordinator" | "worker";

export interface GenerationRequest {
  /** Local routing scope. Unscoped calls use the main conversation policy. */
  readonly routingRole?: RoutingRole;
  readonly requestId?: string;
  /** Target model identifier or routing group identifier (e.g. "group/coding"). */
  readonly model: string;
  /** Optional system prompt string or cache-annotated text blocks. */
  readonly system?: string | readonly TextPart[];
  readonly messages: readonly Message[];
  readonly tools?: readonly ToolDefinition[];
  readonly toolChoice?: ToolChoice;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly topP?: number;
  readonly stopSequences?: readonly string[];
  readonly reasoningEffort?: ReasoningEffort;
  readonly reasoningBudgetTokens?: number;
  /**
   * Enable protocol-adaptive persistent/continuous reasoning:
   * - OpenAI Responses API:
   *   - `"auto"` (default when omitted): starts with hosted `background: true`,
   *     `reasoning.experimental.persistent`, and hosted `{ type: "clock" }`. Before output,
   *     an explicit rejection can omit `background`, then try a registered client clock.
   *     If persistent execution is unavailable, retry once on the same endpoint with the
   *     configured ordinary effort. This does not change the session preference.
   *   - `"hosted"`: strictly uses hosted persistent reasoning; omits `background` if rejected,
   *     and fails loudly with `UNSUPPORTED_PERSISTENT_MODE` if hosted `clock` or
   *     `reasoning.experimental.persistent` is rejected.
   *   - `"client-clock"`: uses foreground streaming with reasoning effort, a developer
   *     deadline message, and the client `clock_sleep` function tool from the first request.
   * - Chat / Anthropic / Gemini: maximizes thinking depth and preserves interleaved
   *   multi-turn reasoning traces.
   */
  readonly persistentReasoning?: boolean;
  /** Mode selection for OpenAI Responses persistent reasoning (default `"auto"`). */
  readonly persistentReasoningMode?: PersistentReasoningMode;
  /** Optional deadline string (e.g. `"24h"`, `"30m"`, ISO timestamp) for persistent reasoning (default `"24h"`). */
  readonly persistentReasoningDeadline?: string;
  /** Enable automatic prompt prefix cache breakpoints where supported. Default: true. */
  readonly enablePromptCache?: boolean;
  /** Optional deterministic sticky prompt cache key (clamped to 64 chars on wire). */
  readonly promptCacheKey?: string;
  /** Optional request metadata for routing/telemetry (never forwarded as user text). */
  readonly metadata?: Readonly<Record<string, string>>;
  /** Hint for gateway inbound requests: whether caller asked for streaming. */
  readonly stream?: boolean;
}

export interface ModelPricing {
  readonly inputPerMillionUsd: number;
  readonly outputPerMillionUsd: number;
  readonly cacheReadPerMillionUsd?: number;
  readonly cacheWritePerMillionUsd?: number;
}

export interface TokenUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly reasoningTokens: number;
  readonly estimatedCostUsd: number;
}

export type StopReason =
  | "end_turn"
  | "tool_use"
  | "max_tokens"
  | "stop_sequence"
  | "content_filter"
  | "cancelled"
  | "error";

export interface StreamErrorInfo {
  readonly code: string;
  readonly message: string;
  readonly statusCode?: number;
  readonly retryable: boolean;
  /** True when an HTTP 400/422 compatibility error can fail over to another distinct endpoint without cooling down the account. */
  readonly memberFailoverEligible?: boolean;
  readonly retryAfterMs?: number;
  readonly cause?: unknown;
}

export interface RouteSelectedEvent {
  readonly type: "route_selected";
  readonly reqId: string;
  readonly groupId?: string;
  readonly nodeId: string;
  readonly model: string;
  readonly dialect: ProtocolDialect;
  readonly strategy?: string;
  readonly attempt: number;
  /** Use ordinary reasoning for any remaining tool steps of this user request. */
  readonly persistentReasoningFallback?: true;
  readonly decisionSteps?: readonly string[];
  readonly timestamp: number;
}

export interface TextDeltaEvent {
  readonly type: "text_delta";
  readonly outputIndex?: number;
  readonly text: string;
  readonly thoughtSignature?: string;
}

export interface ThinkingDeltaEvent {
  readonly type: "thinking_delta";
  readonly outputIndex?: number;
  readonly thinking: string;
  readonly signature?: string;
}

export interface ToolCallStartEvent {
  readonly type: "tool_call_start";
  readonly id: string;
  readonly name: string;
  readonly index?: number;
}

export interface ToolCallDeltaEvent {
  readonly type: "tool_call_delta";
  readonly id: string;
  readonly argumentsDelta: string;
  readonly index?: number;
}

export interface ToolCallEndEvent {
  readonly type: "tool_call_end";
  readonly id: string;
  readonly name: string;
  readonly argumentsJson: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly thoughtSignature?: string;
  readonly parseError?: string;
  readonly index?: number;
}

export interface UsageEvent {
  readonly type: "usage";
  readonly usage: TokenUsage;
}

export interface DoneEvent {
  readonly type: "done";
  readonly stopReason: StopReason;
  readonly usage?: TokenUsage;
  readonly responseId?: string;
  readonly model?: string;
}

export interface ErrorEvent {
  readonly type: "error";
  readonly error: StreamErrorInfo;
}

export interface RetryResetEvent {
  readonly type: "retry_reset";
  readonly attempt: number;
  readonly maxAttempts: number;
  readonly reason: string;
}

export type StreamEvent =
  | RouteSelectedEvent
  | TextDeltaEvent
  | ThinkingDeltaEvent
  | { readonly type: "responses_reasoning"; readonly state: ResponsesReasoningState }
  | ToolCallStartEvent
  | ToolCallDeltaEvent
  | ToolCallEndEvent
  | UsageEvent
  | DoneEvent
  | ErrorEvent
  | RetryResetEvent;

export interface CollectedResponse {
  readonly responseId?: string;
  readonly model?: string;
  readonly route?: RouteSelectedEvent;
  readonly message: Message;
  readonly text: string;
  readonly thinking: string;
  readonly thinkingSignature?: string;
  readonly toolCalls: readonly ToolCallPart[];
  readonly stopReason: StopReason;
  readonly usage: TokenUsage;
  readonly error?: StreamErrorInfo;
}

export const EMPTY_USAGE: TokenUsage = Object.freeze({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  reasoningTokens: 0,
  estimatedCostUsd: 0,
});

/** Compute USD cost from token counts and optional per-million pricing rates. */
export function estimateUsageCostUsd(
  counts: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead?: number;
    readonly cacheWrite?: number;
  },
  pricing?: ModelPricing,
): number {
  if (!pricing) {
    return 0;
  }
  const cacheRead = Math.max(0, counts.cacheRead ?? 0);
  const cacheWrite = Math.max(0, counts.cacheWrite ?? 0);
  // Bill uncached input tokens at inputPerMillionUsd, cached tokens at their discounted/write rates.
  const uncachedInput = Math.max(0, counts.input - cacheRead - cacheWrite);
  const cacheReadRate = pricing.cacheReadPerMillionUsd ?? pricing.inputPerMillionUsd * 0.1;
  const cacheWriteRate = pricing.cacheWritePerMillionUsd ?? pricing.inputPerMillionUsd * 1.25;

  const usd =
    (uncachedInput / 1_000_000) * pricing.inputPerMillionUsd +
    (cacheRead / 1_000_000) * cacheReadRate +
    (cacheWrite / 1_000_000) * cacheWriteRate +
    (Math.max(0, counts.output) / 1_000_000) * pricing.outputPerMillionUsd;

  return Math.round(usd * 1_000_000) / 1_000_000;
}

/** Build a normalized `TokenUsage` record with optional cost estimation. */
export function createTokenUsage(
  partial: Partial<Omit<TokenUsage, "estimatedCostUsd">> & { readonly estimatedCostUsd?: number },
  pricing?: ModelPricing,
): TokenUsage {
  const input = Math.max(0, partial.input ?? 0);
  const output = Math.max(0, partial.output ?? 0);
  const cacheRead = Math.max(0, partial.cacheRead ?? 0);
  const cacheWrite = Math.max(0, partial.cacheWrite ?? 0);
  const reasoningTokens = Math.max(0, partial.reasoningTokens ?? 0);
  const estimatedCostUsd =
    partial.estimatedCostUsd ??
    estimateUsageCostUsd({ input, output, cacheRead, cacheWrite }, pricing);

  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    reasoningTokens,
    estimatedCostUsd,
  };
}

/** Normalize `system` field + any leading `system` messages into ordered `TextPart[]`. */
export function normalizeSystemParts(req: GenerationRequest): TextPart[] {
  const parts: TextPart[] = [];
  if (typeof req.system === "string") {
    if (req.system.length > 0) {
      parts.push({ type: "text", text: req.system });
    }
  } else if (Array.isArray(req.system)) {
    for (const part of req.system) {
      if (part.text.length > 0) {
        parts.push(part);
      }
    }
  }

  for (const message of req.messages) {
    if (message.role !== "system") {
      continue;
    }
    for (const part of message.content) {
      if (part.type === "text" && part.text.length > 0) {
        parts.push(
          part.cacheControl || !message.cacheControl
            ? part
            : { ...part, cacheControl: message.cacheControl },
        );
      }
    }
  }

  return parts;
}

/** Return non-system messages from a request. */
export function getConversationMessages(req: GenerationRequest): readonly Message[] {
  return req.messages.filter((m) => m.role !== "system");
}

/** Concatenate plain text parts of a message. */
export function extractMessageText(message: Message): string {
  const chunks: string[] = [];
  for (const part of message.content) {
    if (part.type === "text") {
      chunks.push(part.text);
    }
  }
  return chunks.join("");
}

/** Convenience builder for a `TextPart`. */
export function textPart(text: string, cacheControl?: CacheControl): TextPart {
  return cacheControl ? { type: "text", text, cacheControl } : { type: "text", text };
}

/** Convenience builder for a `user` message. */
export function userMessage(text: string, cacheControl?: CacheControl): Message {
  return cacheControl
    ? { role: "user", content: [{ type: "text", text }], cacheControl }
    : { role: "user", content: [{ type: "text", text }] };
}

/** Convenience builder for an `assistant` message. */
export function assistantMessage(text: string): Message {
  return { role: "assistant", content: [{ type: "text", text }] };
}

/** Convenience builder for a `tool` result message. */
export function toolResultMessage(
  toolCallId: string,
  content: string,
  options?: { readonly name?: string; readonly isError?: boolean; readonly cacheControl?: CacheControl },
): Message {
  const part: ToolResultPart = {
    type: "tool_result",
    toolCallId,
    content,
    ...(options?.name !== undefined ? { name: options.name } : {}),
    ...(options?.isError !== undefined ? { isError: options.isError } : {}),
    ...(options?.cacheControl !== undefined ? { cacheControl: options.cacheControl } : {}),
  };
  return {
    role: "tool",
    content: [part],
    ...(options?.name !== undefined ? { name: options.name } : {}),
  };
}

export interface ToolArgumentParseResult {
  readonly parsed: Readonly<Record<string, unknown>>;
  readonly repairedJson: string;
  readonly parseError?: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripMarkdownFences(input: string): string {
  const trimmed = input.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match && match[1] !== undefined ? match[1].trim() : trimmed;
}

function stripTrailingCommas(input: string): string {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < input.length && /\s/.test(input[j]!)) {
        j += 1;
      }
      if (j < input.length && (input[j] === "}" || input[j] === "]")) {
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function closeTruncatedJson(input: string): string {
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      stack.push("}");
    } else if (ch === "[") {
      stack.push("]");
    } else if (ch === "}" || ch === "]") {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
      }
    }
  }

  let repaired = input;
  if (inString) {
    if (escaped) {
      repaired = repaired.slice(0, -1);
    }
    repaired += '"';
  }
  repaired = stripTrailingCommas(repaired);
  while (stack.length > 0) {
    repaired += stack.pop()!;
  }
  return repaired;
}

function unwrapParsedObject(value: unknown): Record<string, unknown> | undefined {
  if (isPlainObject(value)) {
    return value;
  }
  if (typeof value === "string") {
    try {
      const inner: unknown = JSON.parse(value);
      if (isPlainObject(inner)) {
        return inner;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/**
 * Parse streamed tool-call JSON arguments with deterministic recovery for common
 * streaming defects (empty payloads, markdown code fences, double-encoded strings,
 * trailing commas, and truncated closing brackets/quotes).
 */
export function safeParseToolArguments(rawJson: string): ToolArgumentParseResult {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) {
    return { parsed: {}, repairedJson: "{}" };
  }

  // 1. Direct parse fast-path.
  try {
    const value: unknown = JSON.parse(trimmed);
    const unwrapped = unwrapParsedObject(value);
    if (unwrapped) {
      return { parsed: unwrapped, repairedJson: JSON.stringify(unwrapped) };
    }
    return {
      parsed: { _value: value },
      repairedJson: trimmed,
      parseError: "Tool arguments decoded to a non-object JSON value",
    };
  } catch (directErr) {
    const initialError = directErr instanceof Error ? directErr.message : String(directErr);

    // 2. Attempt deterministic cleanup: fence stripping, trailing comma removal, truncation closure.
    const candidates = new Set<string>();
    const unfenced = stripMarkdownFences(trimmed);
    candidates.add(unfenced);
    candidates.add(stripTrailingCommas(unfenced));
    candidates.add(closeTruncatedJson(unfenced));

    // Also try extracting the first JSON object span if prefixed/suffixed by stray prose.
    const firstBrace = unfenced.indexOf("{");
    if (firstBrace >= 0) {
      const sliceFromBrace = unfenced.slice(firstBrace);
      candidates.add(stripTrailingCommas(sliceFromBrace));
      candidates.add(closeTruncatedJson(sliceFromBrace));
    }

    for (const candidate of candidates) {
      if (!candidate || candidate === trimmed) {
        continue;
      }
      try {
        const value: unknown = JSON.parse(candidate);
        const unwrapped = unwrapParsedObject(value);
        if (unwrapped) {
          return {
            parsed: unwrapped,
            repairedJson: JSON.stringify(unwrapped),
            parseError: `Recovered malformed tool JSON (${initialError})`,
          };
        }
      } catch {
        // Try next repair candidate.
      }
    }

    return {
      parsed: {},
      repairedJson: trimmed,
      parseError: `Failed to parse tool arguments JSON: ${initialError}`,
    };
  }
}

/** Collect an entire IR `StreamEvent` async iterable into a materialized `CollectedResponse`. */
export async function collectStreamResponse(
  events: AsyncIterable<StreamEvent>,
): Promise<CollectedResponse> {
  const textParts: string[] = [];
  const thinkingParts: string[] = [];
  const signatureParts: string[] = [];
  let responsesReasoning: ResponsesReasoningState | undefined;
  const toolCalls: ToolCallPart[] = [];
  const activeToolCalls = new Map<string, { name: string; chunks: string[] }>();

  let route: RouteSelectedEvent | undefined;
  let usage: TokenUsage = EMPTY_USAGE;
  let stopReason: StopReason = "end_turn";
  let responseId: string | undefined;
  let model: string | undefined;
  let error: StreamErrorInfo | undefined;

  for await (const event of events) {
    switch (event.type) {
      case "route_selected": {
        route = event;
        model = event.model;
        break;
      }
      case "retry_reset": {
        textParts.length = 0;
        thinkingParts.length = 0;
        signatureParts.length = 0;
        responsesReasoning = undefined;
        toolCalls.length = 0;
        activeToolCalls.clear();
        usage = EMPTY_USAGE;
        error = undefined;
        break;
      }
      case "text_delta": {
        textParts.push(event.text);
        break;
      }
      case "responses_reasoning": {
        responsesReasoning = mergeResponsesReasoning(responsesReasoning, event.state);
        break;
      }
      case "thinking_delta": {
        if (event.thinking.length > 0) {
          thinkingParts.push(event.thinking);
        }
        if (event.signature) {
          signatureParts.push(event.signature);
        }
        break;
      }
      case "tool_call_start": {
        activeToolCalls.set(event.id, { name: event.name, chunks: [] });
        break;
      }
      case "tool_call_delta": {
        const state = activeToolCalls.get(event.id);
        if (state) {
          state.chunks.push(event.argumentsDelta);
        }
        break;
      }
      case "tool_call_end": {
        activeToolCalls.delete(event.id);
        toolCalls.push({
          type: "tool_call",
          id: event.id,
          name: event.name,
          argumentsJson: event.argumentsJson,
          arguments: event.arguments,
          ...(event.thoughtSignature !== undefined
            ? { thoughtSignature: event.thoughtSignature }
            : {}),
        });
        break;
      }
      case "usage": {
        usage = event.usage;
        break;
      }
      case "done": {
        stopReason = event.stopReason;
        if (event.usage) {
          usage = event.usage;
        }
        if (event.responseId) {
          responseId = event.responseId;
        }
        if (event.model) {
          model = event.model;
        }
        break;
      }
      case "error": {
        error = event.error;
        stopReason = event.error.code === "ABORTED" ? "cancelled" : "error";
        break;
      }
    }
  }

  // Flush any incomplete tool calls that were never explicitly closed.
  for (const [id, state] of activeToolCalls) {
    const raw = state.chunks.join("");
    const parsed = safeParseToolArguments(raw);
    toolCalls.push({
      type: "tool_call",
      id,
      name: state.name,
      argumentsJson: parsed.repairedJson,
      arguments: parsed.parsed,
    });
  }

  const text = textParts.join("");
  const thinking = thinkingParts.join("");
  const thinkingSignature = signatureParts.length > 0 ? signatureParts.join("") : undefined;

  const content: ContentPart[] = [];
  if (thinking.length > 0 || thinkingSignature !== undefined) {
    content.push({
      type: "thinking",
      thinking,
      ...(thinkingSignature !== undefined ? { signature: thinkingSignature } : {}),
    });
  }
  if (text.length > 0) {
    content.push({ type: "text", text });
  }
  for (const tc of toolCalls) {
    content.push(tc);
  }

  return {
    ...(responseId !== undefined ? { responseId } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(route !== undefined ? { route } : {}),
    message: { role: "assistant", content,
      ...(responsesReasoning && !error && stopReason !== "cancelled" && stopReason !== "error" ? { responsesReasoning } : {}),
    },
    text,
    thinking,
    ...(thinkingSignature !== undefined ? { thinkingSignature } : {}),
    toolCalls,
    stopReason,
    usage,
    ...(error !== undefined ? { error } : {}),
  };
}
