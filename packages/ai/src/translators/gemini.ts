/**
 * Bidirectional Gemini (`/v1beta/models/{model}:streamGenerateContent?alt=sse`)
 * protocol translator.
 *
 * Supports SSE streaming, `thought` parts (+ signatures), `functionCall` /
 * `functionResponse` parts, `cachedContentTokenCount`, `thoughtsTokenCount`,
 * and full inbound gateway request/response translation.
 */

import {
  createTokenUsage,
  estimateUsageCostUsd,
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
  type TextPart,
  type TokenUsage,
  type ToolChoice,
  type ToolDefinition,
  type ToolResultPart,
} from "../ir.js";
import {
  inferModelCapabilities,
  resolveGemini25ThinkingBudget,
  toGeminiThinkingLevel,
  resolveWireEffort,
} from "../model-capabilities.js";
import type { SseEvent } from "../sse.js";
import { messagesWithToolResults } from "./tool-results.js";
import {
  asArray,
  asBoolean,
  asNumber,
  asString,
  budgetTokensToReasoningEffort,
  isRecord,
  reasoningEffortToBudgetTokens,
  sanitizeToolParameterSchema,
  stripTrailingSlashes,
  type DecodeStreamContext,
  type EndpointAuthContext,
  type InboundDecodeMeta,
  type OutboundEncodeMeta,
  type OutboundHttpRequest,
  type ProtocolTranslator,
} from "./types.js";

function resolveGeminiUrl(baseUrl: string, model: string, stream: boolean): string {
  const cleanBase = stripTrailingSlashes(baseUrl);
  const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  if (cleanBase.includes(":streamGenerateContent") || cleanBase.includes(":generateContent")) {
    return cleanBase;
  }
  const normalizedModel = model.startsWith("models/") ? model.slice("models/".length) : model;
  const encodedModel = encodeURIComponent(normalizedModel);
  if (cleanBase.endsWith("/v1beta")) {
    return `${cleanBase}/models/${encodedModel}:${action}`;
  }
  return `${cleanBase}/v1beta/models/${encodedModel}:${action}`;
}

function mapGeminiFinishReason(reason: string | undefined, sawToolCalls: boolean): StopReason {
  switch (reason) {
    case "MAX_TOKENS":
      return "max_tokens";
    case "SAFETY":
    case "RECITATION":
    case "PROHIBITED_CONTENT":
    case "BLOCKLIST":
      return "content_filter";
    case "STOP":
    default:
      return sawToolCalls ? "tool_use" : "end_turn";
  }
}

function mapIrStopReasonToGemini(reason: StopReason): string {
  switch (reason) {
    case "max_tokens":
      return "MAX_TOKENS";
    case "content_filter":
      return "SAFETY";
    default:
      return "STOP";
  }
}

function parseGeminiUsage(raw: unknown, ctx?: DecodeStreamContext): TokenUsage | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const input = asNumber(raw.promptTokenCount) ?? 0;
  const output = asNumber(raw.candidatesTokenCount) ?? 0;
  const cacheRead = asNumber(raw.cachedContentTokenCount) ?? 0;
  const reasoningTokens = asNumber(raw.thoughtsTokenCount) ?? 0;
  // Gemini `candidatesTokenCount` excludes `thoughtsTokenCount`; bill both at output rate.
  const estimatedCostUsd = ctx?.pricing
    ? estimateUsageCostUsd(
        { input, output: output + reasoningTokens, cacheRead, cacheWrite: 0 },
        ctx.pricing,
      )
    : undefined;

  return createTokenUsage(
    {
      input,
      output,
      cacheRead,
      cacheWrite: 0,
      reasoningTokens,
      ...(estimatedCostUsd !== undefined ? { estimatedCostUsd } : {}),
    },
    ctx?.pricing,
  );
}

function buildGeminiUsageMetadata(usage: TokenUsage): Record<string, unknown> {
  return {
    promptTokenCount: usage.input,
    candidatesTokenCount: usage.output,
    cachedContentTokenCount: usage.cacheRead,
    thoughtsTokenCount: usage.reasoningTokens,
    totalTokenCount: usage.input + usage.output + usage.reasoningTokens,
  };
}

