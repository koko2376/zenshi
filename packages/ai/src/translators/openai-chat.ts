/**
 * Bidirectional OpenAI Chat Completions (`/v1/chat/completions`) protocol translator.
 *
 * Supports SSE streaming, indexed tool-call argument delta stitching,
 * `reasoning_content` / `reasoning` deltas, cached prompt tokens, images,
 * and both outbound client + inbound gateway translation.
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
  type ReasoningEffort,
  type StopReason,
  type StreamEvent,
  type TokenUsage,
  type ToolCallPart,
  type ToolChoice,
  type ToolDefinition,
} from "../ir.js";
import {
  inferModelCapabilities,
  resolveWireEffort,
} from "../model-capabilities.js";
import type { SseEvent } from "../sse.js";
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

interface ActiveToolCall {
  id: string;
  name: string;
  chunks: string[];
  closed: boolean;
}

function mapFinishReasonToStopReason(reason: string | undefined): StopReason {
  switch (reason) {
    case "tool_calls":
    case "function_call":
      return "tool_use";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "content_filter";
    case "stop":
    default:
      return "end_turn";
  }
}

function mapStopReasonToFinishReason(reason: StopReason): string {
  switch (reason) {
    case "tool_use":
      return "tool_calls";
    case "max_tokens":
      return "length";
    case "content_filter":
      return "content_filter";
    case "stop_sequence":
    case "end_turn":
    case "cancelled":
    case "error":
    default:
      return "stop";
  }
}

function parseOpenAiUsage(raw: unknown, ctx?: DecodeStreamContext): TokenUsage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const input = asNumber(raw.prompt_tokens) ?? 0;
  const output = asNumber(raw.completion_tokens) ?? 0;
  const promptDetails = isRecord(raw.prompt_tokens_details) ? raw.prompt_tokens_details : undefined;
  const completionDetails = isRecord(raw.completion_tokens_details)
    ? raw.completion_tokens_details
    : undefined;

  const cacheRead =
    asNumber(promptDetails?.cached_tokens) ??
    asNumber(raw.prompt_cache_hit_tokens) ??
    0;
  const cacheWrite = asNumber(promptDetails?.cache_creation_tokens) ?? 0;
  const reasoningTokens = asNumber(completionDetails?.reasoning_tokens) ?? 0;

  return createTokenUsage(
    { input, output, cacheRead, cacheWrite, reasoningTokens },
    ctx?.pricing,
  );
}

function encodeImagePart(part: ImagePart): Record<string, unknown> {
  return {
    type: "image_url",
    image_url: {
      url: imageUrl(part),
      ...(part.detail ? { detail: part.detail } : {}),
    },
  };
}

function encodeMessages(
  req: GenerationRequest,
  requiresAssistantReasoningContent = false,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const systemParts = normalizeSystemParts(req);
  if (systemParts.length > 0) {
    out.push({
      role: "system",
      content: systemParts.map((p) => p.text).join("\n\n"),
    });
  }

  for (const msg of messagesWithToolResults(req, "openai-chat")) {
    if (msg.role === "tool") {
      for (const part of msg.content) {
        if (part.type === "tool_result") {
          out.push({
            role: "tool",
            tool_call_id: part.toolCallId,
            ...(part.name ? { name: part.name } : {}),
            content: part.content,
          });
        }
      }
      continue;
    }

    if (msg.role === "assistant") {
      const texts: string[] = [];
      const thoughts: string[] = [];
      const toolCalls: Record<string, unknown>[] = [];

      for (const part of msg.content) {
        if (part.type === "text") {
          texts.push(part.text);
        } else if (part.type === "thinking") {
          thoughts.push(part.thinking);
        } else if (part.type === "tool_call") {
          toolCalls.push({
            id: part.id,
            type: "function",
            function: {
              name: part.name,
              arguments: part.argumentsJson,
            },
          });
        }
      }

      const textJoined = texts.join("");
      const entry: Record<string, unknown> = {
        role: "assistant",
        content: textJoined.length > 0 ? textJoined : toolCalls.length > 0 ? null : "",
      };
      if (thoughts.length > 0 || (requiresAssistantReasoningContent && toolCalls.length > 0)) {
        entry.reasoning_content = thoughts.join("");
      }
      if (toolCalls.length > 0) {
        entry.tool_calls = toolCalls;
      }
      out.push(entry);
      continue;
    }

    const userContentParts = msg.content;
    if (userContentParts.length === 0) {
      continue;
    }

    const onlyText = userContentParts.every((p) => p.type === "text");
    if (onlyText) {
      out.push({
        role: "user",
        content: userContentParts
          .map((p) => (p.type === "text" ? p.text : ""))
          .join(""),
      });
    } else {
      const blocks: Record<string, unknown>[] = [];
      for (const part of userContentParts) {
        if (part.type === "text") {
          blocks.push({ type: "text", text: part.text });
        } else if (part.type === "image") {
          blocks.push(encodeImagePart(part));
        }
      }
      out.push({ role: "user", content: blocks });
    }
  }

  return out;
}

function encodeToolChoice(choice: ToolChoice): unknown {
  if (typeof choice === "string") {
    return choice;
  }
  return { type: "function", function: { name: choice.name } };
}

function parseInboundToolChoice(raw: unknown): ToolChoice | undefined {
  if (raw === "auto" || raw === "none" || raw === "required") {
    return raw;
  }
  if (isRecord(raw) && raw.type === "function" && isRecord(raw.function)) {
    const name = asString(raw.function.name);
    if (name) {
      return { type: "tool", name };
    }
  }
  return undefined;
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

export interface ThinkTagSplitChunk {
  readonly thinking: string;
  readonly text: string;
}

/**
 * Chunk-boundary-safe streaming `<think>...</think>` tag splitter for OpenAI-compatible
 * endpoints and relays (DeepSeek, Qwen, local vLLM/Ollama) that inline reasoning inside
 * `delta.content`. Zero buffering latency once output starts with non-`<think>` text.
 */
