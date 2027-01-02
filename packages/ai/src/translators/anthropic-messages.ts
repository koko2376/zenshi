/**
 * Bidirectional Anthropic Messages (`/v1/messages`) protocol translator.
 *
 * Supports SSE streaming with `thinking` blocks + signatures, `tool_use`
 * `input_json_delta` stitching, automatic & explicit `cache_control: { type: "ephemeral" }`
 * breakpoint placement across system prefix + tools + conversation checkpoint,
 * and `cache_read_input_tokens` / `cache_creation_input_tokens` accounting.
 */

import {
  createTokenUsage,
  getConversationMessages,
  normalizeSystemParts,
  safeParseToolArguments,
  type CacheControl,
  type CollectedResponse,
  type ContentPart,
  type GenerationRequest,
  type ImagePart,
  type JsonSchema,
  type Message,
  type ReasoningEffort,
  type StopReason,
  type StreamEvent,
  type TextPart,
  type TokenUsage,
  type ToolChoice,
  type ToolDefinition,
} from "../ir.js";
import {
  inferModelCapabilities,
  resolveWireEffort,
} from "../model-capabilities.js";
import type { SseEvent } from "../sse.js";
import {
  asArray,
  asBoolean,
  asNumber,
  asString,
  budgetTokensToReasoningEffort,
  isRecord,
  reasoningEffortToBudgetTokens,
  resolveApiUrl,
  sanitizeToolParameterSchema,
  type DecodeStreamContext,
  type EndpointAuthContext,
  type InboundDecodeMeta,
  type OutboundEncodeMeta,
  type OutboundHttpRequest,
  type ProtocolTranslator,
} from "./types.js";

const ANTHROPIC_API_VERSION = "2023-06-01";
const DEFAULT_MAX_TOKENS = 8192;
const MAX_CACHE_BREAKPOINTS = 4;

interface ActiveContentBlock {
  readonly kind: "text" | "thinking" | "tool_use";
  readonly id?: string;
  readonly name?: string;
  readonly jsonChunks: string[];
}

function encodeCacheControl(cc: CacheControl | undefined): Record<string, unknown> | undefined {
  if (!cc) {
    return undefined;
  }
  return cc.ttl ? { type: cc.type, ttl: cc.ttl } : { type: cc.type };
}

function parseCacheControl(raw: unknown): CacheControl | undefined {
  if (!isRecord(raw) || raw.type !== "ephemeral") {
    return undefined;
  }
  const ttl = raw.ttl === "5m" || raw.ttl === "1h" ? raw.ttl : undefined;
  return ttl ? { type: "ephemeral", ttl } : { type: "ephemeral" };
}

function mapStopReason(reason: string | undefined): StopReason {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "stop_sequence":
      return "stop_sequence";
    case "end_turn":
    default:
      return "end_turn";
  }
}

function mapIrStopReasonToAnthropic(reason: StopReason): string {
  switch (reason) {
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "stop_sequence":
      return "stop_sequence";
    case "end_turn":
    case "content_filter":
    case "cancelled":
    case "error":
    default:
      return "end_turn";
  }
}

function encodeImageBlock(part: ImagePart): Record<string, unknown> {
  if (part.source.type === "base64") {
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: part.source.mediaType,
        data: part.source.data,
      },
    };
  }
  return {
    type: "image",
    source: {
      type: "url",
      url: part.source.url,
    },
  };
}

interface EncodedAnthropicMessage {
  role: "user" | "assistant";
  content: Record<string, unknown>[];
}

