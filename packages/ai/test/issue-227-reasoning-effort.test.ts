import { describe, expect, it } from "vitest";
import {
  AccountPool, SmartRouter, getTranslator, userMessage,
  type ProtocolDialect, type ReasoningEffort,
} from "../src/index.js";
import { clampReasoningEffort } from "../src/model-capabilities.js";

const request = { model: "group/test", messages: [userMessage("test")], reasoningEffort: "max" as const };
function encode(dialect: ProtocolDialect, model: string, effort: ReasoningEffort = "max",
  reasoningEfforts?: readonly ReasoningEffort[], baseUrl = "https://gateway.test/v1") {
  return getTranslator(dialect).encodeRequest({ ...request, reasoningEffort: effort }, {
    model, baseUrl, ...(reasoningEfforts ? { reasoningEfforts } : {}),
  }).body;
}

describe("#227 highest supported reasoning effort", () => {
  it.each([
    ["minimax-m4", "max"], ["minimax/MiniMax-M4-Highspeed", "max"], ["deepseek-v4.1-flash-paid", "max"],
    ["deepseek/deepseek-v4-pro", "max"], ["kimi-k3.2-flash", "max"], ["glm-5.2", "max"], ["glm-5.3", "max"],
    ["gpt-5.6", "max"], ["gpt-6.3-astra", "max"], ["openai/gpt-6.2-sol-900k", "max"],
    ["gpt-5.4", "xhigh"], ["gpt-5.1", "high"], ["o3", "high"], ["grok-4.6", "xhigh"],
    ["custom/unknown", "max"],
  ])("selects the top tier for %s using the resolved endpoint model", (model, expected) => {
    expect(encode("openai-chat", model).reasoning_effort).toBe(expected);
    expect(encode("openai-responses", model).reasoning).toMatchObject({ effort: expected });
  });

  it.each(["low", "medium", "high", "xhigh", "max"] as const)("keeps M4 %s distinct across protocols", (level) => {
    expect(encode("openai-chat", "minimax-m4", level).reasoning_effort).toBe(level);
    expect(encode("openai-responses", "minimax-m4", level).reasoning).toMatchObject({ effort: level });
    expect(encode("anthropic-messages", "minimax-m4", level).output_config).toEqual({ effort: level });
    const routed = encode("openai-chat", "minimax/minimax-m4:floor", level, undefined, "https://openrouter.ai/api/v1");
    expect(routed.reasoning).toEqual({ effort: level });
    expect(routed.reasoning_effort).toBeUndefined();
  });

  it("uses native toggles without inventing unsupported DeepSeek tiers", () => {
    const model = "deepseek-v4.1-flash-paid";
    for (const effort of ["max", "xhigh"] as const) {
      expect(encode("openai-chat", model, effort)).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "max" });
      expect(encode("anthropic-messages", model, effort)).toMatchObject({ thinking: { type: "enabled" }, output_config: { effort: "max" } });
    }
    expect(encode("openai-chat", model, "low").reasoning_effort).toBe("low");
    expect(encode("openai-chat", "deepseek-v4-pro", "low").reasoning_effort).toBe("high");
    expect(encode("openai-chat", model, "none").thinking).toEqual({ type: "disabled" });
    expect(encode("anthropic-messages", model, "none").output_config).toBeUndefined();
    expect(encode("openai-chat", model, "max", undefined, "https://example.services.ai.azure.com").reasoning_effort).toBe("high");
  });

  it("prefers declared levels, honors the floor, and keeps the model's default when unset", () => {
    const levels = ["xhigh", "low", "none", "high"] as const;
    expect(encode("openai-chat", "minimax-m4", "max", levels).reasoning_effort).toBe("xhigh");
    expect(encode("openai-chat", "o3", "max", ["max", "low"]).reasoning_effort).toBe("max");
    expect(encode("openai-responses", "custom", "max", ["medium", "low"]).reasoning).toMatchObject({ effort: "medium" });
    expect(encode("openai-chat", "custom", "max", ["none"]).reasoning_effort).toBeUndefined();
    expect(clampReasoningEffort("medium", levels)).toBe("low");
    expect(clampReasoningEffort("low", ["none", "high", "max"])).toBe("high");
    expect(encode("openai-chat", "gpt-4o").reasoning_effort).toBeUndefined();
    expect(encode("openai-chat", "minimax-m4", "none").reasoning_effort).toBeUndefined();
    expect(getTranslator("openai-chat").encodeRequest({ model: "minimax-m4", messages: request.messages },
      { model: "minimax-m4", baseUrl: "https://gateway.test" }).body.reasoning_effort).toBeUndefined();
  });

  it.each([["gemini-4-carbon", "HIGH"], ["gemini-4-neon", "XHIGH"], ["gemini-4-hydrogen", "XHIGH"],
    ["gemini-helium", "XHIGH"]])("uses the native thinking level for %s", (model, level) => {
    expect(encode("gemini", model).generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: level } });
  });

  it("does not replace a hosted persistent deadline with a fixed effort", () => {
    const ctx = { model: "gpt-6.3-astra", baseUrl: "https://gateway.test" };
    const hosted = getTranslator("openai-responses").encodeRequest({ ...request, persistentReasoning: true }, ctx);
    expect(hosted.body.reasoning).not.toHaveProperty("effort");
    const clock = getTranslator("openai-responses").encodeRequest({ ...request, persistentReasoning: true, persistentReasoningMode: "client-clock" }, ctx);
    expect(clock.body.reasoning).toMatchObject({ effort: "max" });
  });

  it("re-evaluates the original choice after failover to a different model", async () => {
    const bodies: Record<string, unknown>[] = [];
    const endpoints = ["gpt-5.4", "minimax-m4"].map((model, i) => ({ id: `route-${i}`, dialect: "openai-chat" as const,
      model, baseUrl: `https://route-${i}.test/v1`, priority: i + 1, apiKeys: ["test"] }));
    const pool = new AccountPool({ endpoints, groups: [{ id: request.model, strategy: "sequential", endpointIds: endpoints.map((e) => e.id) }] });
    const router = new SmartRouter({ pool, retryPolicy: { mode: "off" }, fetch: async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return bodies.length === 1 ? Response.json({ error: { message: "unavailable" } }, { status: 503 })
        : Response.json({ choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] });
    } });
    expect((await router.complete(request)).text).toBe("ok");
    expect(bodies.map((b) => [b.model, b.reasoning_effort])).toEqual([["gpt-5.4", "xhigh"], ["minimax-m4", "max"]]);
    expect(request.reasoningEffort).toBe("max");
  });
});
