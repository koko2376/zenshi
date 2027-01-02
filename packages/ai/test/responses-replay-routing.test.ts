import { describe, expect, it } from "vitest";
import {
  AccountPool, SmartRouter, createLocalGateway, userMessage, type GenerationRequest,
  type ModelEndpoint, type SmartRouterOptions,
} from "../src/index.js";

const request: GenerationRequest = { model: "group/test", messages: [userMessage("One")], reasoningEffort: "max" };
const base: ModelEndpoint = { id: "primary", dialect: "openai-responses", model: "gpt-6.3-astra",
  baseUrl: "https://first.test/v1", apiKeys: ["fixture-first"] };
const marker = "TEST-OPAQUE-123+/=";
const hidden = { type: "reasoning", id: "rs_01", summary: [], encrypted_content: marker };
const answer = { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] };
const completed = () => Response.json({ id: "resp_01", status: "completed", output: [hidden, answer] });
const refusal = (message: string, status = 400) => Response.json({ error: { message } }, { status });
const sse = (...frames: Record<string, unknown>[]) => new Response(
  frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join(""),
  { headers: { "content-type": "text/event-stream" } },
);

function setup(replies: Response[], options: Pick<SmartRouterOptions, "onBeforeSendRequest" | "retryPolicy"> = {}, endpoints = [base]) {
  const calls: { url: string; body: Record<string, unknown>; method?: string; redirect?: string }[] = [];
  const diagnostics: unknown[] = [];
  const pool = new AccountPool({ endpoints, groups: [{ id: request.model, strategy: "sequential", endpointIds: endpoints.map((ep) => ep.id) }] });
  const router = new SmartRouter({ pool, retryPolicy: { mode: "off" }, ...options,
    fetch: async (url, init) => {
      calls.push({ url: String(url), method: init?.method, redirect: init?.redirect,
        body: init?.body ? JSON.parse(String(init.body)) : {} });
      return replies.shift() ?? completed();
    },
  });
  router.telemetry.onAny((event) => { diagnostics.push(event); });
  const follow = async () => {
    const first = await router.complete(request);
    expect(first.message.responsesReasoning?.items[0]?.encryptedContent).toBe(marker);
    return { ...request, messages: [...request.messages, first.message, userMessage("Two")] };
  };
  return { calls, follow, router, diagnostics };
}

function hasBlob(body: unknown) { return JSON.stringify(body).includes(marker); }

