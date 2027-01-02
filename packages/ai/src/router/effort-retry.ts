import type { StreamErrorInfo } from "../ir.js";
import { ACTIVE_EFFORTS } from "../model-capabilities.js";
import { isReasoningValidationError } from "../translators/openai-responses.js";
import { isRecord } from "../translators/types.js";

export type EffortRetry = typeof ACTIVE_EFFORTS[number] | "omit";

const EFFORT_FIELD = /\b(?:(?:invalid_|unsupported_)?reasoning[._ -]?effort|output_config\.effort|thinking[._ ]?level)\b/i;
const OTHER_FIELD = /\b(?:stream_options|prompt_cache_key|max_completion_tokens|reasoning\.summary|anthropic-beta)\b/i;
const REFUSAL = /\b(?:unsupported|unknown|unrecognized|invalid|rejected|not (?:supported|allowed|permitted)|does(?:n't| not) support|extra inputs? are not permitted|unsupported_(?:parameter|value|reasoning_effort)|invalid_reasoning_effort|extra_forbidden)\b|不支持/i;
// A quoted supported array is affirmative. Prose like "values not supported: ['high']"
// and "unsupported levels: high" describes refused values instead.
const ACCEPTED_LIST = /["'](?:(?:supported|allowed)(?:_values|_levels)?|enum)["']\s*:\s*\[|\b(?:(?:supported|allowed|accepted|valid|enum) (?:levels?|values?|options?|efforts?)\s*(?:are\b|is\b|:)|(?:must be|should be|expected|expects|can only be)\s+(?:one of\b)?|enum\s*:)\s*:?/i;

/** On a basic compatibility retry keep reasoning unless the gateway specifically objected to it. */
export function preserveReasoningOnCompat(error: StreamErrorInfo): boolean {
  return OTHER_FIELD.test(error.message) ||
    !/\b(?:thinking|enable_thinking|reasoning_effort|reasoning|output_config|adaptive|display)\b/i.test(error.message);
}

/** Keep validation paths and messages separate from the echoed input (often the entire request). */
function effortValidationText(message: string): string {
  if (!message.trimStart().startsWith("{")) return OTHER_FIELD.test(message) ? "" : message;
  let payload: unknown;
  try {
    payload = JSON.parse(message);
  } catch {
    return message;
  }
  if (!isRecord(payload)) return message;
  const errors = payload.error ?? payload.detail ?? payload;
  for (const item of Array.isArray(errors) ? errors : [errors]) {
    if (typeof item === "string" && EFFORT_FIELD.test(item)) return item;
    if (!isRecord(item)) continue;
    const path = Array.isArray(item.loc) ? item.loc.join(".") : item.param;
    if (typeof path === "string" && path && !EFFORT_FIELD.test(path)) continue;
    if (!path && typeof item.message === "string" && OTHER_FIELD.test(item.message)) continue;
    const { input, request, body, ...details } = item;
    const text = JSON.stringify({ ...details, param: path });
    if (EFFORT_FIELD.test(text)) return text;
  }
  return "";
}

/** Only retry an ordinary effort the encoder actually sent. At most one listed level, then the route default. */
export function planEffortRetry(
  error: StreamErrorInfo,
  encoded: unknown,
  sent: unknown,
  previous: EffortRetry | undefined,
): EffortRetry | "stop" | undefined {
  if (!isReasoningValidationError(error)) return undefined;
  const text = `${error.code} ${effortValidationText(error.message)}`.replace(/\\(["'])/g, "$1").toLowerCase();
  if (!EFFORT_FIELD.test(text)) return undefined;
  const list = ACCEPTED_LIST.exec(text);
  if (!list && !REFUSAL.test(text) && !/["']param["']\s*:\s*["']/.test(text)) return undefined;
  // A hook may replace (or remove) the field. Never negotiate on its behalf or replay a spent retry.
  if (encoded !== sent || previous === "omit") return "stop";
  const wireLevel = typeof sent === "string" ? sent.toLowerCase() : undefined;
  const index = ACTIVE_EFFORTS.findIndex((level) => level === wireLevel);
  if (index < 0) return undefined;
  if (list && !previous) {
    const values = text.slice(list.index + list[0].length).split(/[\].;)}\n:]/, 1)[0]?.match(/[\w-]+/g);
    const lower = ACTIVE_EFFORTS.slice(0, index).findLast((level) => values?.includes(level));
    if (lower) return lower;
  }
  return "omit";
}

/** Apply gateway feedback to a freshly encoded body before plugins, without a second model clamp. */
export function applyEffortRetry(body: Record<string, unknown>, retry: EffortRetry): void {
  for (const key of ["reasoning", "output_config"]) {
    const config = body[key];
    if (!isRecord(config) || typeof config.effort !== "string") continue;
    if (retry === "omit") {
      delete config.effort;
      if (!Object.keys(config).length) delete body[key];
    } else {
      config.effort = retry;
    }
    return;
  }
  if (isRecord(body.generationConfig) && isRecord(body.generationConfig.thinkingConfig)) {
    const config = body.generationConfig.thinkingConfig;
    if (typeof config.thinkingLevel !== "string") return;
    if (retry === "omit") delete config.thinkingLevel;
    else config.thinkingLevel = retry.toUpperCase();
    return;
  }
  if (typeof body.reasoning_effort === "string") {
    if (retry === "omit") delete body.reasoning_effort;
    else body.reasoning_effort = retry;
  }
}
