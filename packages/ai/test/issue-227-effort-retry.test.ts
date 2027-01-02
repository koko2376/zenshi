import { describe, expect, it } from "vitest";
import {
  AccountPool, SmartRouter, userMessage,
  type GenerationRequest, type ModelEndpoint, type SmartRouterOptions,
} from "../src/index.js";

const request: GenerationRequest = {
  model: "group/test", messages: [userMessage("Continue")], reasoningEffort: "max", promptCacheKey: "stable",
};
const endpoint: ModelEndpoint = {
  id: "selected", model: "minimax-m4", baseUrl: "https://selected.test/v1", dialect: "openai-chat",
  apiKeys: ["first", "second"],
};
const reject = (message: string, status = 400) => Response.json({ error: { message } }, { status });
const frame = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
const stream = (...frames: string[]) => new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
const success = () => Response.json({
  choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "ok" }] }],
  content: [{ type: "text", text: "ok" }], stop_reason: "end_turn",
});

function harness(
  replies: Response[],
  endpoints = [endpoint],
  options: Pick<SmartRouterOptions, "retryPolicy" | "onBeforeSendRequest"> = {},
) {
  const calls: { url: string; key: string | null; body: Record<string, unknown> }[] = [];
  const pool = new AccountPool({
    endpoints,
    groups: [{ id: request.model, strategy: "sequential", endpointIds: endpoints.map((ep) => ep.id) }],
  });
  const router = new SmartRouter({
    pool, retryPolicy: { mode: "off" }, ...options,
    fetch: async (url, init) => {
      calls.push({ url: String(url), key: new Headers(init?.headers).get("authorization"), body: JSON.parse(String(init?.body)) });
      return replies.shift() ?? success();
    },
  });
  const hops: string[] = [];
  router.telemetry.on("route:hop", ({ reason }) => { if (reason.startsWith("compat_retry:")) hops.push(reason); });
  return { router, calls, hops, efforts: () => calls.map(({ body }) => body.reasoning_effort) };
}