describe("Responses state through real router attempts", () => {
  it("keeps encrypted state private from hooks, preserves normal changes, and replays once on the issuing route", async () => {
    const hooks: unknown[] = [];
    const h = setup([completed(), completed()], { onBeforeSendRequest({ body }) {
      hooks.push(structuredClone(body));
      return { body: { ...structuredClone(body as Record<string, unknown>), temperature: 0.5 } };
    } });
    const next = await h.follow();
    expect((await h.router.complete(next)).text).toBe("ok");
    expect(h.calls[0]!.body.include).toEqual(["reasoning.encrypted_content"]);
    expect(h.calls[1]!.body.temperature).toBe(0.5);
    expect(h.calls[1]!.redirect).toBe("error");
    expect((h.calls[1]!.body.input as any[]).filter((i) => i.type === "reasoning")).toEqual([
      { type: "reasoning", encrypted_content: marker, summary: [] },
    ]);
    expect(hasBlob(hooks)).toBe(false);
    expect(hasBlob(h.diagnostics)).toBe(false);
  });

  it.each(["url", "model", "account", "input"])("withholds replay when a hook changes %s", async (change) => {
    let count = 0;
    const h = setup([completed(), completed()], { onBeforeSendRequest({ body }) {
      if (++count === 1) return;
      if (change === "url") return { url: "https://other.test/v1/responses" };
      if (change === "account") return { headers: { Authorization: "Bearer fixture-alt" } };
      const edited = body as Record<string, unknown>;
      if (change === "model") edited.model = "alternate";
      else edited.input = [{ role: "user", content: "replaced" }];
    } });
    const response = await h.router.complete(await h.follow());
    expect(hasBlob(h.calls[1]!.body)).toBe(false);
    if (change !== "input") expect(response.message.responsesReasoning).toBeUndefined();
  });

  it.each([
    { id: "alternate" }, { model: "gpt-5.4" }, { baseUrl: "https://other.test/v1" }, { apiKeys: ["fixture-alternate"] },
    { dialect: "openai-chat" as const },
  ])("does not replay state on a changed endpoint, wire model, account, or dialect (%#)", async (patch) => {
    const next = await setup([completed()]).follow();
    const h = setup([completed()], {}, [{ ...base, ...patch }]);
    await h.router.complete(next);
    expect(hasBlob(h.calls)).toBe(false);
  });

  it("does not associate redirected responses or a replaced key with the previous issuer", async () => {
    const redirected = completed();
    Object.defineProperty(redirected, "redirected", { value: true });
    expect((await setup([redirected]).router.complete(request)).message.responsesReasoning).toBeUndefined();
    const entry = (key: string) => ({ ...base, apiKeys: [], apiKeyEntries: [{ id: "saved-slot", key }] });
    const next = await setup([completed()], {}, [entry("original")]).follow();
    const h = setup([completed()], {}, [entry("replacement")]);
    await h.router.complete(next);
    expect(hasBlob(h.calls)).toBe(false);
  });

  it("retains the original effort and history when only include is rejected, including during persistent fallback", async () => {
    const h = setup([completed(), refusal("Unsupported parameter: 'include'"), refusal("Persistent reasoning not supported"), completed()]);
    const next = await h.follow();
    expect((await h.router.complete({ ...next, persistentReasoning: true })).text).toBe("ok");
    expect(h.calls).toHaveLength(4);
    expect(h.calls[2]!.body.include).toBeUndefined();
    expect(h.calls[2]!.body.background).toBe(true);
    expect(h.calls[3]!.body.reasoning).toMatchObject({ effort: "max" });
    expect(h.calls.slice(1).every((c) => hasBlob(c.body))).toBe(true);
    expect(h.calls[3]!.body.include).toBeUndefined();
    await h.router.complete(next);
    expect(h.calls[4]!.body.include).toEqual(["reasoning.encrypted_content"]);
  });

  it("retries invalid replay only for this request, leaving opt-in active and diagnostics clean", async () => {
    const h = setup([completed(), refusal(`invalid_encrypted_content: ${marker}`, 422), completed()]);
    const next = await h.follow();
    expect((await h.router.complete(next)).text).toBe("ok");
    expect(hasBlob(h.calls[1])).toBe(true);
    expect(hasBlob(h.calls[2])).toBe(false);
    expect(h.calls[2]!.body.include).toEqual(["reasoning.encrypted_content"]);
    expect(h.calls[2]!.body.reasoning).toMatchObject({ effort: "max" });
    expect(hasBlob(h.diagnostics)).toBe(false);
  });

  it("does not mistake an outage or echo of a request field for a capability refusal", async () => {
    const h = setup([completed(), refusal(`Service fault. Unknown include. ${marker}`, 503)]);
    const next = await h.follow();
    const result = await h.router.complete(next);
    expect(result.error?.statusCode).toBe(503);
    expect(h.calls).toHaveLength(2);
    expect(hasBlob([result, h.diagnostics])).toBe(false);
  });

  it.each([
    { error: { message: "Unsupported parameter: temperature", param: "temperature" }, request: { include: ["reasoning.encrypted_content"] } },
    { error: { message: "Invalid request: please include an input message" } },
    { error: { message: "Missing required encrypted_content. Please include the original reasoning item." } },
    { detail: [{ loc: ["body", "temperature"], msg: "Invalid value", input: { include: ["reasoning.encrypted_content"] } }] },
  ])("ignores echoed request fields and unrelated directions to include input (%#)", async (payload) => {
    const h = setup([Response.json(payload, { status: 422 })]);
    expect((await h.router.complete(request)).error?.statusCode).toBe(422);
    expect(h.calls).toHaveLength(1);
  });

  it.each([
    { error: { code: "unsupported_parameter", param: "include", message: "Field not accepted" } },
    { detail: [{ type: "extra_forbidden", loc: ["body", "include", 0], msg: "Extra inputs are not permitted" }] },
    { error: { message: "不支持参数 include" } },
  ])("negotiates explicit include refusals in structured validation errors (%#)", async (payload) => {
    const h = setup([Response.json(payload, { status: 422 }), completed()]);
    expect((await h.router.complete(request)).text).toBe("ok");
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]!.body.include).toBeUndefined();
  });

  it("redacts private input echoed in a streamed error code", async () => {
    const h = setup([completed(), sse({ type: "response.failed", response: { error: { code: marker, message: "Request rejected" } } })]);
    const result = await h.router.complete(await h.follow());
    expect(result.error).toBeDefined();
    expect(hasBlob([result, h.diagnostics])).toBe(false);
  });

  it("bounds repeated include refusals under infinite retry and never replays after text", async () => {
    const error = { type: "response.failed", response: { error: { code: "unsupported_parameter", message: "Unsupported parameter: include" } } };
    for (const afterText of [false, true]) {
      const h = setup([afterText ? sse({ type: "response.output_text.delta", delta: "started" }, error) : sse(error), sse(error)],
        { retryPolicy: { mode: "infinite" } });
      expect((await h.router.complete(request)).error).toBeDefined();
      expect(h.calls).toHaveLength(afterText ? 1 : 2);
    }
  });

  it("retrieves queued background JSON from the same provider and preserves the first snapshot", async () => {
    const h = setup([Response.json({ status: "queued", id: "resp_job", output: [hidden] }),
      Response.json({ status: "completed", id: "resp_job", output: [{ ...hidden, encrypted_content: undefined }, answer] })]);
    const result = await h.router.complete({ ...request, persistentReasoning: true });
    expect(h.calls[1]?.url).toBe("https://first.test/v1/responses/resp_job");
    expect(h.calls[1]?.method).toBe("GET");
    expect(result.text).toBe("ok");
    expect(result.message.responsesReasoning?.items[0]?.encryptedContent).toBe(marker);
  });

  it("limits stateless gateway replay to opted-in items returned by this gateway", async () => {
    const h = setup([completed(), completed(), completed()]);
    const gateway = createLocalGateway({ router: h.router });
    const { url } = await gateway.start();
    const send = async (input: unknown, include: boolean) => {
      const res = await fetch(url + "/v1/responses", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: request.model, input, stream: false, ...(include ? { include: ["reasoning.encrypted_content"] } : {}) }) });
      expect(res.status).toBe(200);
      return await res.json() as { output: Record<string, unknown>[] };
    };
    try {
      const first = await send("first", false);
      expect(hasBlob(first)).toBe(false);
      const second = await send([hidden, { role: "user", content: "second" }], true);
      expect(hasBlob(h.calls[1])).toBe(false);
      expect(hasBlob(second)).toBe(true);
      await send([...second.output, { role: "user", content: "third" }], true);
      expect(hasBlob(h.calls[2])).toBe(true);
    } finally { await gateway.stop(); }
  });
});