export function createThinkTagStreamSplitter(): {
  push(chunk: string): ThinkTagSplitChunk;
  flush(): ThinkTagSplitChunk;
} {
  const OPEN_TAG = "<think>";
  const CLOSE_TAG = "</think>";
  let state: "detect" | "thinking" | "passthrough" = "detect";
  let buffer = "";
  let stripLeadingAfterClose = false;

  return {
    push(chunk: string): ThinkTagSplitChunk {
      if (!chunk) return { thinking: "", text: "" };

      if (state === "passthrough") {
        let out = chunk;
        if (stripLeadingAfterClose) {
          out = out.replace(/^\r?\n/, "");
          if (out.length > 0 || !/^\r?$/.test(chunk)) {
            stripLeadingAfterClose = false;
          }
        }
        return { thinking: "", text: out };
      }

      buffer += chunk;

      if (state === "detect") {
        const trimmedStart = buffer.trimStart();
        if (trimmedStart.length === 0) {
          if (buffer.length > 32) {
            state = "passthrough";
            const flushed = buffer;
            buffer = "";
            return { thinking: "", text: flushed };
          }
          return { thinking: "", text: "" };
        }

        if (!OPEN_TAG.startsWith(trimmedStart.slice(0, OPEN_TAG.length))) {
          state = "passthrough";
          const flushed = buffer;
          buffer = "";
          return { thinking: "", text: flushed };
        }

        if (trimmedStart.length < OPEN_TAG.length) {
          return { thinking: "", text: "" };
        }

        state = "thinking";
        buffer = trimmedStart.slice(OPEN_TAG.length).replace(/^\r?\n/, "");
      }

      const closeIdx = buffer.indexOf(CLOSE_TAG);
      if (closeIdx !== -1) {
        const thinkingPart = buffer.slice(0, closeIdx);
        let restText = buffer.slice(closeIdx + CLOSE_TAG.length);
        if (restText.length === 0) {
          stripLeadingAfterClose = true;
        } else {
          restText = restText.replace(/^\r?\n/, "");
        }
        buffer = "";
        state = "passthrough";
        return { thinking: thinkingPart, text: restText };
      }

      let keepLen = 0;
      const maxCheck = Math.min(buffer.length, CLOSE_TAG.length - 1);
      for (let len = maxCheck; len >= 1; len -= 1) {
        if (CLOSE_TAG.startsWith(buffer.slice(buffer.length - len))) {
          keepLen = len;
          break;
        }
      }
      const safeEmit = buffer.slice(0, buffer.length - keepLen);
      buffer = buffer.slice(buffer.length - keepLen);
      return { thinking: safeEmit, text: "" };
    },

    flush(): ThinkTagSplitChunk {
      if (!buffer) return { thinking: "", text: "" };
      const remaining = buffer;
      buffer = "";
      if (state === "thinking") {
        return { thinking: remaining, text: "" };
      }
      state = "passthrough";
      return { thinking: "", text: remaining };
    },
  };
}

