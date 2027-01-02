import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceService } from "../src/main/workspace-service.js";
import { ChatCanvas, type ChatCanvasProps } from "../src/renderer/components/chat/ChatCanvas.js";
import { SettingsView } from "../src/renderer/components/settings/SettingsView.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { ChatMessageItem, ChatTurnSegment, SessionDetail, ThreadStatus, ToolCallBlock } from "../src/shared/contracts.js";

// Exercise the actual buttons, remounting between draws as when switching conversations.
const buttons = vi.hoisted(() => new Map<string, () => void>());
function observe(props: unknown) {
  const button = props as { "data-testid"?: string; onClick?: () => void };
  if (button?.["data-testid"] && button.onClick) buttons.set(button["data-testid"], button.onClick);
}
vi.mock("react/jsx-dev-runtime", async (load) => {
  const dev = await load<typeof import("react/jsx-dev-runtime")>();
  return { ...dev, jsxDEV(...args: Parameters<typeof dev.jsxDEV>) {
    if (args[0] === "button") observe(args[1]);
    return dev.jsxDEV(...args);
  } };
});
vi.mock("react/jsx-runtime", async (load) => {
  const jsx = await load<typeof import("react/jsx-runtime")>();
  const wrap = (create: typeof jsx.jsx) => (...args: Parameters<typeof jsx.jsx>) => {
    if (args[0] === "button") observe(args[1]);
    return create(...args);
  };
  return { ...jsx, jsx: wrap(jsx.jsx), jsxs: wrap(jsx.jsxs) };
});

const startedAt = Date.now() - 6_000;
const tool: ToolCallBlock = {
  id: "read", name: "read", argsSummary: "notes.txt", argsJson: '{"path":"notes.txt"}', startedAt, status: "running",
};
const thought: ChatTurnSegment = { id: "th", kind: "thinking", thinking: "Check the input", startedAt };
const action: ChatTurnSegment = { id: "tools", kind: "tools", toolCallIds: [tool.id] };
const turn: ChatMessageItem = {
  id: "turn", parentId: null, role: "assistant", createdAt: startedAt, content: "Checking now.", toolCalls: [tool],
  segments: [thought, { id: "intro", kind: "text", content: "Checking now." }, action],
};
function draw(message: ChatMessageItem, status: ThreadStatus = "working", props: Partial<ChatCanvasProps> = {}, id = "first") {
  buttons.clear();
  const session: SessionDetail = {
    summary: { id, status, projectId: "project", title: "Inspect notes", cwd: "/fixture", model: "model", groupId: "group",
      reasoningEffort: "medium", unreadCount: 0, messageCount: 1, leafId: message.id, branchCount: 1,
      updatedAt: startedAt, contextUsedTokens: 0, contextWindowTokens: 8192, cacheHitRatePct: 0, estimatedCostUsd: 0 },
    messages: [message], branches: [], queuedTurns: [],
  };
  return renderToStaticMarkup(<I18nProvider mode="en-US">
    <ChatCanvas session={session} keepWorkCollapsed conversationWidth="760px" savedScrollTop={0}
      onScrollPositionChange={vi.fn()} onForkMessage={vi.fn()} onOpenArtifact={vi.fn()} onCancelQueued={vi.fn()}
      onReorderQueued={vi.fn()} onQuickPrompt={vi.fn()} {...props} />
  </I18nProvider>);
}

