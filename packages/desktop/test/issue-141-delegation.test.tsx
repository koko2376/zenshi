import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { delegationDefault, delegationOptions, eligibleGroups } from "../src/renderer/lib/delegation.js";
import { SubagentsTab } from "../src/renderer/components/aux-pane/SubagentsTab.js";
import { SwarmEditModelsModal, SwarmTab, resolveSwarmMemberEffectiveModel } from "../src/renderer/components/aux-pane/SwarmTab.js";
import { I18nProvider } from "../src/renderer/lib/i18n.js";
import type { ModelEndpointConfig, RoutingGroupConfig, RoutingPoolConfig } from "../src/shared/contracts.js";

const endpoint: ModelEndpointConfig = {
  id: "one", model: "fast", label: "Fast", dialect: "openai-chat", baseUrl: "https://example.invalid",
  tier: "fast", billing: "payg", priority: 1, weight: 1, enabled: true, health: "healthy",
};
const endpoints = [endpoint, { ...endpoint, id: "two", enabled: false }];
const groups: RoutingGroupConfig[] = [
  { id: "group/g-123", label: "Team", strategy: "sequential", endpointIds: ["one"], allowedRoles: ["worker", "subagent"] },
  { id: "group/lead", label: "Lead", strategy: "smart", endpointIds: ["one"], memberRoles: { one: ["coordinator", "main"] } },
  { id: "group/disabled", label: "Disabled", strategy: "smart", endpointIds: ["two"] },
  { id: "group/nested", label: "Nested", strategy: "smart", endpointIds: ["group/g-123", "group/nested"] },
];

describe("delegation choices", () => {
  it("preserves independent defaults and the legacy endpoint", () => {
    const routing: RoutingPoolConfig = { endpoints, groups, activeGroupId: "group/lead", secretMaskingEnabled: false,
      delegationEndpointId: "one", defaultSubagentModel: "inherit" };
    expect(delegationDefault(routing, "subagent")).toBe("inherit");
    expect(delegationDefault(routing, "worker")).toBe("model/one");
    expect(delegationDefault({ ...routing, defaultSwarmModel: "group/g-123" }, "worker")).toBe("group/g-123");
    expect(delegationDefault({ ...routing, delegationEndpointId: "auto/test" }, "worker")).toBe("auto/test");
    expect(delegationDefault({ ...routing, delegationEndpointId: "review", groups: [
      { id: "review", label: "Review", strategy: "sequential", endpointIds: ["one"] },
    ] }, "worker")).toBe("review");
    expect(eligibleGroups(groups, endpoints, "coordinator").map((g) => g.label)).toEqual(["Lead"]);
    expect(delegationOptions(groups, endpoints, "worker", false).map((item) => item.value))
      .toEqual(["group/g-123", "group/nested", "model/one"]);
  });

  it("requires both roles for a shared swarm route while preserving member-specific groups", () => {
    const shared: RoutingGroupConfig = { id: "group/shared", label: "Shared", strategy: "smart",
      endpointIds: ["one", "two"], memberRoles: { one: ["worker"], two: ["coordinator"] } };
    const choices = delegationOptions([...groups, shared], endpoints.map((ep) => ({ ...ep, enabled: true })), "swarm", false);
    expect(choices.map((item) => item.value)).toContain("group/shared");
    expect(choices.map((item) => item.value)).not.toContain("group/g-123");
    expect(choices.map((item) => item.value)).not.toContain("group/lead");
  });

  it("shows only eligible models and groups, with separate global and follow choices", () => {
    const html = renderToStaticMarkup(<I18nProvider mode="zh-CN">
      <SubagentsTab subagents={[]} endpoints={endpoints} routingGroups={groups}
        activeSubagentModel="group/g-123" onUpdateAgentModels={() => {}} />
    </I18nProvider>);
    expect(html).toContain("路由组 · Team");
    expect(html).toContain("全局设置");
    expect(html).toContain('value="inherit"');
    expect(html).not.toContain("group/lead");
    expect(html).not.toContain("model/two");
  });

  it("displays selected group names before the first worker and in the editor", () => {
    const group = "group/g-123";
    const html = renderToStaticMarkup(<I18nProvider mode="en-US">
      <SwarmTab swarm={{ active: false, goal: "", members: [], threads: [], messages: [], screenshots: [], updatedAt: 1 }}
        activeSwarmModel={group} routingGroups={[{ ...groups[0]!, allowedRoles: ["worker", "coordinator"] }]}
        endpoints={endpoints} onUpdateSwarmModel={() => {}} />
      <SwarmEditModelsModal members={[{ name: "builder", role: "worker", state: "waiting", model: group,
        modelSource: "fixed", workspaceMode: "inherit", lastSeenAt: 1 }]}
        routingGroups={groups} endpoints={endpoints} isPaused={false} isZh={false}
        stateLabel={String} onClose={() => {}} onSave={() => {}} />
    </I18nProvider>);
    expect(html).toContain('data-testid="swarm-model-picker-trigger"');
    expect(html.match(/>Team</g)?.length).toBeGreaterThanOrEqual(2);
    expect(resolveSwarmMemberEffectiveModel(group, "model/one", endpoints, false, groups))
      .toMatchObject({ label: "Team", isInherited: false });
  });
});