function splitStaticThinkTags(raw: string): ThinkTagSplitChunk {
  const match = /^\s*<think>([\s\S]*?)<\/think>\r?\n?([\s\S]*)$/.exec(raw);
  if (!match) {
    return { thinking: "", text: raw };
  }
  return {
    thinking: (match[1] ?? "").replace(/^\r?\n/, ""),
    text: match[2] ?? "",
  };
}

function closeActiveToolCall(index: number, tc: ActiveToolCall): StreamEvent {
  tc.closed = true;
  const rawArgs = tc.chunks.join("");
  const parsed = safeParseToolArguments(rawArgs);
  return {
    type: "tool_call_end",
    id: tc.id,
    name: tc.name,
    argumentsJson: parsed.repairedJson,
    arguments: parsed.parsed,
    ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
    index,
  };
}

export const openaiChatTranslator: ProtocolTranslator = {
  dialect: "openai-chat",

  encodeRequest(req: GenerationRequest, ctx: EndpointAuthContext): OutboundHttpRequest {
    const url = resolveApiUrl(ctx.baseUrl, "/v1", "/chat/completions");
    const useCompatFallback = ctx.headers?.["x-zenshi-compat-fallback"] === "1";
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
      ...cleanedCustomHeaders,
    };
    if (ctx.apiKey) {
      headers.authorization = `Bearer ${ctx.apiKey}`;
    }

    const caps = inferModelCapabilities(ctx.model, ctx.baseUrl, "openai-chat");
    const stream = req.stream ?? true;
    const preserveReasoningPassback =
      caps.openaiRequiresAssistantReasoningContent || Boolean(req.persistentReasoning);
    const body: Record<string, unknown> = {
      model: ctx.model,
      messages: encodeMessages(req, preserveReasoningPassback),
      stream,
    };

    if (stream && !useCompatFallback) {
      body.stream_options = { include_usage: true };
    }
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools.map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          description: tool.description,
          parameters: sanitizeToolParameterSchema(tool.parameters, {
            compatMode: useCompatFallback,
          }),
          ...(!useCompatFallback && tool.strict !== undefined
            ? { strict: tool.strict }
            : {}),
        },
      }));
    }
    if (req.toolChoice !== undefined) {
      body.tool_choice = encodeToolChoice(req.toolChoice);
    }
    if (req.maxOutputTokens !== undefined) {
      body[useCompatFallback ? "max_tokens" : caps.openaiMaxTokensField] = req.maxOutputTokens;
    }
    const effectiveEffort = resolveWireEffort(req.persistentReasoning ? "max" : req.reasoningEffort, ctx, "openai-chat");
    const allowReasoning = !useCompatFallback || !!ctx.preserveReasoningOnCompat;
    const hasActiveEffort = Boolean(effectiveEffort && effectiveEffort !== "none");
    const sendingReasoningEffort =
      allowReasoning && hasActiveEffort && (caps.openaiSupportsReasoningEffort || Boolean(ctx.reasoningEfforts));
    const isStrictReasoningOnlyTemp =
      hasActiveEffort && /(?:^|\/)(?:o1|o3|o4|gpt-[5-9])/i.test(ctx.model);
    if (
      req.temperature !== undefined &&
      (!isStrictReasoningOnlyTemp || req.temperature === 1)
    ) {
      body.temperature = req.temperature;
    }
    if (req.topP !== undefined && !isStrictReasoningOnlyTemp) {
      body.top_p = req.topP;
    }
    if (req.stopSequences && req.stopSequences.length > 0) {
      body.stop = [...req.stopSequences];
    }
    if (allowReasoning && caps.openaiThinkingFormat === "deepseek") {
      if (hasActiveEffort && effectiveEffort) {
        body.thinking = { type: "enabled" };
        body.reasoning_effort = effectiveEffort;
      } else if (effectiveEffort === "none") {
        body.thinking = { type: "disabled" };
      }
    } else if (allowReasoning && caps.openaiThinkingFormat === "zai") {
      if (hasActiveEffort) {
        body.thinking = { type: "enabled", clear_thinking: false };
        if (ctx.reasoningEfforts || /(?:^|\/)glm-5\.[23](?:$|[-.:])/i.test(ctx.model)) {
          body.reasoning_effort = effectiveEffort;
        }
      } else if (effectiveEffort === "none") {
        body.thinking = { type: "disabled" };
      }
    } else if (allowReasoning && caps.openaiThinkingFormat === "qwen") {
      if (effectiveEffort !== undefined) {
        body.enable_thinking = hasActiveEffort;
      }
    } else if (allowReasoning && caps.openaiThinkingFormat === "openrouter") {
      if (hasActiveEffort && effectiveEffort) {
        body.reasoning = { effort: effectiveEffort };
      } else if (effectiveEffort === "none") {
        body.reasoning = { effort: "none" };
      }
    } else if (sendingReasoningEffort && effectiveEffort) {
      body.reasoning_effort = effectiveEffort;
    }
    const isStrictNoPromptCacheKeyHost =
      /(?:api\.mistral\.ai|api\.groq\.com|api\.together\.xyz|api\.fireworks\.ai|api\.perplexity\.ai|openrouter\.ai|api\.cohere\.ai)/i.test(
        ctx.baseUrl,
      );
    if (!useCompatFallback && req.enablePromptCache !== false && !isStrictNoPromptCacheKeyHost) {
      const explicitKey = req.promptCacheKey?.trim();
      if (explicitKey) {
        body.prompt_cache_key = Array.from(explicitKey).slice(0, 64).join("");
      } else {
        const sysParts = normalizeSystemParts(req);
        if (sysParts.length > 0 || (req.tools && req.tools.length > 0)) {
          const seed = `${sysParts.map((p) => p.text).join("\n")}::${(req.tools ?? []).map((t) => t.name).join(",")}`;
          body.prompt_cache_key = `zenshi_${crypto.createHash("sha256").update(seed).digest("hex").slice(0, 44)}`;
        }
      }
    }

    return { url, method: "POST", headers, body };
  },

  async *decodeStream(
    sseEvents: AsyncIterable<SseEvent>,
    ctx?: DecodeStreamContext,
  ): AsyncIterable<StreamEvent> {
    const activeTools = new Map<number, ActiveToolCall>();
    let responseId: string | undefined;
    let model = ctx?.model;
    let finishReason: string | undefined;
    let finalUsage: TokenUsage | undefined;
    let sawToolCalls = false;
    let sawDoneSentinel = false;
    let emittedError = false;
    let sawExplicitReasoningField = false;
    const thinkSplitter = createThinkTagStreamSplitter();

    for await (const sse of sseEvents) {
      const payloadText = sse.data.trim();
      if (payloadText.length === 0) {
        continue;
      }
      if (payloadText === "[DONE]") {
        sawDoneSentinel = true;
        break;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(payloadText);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) {
        continue;
      }

      if (isRecord(parsed.error)) {
        emittedError = true;
        const code =
          asString(parsed.error.code) ?? asString(parsed.error.type) ?? "UPSTREAM_ERROR";
        const message = asString(parsed.error.message) ?? "Upstream stream error";
        const combined = `${code} ${message}`;
        const isPermanentClientError =
          /(?:invalid_api_key|authentication_error|model_not_found|context_length_exceeded|prompt is too long|content_policy|content_filter|insufficient_quota)/i.test(
            combined,
          );
        const retryable =
          !isPermanentClientError &&
          (/(?:overloaded|server_error|rate_limit|too_many_requests|service_unavailable|temporarily|timeout|502|503|504|529|upstream_error|upstream stream error|internal.*error|stream.*fail|bad_gateway|connection.*reset|eof)/i.test(
            combined,
          ) ||
            UPSTREAM_GRAMMAR_FAULT_RE.test(combined));
        yield {
          type: "error",
          error: {
            code,
            message,
            retryable,
          },
        };
        return;
      }

      responseId = asString(parsed.id) ?? responseId;
      model = asString(parsed.model) ?? model;

      const usage = parseOpenAiUsage(parsed.usage, ctx);
      if (usage) {
        finalUsage = usage;
        yield { type: "usage", usage };
      }

      const choices = asArray(parsed.choices);
      const firstChoice = choices && choices.length > 0 && isRecord(choices[0]) ? choices[0] : undefined;
      if (!firstChoice) {
        continue;
      }

      const delta = isRecord(firstChoice.delta) ? firstChoice.delta : undefined;
      if (delta) {
        const reasoning = asString(delta.reasoning_content) ?? asString(delta.reasoning);
        if (reasoning && reasoning.length > 0) {
          sawExplicitReasoningField = true;
          yield { type: "thinking_delta", thinking: reasoning };
        }

        const content = asString(delta.content);
        if (content && content.length > 0) {
          if (sawExplicitReasoningField) {
            yield { type: "text_delta", text: content };
          } else {
            const split = thinkSplitter.push(content);
            if (split.thinking.length > 0) {
              yield { type: "thinking_delta", thinking: split.thinking };
            }
            if (split.text.length > 0) {
              yield { type: "text_delta", text: split.text };
            }
          }
        }

        const deltaToolCalls = asArray(delta.tool_calls);
        if (deltaToolCalls) {
          for (const rawTc of deltaToolCalls) {
            if (!isRecord(rawTc)) {
              continue;
            }
            const index = asNumber(rawTc.index) ?? activeTools.size;
            const fn = isRecord(rawTc.function) ? rawTc.function : undefined;
            const incomingId = asString(rawTc.id);
            const incomingName = asString(fn?.name);
            const argsDelta = asString(fn?.arguments);

            let current = activeTools.get(index);
            if (current && incomingId && incomingId !== current.id && !current.closed) {
              if (/^call_\d+$/.test(current.id)) {
                // Relay omitted `id` on chunk 0 and added it later; keep the emitted ID
                // immutable so start/delta/end remain paired without leaving a ghost row.
              } else {
                yield closeActiveToolCall(index, current);
                current = undefined;
              }
            }

            if (!current) {
              sawToolCalls = true;
              const id = incomingId ?? `call_${index}`;
              const name = incomingName ?? "";
              current = { id, name, chunks: [], closed: false };
              activeTools.set(index, current);
              yield { type: "tool_call_start", id, name, index };
            } else {
              if (incomingName && current.name.length === 0) {
                current.name = incomingName;
              }
            }

            if (argsDelta && argsDelta.length > 0) {
              current.chunks.push(argsDelta);
              yield {
                type: "tool_call_delta",
                id: current.id,
                argumentsDelta: argsDelta,
                index,
              };
            }
          }
        }
      }

      const chunkFinish = asString(firstChoice.finish_reason);
      if (chunkFinish) {
        finishReason = chunkFinish;
        for (const [idx, tc] of activeTools) {
          if (!tc.closed) {
            yield closeActiveToolCall(idx, tc);
          }
        }
      }
    }

    if (emittedError) {
      return;
    }

    if (!sawExplicitReasoningField) {
      const tail = thinkSplitter.flush();
      if (tail.thinking.length > 0) {
        yield { type: "thinking_delta", thinking: tail.thinking };
      }
      if (tail.text.length > 0) {
        yield { type: "text_delta", text: tail.text };
      }
    }

    for (const [idx, tc] of activeTools) {
      if (!tc.closed) {
        yield closeActiveToolCall(idx, tc);
      }
    }

    if (finishReason === undefined && !sawDoneSentinel) {
      if (finalUsage) {
        yield { type: "usage", usage: finalUsage };
      }
      yield {
        type: "error",
        error: {
          code: "STREAM_TRUNCATED",
          message: "Upstream chat stream ended unexpectedly before finish_reason",
          retryable: true,
        },
      };
      return;
    }

    const stopReason =
      finishReason !== undefined
        ? mapFinishReasonToStopReason(finishReason)
        : sawToolCalls
          ? "tool_use"
          : "end_turn";

    yield {
      type: "done",
      stopReason,
      ...(finalUsage ? { usage: finalUsage } : {}),
      ...(responseId ? { responseId } : {}),
      ...(model ? { model } : {}),
    };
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
    const choices = asArray(body.choices);
    const first = choices && isRecord(choices[0]) ? choices[0] : undefined;
    const msg = first && isRecord(first.message) ? first.message : undefined;

    if (msg) {
      const reasoning = asString(msg.reasoning_content) ?? asString(msg.reasoning);
      if (reasoning && reasoning.length > 0) {
        events.push({ type: "thinking_delta", thinking: reasoning });
      }
      const content = asString(msg.content);
      if (content && content.length > 0) {
        if (reasoning && reasoning.length > 0) {
          events.push({ type: "text_delta", text: content });
        } else {
          const split = splitStaticThinkTags(content);
          if (split.thinking.length > 0) {
            events.push({ type: "thinking_delta", thinking: split.thinking });
          }
          if (split.text.length > 0) {
            events.push({ type: "text_delta", text: split.text });
          }
        }
      }
      const toolCalls = asArray(msg.tool_calls);
      if (toolCalls) {
        toolCalls.forEach((rawTc, index) => {
          if (!isRecord(rawTc)) {
            return;
          }
          const fn = isRecord(rawTc.function) ? rawTc.function : undefined;
          const id = asString(rawTc.id) ?? `call_${index}`;
          const name = asString(fn?.name) ?? "";
          const rawArgs = asString(fn?.arguments) ?? "{}";
          const parsed = safeParseToolArguments(rawArgs);
          events.push({ type: "tool_call_start", id, name, index });
          if (rawArgs.length > 0) {
            events.push({ type: "tool_call_delta", id, argumentsDelta: rawArgs, index });
          }
          events.push({
            type: "tool_call_end",
            id,
            name,
            argumentsJson: parsed.repairedJson,
            arguments: parsed.parsed,
            ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
            index,
          });
        });
      }
    }

    const usage = parseOpenAiUsage(body.usage, ctx);
    if (usage) {
      events.push({ type: "usage", usage });
    }

    events.push({
      type: "done",
      stopReason: mapFinishReasonToStopReason(asString(first?.finish_reason)),
      ...(usage ? { usage } : {}),
      ...(responseId ? { responseId } : {}),
      ...(model ? { model } : {}),
    });

    return events;
  },

  decodeRequest(body: unknown, meta?: InboundDecodeMeta): GenerationRequest {
    if (!isRecord(body)) {
      throw new Error("OpenAI Chat request body must be a JSON object");
    }

    const model = asString(body.model) ?? meta?.model ?? "default";
    const systemParts: { type: "text"; text: string }[] = [];
    const messages: Message[] = [];

    const rawMessages = asArray(body.messages) ?? [];
    for (const rawMsg of rawMessages) {
      if (!isRecord(rawMsg)) {
        continue;
      }
      const role = asString(rawMsg.role);
      if (role === "system" || role === "developer") {
        const text =
          asString(rawMsg.content) ??
          (asArray(rawMsg.content)
            ?.map((b) => (isRecord(b) ? asString(b.text) ?? "" : ""))
            .join("") ??
            "");
        if (text.length > 0) {
          systemParts.push({ type: "text", text });
        }
        continue;
      }

      if (role === "tool") {
        const toolCallId = asString(rawMsg.tool_call_id) ?? "tool_call";
        const name = asString(rawMsg.name);
        const content =
          asString(rawMsg.content) ??
          (rawMsg.content !== undefined ? JSON.stringify(rawMsg.content) : "");
        messages.push({
          role: "tool",
          ...(name ? { name } : {}),
          content: [
            {
              type: "tool_result",
              toolCallId,
              ...(name ? { name } : {}),
              content,
            },
          ],
        });
        continue;
      }

      if (role === "assistant") {
        const parts: ContentPart[] = [];
        const reasoning = asString(rawMsg.reasoning_content) ?? asString(rawMsg.reasoning);
        if (reasoning && reasoning.length > 0) {
          parts.push({ type: "thinking", thinking: reasoning });
        }
        const text = asString(rawMsg.content);
        if (text && text.length > 0) {
          parts.push({ type: "text", text });
        }
        const rawToolCalls = asArray(rawMsg.tool_calls);
        if (rawToolCalls) {
          rawToolCalls.forEach((rawTc, idx) => {
            if (!isRecord(rawTc)) {
              return;
            }
            const fn = isRecord(rawTc.function) ? rawTc.function : undefined;
            const id = asString(rawTc.id) ?? `call_${idx}`;
            const name = asString(fn?.name) ?? "";
            const argsJson = asString(fn?.arguments) ?? "{}";
            const parsed = safeParseToolArguments(argsJson);
            parts.push({
              type: "tool_call",
              id,
              name,
              argumentsJson: parsed.repairedJson,
              arguments: parsed.parsed,
            });
          });
        }
        messages.push({ role: "assistant", content: parts });
        continue;
      }

      // User message.
      const parts: ContentPart[] = [];
      if (typeof rawMsg.content === "string") {
        parts.push({ type: "text", text: rawMsg.content });
      } else if (Array.isArray(rawMsg.content)) {
        for (const item of rawMsg.content) {
          if (!isRecord(item)) {
            continue;
          }
          if (item.type === "text" && typeof item.text === "string") {
            parts.push({ type: "text", text: item.text });
          } else if (item.type === "image_url" && isRecord(item.image_url)) {
            const url = asString(item.image_url.url);
            if (url) {
              parts.push(parseInboundImageUrl(url, asString(item.image_url.detail)));
            }
          }
        }
      }
      messages.push({ role: "user", content: parts });
    }

    const tools: ToolDefinition[] = [];
    const rawTools = asArray(body.tools);
    if (rawTools) {
      for (const rawTool of rawTools) {
        if (!isRecord(rawTool) || !isRecord(rawTool.function)) {
          continue;
        }
        const fn = rawTool.function;
        const name = asString(fn.name);
        if (!name) {
          continue;
        }
        tools.push({
          name,
          description: asString(fn.description) ?? "",
          parameters: isRecord(fn.parameters)
            ? (fn.parameters as JsonSchema)
            : { type: "object", properties: {} },
          ...(asBoolean(fn.strict) !== undefined ? { strict: asBoolean(fn.strict) } : {}),
        });
      }
    }

    const stopRaw = body.stop;
    const stopSequences =
      typeof stopRaw === "string"
        ? [stopRaw]
        : asArray(stopRaw)?.filter((s): s is string => typeof s === "string");

    const maxOutputTokens =
      asNumber(body.max_completion_tokens) ?? asNumber(body.max_tokens);
    const temperature = asNumber(body.temperature);
    const topP = asNumber(body.top_p);
    const toolChoice = parseInboundToolChoice(body.tool_choice);
    const reasoningEffort = parseReasoningEffort(body.reasoning_effort);
    const stream = asBoolean(body.stream) ?? meta?.stream;

    return {
      model,
      ...(systemParts.length > 0 ? { system: systemParts } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice !== undefined ? { toolChoice } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(topP !== undefined ? { topP } : {}),
      ...(stopSequences && stopSequences.length > 0 ? { stopSequences } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(stream !== undefined ? { stream } : {}),
    };
  },

  async *encodeStream(
    events: AsyncIterable<StreamEvent>,
    meta: OutboundEncodeMeta,
  ): AsyncIterable<SseEvent> {
    const created = Math.floor(Date.now() / 1000);
    const toolIndices = new Map<string, number>();
    let nextToolIndex = 0;
    let latestUsage: TokenUsage | undefined;
    let sentRole = false;

    const makeChunk = (
      delta: Record<string, unknown>,
      finishReason: string | null = null,
    ): SseEvent => ({
      data: JSON.stringify({
        id: meta.responseId,
        object: "chat.completion.chunk",
        created,
        model: meta.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      }),
    });

    for await (const event of events) {
      switch (event.type) {
        case "thinking_delta": {
          if (event.thinking.length === 0) {
            break;
          }
          const delta: Record<string, unknown> = { reasoning_content: event.thinking };
          if (!sentRole) {
            delta.role = "assistant";
            sentRole = true;
          }
          yield makeChunk(delta);
          break;
        }
        case "text_delta": {
          if (event.text.length === 0) {
            break;
          }
          const delta: Record<string, unknown> = { content: event.text };
          if (!sentRole) {
            delta.role = "assistant";
            sentRole = true;
          }
          yield makeChunk(delta);
          break;
        }
        case "tool_call_start": {
          const idx = event.index ?? nextToolIndex;
          nextToolIndex = Math.max(nextToolIndex, idx + 1);
          toolIndices.set(event.id, idx);
          const delta: Record<string, unknown> = {
            tool_calls: [
              {
                index: idx,
                id: event.id,
                type: "function",
                function: { name: event.name, arguments: "" },
              },
            ],
          };
          if (!sentRole) {
            delta.role = "assistant";
            sentRole = true;
          }
          yield makeChunk(delta);
          break;
        }
        case "tool_call_delta": {
          const idx = event.index ?? toolIndices.get(event.id) ?? 0;
          yield makeChunk({
            tool_calls: [
              {
                index: idx,
                function: { arguments: event.argumentsDelta },
              },
            ],
          });
          break;
        }
        case "usage": {
          latestUsage = event.usage;
          break;
        }
        case "done": {
          const usage = event.usage ?? latestUsage;
          yield makeChunk({}, mapStopReasonToFinishReason(event.stopReason));
          if (usage) {
            yield {
              data: JSON.stringify({
                id: meta.responseId,
                object: "chat.completion.chunk",
                created,
                model: meta.model,
                choices: [],
                usage: {
                  prompt_tokens: usage.input,
                  completion_tokens: usage.output,
                  total_tokens: usage.input + usage.output,
                  prompt_tokens_details: { cached_tokens: usage.cacheRead },
                  completion_tokens_details: { reasoning_tokens: usage.reasoningTokens },
                },
              }),
            };
          }
          yield { data: "[DONE]" };
          return;
        }
        case "error": {
          yield {
            data: JSON.stringify({
              error: {
                message: event.error.message,
                type: "server_error",
                code: event.error.code,
              },
            }),
          };
          yield { data: "[DONE]" };
          return;
        }
        case "route_selected":
        case "tool_call_end":
          break;
      }
    }

    yield { data: "[DONE]" };
  },

  encodeJsonResponse(
    response: CollectedResponse,
    meta: OutboundEncodeMeta,
  ): Record<string, unknown> {
    const toolCalls = response.toolCalls.map((tc: ToolCallPart) => ({
      id: tc.id,
      type: "function",
      function: { name: tc.name, arguments: tc.argumentsJson },
    }));

    const message: Record<string, unknown> = {
      role: "assistant",
      content: response.text.length > 0 ? response.text : toolCalls.length > 0 ? null : "",
    };
    if (response.thinking.length > 0) {
      message.reasoning_content = response.thinking;
    }
    if (toolCalls.length > 0) {
      message.tool_calls = toolCalls;
    }

    return {
      id: response.responseId ?? meta.responseId,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: response.model ?? meta.model,
      choices: [
        {
          index: 0,
          message,
          finish_reason: mapStopReasonToFinishReason(response.stopReason),
        },
      ],
      usage: {
        prompt_tokens: response.usage.input,
        completion_tokens: response.usage.output,
        total_tokens: response.usage.input + response.usage.output,
        prompt_tokens_details: { cached_tokens: response.usage.cacheRead },
        completion_tokens_details: { reasoning_tokens: response.usage.reasoningTokens },
      },
    };
  },
};