describe("#230 keep work details collapsed", () => {
  it("opts in through Appearance, saves the choice across restarts, and can be turned off", () => {
    const root = mkdtempSync(join(tmpdir(), "zenshi-collapse-"));
    try {
      const renderSettings = () => {
        const service = new WorkspaceService({ dataDir: join(root, "state"), defaultWorkspacePath: root });
        return renderToStaticMarkup(<I18nProvider mode="zh-CN">
          <SettingsView open modal={false} activeTab="appearance-shortcuts" settings={service.getSettings()}
            onSettingsChange={(next) => service.updateSettings({ appearance: next.appearance })} />
        </I18nProvider>);
      };
      const switchId = "settings-keep-work-collapsed";
      expect(renderSettings()).toContain(`data-testid="${switchId}" aria-checked="false" aria-label="保持工作过程折叠"`);
      buttons.get(switchId)!();
      expect(renderSettings()).toContain(`data-testid="${switchId}" aria-checked="true"`);
      buttons.get(switchId)!();
      expect(renderSettings()).toContain(`data-testid="${switchId}" aria-checked="false"`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps a single disclosure through live thinking, tool calls and the wait for more tokens", () => {
    const folded = /data-testid="worked-summary-toggle" aria-expanded="false"/;
    for (const message of [
      { ...turn, toolCalls: [], content: "", segments: [thought] },
      turn,
      { ...turn, toolCalls: [{ ...tool, status: "done" as const }] },
      { ...turn, segments: [...turn.segments!, { ...thought, id: "post" }] },
    ]) {
      const html = draw(message);
      expect(html).toMatch(folded);
      expect(html).toContain("Working ");
      expect(html).not.toMatch(/Check the input|Checking now|notes\.txt|thinking-disclosure|tool-group-collapsible|worked-summary-details/);
    }
    const regular = draw(turn, "working", { keepWorkCollapsed: false });
    expect(regular).toContain("Checking now.");
    expect(regular).toContain("tool-group-collapsible");
    expect(regular).not.toContain("worked-summary-group");
  });

  it("remembers a manual choice through updates and completion, scoped by session and turn", () => {
    const plan: ToolCallBlock = { ...tool, id: "plan", name: "update_steps", status: "done",
      argsJson: JSON.stringify({ steps: [{ title: "Review files", status: "in_progress" }] }) };
    const message = { ...turn, toolCalls: [tool, plan], segments: [...turn.segments!,
      { ...action, id: "plan-action", toolCallIds: [plan.id] }] };
    expect(draw(message)).not.toContain("step-plan-wrapper");
    buttons.get("worked-summary-toggle")!();
    expect(draw(message)).toContain("Review files");
    expect(draw(message)).toContain("Checking now.");
    expect(draw({ ...message, id: "second-turn" })).not.toContain("worked-summary-details");
    expect(draw(message, "working", {}, "second-session")).not.toContain("worked-summary-details");
    const done = { ...message, toolCalls: [{ ...tool, status: "done" as const }, plan] };
    expect(draw(done, "done")).toContain('data-testid="worked-summary-toggle" aria-expanded="true"');
    buttons.get("worked-summary-toggle")!();
    expect(draw(done, "done")).not.toContain("worked-summary-details");
  });

  it("leaves direct replies, interleaved answer prose and files outside the fold", () => {
    const answer = [
      { id: "a1", kind: "text" as const, content: "Result " }, thought,
      { id: "a2", kind: "text" as const, content: "ready." },
    ];
    const plan = { ...tool, id: "plan", name: "update_focus", argsJson: '{"focus":"Finishing"}' };
    for (const withTool of [false, true]) {
      const message: ChatMessageItem = { ...turn, content: "Result ready.",
        toolCalls: withTool ? [{ ...tool, status: "done" }, plan] : [],
        segments: withTool ? [action, ...answer, { ...action, id: "focus", toolCallIds: [plan.id] }] : answer,
        artifacts: [{ id: "file", title: "Report.md", path: "Report.md", kind: "markdown", content: "report", updatedAt: startedAt }],
      };
      expect(draw(message)).toContain("Result ready.");
      const done = draw(message, "done");
      expect(done).toContain("Worked for ");
      expect(done).toContain("Result ready.");
      expect(done).toContain('data-testid="resource-card"');
      expect(done).not.toMatch(/Check the input|Finishing|thinking-disclosure|worked-summary-details/);
    }
    const plain = draw({ ...turn, toolCalls: [], segments: [], content: "Just text." });
    expect(plain).toContain("Just text.");
    expect(plain).not.toContain("worked-summary-group");
    expect(draw({ ...turn, segments: [], thinking: "private", content: "Older reply" }, "done")).toContain("Older reply");
  });

  it("keeps approvals, questions, failure indicators and recovery controls visible", () => {
    const live = draw(turn, "working", {
      pendingApprovals: [{ requestId: "approve", sessionId: "first", toolCallId: tool.id, toolName: "read",
        argsSummary: "", argsJson: "{}", cwd: "/fixture", reason: "Allow access", createdAt: startedAt }],
      onRespondApproval: vi.fn(),
      pendingQuestions: [{ requestId: "ask", sessionId: "first", createdAt: startedAt,
        questions: [{ id: "q", question: "Which file?", options: ["A", "B"] }] }], onRespondQuestion: vi.fn(),
    });
    expect(live).toContain("tool-approval-card");
    expect(live).toContain("structured-question-card");
    const failed = draw({ ...turn, toolCalls: [{ ...tool, status: "error", output: "Tool failed" }],
      segments: [action, { id: "failed", kind: "compaction", status: "error" }],
      turnError: { category: "execution", rawMessage: "Try again", retryable: true, timestamp: startedAt },
    }, "error", { onRetryMessage: vi.fn() });
    expect(failed).toContain("1 error");
    expect(failed).toContain("Compaction failed");
    expect(failed).toContain("turn-error-card");
    expect(failed).toContain("turn-error-retry-btn");
  });
});