function encodeAnthropicMessages(
  req: GenerationRequest,
  enableCache: boolean,
  remainingBreakpoints: { count: number },
): EncodedAnthropicMessage[] {
  const merged: EncodedAnthropicMessage[] = [];

  const pushBlocks = (role: "user" | "assistant", blocks: Record<string, unknown>[]): void => {
    if (blocks.length === 0) {
      return;
    }
    const prev = merged[merged.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
    } else {
      merged.push({ role, content: [...blocks] });
    }
  };

  for (const msg of getConversationMessages(req)) {
    const targetRole: "user" | "assistant" = msg.role === "assistant" ? "assistant" : "user";
    const blocks: Record<string, unknown>[] = [];

    for (const part of msg.content) {
      if (part.type === "text") {
        const block: Record<string, unknown> = { type: "text", text: part.text };
        if (part.cacheControl && remainingBreakpoints.count > 0) {
          block.cache_control = encodeCacheControl(part.cacheControl);
          remainingBreakpoints.count -= 1;
        }
        blocks.push(block);
      } else if (part.type === "image") {
        const block = encodeImageBlock(part);
        if (part.cacheControl && remainingBreakpoints.count > 0) {
          block.cache_control = encodeCacheControl(part.cacheControl);
          remainingBreakpoints.count -= 1;
        }
        blocks.push(block);
      } else if (part.type === "thinking") {
        const block: Record<string, unknown> = {
          type: "thinking",
          thinking: part.thinking,
        };
        if (part.signature !== undefined) {
          block.signature = part.signature;
        }
        blocks.push(block);
      } else if (part.type === "tool_call") {
        const input = part.arguments ?? safeParseToolArguments(part.argumentsJson).parsed;
        blocks.push({
          type: "tool_use",
          id: part.id,
          name: part.name,
          input,
        });
      } else if (part.type === "tool_result") {
        const content =
          typeof part.content === "string"
            ? part.content
            : part.content.map((inner) =>
                inner.type === "text"
                  ? { type: "text", text: inner.text }
                  : encodeImageBlock(inner),
              );
        const block: Record<string, unknown> = {
          type: "tool_result",
          tool_use_id: part.toolCallId,
          content,
          ...(part.isError ? { is_error: true } : {}),
        };
        if (part.cacheControl && remainingBreakpoints.count > 0) {
          block.cache_control = encodeCacheControl(part.cacheControl);
          remainingBreakpoints.count -= 1;
        }
        blocks.push(block);
      }
    }

    if (msg.cacheControl && blocks.length > 0 && remainingBreakpoints.count > 0) {
      const last = blocks[blocks.length - 1]!;
      if (last.cache_control === undefined && last.type !== "thinking") {
        last.cache_control = encodeCacheControl(msg.cacheControl);
        remainingBreakpoints.count -= 1;
      }
    }

    pushBlocks(targetRole, blocks);
  }

  // Place up to two rolling conversation checkpoints (latest + penultimate user turn)
  // within the remaining 4-breakpoint budget so consecutive multi-turn requests hit hot KV cache.
  if (enableCache && remainingBreakpoints.count > 0) {
    let placedUserBreakpoints = 0;
    for (let i = merged.length - 1; i >= 0 && remainingBreakpoints.count > 0 && placedUserBreakpoints < 2; i -= 1) {
      const candidate = merged[i]!;
      if (candidate.role !== "user" || candidate.content.length === 0) {
        continue;
      }
      const lastBlock = candidate.content[candidate.content.length - 1]!;
      if (lastBlock.cache_control === undefined) {
        lastBlock.cache_control = { type: "ephemeral" };
        remainingBreakpoints.count -= 1;
      }
      placedUserBreakpoints += 1;
    }
  }

  return merged;
}

function buildAnthropicUsageObject(usage: TokenUsage): Record<string, unknown> {
  const uncachedInput = Math.max(0, usage.input - usage.cacheRead - usage.cacheWrite);
  return {
    input_tokens: uncachedInput,
    output_tokens: usage.output,
    cache_read_input_tokens: usage.cacheRead,
    cache_creation_input_tokens: usage.cacheWrite,
  };
}