// A signature belongs to the enclosing part, even when only one of several calls is signed.
function partSignature(value: unknown): { thoughtSignature?: string } {
  return typeof value === "string" ? { thoughtSignature: value } : {};
}

function encodeFunctionResponse(result: ToolResultPart, name: string): Record<string, unknown> {
  const parts: Record<string, unknown>[] = [];
  // FunctionResponse.parts carries media only. References retain its position among text blocks.
  const output = typeof result.content === "string" ? result.content : result.content.map((part) => {
    if (part.type === "text") return part.text;
    const displayName = `${result.toolCallId}-image-${parts.length + 1}`;
    const { source } = part;
    parts.push(source.type === "base64"
      ? { inlineData: { displayName, mimeType: source.mediaType, data: source.data } }
      : { fileData: { displayName, fileUri: source.url } });
    return { $ref: displayName };
  });
  return {
    id: result.toolCallId,
    name,
    response: result.isError ? { error: output } : { result: output },
    ...(parts.length ? { parts } : {}),
  };
}

function decodeFunctionContent(response: Record<string, unknown>): ToolResultPart["content"] {
  const resp = response.response;
  const output = isRecord(resp) ? resp.error ?? resp.result : resp;
  const images = new Map<string, ImagePart>();
  for (const part of asArray(response.parts) ?? []) {
    if (!isRecord(part)) continue;
    const media = isRecord(part.inlineData) ? part.inlineData : part.fileData;
    if (!isRecord(media)) continue;
    const mediaType = asString(media.mimeType);
    if (mediaType && !mediaType.startsWith("image/")) continue;
    const label = asString(media.displayName) ?? `#${images.size}`;
    if (mediaType && typeof media.data === "string") {
      images.set(label, { type: "image", source: { type: "base64", mediaType, data: media.data } });
    } else if (typeof media.fileUri === "string") {
      images.set(label, { type: "image", source: { type: "url", url: media.fileUri } });
    }
  }
  const text = asString(output) ?? JSON.stringify(resp ?? "");
  if (!images.size) return text;
  const content: (TextPart | ImagePart)[] = [];
  if (Array.isArray(output) && output.some((item) => isRecord(item) && typeof item.$ref === "string")) {
    for (const item of output) {
      const ref = isRecord(item) ? asString(item.$ref) : undefined;
      const image = ref && images.get(ref);
      if (image) {
        content.push(image);
        images.delete(ref);
      } else {
        content.push({ type: "text", text: asString(item) ?? JSON.stringify(item) });
      }
    }
  } else if (text) {
    content.push({ type: "text", text });
  }
  // Other clients may provide media without using $ref in the JSON response.
  content.push(...images.values());
  return content;
}

function encodeContents(req: GenerationRequest, model: string): Record<string, unknown>[] {
  const contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }> = [];
  const callIdToName = new Map<string, string>();
  // Before Gemini 3 images must be ordinary parts after the function responses.
  const legacy = /(?:^|\/)gemini-(?:1|2)(?:[.-]|$)/i.test(model);
  for (const msg of messagesWithToolResults(req, legacy ? "gemini-legacy" : "gemini")) {
    const role: "user" | "model" = msg.role === "assistant" ? "model" : "user";
    const parts: Record<string, unknown>[] = [];

    for (const part of msg.content) {
      if (part.type === "text") {
        const entry: Record<string, unknown> = { text: part.text };
        if (part.thoughtSignature !== undefined) {
          entry.thoughtSignature = part.thoughtSignature;
        }
        parts.push(entry);
      } else if (part.type === "thinking") {
        const entry: Record<string, unknown> = { text: part.thinking, thought: true };
        if (part.signature !== undefined) {
          entry.thoughtSignature = part.signature;
        }
        parts.push(entry);
      } else if (part.type === "image") {
        if (part.source.type === "base64") {
          parts.push({
            inlineData: {
              mimeType: part.source.mediaType,
              data: part.source.data,
            },
          });
        } else {
          parts.push({
            fileData: {
              mimeType: "image/jpeg",
              fileUri: part.source.url,
            },
          });
        }
      } else if (part.type === "tool_call") {
        callIdToName.set(part.id, part.name);
        const args = part.arguments ?? safeParseToolArguments(part.argumentsJson).parsed;
        parts.push({
          functionCall: { id: part.id, name: part.name, args },
          ...partSignature(part.thoughtSignature),
        });
      } else if (part.type === "tool_result") {
        const resolvedName =
          part.name ?? callIdToName.get(part.toolCallId) ?? msg.name ?? "tool";
        parts.push({ functionResponse: encodeFunctionResponse(part, resolvedName) });
      }
    }

    if (parts.length > 0) {
      const prev = contents[contents.length - 1];
      if (prev && prev.role === role) {
        prev.parts.push(...parts);
      } else {
        contents.push({ role, parts });
      }
    }
  }

  return contents;
}

