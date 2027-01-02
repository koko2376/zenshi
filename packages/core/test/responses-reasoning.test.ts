import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  openaiResponsesTranslator, responsesScope, type GenerationRequest, type ResponsesReasoningState,
} from "@zenshi/ai";
import { buildSessionContext, SessionStore } from "@zenshi/session";
import { ZenshiAgent, type AgentEvent, type StreamGeneratorFn } from "../src/index.js";

const model = "reasoning-test";
const baseUrl = "https://fixture.invalid/v1";
const scope = responsesScope(baseUrl, model, "primary");
const endpoint = { baseUrl, model, responsesScope: scope };
const first = { encryptedContent: "private-A+/== ", summary: ["hidden-summary"], id: "rs_a", outputIndex: 0 };
const second = { encryptedContent: "private-B", summary: [], outputIndex: 2 };
const state: ResponsesReasoningState = { scope, items: [first] };

function expectPrivate(value: unknown) {
  expect(JSON.stringify(value)).not.toMatch(/responsesReasoning|responses_reasoning|private-|hidden-summary/);
}

describe("Assistant Responses replay", () => {
  it("retains ordered items across parallel tools and a journal reopen without exposing them to hooks", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "zenshi-replay-"));
    const filePath = join(cwd, "history.jsonl");
    const requests: GenerationRequest[] = [];
    const events: AgentEvent[] = [];
    const hookInputs: unknown[] = [];
    const text = "Checking.";
    const completed: ResponsesReasoningState = {
      scope, items: [first, second], outputOrder: [
        { type: "reasoning", outputIndex: 0 }, { type: "message", textLength: text.length },
        { type: "reasoning", outputIndex: 2 }, { type: "function_call", callId: "a" },
        { type: "function_call", callId: "b" },
      ],
    };
    const streamFn: StreamGeneratorFn = async function* (request) {
      requests.push(request);
      if (requests.length === 1) {
        yield { type: "responses_reasoning", state };
        yield { type: "text_delta", text };
        yield { type: "responses_reasoning", state: { scope, items: [second] } };
        for (const id of ["a", "b"]) {
          const args = { path: `${id}.txt` };
          yield { type: "tool_call_start", id, name: "read" };
          yield { type: "tool_call_end", id, name: "read", arguments: args, argumentsJson: JSON.stringify(args) };
        }
        yield { type: "responses_reasoning", state: completed };
        yield { type: "done", stopReason: "tool_use" };
        return;
      }
      yield { type: "text_delta", text: "Done." };
      yield { type: "done", stopReason: "end_turn" };
    };
    let session = await SessionStore.create({ cwd, filePath });
    try {
      for (const id of ["a", "b"]) await writeFile(join(cwd, `${id}.txt`), `result-${id}`);
      const agent = new ZenshiAgent({
        cwd, session, model, streamFn,
        onTransformContext: (info) => {
          hookInputs.push(info);
          return { messages: structuredClone(info.messages) };
        },
        onBeforeTurn: (info) => { hookInputs.push(info); },
        onBeforeStep: (info) => { hookInputs.push(info); },
      });
      agent.subscribe((event) => { events.push(event); });
      expect(await agent.prompt("Check both files.")).toMatchObject({ toolCalls: 2, finalText: "Done." });
      expect(hookInputs).toHaveLength(6);
      expectPrivate([events, hookInputs, buildSessionContext(session)]);
      await session.close();
      session = await SessionStore.open(filePath);
      expect(session.getRecoveryWarnings()).toEqual([]);
      expect(session.getBranch()[1]).toMatchObject({
        role: "assistant", content: [{ type: "text", text }], responsesReasoning: completed,
      });
      await new ZenshiAgent({ cwd, session, model, streamFn }).prompt("And now?");
      expect(requests).toHaveLength(3);
      for (const { messages } of requests.slice(1)) {
        expect(messages[1]?.responsesReasoning).toStrictEqual(completed);
        expect(messages[1]?.content.map((part) => part.type)).toEqual(["text", "tool_call", "tool_call"]);
        expect(messages.slice(2, 4).map((m) => m.role)).toEqual(["tool", "tool"]);
        expectPrivate([messages[1]?.content, messages.slice(2)]);
        const request = { model, messages };
        const input = openaiResponsesTranslator.encodeRequest(request, endpoint).body.input as Record<string, unknown>[];
        expect(input.slice(1, 8).map((item) => item.type)).toEqual([
          "reasoning", "message", "reasoning", "function_call", "function_call", "function_call_output", "function_call_output",
        ]);
        expect(input[1]?.encrypted_content).toBe(first.encryptedContent);
        expect(input[3]?.encrypted_content).toBe(second.encryptedContent);
        expectPrivate(openaiResponsesTranslator.encodeRequest(request, {
          ...endpoint, responsesScope: responsesScope(baseUrl, model, "other"),
        }).body);
      }
    } finally {
      await session.close();
      await rm(cwd, { recursive: true, force: true });
    }
  });

  it("replays a completed encrypted-only turn, clearing the previous attempt and creating no visible text", async () => {
    const cwd = "/fixture";
    const session = SessionStore.inMemory({ cwd });
    const requests: GenerationRequest[] = [];
    const expected = {
      scope, items: [{ ...first, summary: [] }], outputOrder: [{ type: "reasoning", outputIndex: 0 }],
    };
    const streamFn: StreamGeneratorFn = async function* (request) {
      requests.push(request);
      if (requests.length === 1) {
        yield { type: "responses_reasoning", state: { scope, items: [second] } };
        yield { type: "retry_reset", attempt: 1, maxAttempts: 2, reason: `Retry ${second.encryptedContent}` };
        yield* openaiResponsesTranslator.decodeJsonResponse({
          status: "completed", output: [{ type: "reasoning", id: first.id, encrypted_content: first.encryptedContent }],
        }, endpoint);
        return;
      }
      yield { type: "text_delta", text: "Answer." };
      yield { type: "done", stopReason: "end_turn" };
    };
    const agent = new ZenshiAgent({ cwd, session, model, streamFn });
    const events: AgentEvent[] = [];
    agent.subscribe((event) => { events.push(event); });
    const result = await agent.prompt("First");
    expect(result.finalText).toBe("");
    expect(session.getBranch()[1]).toMatchObject({ role: "assistant", content: [], responsesReasoning: expected });
    expect(buildSessionContext(session).messages.map((m) => m.role)).toEqual(["user"]);
    await agent.prompt("Next");
    expect(requests[1]?.messages[1]).toStrictEqual({ role: "assistant", content: [], responsesReasoning: expected });
    const input = openaiResponsesTranslator.encodeRequest(requests[1]!, endpoint).body.input as Record<string, unknown>[];
    expect(input.map((item) => item.type)).toEqual(["message", "reasoning", "message"]);
    expectPrivate(events);
  });

  it("drops replay data for transformed messages, plugin-supplied metadata, and failed attempts", async () => {
    const cwd = "/fixture";
    const session = SessionStore.inMemory({ cwd });
    await session.appendMessage({ role: "assistant", content: [{ type: "text", text: "Original." }], responsesReasoning: state });
    const requests: GenerationRequest[] = [];
    const streamFn: StreamGeneratorFn = async function* (request) {
      requests.push(request);
      yield { type: "responses_reasoning", state };
      yield { type: "error", error: {
        code: "FAILED", message: `Rejected ${first.encryptedContent}`, retryable: false, cause: { state },
      } };
    };
    const agent = new ZenshiAgent({
      cwd, session, model, streamFn,
      onTransformContext: ({ messages }) => ({
        messages: [{ role: "assistant", content: [{ type: "text", text: "Modified." }], responsesReasoning: state }, ...messages.slice(1)],
      }),
    });
    const events: AgentEvent[] = [];
    agent.subscribe((event) => { events.push(event); });
    await agent.prompt("Next");
    expect(requests).toHaveLength(1);
    expectPrivate([requests, events]);
    expect(events.find((event) => event.type === "error")?.error.message).toContain("Rejected");
    expect(session.getBranch()).toHaveLength(2);
  });
});
