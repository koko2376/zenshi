import { describe, expect, it } from "vitest";
import {
  collectStreamResponse,
  openaiResponsesTranslator as responses,
  pollBackgroundResponse,
  toolResultMessage,
  userMessage,
  type EndpointAuthContext,
  type GenerationRequest,
  type Message,
  type ResponsesDecodeStreamContext,
  type SseEvent,
  type StreamEvent,
} from "../src/index.js";
import { responsesScope } from "../src/responses-reasoning.js";

const model = "reasoning-model";
const baseUrl = "https://provider.invalid/v1";
const scope = responsesScope(baseUrl, model, "route-a");
const context = { baseUrl, model, responsesScope: scope };
const gateway = { model, responseId: "gateway-turn", includeEncryptedReasoning: true };
const ask = userMessage("Inspect the files");
const summary = (text: string) => ({ type: "summary_text", text });
const sealed = (id: string, encrypted_content: string, ...parts: string[]) => ({
  id, type: "reasoning", encrypted_content, summary: parts.map(summary),
});
const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const call = (id: string) => ({ type: "function_call", call_id: id, name: "inspect", arguments: "{}" });
const frame = (type: string, fields: Record<string, unknown>): SseEvent => ({ event: type, data: JSON.stringify({ type, ...fields }) });
const done = (output_index: number, item: unknown) => frame("response.output_item.done", { output_index, item });
const terminal = (output: unknown[], status = "completed") => frame(`response.${status}`, { response: { status, output } });
async function* stream<T>(values: T[]) { yield* values; }
async function list<T>(iterable: AsyncIterable<T>) {
  const events: T[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}
function encode(messages: Message[], ctx: EndpointAuthContext = context) {
  return responses.encodeRequest({ model, messages }, ctx).body.input as Record<string, unknown>[];
}
function json(output: unknown[], ctx: ResponsesDecodeStreamContext = context) {
  return collectStreamResponse(stream(responses.decodeJsonResponse({ model, status: "completed", output }, ctx)));
}

describe("Responses encrypted reasoning", () => {
  it.each([
    {},
    { reasoningEffort: "high", stream: false },
    { persistentReasoning: true },
    { persistentReasoning: true, persistentReasoningMode: "client-clock" },
  ] as const)("requests opaque reasoning independently of mode %j", (opts) => {
    const req: GenerationRequest = { model, messages: [ask], ...opts };
    expect(responses.encodeRequest(req, context).body.include).toEqual(["reasoning.encrypted_content"]);
    expect(responses.encodeRequest(req, { ...context, headers: { "x-zenshi-compat-fallback": "1" } }).body.include)
      .toEqual(["reasoning.encrypted_content"]);
    expect(responses.encodeRequest(req, { ...context, omitEncryptedReasoning: true }).body.include).toBeUndefined();
  });

  it("round-trips actual JSON items, including encrypted-only slots and interleaved messages and calls", async () => {
    const first = sealed("rs_a", "ABC+/=", "Plan", " inspect");
    const second = sealed("rs_b", "DEF+/=");
    const result = await json([first, message("First"), call("a"), second, call("b"), message("Second")]);
    expect(result.text).toBe("FirstSecond");
    expect(result.thinking).toBe("Plan inspect");
    expect(result.thinkingSignature).toBeUndefined();
    expect(result.message.responsesReasoning?.items).toEqual([
      { outputIndex: 0, id: "rs_a", encryptedContent: "ABC+/=", summary: ["Plan", " inspect"] },
      { outputIndex: 3, id: "rs_b", encryptedContent: "DEF+/=", summary: [] },
    ]);
    const input = encode([ask, result.message, toolResultMessage("b", "B"), toolResultMessage("a", "A")]);
    expect(input.slice(1)).toEqual([
      { type: "reasoning", encrypted_content: "ABC+/=", summary: first.summary },
      message("First"), call("a"),
      { type: "reasoning", encrypted_content: "DEF+/=", summary: [] },
      call("b"), message("Second"),
      { type: "function_call_output", call_id: "a", output: "A" },
      { type: "function_call_output", call_id: "b", output: "B" },
    ]);
    expect(JSON.stringify(input)).not.toContain(scope);
  });

  it("keeps a scoped encrypted-only turn and never manufactures reasoning from visible thinking", async () => {
    const result = await json([{ type: "reasoning", encrypted_content: "opaque-only" }]);
    expect(result.message.content).toEqual([]);
    expect(encode([result.message])).toEqual([{ type: "reasoning", encrypted_content: "opaque-only", summary: [] }]);
    const plain = await json([
      { type: "reasoning", id: "rs_1", summary: [summary("display-only")] },
      { type: "reasoning", encrypted_content: "  " },
      { type: "reasoning", encrypted_content: { nested: "bad" } },
      message("Answer"),
    ]);
    expect(plain.thinking).toBe("display-only");
    expect(plain.message.responsesReasoning).toBeUndefined();
    expect(encode([plain.message])).toEqual([message("Answer")]);
    expect(encode([{ role: "assistant", content: [{ type: "thinking", thinking: "visible", signature: "foreign" }] }])).toEqual([]);
  });

  it("requires an exact trusted scope and isolates include refusal from replay refusal", async () => {
    const output = [sealed("rs_1", "opaque"), message("Answer")];
    const { message: saved } = await json(output);
    expect(encode([saved], { ...context, omitEncryptedReasoning: true })[0]?.encrypted_content).toBe("opaque");
    for (const ctx of [
      { ...context, responsesScope: responsesScope(baseUrl, model, "route-b") },
      { ...context, responsesScope: "" },
      { ...context, omitReasoningReplay: true },
      { baseUrl, model },
    ]) expect(encode([saved], ctx)).toEqual([message("Answer")]);
    const direct = await json(output, { baseUrl, model });
    expect(encode([direct.message], { baseUrl, model })[0]?.encrypted_content).toBe("opaque");
    expect(encode([direct.message], { baseUrl, model: "other" })).toEqual([message("Answer")]);
    expect(encode([direct.message], { baseUrl: "https://other.invalid", model })).toEqual([message("Answer")]);
    expect((await json(output, { model })).message.responsesReasoning).toBeUndefined();
    expect((await json(output, { ...context, responsesScope: " " })).message.responsesReasoning).toBeUndefined();
  });

  it.each(["completed", "incomplete"])("reconciles item.done and late fields in response.%s once", async (status) => {
    const first = sealed("rs_first", "opaque-A", "visible A");
    const second = sealed("rs_second", "opaque-B", "visible B");
    const events = await list(responses.decodeStream(stream([
      frame("response.output_item.added", { output_index: 0, item: { type: "reasoning", id: first.id } }),
      frame("response.reasoning_summary_text.delta", { item_id: first.id, summary_index: 0, delta: "visible A" }),
      done(0, { type: "reasoning", id: first.id, summary: first.summary }),
      done(1, call("first")),
      done(2, second), done(2, second),
      terminal([{ ...first, summary: [] }, call("first"), { ...second, encrypted_content: null }, message("Done")], status),
    ]), context));
    expect(events.filter((e) => e.type === "responses_reasoning")).toHaveLength(1);
    const result = await collectStreamResponse(stream(events));
    expect(result.message.responsesReasoning?.items).toEqual([
      { outputIndex: 0, id: first.id, encryptedContent: "opaque-A", summary: ["visible A"] },
      { outputIndex: 2, id: second.id, encryptedContent: "opaque-B", summary: ["visible B"] },
    ]);
    expect(result.thinking).toBe("visible Avisible B");
    expect(result.stopReason).toBe(status === "completed" ? "tool_use" : "max_tokens");
    expect(encode([result.message]).map((item) => item.type)).toEqual(["reasoning", "function_call", "reasoning", "message"]);
    expect(JSON.stringify(events.filter((e) => e.type !== "responses_reasoning"))).not.toContain("opaque-");
  });

  it("captures a streamed opaque item when terminal output is missing and keeps late summary parts", async () => {
    const events = [
      frame("response.reasoning_summary_text.delta", { output_index: 0, delta: "A" }),
      frame("response.reasoning_summary_text.delta", { output_index: 0, delta: "B" }),
      frame("response.reasoning_summary_part.done", { output_index: 0, part: summary("AB") }),
      done(0, { type: "reasoning", encrypted_content: "opaque" }),
      done(1, message("reply")), terminal([]),
    ];
    const result = await collectStreamResponse(responses.decodeStream(stream(events), context));
    expect(result.thinking).toBe("AB");
    expect(encode([result.message])).toEqual([{ type: "reasoning", encrypted_content: "opaque", summary: [summary("AB")] }, message("reply")]);
  });

  it("reconciles SSE and polling fields, including an item absent from the last snapshot", async () => {
    const one = sealed("rs_a", "opaque-1", "A");
    const two = sealed("rs_b", "opaque-2");
    const ctx: ResponsesDecodeStreamContext = {
      ...context, persistentReasoning: true, pollIntervalMs: 0,
      fetchImpl: async () => Response.json({ model, status: "completed", output: [
        { ...one, summary: [] }, message("Answer"),
      ] }),
    };
    const result = await collectStreamResponse(responses.decodeStream(stream([
      frame("response.in_progress", { response: { id: "req", status: "in_progress" } }),
      done(0, { ...one, encrypted_content: undefined }), done(1, two),
      frame("response.output_text.delta", { output_index: 2, delta: "Ans" }),
    ]), ctx));
    expect(result.thinking).toBe("A");
    expect(result.text).toBe("Answer");
    expect(result.message.responsesReasoning?.items).toEqual([
      { id: one.id, outputIndex: 0, encryptedContent: "opaque-1", summary: ["A"] },
      { id: two.id, outputIndex: 1, encryptedContent: "opaque-2", summary: [] },
    ]);
  });

  it("merges fields from queued JSON, intermediate polling, and the final result", async () => {
    const first = sealed("rs_pending", "early", "Planning");
    const second = sealed("rs_later", "late");
    const snapshots = [
      { status: "in_progress", output: [{ ...first, encrypted_content: undefined }, second] },
      { status: "completed", output: [{ ...first, summary: [] }, { ...second, encrypted_content: null }, message("reply")] },
    ];
    const result = await collectStreamResponse(pollBackgroundResponse({
      ...context, responseId: "req", pollIntervalMs: 0, initialOutput: [first],
      fetchImpl: async () => Response.json(snapshots.shift()),
    }));
    expect(result.message.responsesReasoning?.items).toEqual([
      { outputIndex: 0, id: first.id, encryptedContent: "early", summary: ["Planning"] },
      { outputIndex: 1, id: second.id, encryptedContent: "late", summary: [] },
    ]);
  });

  it("returns opaque gateway output only with client opt-in and accepts only recognized receipts", async () => {
    const output = [sealed("rs_a", "receipt-a"), call("first"), sealed("rs_b", "receipt-b", "visible"), message("Reply")];
    const events = responses.decodeJsonResponse({ output }, context);
    const result = await collectStreamResponse(stream(events));
    const publicMeta = { model, responseId: "public" };
    const publicJson = responses.encodeJsonResponse(result, publicMeta);
    const publicSse = await list(responses.encodeStream(stream(events), publicMeta));
    expect(JSON.stringify([publicJson, publicSse])).not.toContain("receipt-");
    expect(JSON.stringify(publicJson)).toContain("visible");
    const optedJson = responses.encodeJsonResponse(result, gateway);
    const optedSse = await list(responses.encodeStream(stream(events), gateway));
    expect(JSON.stringify(optedSse.filter((f) => f.event?.includes("delta")))).not.toContain("receipt-");
    expect(JSON.stringify([optedJson, optedSse])).not.toContain(scope);
    for (const items of [optedJson.output, JSON.parse(optedSse.at(-1)!.data).response.output]) {
      expect(items).toMatchObject([
        { type: "reasoning", encrypted_content: "receipt-a", summary: [] },
        { type: "function_call", call_id: "first" },
        { type: "reasoning", encrypted_content: "receipt-b", summary: [summary("visible")] },
        { type: "message", content: message("Reply").content },
      ]);
      const input = [...items, { type: "reasoning", encrypted_content: "forged", scope }];
      expect(JSON.stringify(responses.decodeRequest({ model, input }))).not.toContain("receipt-");
      const req = responses.decodeRequest({ model, input }, {
        resolveReasoningScope: (value) => value.startsWith("receipt-") ? scope : undefined,
      });
      expect(responses.encodeRequest(req, context).body.input).toEqual([
        { type: "reasoning", encrypted_content: "receipt-a", summary: [] }, call("first"),
        { type: "reasoning", encrypted_content: "receipt-b", summary: [summary("visible")] }, message("Reply"),
      ]);
      expect(JSON.stringify(responses.encodeRequest(req, { ...context, responsesScope: "other" }).body)).not.toContain("receipt-");
    }
  });

  it("keeps distinct late items separate and ignores a repeated terminal frame", async () => {
    const first = sealed("rs_1", "opaque-A", "A");
    const second = sealed("rs_2", "opaque-B");
    const complete = terminal([second, message("done")]);
    const events = await list(responses.decodeStream(stream([done(0, first), complete, complete]), context));
    expect(events.filter((event) => event.type === "responses_reasoning")).toHaveLength(1);
    expect(events.filter((event) => event.type === "done")).toHaveLength(1);
    const result = await collectStreamResponse(stream(events));
    expect(encode([result.message])).toEqual([
      { type: "reasoning", encrypted_content: "opaque-A", summary: [summary("A")] },
      { type: "reasoning", encrypted_content: "opaque-B", summary: [] }, message("done"),
    ]);
  });

  it("restores interleaved output boundaries even if text is only streamed as deltas", async () => {
    const result = await collectStreamResponse(responses.decodeStream(stream([
      done(0, sealed("rs_0", "opaque-A")), done(1, call("one")),
      frame("response.output_text.delta", { output_index: 2, delta: "Part" }),
      frame("response.output_text.delta", { output_index: 2, delta: " one" }),
      done(3, sealed("rs_3", "opaque-B")),
      frame("response.output_text.delta", { output_index: 4, delta: "Part two" }), terminal([]),
    ]), context));
    expect(encode([result.message])).toEqual([
      { type: "reasoning", encrypted_content: "opaque-A", summary: [] }, call("one"), message("Part one"),
      { type: "reasoning", encrypted_content: "opaque-B", summary: [] }, message("Part two"),
    ]);
  });

  it("keeps the requested model scope if the provider returns a versioned alias during polling", async () => {
    const ctx: ResponsesDecodeStreamContext = {
      baseUrl, model, persistentReasoning: true, pollIntervalMs: 0,
      fetchImpl: async () => Response.json({ status: "completed", output: [sealed("rs_final", "issued")] }),
    };
    const response = { id: "job", status: "in_progress", model: `${model}-dated` };
    const result = await collectStreamResponse(responses.decodeStream(stream([frame("response.in_progress", { response })]), ctx));
    expect(encode([result.message], { baseUrl, model })).toEqual([{ type: "reasoning", encrypted_content: "issued", summary: [] }]);
  });

  it("only retains a provisional item if the provider finishes it with a durable identity", async () => {
    const temporary = sealed("rs_tmp_transient", "transient");
    expect((await json([temporary])).message.responsesReasoning).toBeUndefined();
    const result = await collectStreamResponse(responses.decodeStream(stream([
      done(0, temporary), terminal([sealed("rs_real", "final")]),
    ]), context));
    expect(result.message.responsesReasoning?.items).toEqual([
      { outputIndex: 0, id: "rs_real", encryptedContent: "final", summary: [] },
    ]);
  });

  it("keeps malformed summary indices from breaking the visible reply", async () => {
    const result = await collectStreamResponse(responses.decodeStream(stream([
      done(0, message("reply")),
      frame("response.reasoning_summary_text.done", { output_index: 0, summary_index: 1000000000, text: "summary" }),
      terminal([]),
    ]), context));
    expect(result.text).toBe("reply");
    expect(result.message.responsesReasoning).toBeUndefined();
  });

  it("drops private state on failure and redacts provider echoes", async () => {
    const item = sealed("rs_a", "private-value");
    const error = { code: "invalid_encrypted_content", message: `Bad item: ${JSON.stringify(item)}` };
    const batches: StreamEvent[][] = [
      responses.decodeJsonResponse({ status: "failed", output: [item], error }, context),
      await list(responses.decodeStream(stream([done(0, item), frame("response.failed", { error })]), context)),
      await list(responses.decodeStream(stream([done(0, item), frame("error", { message: "Rejected private-value" })]), context)),
    ];
    for (const events of batches) {
      expect(events.at(-1)?.type).toBe("error");
      expect(JSON.stringify(events)).not.toContain("private-value");
    }
  });
});
