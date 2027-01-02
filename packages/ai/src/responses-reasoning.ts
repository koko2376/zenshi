import { createHash } from "node:crypto";
import type { ResponsesReasoningState } from "./ir.js";

/** Remove provider-echoed private fields before truncating a diagnostic. */
export function redactResponsesError(message: string): string {
  return message.replace(/((?:encrypted_content|encryptedContent)(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)[^\s,}"'\\]+/gi, "$1[redacted]");
}

/** Stable, opaque route identity. No raw service address is written to the session. */
export function responsesScope(baseUrl: string, model: string, endpointId = ""): string {
  let address = baseUrl.trim().replace(/\/+$/, "");
  try {
    const url = new URL(address);
    url.hash = "";
    address = url.href.replace(/\/+$/, "");
  } catch {
    // Preserve distinct route strings for custom transports.
  }
  return createHash("sha256").update(JSON.stringify([address, model, endpointId])).digest("hex");
}

/** Final responses can repeat or complete earlier output_item.done frames. */
export function mergeResponsesReasoning(
  previous: ResponsesReasoningState | undefined,
  next: ResponsesReasoningState,
): ResponsesReasoningState {
  const prior = previous?.scope === next.scope ? previous : undefined;
  const items = [...(prior?.items ?? [])];
  for (const item of next.items) {
    if (!item.encryptedContent) continue;
    const index = items.findIndex((old) => item.id && old.id ? item.id === old.id : item.outputIndex === old.outputIndex);
    if (index < 0) items.push(item);
    else {
      const older = items[index]!;
      items[index] = { ...older, ...item, summary: item.summary.length ? item.summary : older.summary };
    }
  }
  const outputOrder = next.outputOrder ?? prior?.outputOrder;
  return { scope: next.scope, items: items.sort((a, b) => a.outputIndex - b.outputIndex),
    ...(outputOrder?.length ? { outputOrder } : {}) };
}