export const geminiTranslator: ProtocolTranslator = {
  dialect: "gemini",

  encodeRequest(req: GenerationRequest, ctx: EndpointAuthContext): OutboundHttpRequest {
    const stream = req.stream ?? true;
    const url = resolveGeminiUrl(ctx.baseUrl, ctx.model, stream);
    const useOAuthBearer =
      Boolean(ctx.apiKey) &&
      (ctx.apiKey!.trim().startsWith("ya29.") ||
        ctx.headers?.["x-zenshi-auth-mode"] === "oauth");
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
      accept: stream ? "text/event-stream" : "application/json",
      ...cleanedCustomHeaders,
    };
    if (ctx.apiKey) {
      if (useOAuthBearer) {
        headers["authorization"] = `Bearer ${ctx.apiKey.trim()}`;
      } else {
        headers["x-goog-api-key"] = ctx.apiKey;
      }
    }

    const body: Record<string, unknown> = {
      contents: encodeContents(req, ctx.model),
    };

    const systemParts = normalizeSystemParts(req);
    if (systemParts.length > 0) {
      body.systemInstruction = {
        parts: systemParts.map((p) => ({ text: p.text })),
      };
    }

    if (req.tools && req.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: req.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            parameters: sanitizeToolParameterSchema(tool.parameters, {
              compatMode: useCompatFallback,
            }),
          })),
        },
      ];
    }

    if (req.toolChoice !== undefined) {
      if (req.toolChoice === "auto") {
        body.toolConfig = { functionCallingConfig: { mode: "AUTO" } };
      } else if (req.toolChoice === "none") {
        body.toolConfig = { functionCallingConfig: { mode: "NONE" } };
      } else if (req.toolChoice === "required") {
        body.toolConfig = { functionCallingConfig: { mode: "ANY" } };
      } else {
        body.toolConfig = {
          functionCallingConfig: {
            mode: "ANY",
            allowedFunctionNames: [req.toolChoice.name],
          },
        };
      }
    }

    const caps = inferModelCapabilities(ctx.model, ctx.baseUrl, "gemini");
    const effectiveEffort: ReasoningEffort | undefined = req.persistentReasoning
      ? "max"
      : req.reasoningEffort;
    const generationConfig: Record<string, unknown> = {};
    if (req.maxOutputTokens !== undefined) {
      generationConfig.maxOutputTokens = req.maxOutputTokens;
    } else if (caps.geminiThinkingMode !== "none" && effectiveEffort !== "none") {
      generationConfig.maxOutputTokens = caps.defaultMaxOutputTokens;
    }
    if (req.temperature !== undefined && !caps.geminiDeprecatedSampling) {
      generationConfig.temperature = req.temperature;
    }
    if (req.topP !== undefined && !caps.geminiDeprecatedSampling) {
      generationConfig.topP = req.topP;
    }
    if (req.stopSequences && req.stopSequences.length > 0) {
      generationConfig.stopSequences = [...req.stopSequences];
    }
    if (req.reasoningBudgetTokens !== undefined && req.reasoningBudgetTokens > 0) {
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingBudget: Math.floor(req.reasoningBudgetTokens),
      };
    } else if (caps.geminiThinkingMode === "level") {
      const level = toGeminiThinkingLevel(resolveWireEffort(effectiveEffort, ctx, "gemini"));
      if (level) {
        generationConfig.thinkingConfig = {
          includeThoughts: true,
          thinkingLevel: level,
        };
      } else if (effectiveEffort === "none") {
        generationConfig.thinkingConfig = {
          includeThoughts: false,
          thinkingLevel: caps.geminiSupportsMinimalLevel ? "MINIMAL" : "LOW",
        };
      }
    } else if (caps.geminiThinkingMode === "budget") {
      const thinkingBudget = resolveGemini25ThinkingBudget(
        ctx.model,
        effectiveEffort,
        req.reasoningBudgetTokens,
      );
      if (thinkingBudget !== undefined) {
        generationConfig.thinkingConfig =
          thinkingBudget > 0
            ? { includeThoughts: true, thinkingBudget }
            : { thinkingBudget: 0 };
      }
    }
    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }

    return { url, method: "POST", headers, body };
  },

  async *decodeStream(
    sseEvents: AsyncIterable<SseEvent>,
    ctx?: DecodeStreamContext,
  ): AsyncIterable<StreamEvent> {
    let responseId: string | undefined;
    let model = ctx?.model;
    let finishReason: string | undefined;
    let latestUsage: TokenUsage | undefined;
    let sawToolCalls = false;
    let toolCallCounter = 0;

    for await (const sse of sseEvents) {
      const raw = sse.data.trim();
      if (raw.length === 0 || raw === "[DONE]") {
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

      if (isRecord(payload.error)) {
        yield {
          type: "error",
          error: {
            code: String(payload.error.status ?? payload.error.code ?? "GEMINI_ERROR"),
            message: asString(payload.error.message) ?? "Upstream Gemini stream error",
            retryable: false,
          },
        };
        return;
      }

      responseId = asString(payload.responseId) ?? responseId;
      model = asString(payload.modelVersion) ?? model;

      const candidates = asArray(payload.candidates);
      const candidate =
        candidates && candidates.length > 0 && isRecord(candidates[0])
          ? candidates[0]
          : undefined;

      if (candidate) {
        const content = isRecord(candidate.content) ? candidate.content : undefined;
        const parts = asArray(content?.parts) ?? [];
        for (const part of parts) {
          if (!isRecord(part)) {
            continue;
          }

          if (part.thought === true) {
            const thinking = asString(part.text) ?? "";
            const signature = asString(part.thoughtSignature);
            if (thinking.length > 0 || signature !== undefined) {
              yield {
                type: "thinking_delta",
                thinking,
                ...(signature !== undefined ? { signature } : {}),
              };
            }
          } else if (typeof part.text === "string") {
            const textSig = asString(part.thoughtSignature);
            if (part.text.length > 0 || textSig !== undefined) {
              yield {
                type: "text_delta",
                text: part.text,
                ...(textSig !== undefined ? { thoughtSignature: textSig } : {}),
              };
            }
          }

          if (isRecord(part.functionCall)) {
            sawToolCalls = true;
            const index = toolCallCounter;
            toolCallCounter += 1;
            const id = asString(part.functionCall.id) ?? `call_gemini_${index}`;
            const name = asString(part.functionCall.name) ?? "";
            const argsJson = JSON.stringify(part.functionCall.args ?? {});
            const parsed = safeParseToolArguments(argsJson);

            yield { type: "tool_call_start", id, name, index };
            yield { type: "tool_call_delta", id, argumentsDelta: argsJson, index };
            yield {
              type: "tool_call_end",
              id,
              name,
              argumentsJson: parsed.repairedJson,
              arguments: parsed.parsed,
              ...partSignature(part.thoughtSignature),
              ...(parsed.parseError !== undefined ? { parseError: parsed.parseError } : {}),
              index,
            };
          }
        }

        const candidateFinish = asString(candidate.finishReason);
        if (candidateFinish) {
          finishReason = candidateFinish;
        }
      }

      const usage = parseGeminiUsage(payload.usageMetadata, ctx);
      if (usage) {
        latestUsage = usage;
      }
    }

    if (latestUsage) {
      yield { type: "usage", usage: latestUsage };
    }

    if (finishReason === undefined) {
      yield {
        type: "error",
        error: {
          code: "STREAM_TRUNCATED",
          message: "Upstream gemini stream ended unexpectedly before finishReason",
          retryable: true,
        },
      };
      return;
    }

    yield {
      type: "done",
      stopReason: mapGeminiFinishReason(finishReason, sawToolCalls),
      ...(latestUsage ? { usage: latestUsage } : {}),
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
    const responseId = asString(body.responseId);
    const model = asString(body.modelVersion) ?? ctx?.model;
    const candidates = asArray(body.candidates);
    const candidate = candidates && isRecord(candidates[0]) ? candidates[0] : undefined;
    let sawToolCalls = false;
    let toolIdx = 0;

    if (candidate && isRecord(candidate.content)) {
      const parts = asArray(candidate.content.parts) ?? [];
      for (const part of parts) {
        if (!isRecord(part)) {
          continue;
        }
        if (part.thought === true) {
          const thinking = asString(part.text) ?? "";
          const signature = asString(part.thoughtSignature);
          if (thinking.length > 0 || signature !== undefined) {
            events.push({
              type: "thinking_delta",
              thinking,
              ...(signature !== undefined ? { signature } : {}),
            });
          }
        } else if (typeof part.text === "string" && part.text.length > 0) {
          events.push({ type: "text_delta", text: part.text });
        }
        if (isRecord(part.functionCall)) {
          sawToolCalls = true;
          const idx = toolIdx;
          toolIdx += 1;
          const id = asString(part.functionCall.id) ?? `call_gemini_${idx}`;
          const name = asString(part.functionCall.name) ?? "";
          const argsJson = JSON.stringify(part.functionCall.args ?? {});
          const parsed = safeParseToolArguments(argsJson);
          events.push({ type: "tool_call_start", id, name, index: idx });
          events.push({ type: "tool_call_delta", id, argumentsDelta: argsJson, index: idx });
          events.push({
            type: "tool_call_end",
            id,
            name,
            argumentsJson: parsed.repairedJson,
            arguments: parsed.parsed,
            ...partSignature(part.thoughtSignature),
            index: idx,
          });
        }
      }
    }

    const usage = parseGeminiUsage(body.usageMetadata, ctx);
    if (usage) {
      events.push({ type: "usage", usage });
    }

    events.push({
      type: "done",
      stopReason: mapGeminiFinishReason(asString(candidate?.finishReason), sawToolCalls),
      ...(usage ? { usage } : {}),
      ...(responseId ? { responseId } : {}),
      ...(model ? { model } : {}),
    });
    return events;
  },

  decodeRequest(body: unknown, meta?: InboundDecodeMeta): GenerationRequest {
    if (!isRecord(body)) {
      throw new Error("Gemini request body must be a JSON object");
    }

    const model = meta?.model ?? asString(body.model) ?? "default";
    const sysObj = isRecord(body.systemInstruction)
      ? body.systemInstruction
      : isRecord(body.system_instruction)
        ? body.system_instruction
        : undefined;
    const sysParts = asArray(sysObj?.parts)
      ?.filter((p): p is Record<string, unknown> => isRecord(p) && typeof p.text === "string")
      .map((p) => ({ type: "text" as const, text: p.text as string }));

    const messages: Message[] = [];
    const rawContents = asArray(body.contents) ?? [];
    const openCalls = new Map<string, string[]>();
    let fnCounter = 0;

    for (const rawContent of rawContents) {
      if (!isRecord(rawContent)) {
        continue;
      }
      const rawRole = asString(rawContent.role);
      const role = rawRole === "model" ? "assistant" : "user";
      const parts: ContentPart[] = [];
      let hasOnlyToolResults = true;

      for (const rawPart of asArray(rawContent.parts) ?? []) {
        if (!isRecord(rawPart)) {
          continue;
        }
        if (rawPart.thought === true) {
          hasOnlyToolResults = false;
          const signature = asString(rawPart.thoughtSignature);
          parts.push({
            type: "thinking",
            thinking: asString(rawPart.text) ?? "",
            ...(signature !== undefined ? { signature } : {}),
          });
        } else if (typeof rawPart.text === "string") {
          hasOnlyToolResults = false;
          parts.push({ type: "text", text: rawPart.text, ...partSignature(rawPart.thoughtSignature) });
        } else if (isRecord(rawPart.inlineData)) {
          hasOnlyToolResults = false;
          parts.push({
            type: "image",
            source: {
              type: "base64",
              mediaType: asString(rawPart.inlineData.mimeType) ?? "image/png",
              data: asString(rawPart.inlineData.data) ?? "",
            },
          });
        } else if (isRecord(rawPart.fileData) && typeof rawPart.fileData.fileUri === "string" &&
          asString(rawPart.fileData.mimeType)?.startsWith("image/")) {
          hasOnlyToolResults = false;
          parts.push({ type: "image", source: { type: "url", url: rawPart.fileData.fileUri } });
        } else if (isRecord(rawPart.functionCall)) {
          hasOnlyToolResults = false;
          const id = asString(rawPart.functionCall.id) ?? `call_gemini_${fnCounter}`;
          fnCounter += 1;
          const name = asString(rawPart.functionCall.name) ?? "";
          const pending = openCalls.get(name) ?? [];
          pending.push(id);
          openCalls.set(name, pending);
          const argsJson = JSON.stringify(rawPart.functionCall.args ?? {});
          const parsed = safeParseToolArguments(argsJson);
          parts.push({
            type: "tool_call",
            id,
            name,
            argumentsJson: parsed.repairedJson,
            arguments: parsed.parsed,
            ...partSignature(rawPart.thoughtSignature),
          });
        } else if (isRecord(rawPart.functionResponse)) {
          const name = asString(rawPart.functionResponse.name) ?? "tool";
          const pending = openCalls.get(name) ?? [];
          const id = asString(rawPart.functionResponse.id) ?? pending[0] ?? `call_gemini_${name}`;
          const index = pending.indexOf(id);
          if (index >= 0) pending.splice(index, 1);
          const resp = rawPart.functionResponse.response;
          const isError = isRecord(resp) && resp.error !== undefined;
          const content = decodeFunctionContent(rawPart.functionResponse);
          parts.push({
            type: "tool_result",
            toolCallId: id,
            name,
            content,
            ...(isError ? { isError: true } : {}),
          });
        }
      }

      if (parts.length > 0) {
        messages.push({
          role: role === "user" && hasOnlyToolResults ? "tool" : role,
          content: parts,
        });
      }
    }

    const tools: ToolDefinition[] = [];
    for (const rawToolGroup of asArray(body.tools) ?? []) {
      if (!isRecord(rawToolGroup)) {
        continue;
      }
      const decls =
        asArray(rawToolGroup.functionDeclarations) ??
        asArray(rawToolGroup.function_declarations) ??
        [];
      for (const decl of decls) {
        if (!isRecord(decl)) {
          continue;
        }
        const name = asString(decl.name);
        if (!name) {
          continue;
        }
        tools.push({
          name,
          description: asString(decl.description) ?? "",
          parameters: isRecord(decl.parameters)
            ? (decl.parameters as JsonSchema)
            : { type: "object", properties: {} },
        });
      }
    }

    let toolChoice: ToolChoice | undefined;
    const toolConfig = isRecord(body.toolConfig) ? body.toolConfig : undefined;
    const fcc = isRecord(toolConfig?.functionCallingConfig)
      ? toolConfig.functionCallingConfig
      : undefined;
    if (fcc) {
      const mode = asString(fcc.mode);
      const allowed = asArray(fcc.allowedFunctionNames);
      if (mode === "NONE") {
        toolChoice = "none";
      } else if (mode === "ANY") {
        const firstAllowed = allowed && typeof allowed[0] === "string" ? allowed[0] : undefined;
        toolChoice = firstAllowed ? { type: "tool", name: firstAllowed } : "required";
      } else if (mode === "AUTO") {
        toolChoice = "auto";
      }
    }

    const genConfig = isRecord(body.generationConfig) ? body.generationConfig : undefined;
    const thinkingCfg = isRecord(genConfig?.thinkingConfig)
      ? genConfig.thinkingConfig
      : undefined;
    const reasoningBudgetTokens = asNumber(thinkingCfg?.thinkingBudget);
    const reasoningEffort =
      budgetTokensToReasoningEffort(reasoningBudgetTokens) ??
      (asBoolean(thinkingCfg?.includeThoughts) ? "medium" : undefined);

    const maxOutputTokens = asNumber(genConfig?.maxOutputTokens);
    const temperature = asNumber(genConfig?.temperature);
    const topP = asNumber(genConfig?.topP);
    const stopSequences = asArray(genConfig?.stopSequences)?.filter(
      (s): s is string => typeof s === "string",
    );

    return {
      model,
      ...(sysParts && sysParts.length > 0 ? { system: sysParts } : {}),
      messages,
      ...(tools.length > 0 ? { tools } : {}),
      ...(toolChoice !== undefined ? { toolChoice } : {}),
      ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
      ...(temperature !== undefined ? { temperature } : {}),
      ...(topP !== undefined ? { topP } : {}),
      ...(stopSequences && stopSequences.length > 0 ? { stopSequences } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
      ...(reasoningBudgetTokens !== undefined ? { reasoningBudgetTokens } : {}),
      ...(meta?.stream !== undefined ? { stream: meta.stream } : {}),
    };
  },

  async *encodeStream(
    events: AsyncIterable<StreamEvent>,
    meta: OutboundEncodeMeta,
  ): AsyncIterable<SseEvent> {
    let latestUsage: TokenUsage | undefined;

    for await (const event of events) {
      switch (event.type) {
        case "thinking_delta": {
          if (event.thinking.length === 0 && event.signature === undefined) {
            break;
          }
          const part: Record<string, unknown> = { text: event.thinking, thought: true };
          if (event.signature !== undefined) {
            part.thoughtSignature = event.signature;
          }
          yield {
            data: JSON.stringify({
              responseId: meta.responseId,
              modelVersion: meta.model,
              candidates: [{ index: 0, content: { role: "model", parts: [part] } }],
            }),
          };
          break;
        }

        case "text_delta": {
          if (event.text.length === 0) {
            break;
          }
          yield {
            data: JSON.stringify({
              responseId: meta.responseId,
              modelVersion: meta.model,
              candidates: [{ index: 0, content: { role: "model", parts: [{ text: event.text }] } }],
            }),
          };
          break;
        }

        case "tool_call_end": {
          yield {
            data: JSON.stringify({
              responseId: meta.responseId,
              modelVersion: meta.model,
              candidates: [
                {
                  index: 0,
                  content: {
                    role: "model",
                    parts: [
                      {
                        functionCall: {
                          id: event.id,
                          name: event.name,
                          args: event.arguments,
                        },
                        ...partSignature(event.thoughtSignature),
                      },
                    ],
                  },
                },
              ],
            }),
          };
          break;
        }

        case "usage": {
          latestUsage = event.usage;
          break;
        }

        case "done": {
          const usage = event.usage ?? latestUsage;
          yield {
            data: JSON.stringify({
              responseId: meta.responseId,
              modelVersion: meta.model,
              candidates: [
                {
                  index: 0,
                  content: { role: "model", parts: [] },
                  finishReason: mapIrStopReasonToGemini(event.stopReason),
                },
              ],
              ...(usage ? { usageMetadata: buildGeminiUsageMetadata(usage) } : {}),
            }),
          };
          return;
        }

        case "error": {
          yield {
            data: JSON.stringify({
              error: {
                code: event.error.statusCode ?? 500,
                status: event.error.code,
                message: event.error.message,
              },
            }),
          };
          return;
        }

        case "route_selected":
        case "tool_call_start":
        case "tool_call_delta":
          break;
      }
    }
  },

  encodeJsonResponse(
    response: CollectedResponse,
    meta: OutboundEncodeMeta,
  ): Record<string, unknown> {
    const parts: Record<string, unknown>[] = [];
    if (response.thinking.length > 0 || response.thinkingSignature !== undefined) {
      parts.push({
        text: response.thinking,
        thought: true,
        ...(response.thinkingSignature !== undefined
          ? { thoughtSignature: response.thinkingSignature }
          : {}),
      });
    }
    if (response.text.length > 0) {
      parts.push({ text: response.text });
    }
    for (const tc of response.toolCalls) {
      parts.push({
        functionCall: {
          id: tc.id,
          name: tc.name,
          args: tc.arguments ?? safeParseToolArguments(tc.argumentsJson).parsed,
        },
        ...partSignature(tc.thoughtSignature),
      });
    }

    return {
      responseId: response.responseId ?? meta.responseId,
      modelVersion: response.model ?? meta.model,
      candidates: [
        {
          index: 0,
          content: { role: "model", parts },
          finishReason: mapIrStopReasonToGemini(response.stopReason),
        },
      ],
      usageMetadata: buildGeminiUsageMetadata(response.usage),
    };
  },
};