export const anthropicMessagesTranslator: ProtocolTranslator = {
  dialect: "anthropic-messages",

  encodeRequest(req: GenerationRequest, ctx: EndpointAuthContext): OutboundHttpRequest {
    const url = resolveApiUrl(ctx.baseUrl, "/v1", "/messages");
    const explicitAuthMode = ctx.headers?.["x-zenshi-auth-mode"]?.toLowerCase();
    const useCompatFallback = ctx.headers?.["x-zenshi-compat-fallback"] === "1";
    const useOAuthBearer =
      Boolean(ctx.apiKey) &&
      explicitAuthMode !== "api-key" &&
      explicitAuthMode !== "bearer" &&
      (ctx.apiKey!.trim().startsWith("sk-ant-oat") || explicitAuthMode === "oauth");
    const usePlainBearer =
      Boolean(ctx.apiKey) && explicitAuthMode === "bearer";
    const cleanedCustomHeaders: Record<string, string> = {};
    if (ctx.headers) {
      for (const [hk, hv] of Object.entries(ctx.headers)) {
        const lower = hk.toLowerCase();
        if (lower !== "x-zenshi-auth-mode" && lower !== "x-zenshi-compat-fallback") {
          cleanedCustomHeaders[hk] = hv;
        }
      }
    }
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: "text/event-stream",
      "anthropic-version": ANTHROPIC_API_VERSION,
      ...cleanedCustomHeaders,
    };
    if (ctx.apiKey) {
      if (useOAuthBearer || usePlainBearer) {
        headers["authorization"] = `Bearer ${ctx.apiKey.trim()}`;
      } else {
        headers["x-api-key"] = ctx.apiKey;
      }
    }

    const enableCache = req.enablePromptCache !== false;
    const remainingBreakpoints = { count: enableCache ? MAX_CACHE_BREAKPOINTS : 0 };

    const systemParts = normalizeSystemParts(req);
    const encodedSystem: Record<string, unknown>[] = systemParts.map((part, idx) => {
      const block: Record<string, unknown> = { type: "text", text: part.text };
      const isLast = idx === systemParts.length - 1;
      if (part.cacheControl && remainingBreakpoints.count > 0) {
        block.cache_control = encodeCacheControl(part.cacheControl);
        remainingBreakpoints.count -= 1;
      } else if (enableCache && isLast && remainingBreakpoints.count > 0) {
        block.cache_control = { type: "ephemeral" };
        remainingBreakpoints.count -= 1;
      }
      return block;
    });

    const encodedTools: Record<string, unknown>[] | undefined =
      req.tools && req.tools.length > 0
        ? req.tools.map((tool, idx) => {
            const entry: Record<string, unknown> = {
              name: tool.name,
              description: tool.description,
              input_schema: sanitizeToolParameterSchema(tool.parameters, {
                compatMode: useCompatFallback,
              }),
            };
            const isLast = idx === req.tools!.length - 1;
            if (tool.cacheControl && remainingBreakpoints.count > 0) {
              entry.cache_control = encodeCacheControl(tool.cacheControl);
              remainingBreakpoints.count -= 1;
            } else if (enableCache && isLast && remainingBreakpoints.count > 0) {
              entry.cache_control = { type: "ephemeral" };
              remainingBreakpoints.count -= 1;
            }
            return entry;
          })
        : undefined;

    const caps = inferModelCapabilities(ctx.model, ctx.baseUrl, "anthropic-messages");
    const encodedMessages = encodeAnthropicMessages(req, enableCache, remainingBreakpoints);
    const effectiveEffort = resolveWireEffort(req.persistentReasoning ? "max" : req.reasoningEffort, ctx, "anthropic-messages");
    const allowReasoning = !useCompatFallback || !!ctx.preserveReasoningOnCompat;
    const useToggle = caps.openaiThinkingFormat === "deepseek" && allowReasoning && req.reasoningBudgetTokens === undefined;
    const useAdaptiveThinking =
      allowReasoning &&
      (caps.anthropicAdaptiveThinking || Boolean(ctx.reasoningEfforts)) &&
      req.reasoningBudgetTokens === undefined &&
      effectiveEffort !== undefined &&
      effectiveEffort !== "none";
    const rawThinkingBudget = useAdaptiveThinking || useToggle
      ? undefined
      : reasoningEffortToBudgetTokens(effectiveEffort, req.reasoningBudgetTokens);
    const thinkingBudget =
      allowReasoning && caps.anthropicSupportsThinking ? rawThinkingBudget : undefined;
    const thinkingActive = useAdaptiveThinking || thinkingBudget !== undefined;

    const betaFlags: string[] = [];
    const existingBetaKey = Object.keys(headers).find(
      (h) => h.toLowerCase() === "anthropic-beta",
    );
    if (existingBetaKey && headers[existingBetaKey]) {
      for (const flag of headers[existingBetaKey]!.split(",")) {
        const cleanFlag = flag.trim();
        if (cleanFlag) betaFlags.push(cleanFlag);
      }
    }
    if (useOAuthBearer && !betaFlags.includes("oauth-2025-04-20")) {
      betaFlags.push("oauth-2025-04-20");
    }
    if (!useCompatFallback && thinkingActive && !existingBetaKey) {
      if (caps.anthropicInterleavedThinking) {
        betaFlags.push("interleaved-thinking-2025-05-14", "fine-grained-tool-streaming-2025-05-14");
      } else if (useAdaptiveThinking && !useToggle && !/(?:^|\/)minimax-/i.test(ctx.model)) {
        betaFlags.push("fine-grained-tool-streaming-2025-05-14");
      }
    }
    if (betaFlags.length > 0) {
      if (existingBetaKey && existingBetaKey !== "anthropic-beta") {
        delete headers[existingBetaKey];
      }
      headers["anthropic-beta"] = Array.from(new Set(betaFlags)).join(",");
    }

    let maxTokens =
      req.maxOutputTokens ?? Math.max(DEFAULT_MAX_TOKENS, caps.defaultMaxOutputTokens);
    if (thinkingBudget !== undefined && maxTokens <= thinkingBudget) {
      maxTokens = thinkingBudget + 4096;
    }

    const body: Record<string, unknown> = {
      model: ctx.model,
      max_tokens: maxTokens,
      messages: encodedMessages,
      stream: req.stream ?? true,
    };

    if (encodedSystem.length > 0) {
      body.system = encodedSystem;
    }
    if (encodedTools) {
      body.tools = encodedTools;
    }
    if (req.toolChoice !== undefined) {
      if (req.toolChoice === "auto") {
        body.tool_choice = { type: "auto" };
      } else if (req.toolChoice === "required") {
        body.tool_choice = { type: "any" };
      } else if (req.toolChoice === "none") {
        body.tool_choice = { type: "none" };
      } else {
        body.tool_choice = { type: "tool", name: req.toolChoice.name };
      }
    }
    if (useToggle && effectiveEffort) {
      body.thinking = { type: effectiveEffort === "none" ? "disabled" : "enabled" };
      if (effectiveEffort !== "none") body.output_config = { effort: effectiveEffort };
    } else if (useAdaptiveThinking && effectiveEffort) {
      body.thinking = { type: "adaptive", display: "summarized" };
      body.output_config = { effort: effectiveEffort };
    } else if (thinkingBudget !== undefined) {
      body.thinking = { type: "enabled", budget_tokens: thinkingBudget };
    } else if (req.temperature !== undefined && caps.anthropicSupportsTemperature) {
      body.temperature = req.temperature;
    }
    if (req.topP !== undefined) {
      body.top_p = req.topP;
    }
    if (req.stopSequences && req.stopSequences.length > 0) {
      body.stop_sequences = [...req.stopSequences];
    }

    return { url, method: "POST", headers, body };
  },

  async *decodeStream(
    sseEvents: AsyncIterable<SseEvent>,
    ctx?: DecodeStreamContext,
  ): AsyncIterable<StreamEvent> {
    const blocks = new Map<number, ActiveContentBlock>();
    let responseId: string | undefined;
    let model = ctx?.model;
    let stopReason: StopReason = "end_turn";

    let uncachedInput = 0;
    let cacheRead = 0;
    let cacheWrite = 0;
    let outputTokens = 0;
    let sawUsage = false;
    let emittedDone = false;

    const currentUsage = (): TokenUsage =>
      createTokenUsage(
        {
          input: uncachedInput + cacheRead + cacheWrite,
          output: outputTokens,
          cacheRead,
          cacheWrite,
          reasoningTokens: 0,
        },
        ctx?.pricing,
      );

    for await (const sse of sseEvents) {
      const raw = sse.data.trim();
      if (raw.length === 0) {
        continue;
      }

      let payload: unknown;
      try {
        payload = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isRecord(payload)) {
        continue;
      }

      const eventType = asString(payload.type) ?? sse.event ?? "";

      switch (eventType) {
        case "message_start": {
          const message = isRecord(payload.message) ? payload.message : undefined;
          responseId = asString(message?.id) ?? responseId;
          model = asString(message?.model) ?? model;
          const u = isRecord(message?.usage) ? message.usage : undefined;
          if (u) {
            sawUsage = true;
            uncachedInput = asNumber(u.input_tokens) ?? uncachedInput;
            cacheRead = asNumber(u.cache_read_input_tokens) ?? cacheRead;
            cacheWrite = asNumber(u.cache_creation_input_tokens) ?? cacheWrite;
            outputTokens = asNumber(u.output_tokens) ?? outputTokens;
          }
          break;
        }

        case "content_block_start": {
          const index = asNumber(payload.index) ?? blocks.size;
          const cb = isRecord(payload.content_block) ? payload.content_block : undefined;
          if (!cb) {
            break;
          }
          if (cb.type === "thinking") {
            blocks.set(index, { kind: "thinking", jsonChunks: [] });
            const initialThinking = asString(cb.thinking) ?? "";
            const initialSignature = asString(cb.signature);
            if (initialThinking.length > 0 || initialSignature !== undefined) {
              yield {
                type: "thinking_delta",
                thinking: initialThinking,
                ...(initialSignature !== undefined ? { signature: initialSignature } : {}),
              };
            }
          } else if (cb.type === "text") {
            blocks.set(index, { kind: "text", jsonChunks: [] });
            const initialText = asString(cb.text);
            if (initialText && initialText.length > 0) {
              yield { type: "text_delta", text: initialText };
            }
          } else if (cb.type === "tool_use") {
            const id = asString(cb.id) ?? `toolu_${index}`;
            const name = asString(cb.name) ?? "";
            blocks.set(index, { kind: "tool_use", id, name, jsonChunks: [] });
            yield { type: "tool_call_start", id, name, index };
          }
          break;
        }

        case "content_block_delta": {
          const index = asNumber(payload.index) ?? 0;
          const delta = isRecord(payload.delta) ? payload.delta : undefined;
          if (!delta) {
            break;
          }
          if (delta.type === "text_delta") {
            const text = asString(delta.text);
            if (text && text.length > 0) {
              yield { type: "text_delta", text };
            }
          } else if (delta.type === "thinking_delta") {
            const thinking = asString(delta.thinking);
            if (thinking && thinking.length > 0) {
              yield { type: "thinking_delta", thinking };
            }
          } else if (delta.type === "signature_delta") {
            const signature = asString(delta.signature);
            if (signature && signature.length > 0) {
              yield { type: "thinking_delta", thinking: "", signature };
            }
          } else if (delta.type === "input_json_delta") {
            const partialJson = asString(delta.partial_json);
            const block = blocks.get(index);
            if (block && block.kind === "tool_use" && partialJson && partialJson.length > 0) {
              block.jsonChunks.push(partialJson);
              yield {
                type: "tool_call_delta",
                id: block.id ?? `toolu_${index}`,
                argumentsDelta: partialJson,
                index,
              };
            }
          }
          break;
        }

        case "content_block_stop": {
          const index = asNumber(payload.index);
          if (index === undefined) {
            break;
          }
          const block = blocks.get(index);
          if (block && block.kind === "tool_use") {
            blocks.delete(index);
            const rawJson = block.jsonChunks.join("");
            const parsed = safeParseToolArguments(rawJson);
            yield {
              type: "tool_call_end",
              id: block.id ?? `toolu_${index}`,
              name: block.name ?? "",
              argumentsJson: parsed.repairedJson,
              arguments: parsed.parsed,
              ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
              index,
            };
          } else {
            blocks.delete(index);
          }
          break;
        }

        case "message_delta": {
          const delta = isRecord(payload.delta) ? payload.delta : undefined;
          const sr = asString(delta?.stop_reason);
          if (sr) {
            stopReason = mapStopReason(sr);
          }
          const u = isRecord(payload.usage) ? payload.usage : undefined;
          if (u) {
            sawUsage = true;
            outputTokens = asNumber(u.output_tokens) ?? outputTokens;
            uncachedInput = asNumber(u.input_tokens) ?? uncachedInput;
            cacheRead = asNumber(u.cache_read_input_tokens) ?? cacheRead;
            cacheWrite = asNumber(u.cache_creation_input_tokens) ?? cacheWrite;
          }
          break;
        }

        case "message_stop": {
          for (const [idx, block] of blocks) {
            if (block.kind === "tool_use") {
              const parsed = safeParseToolArguments(block.jsonChunks.join(""));
              yield {
                type: "tool_call_end",
                id: block.id ?? `toolu_${idx}`,
                name: block.name ?? "",
                argumentsJson: parsed.repairedJson,
                arguments: parsed.parsed,
                ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
                index: idx,
              };
            }
          }
          blocks.clear();

          const finalUsage = sawUsage ? currentUsage() : undefined;
          if (finalUsage) {
            yield { type: "usage", usage: finalUsage };
          }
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

        case "error": {
          const errObj = isRecord(payload.error) ? payload.error : undefined;
          const errType = asString(errObj?.type) ?? "ANTHROPIC_ERROR";
          yield {
            type: "error",
            error: {
              code: errType,
              message: asString(errObj?.message) ?? "Upstream messages stream error",
              retryable: errType === "overloaded_error" || errType === "rate_limit_error",
            },
          };
          return;
        }

        default:
          break;
      }
    }

    if (!emittedDone) {
      const finalUsage = sawUsage ? currentUsage() : undefined;
      if (finalUsage) {
        yield { type: "usage", usage: finalUsage };
      }
      yield {
        type: "error",
        error: {
          code: "STREAM_TRUNCATED",
          message: "Upstream messages stream ended unexpectedly before message_stop",
          retryable: true,
        },
      };
    }
  },

  decodeJsonResponse(body: unknown, ctx?: DecodeStreamContext): StreamEvent[] {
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
    const content = asArray(body.content) ?? [];

    content.forEach((rawBlock, index) => {
      if (!isRecord(rawBlock)) {
        return;
      }
      if (rawBlock.type === "thinking") {
        const thinking = asString(rawBlock.thinking) ?? "";
        const signature = asString(rawBlock.signature);
        if (thinking.length > 0 || signature !== undefined) {
          events.push({
            type: "thinking_delta",
            thinking,
            ...(signature !== undefined ? { signature } : {}),
          });
        }
      } else if (rawBlock.type === "text") {
        const text = asString(rawBlock.text);
        if (text && text.length > 0) {
          events.push({ type: "text_delta", text });
        }
      } else if (rawBlock.type === "tool_use") {
        const id = asString(rawBlock.id) ?? `toolu_${index}`;
        const name = asString(rawBlock.name) ?? "";
        const rawJson = JSON.stringify(rawBlock.input ?? {});
        const parsed = safeParseToolArguments(rawJson);
        events.push({ type: "tool_call_start", id, name, index });
        events.push({ type: "tool_call_delta", id, argumentsDelta: rawJson, index });
        events.push({
          type: "tool_call_end",
          id,
          name,
          argumentsJson: parsed.repairedJson,
          arguments: parsed.parsed,
          index,
        });
      }
    });

    const u = isRecord(body.usage) ? body.usage : undefined;
    let usage: TokenUsage | undefined;
    if (u) {
      const uncached = asNumber(u.input_tokens) ?? 0;
      const cacheRead = asNumber(u.cache_read_input_tokens) ?? 0;
      const cacheWrite = asNumber(u.cache_creation_input_tokens) ?? 0;
      const output = asNumber(u.output_tokens) ?? 0;
      usage = createTokenUsage(
        {
          input: uncached + cacheRead + cacheWrite,
          output,
          cacheRead,
          cacheWrite,
          reasoningTokens: 0,
        },
        ctx?.pricing,
      );
      events.push({ type: "usage", usage });
    }

    events.push({
      type: "done",
      stopReason: mapStopReason(asString(body.stop_reason)),
      ...(usage ? { usage } : {}),
      ...(responseId ? { responseId } : {}),
      ...(model ? { model } : {}),
    });
    return events;
  },

  decodeRequest(body: unknown, meta?: InboundDecodeMeta): GenerationRequest {
    if (!isRecord(body)) {
      throw new Error("Anthropic Messages request body must be a JSON object");
    }

    const model = asString(body.model) ?? meta?.model ?? "default";
    let system: string | TextPart[] | undefined;
    if (typeof body.system === "string") {
      system = body.system;
    } else if (Array.isArray(body.system)) {
      const blocks: TextPart[] = [];
      for (const item of body.system) {
        if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
          const cc = parseCacheControl(item.cache_control);
          blocks.push(cc ? { type: "text", text: item.text, cacheControl: cc } : { type: "text", text: item.text });
        }
      }
      if (blocks.length > 0) {
        system = blocks;
      }
    }

    const messages: Message[] = [];
    const rawMessages = asArray(body.messages) ?? [];
    for (const rawMsg of rawMessages) {
      if (!isRecord(rawMsg)) {
        continue;
      }
      const role = rawMsg.role === "assistant" ? "assistant" : "user";
      const parts: ContentPart[] = [];

      if (typeof rawMsg.content === "string") {
        parts.push({ type: "text", text: rawMsg.content });
      } else if (Array.isArray(rawMsg.content)) {
        for (const block of rawMsg.content) {
          if (!isRecord(block)) {
            continue;
          }
          const cc = parseCacheControl(block.cache_control);
          if (block.type === "text" && typeof block.text === "string") {
            parts.push(
              cc
                ? { type: "text", text: block.text, cacheControl: cc }
                : { type: "text", text: block.text },
            );
          } else if (block.type === "thinking") {
            const thinking = asString(block.thinking) ?? "";
            const signature = asString(block.signature);
            parts.push({
              type: "thinking",
              thinking,
              ...(signature !== undefined ? { signature } : {}),
            });
          } else if (block.type === "image" && isRecord(block.source)) {
            if (block.source.type === "base64") {
              const mediaType = asString(block.source.media_type) ?? "image/png";
              const data = asString(block.source.data) ?? "";
              parts.push({
                type: "image",
                source: { type: "base64", mediaType, data },
                ...(cc ? { cacheControl: cc } : {}),
              });
            } else if (block.source.type === "url") {
              const url = asString(block.source.url) ?? "";
              parts.push({
                type: "image",
                source: { type: "url", url },
                ...(cc ? { cacheControl: cc } : {}),
              });
            }
          } else if (block.type === "tool_use") {
            const id = asString(block.id) ?? "toolu_0";
            const name = asString(block.name) ?? "";
            const argsJson = JSON.stringify(block.input ?? {});
            const parsed = safeParseToolArguments(argsJson);
            parts.push({
              type: "tool_call",
              id,
              name,
              argumentsJson: parsed.repairedJson,
              arguments: parsed.parsed,
            });
          } else if (block.type === "tool_result") {
            const toolCallId = asString(block.tool_use_id) ?? "toolu_0";
            const isError = asBoolean(block.is_error);
            let content: string | (TextPart | ImagePart)[] = "";
            if (typeof block.content === "string") {
              content = block.content;
            } else if (Array.isArray(block.content)) {
              const inner: (TextPart | ImagePart)[] = [];
              for (const item of block.content) {
                if (isRecord(item) && item.type === "text" && typeof item.text === "string") {
                  inner.push({ type: "text", text: item.text });
                }
              }
              content = inner;
            }
            parts.push({
              type: "tool_result",
              toolCallId,
              content,
              ...(isError ? { isError: true } : {}),
              ...(cc ? { cacheControl: cc } : {}),
            });
          }
        }
      }

      if (parts.length > 0) {
        messages.push({ role, content: parts });
      }
    }

    const tools: ToolDefinition[] = [];
    const rawTools = asArray(body.tools);
    if (rawTools) {
      for (const rawTool of rawTools) {
        if (!isRecord(rawTool)) {
          continue;
        }
        const name = asString(rawTool.name);
        if (!name) {
          continue;
        }
        const cc = parseCacheControl(rawTool.cache_control);
        tools.push({
          name,
          description: asString(rawTool.description) ?? "",
          parameters: isRecord(rawTool.input_schema)
            ? (rawTool.input_schema as JsonSchema)
            : { type: "object", properties: {} },
          ...(cc ? { cacheControl: cc } : {}),
        });
      }
    }

    let toolChoice: ToolChoice | undefined;
    if (isRecord(body.tool_choice)) {
      if (body.tool_choice.type === "auto") {
        toolChoice = "auto";
      } else if (body.tool_choice.type === "any") {
        toolChoice = "required";
      } else if (body.tool_choice.type === "none") {
        toolChoice = "none";
      } else if (body.tool_choice.type === "tool") {
        const name = asString(body.tool_choice.name);
        if (name) {
          toolChoice = { type: "tool", name };
        }
      }
    }

    const thinkingObj = isRecord(body.thinking) ? body.thinking : undefined;
    const outputConfigObj = isRecord(body.output_config) ? body.output_config : undefined;
    const reasoningBudgetTokens =
      thinkingObj?.type === "enabled" ? asNumber(thinkingObj.budget_tokens) : undefined;
    const adaptiveEffortRaw =
      thinkingObj?.type === "adaptive" ? asString(outputConfigObj?.effort) : undefined;
    const adaptiveEffort: ReasoningEffort | undefined =
      adaptiveEffortRaw === "low" ||
      adaptiveEffortRaw === "medium" ||
      adaptiveEffortRaw === "high" ||
      adaptiveEffortRaw === "xhigh" ||
      adaptiveEffortRaw === "max"
        ? adaptiveEffortRaw
        : thinkingObj?.type === "adaptive"
          ? "high"
          : undefined;
    const reasoningEffort = adaptiveEffort ?? budgetTokensToReasoningEffort(reasoningBudgetTokens);
    const maxOutputTokens = asNumber(body.max_tokens);
    const temperature = asNumber(body.temperature);
    const topP = asNumber(body.top_p);
    const stopSequences = asArray(body.stop_sequences)?.filter(
      (s): s is string => typeof s === "string",
    );
    const stream = asBoolean(body.stream) ?? meta?.stream;

    return {
      model,
      ...(system !== undefined ? { system } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice !== undefined ? { toolChoice } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(topP !== undefined ? { topP } : {}),
      ...(stopSequences && stopSequences.length > 0 ? { stopSequences } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(reasoningBudgetTokens !== undefined ? { reasoningBudgetTokens } : {}),
      ...(stream !== undefined ? { stream } : {}),
    };
  },

  async *encodeStream(
    events: AsyncIterable<StreamEvent>,
    meta: OutboundEncodeMeta,
  ): AsyncIterable<SseEvent> {
    yield {
      event: "message_start",
      data: JSON.stringify({
        type: "message_start",
        message: {
          id: meta.responseId,
          type: "message",
          role: "assistant",
          content: [],
          model: meta.model,
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 0,
            output_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
          },
        },
      }),
    };

    interface QueuedToolCall {
      readonly id: string;
      readonly name: string;
      readonly chunks: string[];
      ended: boolean;
      finalJson?: string;
    }

    let nextIndex = 0;
    let activeKind: "thinking" | "text" | "tool_use" | undefined;
    let activeIndex = -1;
    let activeToolId: string | undefined;
    let activeToolEmittedDelta = false;
    const queuedTools = new Map<string, QueuedToolCall>();
    let latestUsage: TokenUsage | undefined;

    const closeCurrentBlock = (): SseEvent | undefined => {
      if (activeKind === undefined) {
        return undefined;
      }
      const idx = activeIndex;
      activeKind = undefined;
      activeIndex = -1;
      activeToolId = undefined;
      activeToolEmittedDelta = false;
      return {
        event: "content_block_stop",
        data: JSON.stringify({ type: "content_block_stop", index: idx }),
      };
    };

    const drainQueuedTools = (forceCloseAll: boolean): SseEvent[] => {
      const emitted: SseEvent[] = [];
      while (activeKind === undefined && queuedTools.size > 0) {
        const firstEntry = queuedTools.entries().next().value as
          | [string, QueuedToolCall]
          | undefined;
        if (!firstEntry) {
          break;
        }
        const [toolId, tool] = firstEntry;
        queuedTools.delete(toolId);

        activeKind = "tool_use";
        activeIndex = nextIndex;
        activeToolId = tool.id;
        activeToolEmittedDelta = false;
        nextIndex += 1;

        emitted.push({
          event: "content_block_start",
          data: JSON.stringify({
            type: "content_block_start",
            index: activeIndex,
            content_block: {
              type: "tool_use",
              id: tool.id,
              name: tool.name,
              input: {},
            },
          }),
        });

        for (const chunk of tool.chunks) {
          if (chunk.length > 0) {
            activeToolEmittedDelta = true;
            emitted.push({
              event: "content_block_delta",
              data: JSON.stringify({
                type: "content_block_delta",
                index: activeIndex,
                delta: { type: "input_json_delta", partial_json: chunk },
              }),
            });
          }
        }

        if (tool.ended || forceCloseAll) {
          if (!activeToolEmittedDelta && tool.finalJson && tool.finalJson.length > 0 && tool.finalJson !== "{}") {
            emitted.push({
              event: "content_block_delta",
              data: JSON.stringify({
                type: "content_block_delta",
                index: activeIndex,
                delta: { type: "input_json_delta", partial_json: tool.finalJson },
              }),
            });
          }
          const closeEvt = closeCurrentBlock();
          if (closeEvt) {
            emitted.push(closeEvt);
          }
          // Continue loop to promote the next queued tool.
          continue;
        }
        // Tool is still streaming live; leave it as the active block.
        break;
      }
      return emitted;
    };

    for await (const event of events) {
      switch (event.type) {
        case "thinking_delta": {
          if (activeKind !== "thinking") {
            const closeEvt = closeCurrentBlock();
            if (closeEvt) {
              yield closeEvt;
            }
            for (const qEvt of drainQueuedTools(true)) {
              yield qEvt;
            }
            activeKind = "thinking";
            activeIndex = nextIndex;
            nextIndex += 1;
            yield {
              event: "content_block_start",
              data: JSON.stringify({
                type: "content_block_start",
                index: activeIndex,
                content_block: { type: "thinking", thinking: "" },
              }),
            };
          }
          if (event.thinking.length > 0) {
            yield {
              event: "content_block_delta",
              data: JSON.stringify({
                type: "content_block_delta",
                index: activeIndex,
                delta: { type: "thinking_delta", thinking: event.thinking },
              }),
            };
          }
          if (event.signature !== undefined && event.signature.length > 0) {
            yield {
              event: "content_block_delta",
              data: JSON.stringify({
                type: "content_block_delta",
                index: activeIndex,
                delta: { type: "signature_delta", signature: event.signature },
              }),
            };
          }
          break;
        }

        case "text_delta": {
          if (event.text.length === 0) {
            break;
          }
          if (activeKind !== "text") {
            const closeEvt = closeCurrentBlock();
            if (closeEvt) {
              yield closeEvt;
            }
            for (const qEvt of drainQueuedTools(true)) {
              yield qEvt;
            }
            activeKind = "text";
            activeIndex = nextIndex;
            nextIndex += 1;
            yield {
              event: "content_block_start",
              data: JSON.stringify({
                type: "content_block_start",
                index: activeIndex,
                content_block: { type: "text", text: "" },
              }),
            };
          }
          yield {
            event: "content_block_delta",
            data: JSON.stringify({
              type: "content_block_delta",
              index: activeIndex,
              delta: { type: "text_delta", text: event.text },
            }),
          };
          break;
        }

        case "tool_call_start": {
          if (activeKind === "tool_use" && activeToolId !== undefined && activeToolId !== event.id) {
            // Another tool call is currently streaming; buffer this parallel tool call cleanly.
            queuedTools.set(event.id, {
              id: event.id,
              name: event.name,
              chunks: [],
              ended: false,
            });
            break;
          }
          const closeEvt = closeCurrentBlock();
          if (closeEvt) {
            yield closeEvt;
          }
          activeKind = "tool_use";
          activeIndex = nextIndex;
          activeToolId = event.id;
          activeToolEmittedDelta = false;
          nextIndex += 1;
          yield {
            event: "content_block_start",
            data: JSON.stringify({
              type: "content_block_start",
              index: activeIndex,
              content_block: {
                type: "tool_use",
                id: event.id,
                name: event.name,
                input: {},
              },
            }),
          };
          break;
        }

        case "tool_call_delta": {
          if (event.argumentsDelta.length === 0) {
            break;
          }
          if (activeKind === "tool_use" && activeToolId === event.id) {
            activeToolEmittedDelta = true;
            yield {
              event: "content_block_delta",
              data: JSON.stringify({
                type: "content_block_delta",
                index: activeIndex,
                delta: { type: "input_json_delta", partial_json: event.argumentsDelta },
              }),
            };
          } else {
            const queued = queuedTools.get(event.id);
            if (queued) {
              queued.chunks.push(event.argumentsDelta);
            }
          }
          break;
        }

        case "tool_call_end": {
          if (activeKind === "tool_use" && activeToolId === event.id) {
            if (!activeToolEmittedDelta && event.argumentsJson.length > 0 && event.argumentsJson !== "{}") {
              yield {
                event: "content_block_delta",
                data: JSON.stringify({
                  type: "content_block_delta",
                  index: activeIndex,
                  delta: { type: "input_json_delta", partial_json: event.argumentsJson },
                }),
              };
            }
            const closeEvt = closeCurrentBlock();
            if (closeEvt) {
              yield closeEvt;
            }
            for (const qEvt of drainQueuedTools(false)) {
              yield qEvt;
            }
          } else {
            const queued = queuedTools.get(event.id);
            if (queued) {
              queued.ended = true;
              queued.finalJson = event.argumentsJson;
            } else {
              // Standalone tool_call_end without prior start: queue and drain immediately if idle.
              queuedTools.set(event.id, {
                id: event.id,
                name: event.name,
                chunks: [],
                ended: true,
                finalJson: event.argumentsJson,
              });
              if (activeKind === undefined) {
                for (const qEvt of drainQueuedTools(false)) {
                  yield qEvt;
                }
              }
            }
          }
          break;
        }

        case "usage": {
          latestUsage = event.usage;
          break;
        }

        case "done": {
          const closeEvt = closeCurrentBlock();
          if (closeEvt) {
            yield closeEvt;
          }
          for (const qEvt of drainQueuedTools(true)) {
            yield qEvt;
          }
          const usage = event.usage ?? latestUsage;
          yield {
            event: "message_delta",
            data: JSON.stringify({
              type: "message_delta",
              delta: {
                stop_reason: mapIrStopReasonToAnthropic(event.stopReason),
                stop_sequence: null,
              },
              ...(usage ? { usage: buildAnthropicUsageObject(usage) } : {}),
            }),
          };
          yield {
            event: "message_stop",
            data: JSON.stringify({ type: "message_stop" }),
          };
          return;
        }

        case "error": {
          yield {
            event: "error",
            data: JSON.stringify({
              type: "error",
              error: { type: event.error.code, message: event.error.message },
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
    const content: Record<string, unknown>[] = [];
    if (response.thinking.length > 0 || response.thinkingSignature !== undefined) {
      content.push({
        type: "thinking",
        thinking: response.thinking,
        ...(response.thinkingSignature !== undefined
          ? { signature: response.thinkingSignature }
          : {}),
      });
    }
    if (response.text.length > 0) {
      content.push({ type: "text", text: response.text });
    }
    for (const tc of response.toolCalls) {
      content.push({
        type: "tool_use",
        id: tc.id,
        name: tc.name,
        input: tc.arguments ?? safeParseToolArguments(tc.argumentsJson).parsed,
      });
    }

    return {
      id: response.responseId ?? meta.responseId,
      type: "message",
      role: "assistant",
      model: response.model ?? meta.model,
      content,
      stop_reason: mapIrStopReasonToAnthropic(response.stopReason),
      stop_sequence: null,
      usage: buildAnthropicUsageObject(response.usage),
    };
  },
};