describe("#227 endpoint-specific effort recovery", () => {
  it.each([
    [400, "reasoning_effort 'max' is not supported by the chat template, supported levels: low, high, xhigh", "xhigh"],
    [422, "'reasoning_effort' must be one of: 'high', 'low', or 'medium'", "high"],
    [400, "Unsupported value: 'reasoning_effort' does not support 'max'. Supported values are: 'low', 'high'.", "high"],
    [422, "Invalid option: expected one of low|xhigh|high (reasoning_effort)", "xhigh"],
  ] as const)("picks the strongest listed tier on HTTP %s (%s)", async (status, error, expected) => {
    const { router, calls, efforts } = harness([reject(error, status)]);
    expect((await router.complete(request)).text).toBe("ok");
    expect(efforts()).toEqual(["max", expected]);
    expect(calls.map(({ key }) => key)).toEqual(["Bearer first", "Bearer first"]);
    expect(calls[1]!.body).toEqual({ ...calls[0]!.body, reasoning_effort: expected });
    await router.complete(request);
    expect(efforts()).toEqual(["max", expected, "max"]);
    expect(request.reasoningEffort).toBe("max");
  });

  it("reads structured validation details beyond the public error truncation limit", async () => {
    const { router, efforts } = harness([Response.json({ error: {
      message: "Invalid value. " + "x".repeat(350), param: "reasoning_effort", supported: ["xhigh", "low", "high"],
    } }, { status: 422 })]);
    await router.complete(request);
    expect(efforts()).toEqual(["max", "xhigh"]);
  });

  it("extracts an enum from a structured 422 validation path", async () => {
    const { router, efforts } = harness([Response.json({ detail: [{
      loc: ["body", "reasoning_effort"], msg: "Input should be 'low', 'medium' or 'high'", input: "max",
    }] }, { status: 422 })]);
    await router.complete(request);
    expect(efforts()).toEqual(["max", "high"]);
  });

  it("recognizes a nested validation path without using the rejected input as an allowed tier", async () => {
    const { router, calls } = harness([Response.json({ detail: [{
      loc: ["body", "reasoning", "effort"], msg: "Input should be 'medium' or 'high'", input: "max",
    }] }, { status: 422 })], [{ ...endpoint, dialect: "openai-responses" }]);
    await router.complete(request);
    expect(calls[1]!.body.reasoning).toEqual({ effort: "high", summary: "detailed" });
  });

  it("respects the wire level and never raises a lower request to the gateway's highest tier", async () => {
    const { router, efforts } = harness([reject("reasoning_effort must be one of low, xhigh, max")], [
      { ...endpoint, reasoningEfforts: ["high", "low"] },
    ]);
    await router.complete(request);
    expect(efforts()).toEqual(["high", "low"]);
  });

  it("clamps nested Responses effort via SSE before output and retains the detailed summary", async () => {
    const { router, calls } = harness([stream(frame("error", {
      code: "unsupported_value", param: "reasoning.effort", message: "Supported values: high, medium.",
    }))], [{ ...endpoint, dialect: "openai-responses" }]);
    expect((await router.complete(request)).text).toBe("ok");
    expect(calls.map(({ body }) => body.reasoning)).toEqual([
      { effort: "max", summary: "detailed" }, { effort: "high", summary: "detailed" },
    ]);
  });

  it("keeps adaptive thinking on a Messages effort-only rejection", async () => {
    const { router, calls } = harness([reject("output_config.effort: expected one of [low, medium, high]")], [
      { ...endpoint, dialect: "anthropic-messages", model: "claude-opus-4-6" },
    ]);
    await router.complete(request);
    expect(calls.map(({ body }) => body.output_config)).toEqual([{ effort: "max" }, { effort: "high" }]);
    expect(calls[1]!.body.thinking).toEqual({ type: "adaptive", display: "summarized" });
  });

  it("uses the gateway's listed Gemini level without requesting a larger thinking budget", async () => {
    const { router, calls } = harness([reject("Invalid thinkingLevel. Supported levels: (HIGH, LOW)")], [
      { ...endpoint, dialect: "gemini", model: "gemini-neon" },
    ]);
    await router.complete(request);
    expect(calls.map(({ body }) => body.generationConfig)).toEqual(["XHIGH", "HIGH"].map((thinkingLevel) =>
      expect.objectContaining({ thinkingConfig: { thinkingLevel, includeThoughts: true } })));
  });

  it("keeps effort when a max_tokens validation error echoes the rest of the input", async () => {
    const { router, calls, efforts } = harness([Response.json({ error: {
      param: "max_completion_tokens", message: "Unsupported parameter", input: { reasoning_effort: "max" },
    } }, { status: 400 })]);
    await router.complete({ ...request, maxOutputTokens: 512 });
    expect(efforts()).toEqual(["max", "max"]);
    expect(calls[0]!.body.max_completion_tokens).toBe(512);
    expect(calls[1]!.body.max_completion_tokens).toBeUndefined();
    expect(calls[1]!.body.max_tokens).toBe(512);
  });

  it.each(["stream_options", "prompt_cache_key"])("preserves effort and thinking for unrelated %s failures", async (field) => {
    const { router, calls, efforts } = harness([reject(`Unsupported parameter: ${field}`)], [
      { ...endpoint, model: "deepseek-v4.1-flash-paid" },
    ]);
    await router.complete(request);
    expect(efforts()).toEqual(["max", "max"]);
    expect(calls[1]!.body.thinking).toEqual({ type: "enabled" });
    expect(calls[0]!.body[field]).toBeDefined();
    expect(calls[1]!.body[field]).toBeUndefined();
  });

  it.each([true, false])("combines effort and other compat steps in either order, basic first %s", async (basicFirst) => {
    const basic = reject("Unknown parameter: stream_options");
    const tier = reject("Invalid reasoning_effort. Supported levels: low, high");
    const { router, calls, efforts } = harness(basicFirst ? [basic, tier] : [tier, basic]);
    await router.complete(request);
    expect(efforts()).toEqual(["max", basicFirst ? "max" : "high", "high"]);
    expect(calls[2]!.body.stream_options).toBeUndefined();
  });

  it("limits inconsistent advice to one listed level then a single omission, even under infinite retry", async () => {
    const refusal = () => reject("Invalid reasoning_effort. Supported levels: none, medium, high");
    const { router, efforts } = harness([refusal(), refusal(), refusal()], [endpoint], { retryPolicy: { mode: "infinite" } });
    expect((await router.complete(request)).error?.retryable).toBe(false);
    expect(efforts()).toEqual(["max", "high", undefined]);
  });

  it.each([
    "Unknown parameter: reasoning_effort",
    "reasoning_effort rejected. Values not supported: ['high']",
    "Invalid reasoning_effort. Unsupported levels: low, high",
    "Invalid reasoning_effort. Supported levels: none, high-latency",
  ])("does not guess an unlisted active level for %s", async (error) => {
    const { router, efforts } = harness([reject(error)]);
    await router.complete(request);
    expect(efforts()).toEqual(["max", undefined]);
  });

  it("resets negotiated and declared levels on failover", async () => {
    const { router, calls, efforts } = harness([reject("Invalid reasoning_effort, supported levels: high"), reject("busy", 503)], [
      { ...endpoint, apiKeys: ["first"], reasoningEfforts: ["xhigh", "high"] },
      { ...endpoint, id: "backup", baseUrl: "https://backup.test/v1" },
    ]);
    await router.complete(request);
    expect(efforts()).toEqual(["xhigh", "high", "max"]);
    expect(calls.map(({ url }) => new URL(url).host)).toEqual(["selected.test", "selected.test", "backup.test"]);
  });

  it("allows a plugin to replace the retry effort", async () => {
    const { router, efforts } = harness([reject("Invalid reasoning_effort, supported levels: low, high")], [endpoint], {
      onBeforeSendRequest: ({ body }) => {
        const wire = body as Record<string, unknown>;
        if (wire.reasoning_effort === "high") return { body: { ...wire, reasoning_effort: "low" } };
      },
    });
    await router.complete(request);
    expect(efforts()).toEqual(["max", "low"]);
  });

  it("does not negotiate on behalf of a plugin that already replaced the effort", async () => {
    const { router, efforts } = harness([reject("Invalid reasoning_effort, supported levels: low, high")], [endpoint], {
      onBeforeSendRequest: ({ body }) => { (body as Record<string, unknown>).reasoning_effort = "medium"; },
    });
    expect((await router.complete(request)).error?.statusCode).toBe(400);
    expect(efforts()).toEqual(["medium"]);
  });

  it.each([401, 429, 503])("ignores the wording of HTTP %s errors during effort negotiation", async (status) => {
    const { router, calls, hops } = harness([reject("Invalid reasoning_effort. Supported levels: high", status)]);
    await router.complete(request);
    expect(calls.every(({ body }) => body.reasoning_effort === "max")).toBe(true);
    expect(hops).toEqual([]);
  });

  it("respects cancellation before an effort retry", async () => {
    const controller = new AbortController();
    const { router, calls, hops } = harness([reject("reasoning_effort must be one of high, low")], [endpoint], {
      onBeforeSendRequest: () => { controller.abort(); },
    });
    expect((await router.complete(request, { signal: controller.signal })).error?.code).toBe("ABORTED");
    expect(calls).toHaveLength(1);
    expect(hops).toEqual([]);
  });

  it.each([
    frame("response.output_text.delta", { delta: "sent" }),
    frame("response.reasoning_summary_text.delta", { delta: "thought" }),
    frame("response.output_item.added", { item: { id: "fc1", type: "function_call", name: "read" } }),
  ])("never replays a committed stream on an effort rejection (%#)", async (output) => {
    const { router, calls, hops } = harness([stream(output, frame("error", {
      code: "unsupported_value", message: "reasoning.effort must be one of low, high",
    }))], [{ ...endpoint, dialect: "openai-responses" }], { retryPolicy: { mode: "infinite" } });
    expect((await router.complete(request)).stopReason).toBe("error");
    expect(calls).toHaveLength(1);
    expect(hops).toEqual([]);
  });
});
