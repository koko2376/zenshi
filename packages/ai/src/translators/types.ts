/**
 * Shared interfaces and type-safe helpers for Zenshi protocol translators.
 */

import type {
  CollectedResponse,
  GenerationRequest,
  ImagePart,
  ModelPricing,
  ProtocolDialect,
  ReasoningEffort,
  StreamEvent,
} from "../ir.js";
import type { SseEvent } from "../sse.js";

export interface OutboundHttpRequest {
  readonly url: string;
  readonly method: "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Record<string, unknown>;
}

export interface EndpointAuthContext {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly model: string;
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  /** A different optional field was rejected. Keep the selected effort during that retry. */
  readonly preserveReasoningOnCompat?: boolean;
  /** Trusted issuer and wire model for stateless Responses replay. */
  readonly responsesScope?: string;
  /** The endpoint explicitly refused the encrypted-content include option. */
  readonly omitEncryptedReasoning?: boolean;
  /** The endpoint rejected previous Responses reasoning items. */
  readonly omitReasoningReplay?: boolean;
  readonly pricing?: ModelPricing;
}

export interface DecodeStreamContext {
  readonly model?: string;
  readonly pricing?: ModelPricing;
  readonly responsesScope?: string;
  /** Direct translator callers may supply the endpoint instead of a router scope. */
  readonly baseUrl?: string;
}

export interface InboundDecodeMeta {
  readonly model?: string;
  readonly stream?: boolean;
  /** Only the gateway can attest the issuer of a previously returned item. */
  readonly resolveReasoningScope?: (encryptedContent: string) => string | undefined;
}

export interface OutboundEncodeMeta {
  readonly model: string;
  readonly responseId: string;
  /** Local Responses client explicitly requested reasoning.encrypted_content. */
  readonly includeEncryptedReasoning?: boolean;
}

/**
 * Bidirectional protocol translator bridging a wire dialect and Zenshi's unified IR.
 *
 * Outbound methods (`encodeRequest`, `decodeStream`, `decodeJsonResponse`) talk to
 * upstream LLM providers; inbound methods (`decodeRequest`, `encodeStream`,
 * `encodeJsonResponse`) serve local gateway clients in that dialect.
 */
export interface ProtocolTranslator {
  readonly dialect: ProtocolDialect;

  encodeRequest(req: GenerationRequest, ctx: EndpointAuthContext): OutboundHttpRequest;

  decodeStream(
    sseEvents: AsyncIterable<SseEvent>,
    ctx?: DecodeStreamContext,
  ): AsyncIterable<StreamEvent>;

  decodeJsonResponse(body: unknown, ctx?: DecodeStreamContext): StreamEvent[];

  decodeRequest(body: unknown, meta?: InboundDecodeMeta): GenerationRequest;

  encodeStream(
    events: AsyncIterable<StreamEvent>,
    meta: OutboundEncodeMeta,
  ): AsyncIterable<SseEvent>;

