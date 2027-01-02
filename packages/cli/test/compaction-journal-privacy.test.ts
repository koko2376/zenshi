import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { createAgentSession } from "../src/sdk.js";

it.each([false, true])("only links a text-only journal after compaction (private sibling: %s)", async (privateSibling) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "compact-journal-"));
  const sessionFile = path.join(cwd, "session.jsonl");
  const handle = await createAgentSession({
    cwd, homeDir: cwd, sessionFile, autoMemory: false, enableLifecycleHooks: false,
    streamFn: async function* () { throw new Error("Unexpected model call"); },
  });
  try {
    if (privateSibling) {
      await handle.session.appendMessage({
        role: "assistant", content: [{ type: "text", text: "sibling" }],
        responsesReasoning: { scope: "private", items: [{ outputIndex: 0, summary: [], encryptedContent: "opaque-replay" }] },
      });
      handle.fork(null);
    }
    await handle.session.appendMessage({ role: "user", content: [{ type: "text", text: "visible context ".repeat(200) }] });
    await handle.session.appendMessage({ role: "assistant", content: [{ type: "text", text: "done" }] });
    const entry = await handle.compact({ allowFullCompaction: true, keepRecentTokens: 0, summarizer: () => "summary" });
    expect(entry).not.toBeNull();
    const notes = handle.session.getBranch().flatMap((record) => record.kind === "message" ? record.content : [])
      .map((part) => part.type === "text" ? part.text : "").join("\n");
    expect(notes.includes(sessionFile)).toBe(!privateSibling);
    expect(notes).not.toContain("opaque-replay");
  } finally {
    await handle.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
