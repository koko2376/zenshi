import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SwarmEditModelsModal, SwarmTab } from "../src/renderer/components/aux-pane/SwarmTab.js";
import { SubagentsTab } from "../src/renderer/components/aux-pane/SubagentsTab.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import { modelDisplay, subagentModelDisplay } from "../src/renderer/lib/model-display.js";
import { displayBoardMessage } from "../src/renderer/lib/swarm-model-messages.js";
import type { ModelEndpointConfig, RoutingGroupConfig, SwarmOverviewSnapshot } from "../src/shared/contracts.js";

const first: ModelEndpointConfig = {
  id: "ep-one", label: "Fast", model: "shared", wireModel: "wire/*", providerLabel: "North",
  baseUrl: "https://api.openai.com/v1", dialect: "openai-chat", enabled: true, tier: "standard",
  priority: 1, weight: 1, billing: "payg", health: "healthy",
};
const second: ModelEndpointConfig = {
  ...first, id: "ep-two", providerLabel: "南线", baseUrl: "https://internal.example/v1", wireModel: "wire-two",
};
const endpoints = [first, second];
const groups: RoutingGroupConfig[] = [
  { id: "g-team", label: "Review team", strategy: "round-robin", endpointIds: ["ep-two", "ep-one"] },
  { id: "model/ep-two", label: "Stale synthetic group", strategy: "smart", endpointIds: ["ep-one"] },
];
const changed = 'Updated member models: @coordinator -> "model/ep-two" (max), @review -> "ep-two" (max), @qa -> "group/g-team".';
const stall = '@coordinator [stall] Worker encountered error: Unrecognized model or routing reference "North/shared". Valid references — groups: group/g-team, model/ep-one, model/ep-two; endpoints: ep-one, ep-two; auto models: auto/shared.';
const swarm: SwarmOverviewSnapshot = {
  active: true, goal: "Review", updatedAt: 1, threads: [], screenshots: [],
  members: [
    { name: "coordinator", role: "coordinator", model: "inherit", modelSource: "main", state: "working", workspaceMode: "inherit", lastSeenAt: 1 },
    { name: "review", role: "worker", model: "model/ep-two", modelSource: "fixed", state: "waiting", workspaceMode: "inherit", lastSeenAt: 1 },
    { name: "qa", role: "worker", model: "group/g-team", state: "waiting", workspaceMode: "inherit", lastSeenAt: 1 },
  ],
  messages: [
    { seq: 1, kind: "system", agent: "coordinator", text: changed, mentions: ["review", "qa"], timestamp: "2026-01-01" },
    { seq: 2, kind: "stall", agent: "review", text: stall, mentions: ["coordinator"], timestamp: "2026-01-01" },
  ],
};

