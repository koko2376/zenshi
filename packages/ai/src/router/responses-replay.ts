import type { StreamErrorInfo } from "../ir.js";
import { redactResponsesError } from "../responses-reasoning.js";
import { isReasoningValidationError } from "../translators/openai-responses.js";
import { isRecord } from "../translators/types.js";

export type ReplayRetry = "include" | "history";

function privateItem(item: unknown): item is Record<string, unknown> & { encrypted_content: string } {
  return isRecord(item) && item.type === "reasoning" && typeof item.encrypted_content === "string";
}

/** Expose a normal request to hooks and reinsert private items only on an unchanged input and route. */
export function protectResponsesInput(body: Record<string, unknown>) {
  const input = Array.isArray(body.input) ? body.input : [];
  const items = input.filter(privateItem);
  if (!items.length) return undefined;
  const visible = input.filter((item) => !privateItem(item));
  const original = JSON.stringify(visible);
  return {
    visible: { ...body, input: visible },
    restore(edited: unknown): unknown {
      return isRecord(edited) && JSON.stringify(edited.input) === original ? { ...edited, input } : edited;
    },
  };
}

/** A validation error can quote a value without including its field name. */
export function cleanResponsesDiagnostic(message: string, body: unknown): string {
  if (isRecord(body) && Array.isArray(body.input)) {
    for (const item of body.input) {
      if (privateItem(item) && item.encrypted_content) message = message.replaceAll(item.encrypted_content, "[redacted]");
    }
  }
  return redactResponsesError(message);
}

/** Validation envelopes often echo the whole request under input or request. Read only diagnostics. */
export function responsesValidationText(raw: string): string {
  if (!/^\s*[{[]/.test(raw)) return raw;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return raw; }
  const messages: string[] = [];
  function visit(value: unknown, depth: number): void {
    if (depth > 4) return;
    if (typeof value === "string") messages.push(value);
    else if (Array.isArray(value)) {
      for (const part of value) visit(part, depth + 1);
    } else if (isRecord(value)) {
      for (const field of ["code", "type", "message", "msg", "error", "errors", "detail"]) {
        visit(value[field], depth + 1);
      }
      const param = typeof value.param === "string" ? value.param : Array.isArray(value.loc)
        ? value.loc.filter((v) => typeof v === "string" || typeof v === "number").join(".") : undefined;
      if (param) messages.push(`(${param.replace(/^body\./, "")})`);
    }
  }
  visit(parsed, 0);
  return messages.join(" ");
}

/** Negotiate only explicit, pre-output protocol refusals. A missing history item cannot be reconstructed. */
export function rejectedReplayField(error: StreamErrorInfo, body: unknown): ReplayRetry | "stop" | undefined {
  if (!isRecord(body) || !isReasoningValidationError(error)) return undefined;
  const text = `${error.code} ${error.message}`;
  const refused = /\b(?:unsupported|unknown|invalid|unrecognized|unexpected|not (?:allowed|supported|permitted)|does not support|extra inputs? are not permitted|unsupported_parameter|unsupported_value|extra_forbidden)\b|不支持/i;
  if (/\binvalid_encrypted_content\b|encrypted[_ ]content.{0,80}(?:could not be verified|failed (?:to )?verif|invalid|not valid)|(?:invalid|malformed) encrypted[_ ]content/i.test(text)) {
    return Array.isArray(body.input) && body.input.some(privateItem) ? "history" : "stop";
  }
  if (!refused.test(text)) return undefined;
  const includeField = /(?:\(include(?:[.[]|\))|(?:parameter|field|argument|option|value|unknown|unsupported|unrecognized|unexpected|参数|字段|不支持)\s*[:=]?\s*["'`]?include\b|\binclude\b["'`]?\s+(?:is\s+)?(?:an? )?(?:unknown|invalid|unsupported|unrecognized|not (?:allowed|supported|permitted)|不支持)|\binclude[.[]\d+)/i;
  if (includeField.test(text) && !/\b(?:stream_options|prompt_cache_key|reasoning[._ ]effort|reasoning\.summary|background|persistent|clock)\b/i.test(text)) {
    return Array.isArray(body.include) && body.include.includes("reasoning.encrypted_content") ? "include" : "stop";
  }
  if (/\bencrypted_content\b/i.test(text) && /\binput(?:\[|\.|["'])/.test(text)) {
    return Array.isArray(body.input) && body.input.some(privateItem) ? "history" : "stop";
  }
  return undefined;
}