  encodeJsonResponse(
    response: CollectedResponse,
    meta: OutboundEncodeMeta,
  ): Record<string, unknown>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function asArray(value: unknown): readonly unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

export function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Resolve a provider endpoint URL without duplicating version prefixes or paths.
 *
 * Examples:
 * - `resolveApiUrl("http://127.0.0.1:8080", "/v1", "/chat/completions")`
 *   -> `"http://127.0.0.1:8080/v1/chat/completions"`
 * - `resolveApiUrl("http://127.0.0.1:8080/v1", "/v1", "/chat/completions")`
 *   -> `"http://127.0.0.1:8080/v1/chat/completions"`
 * - `resolveApiUrl("http://127.0.0.1:8080/v1/chat/completions", "/v1", "/chat/completions")`
 *   -> `"http://127.0.0.1:8080/v1/chat/completions"`
 */
export function resolveApiUrl(
  baseUrl: string,
  versionPrefix: string,
  endpointPath: string,
): string {
  const cleanBase = stripTrailingSlashes(baseUrl);
  const fullPath = `${versionPrefix}${endpointPath}`;
  if (cleanBase.endsWith(fullPath) || cleanBase.endsWith(endpointPath)) {
    return cleanBase;
  }
  if (cleanBase.endsWith(versionPrefix)) {
    return `${cleanBase}${endpointPath}`;
  }
  return `${cleanBase}${fullPath}`;
}

export function imageUrl(part: ImagePart): string {
  return part.source.type === "url"
    ? part.source.url
    : `data:${part.source.mediaType};base64,${part.source.data}`;
}

export function parseInboundImageUrl(url: string, detail?: string): ImagePart {
  const dataMatch = /^data:([^;]+);base64,(.+)$/s.exec(url);
  const validDetail =
    detail === "auto" || detail === "low" || detail === "high" ? detail : undefined;
  return {
    type: "image",
    source: dataMatch?.[1] && dataMatch[2]
      ? { type: "base64", mediaType: dataMatch[1], data: dataMatch[2] }
      : { type: "url", url },
    ...(validDetail ? { detail: validDetail } : {}),
  };
}

export function reasoningEffortToBudgetTokens(
  effort: ReasoningEffort | undefined,
  explicitBudget?: number,
): number | undefined {
  if (explicitBudget !== undefined && explicitBudget > 0) {
    return Math.floor(explicitBudget);
  }
  switch (effort) {
    case "low":
      return 2048;
    case "medium":
      return 8192;
    case "high":
      return 16384;
    case "xhigh":
      return 24576;
    case "max":
      return 32768;
    case "none":
    case undefined:
      return undefined;
  }
}

export function budgetTokensToReasoningEffort(budget: number | undefined): ReasoningEffort | undefined {
  if (budget === undefined || budget <= 0) {
    return undefined;
  }
  if (budget <= 3072) {
    return "low";
  }
  if (budget <= 10240) {
    return "medium";
  }
  if (budget <= 24576) {
    return "high";
  }
  return "max";
}

const META_SCHEMA_KEYS = new Set([
  "$schema",
  "$id",
  "$vocabulary",
  "$comment",
  "examples",
]);

const COMPAT_STRIP_SCHEMA_KEYS = new Set([
  "patternProperties",
  "propertyNames",
  "dependentRequired",
  "dependentSchemas",
  "if",
  "then",
  "else",
  "not",
  "format",
  "pattern",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "minProperties",
  "maxProperties",
  "uniqueItems",
  "unevaluatedProperties",
  "unevaluatedItems",
]);

function sanitizeSchemaNode(
  node: unknown,
  compatMode: boolean,
  depth: number,
): unknown {
  if (depth > 16 || node === null || typeof node !== "object") {
    return node;
  }
  if (Array.isArray(node)) {
    return node.map((item) => sanitizeSchemaNode(item, compatMode, depth + 1));
  }

  const raw = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  // Flatten simple nullable scalar unions like `anyOf: [{ type: "string" }, { type: "null" }]`
  // into a single primitive schema so strict inference grammar compilers never choke.
  const unionKey = Array.isArray(raw.anyOf)
    ? "anyOf"
    : Array.isArray(raw.oneOf)
      ? "oneOf"
      : null;
  let flattenedFromUnion: Record<string, unknown> | null = null;
  if (unionKey) {
    const variants = (raw[unionKey] as unknown[]).filter(isRecord);
    const nonNull = variants.filter((v) => v.type !== "null");
    if (
      nonNull.length === 1 &&
      variants.length === (raw[unionKey] as unknown[]).length &&
      typeof nonNull[0]?.type === "string"
    ) {
      flattenedFromUnion = nonNull[0]!;
    }
  }

  const source = flattenedFromUnion ? { ...raw, ...flattenedFromUnion } : raw;
  for (const [key, val] of Object.entries(source)) {
    if (flattenedFromUnion && key === unionKey) continue;
    if (META_SCHEMA_KEYS.has(key)) continue;
    if (compatMode && COMPAT_STRIP_SCHEMA_KEYS.has(key)) continue;
    if (key === "maximum" && val === Number.MAX_SAFE_INTEGER) continue;
    if (key === "minimum" && val === Number.MIN_SAFE_INTEGER) continue;
    if (key === "additionalProperties" && compatMode && isRecord(val)) {
      continue;
    }

    if (key === "properties" && isRecord(val)) {
      const cleanedProps: Record<string, unknown> = {};
      for (const [propName, propSchema] of Object.entries(val)) {
        cleanedProps[propName] = sanitizeSchemaNode(propSchema, compatMode, depth + 1);
      }
      out[key] = cleanedProps;
    } else if (key === "items") {
      out[key] = sanitizeSchemaNode(val, compatMode, depth + 1);
    } else if (key === "anyOf" || key === "oneOf" || key === "allOf") {
      if (Array.isArray(val)) {
        out[key] = val.map((item) => sanitizeSchemaNode(item, compatMode, depth + 1));
      }
    } else if (isRecord(val) || Array.isArray(val)) {
      out[key] = sanitizeSchemaNode(val, compatMode, depth + 1);
    } else {
      out[key] = val;
    }
  }

  return out;
}

/**
 * Losslessly normalize a tool JSON Schema for cross-provider wire compatibility.
 *
 * - Normal mode: removes meta keys (`$schema`, `$id`, `$comment`, `examples`), JS safe-integer
 *   sentinel bounds, and flattens simple nullable unions (`anyOf: [T, null]`) while preserving
 *   all structural constraints, enums, required keys, and nested object schemas.
 * - Compat mode (`compatMode: true`): additionally strips advanced JSON Schema keywords that
 *   can crash strict inference grammar compilers (e.g. vLLM guidance/xgrammar) on retry.
 */
export function sanitizeToolParameterSchema(
  schema: Readonly<Record<string, unknown>> | undefined,
  options?: { readonly compatMode?: boolean },
): Record<string, unknown> {
  const compatMode = options?.compatMode === true;
  if (!schema || !isRecord(schema)) {
    return { type: "object", properties: {} };
  }
  const cleaned = sanitizeSchemaNode(schema, compatMode, 0);
  if (!isRecord(cleaned)) {
    return { type: "object", properties: {} };
  }
  if (cleaned.type === undefined) {
    cleaned.type = "object";
  }
  if (cleaned.type === "object" && !isRecord(cleaned.properties)) {
    cleaned.properties = {};
  }
  return cleaned;
}

/**
 * Shared pattern detecting upstream inference grammar / structural-tag compiler crashes
 * (such as vLLM `guidance` backend `Invalid grammar specification: 'triggers'`) that may
 * surface either as HTTP 400 or mid-stream HTTP 200 SSE error events.
 */
export const UPSTREAM_GRAMMAR_FAULT_RE =
  /(?:invalid\s+grammar\s+specification|structural_tag|xgrammar|llguidance|grammar\s+compilation|unsupported\s+json\s+schema)/i;
