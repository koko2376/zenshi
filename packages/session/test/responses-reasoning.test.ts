import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildSessionContext, computePrefixHash, createExtractiveSummary, estimateTokens, runCompaction,
  serializeContextForCacheCheck, SessionStore, validateSessionEntry,
} from "../src/index.js";

const item = { encryptedContent: "opaque-data".repeat(2_000), summary: ["private-summary"], outputIndex: 0 };
const state = { scope: computePrefixHash("test"), items: [item] };
const assistant = { role: "assistant", content: [{ type: "text", text: "Visible answer" }] } as const;

describe("Private assistant protocol state", () => {
  it("keeps v1 entries valid and checks opaque metadata only on assistant messages", () => {
    const entry = { kind: "message", id: "id", parentId: null, timestamp: 1, ...assistant };
    expect(validateSessionEntry(entry)).toEqual(entry);
    expect(() => validateSessionEntry({ ...entry, role: "user", responsesReasoning: state })).toThrow();
    expect(() => validateSessionEntry({ ...entry, role: "tool_result", responsesReasoning: state })).toThrow();
    for (const malformed of [
      null, { ...state, scope: "" }, { ...state, items: [] },
      { ...state, items: [{ ...item, encryptedContent: 7 }] },
      { ...state, items: [{ ...item, summary: [null] }] },
      { ...state, items: [{ ...item, outputIndex: -1 }] },
      { ...state, outputOrder: [{ type: "message", textLength: 1.5 }] },
      { ...state, outputOrder: [{ type: "function_call", callId: "" }] },
    ]) {
      expect(() => validateSessionEntry({ ...entry, responsesReasoning: malformed })).toThrow(/replay metadata/);
    }
  });

  it("keeps estimates and custom summaries clean and replays only the active branch after compaction", async () => {
    const session = SessionStore.inMemory({ cwd: "/fixture" });
    await session.appendMessage({ role: "user", content: [{ type: "text", text: "First" }] });
    const old = await session.appendMessage({ ...assistant, responsesReasoning: state });
    await session.appendMessage({ role: "user", content: [{ type: "text", text: "Next" }] });
    const recent = await session.appendMessage({ ...assistant, responsesReasoning: state });
    const replay = { includeResponsesReasoning: true, includeThinking: false };
    const context = buildSessionContext(session, undefined, replay);
    const visible = buildSessionContext(session);
    expect(estimateTokens(old)).toBe(estimateTokens(assistant));
    expect(context.estimatedTokens).toBe(visible.estimatedTokens);
    expect(JSON.stringify(visible)).not.toMatch(/opaque-data|private-summary|responsesReasoning/);
    expect(serializeContextForCacheCheck(context.messages)).not.toMatch(/opaque-data|private-summary/);
    expect(context.contextHash).not.toBe(visible.contextHash);
    expect(context.messages[1]?.responsesReasoning).toEqual(state);
    expect(context.messages[1]?.responsesReasoning).not.toBe(old.responsesReasoning);
    const compacted = await runCompaction(session.getBranch(), (preparation) => {
      expect(JSON.stringify(preparation)).not.toMatch(/opaque-data|private-summary|responsesReasoning/);
      return createExtractiveSummary(preparation);
    }, {
      keepRecentTokens: 1,
      estimateMessageTokens(entry) {
        expect(entry.responsesReasoning).toBeUndefined();
        return estimateTokens(entry);
      },
    });
    expect(compacted?.entry.firstKeptEntryId).toBe(recent.id);
    await session.appendCompaction(compacted!.entry);
    const kept = buildSessionContext(session, undefined, replay).messages;
    expect(kept.filter((m) => m.responsesReasoning)).toHaveLength(1);
    expect(kept.at(-1)?.responsesReasoning).toEqual(state);
    expect(buildSessionContext(session, old.id, replay).messages.at(-1)?.responsesReasoning).toEqual(state);
  });

  it("omits replay payloads from damaged journal diagnostics", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "zenshi-recovery-"));
    const filePath = join(cwd, "history.jsonl");
    let store = await SessionStore.create({ cwd, filePath });
    try {
      await store.close();
      await appendFile(filePath, '{"responsesReasoning":{"items":[{"encryptedContent":"opaque-data" broken');
      store = await SessionStore.open(filePath, { readOnly: true });
      const warnings = store.getRecoveryWarnings();
      expect(warnings).toHaveLength(1);
      expect(JSON.stringify(warnings)).not.toContain("opaque-data");
    } finally {
      await store.close();
      await rm(cwd, { recursive: true, force: true });
    }
  });
});