describe("#229 swarm and subagent model labels", () => {
  it("prefers explicit pins to synthetic groups and aliases, without guessing a provider for ambiguous names", () => {
    const resolve = (ref: string) => modelDisplay(ref, endpoints, groups).combined;
    expect(resolve("model/ep-two")).toBe("南线 · shared");
    expect(resolve("ep-one")).toBe("North · shared");
    expect(resolve("wire-two")).toBe("南线 · shared");
    expect(resolve("wire/shared")).toBe("North · shared");
    expect(resolve("Fast")).toBe("Fast");
    expect(resolve("shared")).toBe("shared");
    expect(resolve("group/g-team")).toBe("Review team");
    expect(resolve("g-team")).toBe("Review team");
    expect(resolve("auto/shared")).toBe("Auto · shared");
    expect(modelDisplay("ep-two", [{ ...first, model: "ep-two" }, second]).combined).toBe("南线 · shared");
    expect(modelDisplay("ep-two", endpoints, [{ ...groups[0]!, id: "ep-two" }]).combined).toBe("Review team");
  });

  it("uses only safe display fields and never falls back to connection details", () => {
    const custom = { ...second, providerLabel: undefined, label: "shared" };
    const resolve = (ep: ModelEndpointConfig) => modelDisplay(`model/${ep.id}`, [ep]).combined;
    expect(resolve(custom)).toBe("shared");
    expect(resolve({ ...custom, label: "Local" })).toBe("Local · shared");
    expect(resolve({ ...first, providerLabel: undefined })).toBe("OpenAI · shared");
    expect(resolve({ ...custom, providerLabel: "ep-two" })).toBe("shared");
    expect(resolve({ ...custom, providerLabel: "model/ep-two" })).toBe("shared");
    expect(resolve({ ...custom, providerLabel: "https://internal.example/path" })).toBe("shared");
    expect(resolve({ ...custom, providerLabel: "token=redacted" })).toBe("shared");
    expect(resolve({ ...custom, providerLabel: "SHARED" })).toBe("shared");
    expect(modelDisplay("model/ep-deleted", endpoints).combined).toBe("—");
  });

  it("projects the two legacy board diagnostics, deduplicates pins, and keeps human posts untouched", () => {
    const update = displayBoardMessage({ kind: "system", text: changed }, endpoints, groups, false);
    expect(update).toContain("@coordinator, @review → 南线 · shared (max)");
    expect(update).toContain("@qa → Review team");
    const failure = displayBoardMessage({ kind: "stall", text: stall }, endpoints, groups, false);
    expect(failure).toContain("@coordinator [stall]");
    expect(failure).toContain("North/shared");
    expect(failure).toContain("Review team, North · shared, 南线 · shared, Auto · shared");
    expect(failure.match(/南线/g)).toHaveLength(1);
    expect(failure).not.toMatch(/ep-one|ep-two|g-team/);
    for (const text of [changed, stall, "Investigate model/ep-one and ep-two."]) {
      expect(displayBoardMessage({ kind: "message", text }, endpoints, groups, false)).toBe(text);
      expect(displayBoardMessage({ kind: "brief", text }, endpoints, groups, false)).toBe(text);
    }
    const note = "@coordinator [stall] see model/ep-one";
    expect(displayBoardMessage({ kind: "stall", text: note }, endpoints, groups, false)).toBe(note);
  });

  it("keeps manual switch targets, efforts and reasons across both event formats", () => {
    for (const text of [
      'Updated model "model/ep-two", effort max for @review (see model/ep-one).',
      'Switched model for @review, @qa to "model/ep-two" (see model/ep-one).',
    ]) {
      expect(displayBoardMessage({ kind: "system", text }, endpoints, groups, false))
        .toBe(text.replace("model/ep-two", "南线 · shared"));
    }
  });

  it.each(["en-US", "zh-CN"] as const)("renders compact worker labels, picker and board in %s without changing raw data", (mode) => {
    const html = renderToStaticMarkup(<I18nProvider mode={mode}>
      <SwarmTab swarm={swarm} mainModel="model/ep-one" activeSwarmModel="model/ep-two"
        endpoints={endpoints} routingGroups={groups} onUpdateSwarmModel={() => {}} />
      <SwarmEditModelsModal members={swarm.members} endpoints={endpoints} routingGroups={groups}
        activeSwarmModel="model/ep-two" isPaused={false} isZh={mode === "zh-CN"} stateLabel={String}
        onSave={() => {}} onClose={() => {}} />
    </I18nProvider>);
    expect(html).toMatch(/data-testid="swarm-member-route-coordinator"[^>]*title="North · shared"/);
    expect(html).toMatch(/data-testid="swarm-member-route-review"[^>]*title="南线 · shared"/);
    expect(html).toMatch(/data-testid="swarm-member-route-qa"[^>]*title="Review team"/);
    expect(html).toContain('data-testid="swarm-board-message-2"');
    expect(html).toContain("南线 · shared (max)");
    expect(html).not.toMatch(/ep-(one|two)|group\/g-team|internal\.example|Stale synthetic group/);
    expect(swarm.messages.map((m) => m.text)).toEqual([changed, stall]);
  });

  it("uses the subagent's resolved endpoint for duplicate models and preserves the requested group in the tooltip", () => {
    const route = { model: "shared", requestedModel: "group/g-team", resolvedEndpointId: "ep-two" };
    const html = renderToStaticMarkup(<I18nProvider mode="en-US">
      <SubagentsTab subagents={[{ ...route, name: "review", id: "a", parentSessionId: "s", role: "reviewer", status: "done",
        summary: "Done", startedAt: 1, completedAt: 2,
        tokenUsage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2 } }]}
        endpoints={endpoints} routingGroups={groups} />
    </I18nProvider>);
    expect(html).toContain('title="Review team → 南线 · shared">南线 · shared</span>');
    expect(html).not.toMatch(/ep-two|g-team|internal\.example/);
    expect(subagentModelDisplay(route, [first], groups, false).label).toBe("shared");
    for (const requestedModel of ["ep-two", "model/ep-two"]) {
      expect(subagentModelDisplay({ requestedModel, model: "shared" }, endpoints, groups, false).label).toBe("南线 · shared");
    }
  });
});
