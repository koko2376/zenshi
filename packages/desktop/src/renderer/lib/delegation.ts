import type { ModelEndpointConfig, RoutingGroupConfig, RoutingPoolConfig, RoutingRole } from "../../shared/contracts.js";

export function delegationDefault(routing: RoutingPoolConfig, role: "subagent" | "worker"): string {
  const value = role === "subagent" ? routing.defaultSubagentModel : routing.defaultSwarmModel;
  if (value) return value;
  const legacy = routing.delegationEndpointId?.trim();
  if (!legacy || legacy === "inherit") return "inherit";
  return /^(group|model|auto)\//i.test(legacy) || routing.groups.some((group) => group.id === legacy)
    ? legacy : `model/${legacy}`;
}

export function eligibleGroups(
  groups: readonly RoutingGroupConfig[],
  endpoints: readonly ModelEndpointConfig[],
  role: RoutingRole,
): RoutingGroupConfig[] {
  const enabled = endpoints.filter((ep) => ep.enabled);
  const enabledIds = new Set(enabled.map((ep) => ep.id));
  const byId = new Map(groups.map((group) => [group.id, group]));
  const hasCandidate = (g: RoutingGroupConfig, ancestors: readonly RoutingGroupConfig[]): boolean => {
    if (ancestors.includes(g) || g.allowedRoles?.includes(role) === false) return false;
    const path = [...ancestors, g];
    const permits = (id: string) => path.every((item) => item.memberRoles?.[id]?.includes(role) !== false);
    if (!g.endpointIds.length) return enabled.some((ep) => permits(ep.id));
    return g.endpointIds.some((id) => {
      if (g.memberRoles?.[id]?.includes(role) === false) return false;
      const child = byId.get(id) ?? (id.startsWith("group/") ? byId.get(id.slice(6)) : undefined);
      if (child) return hasCandidate(child, path);
      if (id.toLowerCase().startsWith("auto/")) {
        return enabled.some((ep) => ep.model.trim().toLowerCase() === id.slice(5).trim().toLowerCase() && permits(ep.id));
      }
      return enabledIds.has(id) && permits(id);
    });
  };
  return groups.filter((g) => hasCandidate(g, []));
}

export function swarmDefaultGroups(groups: readonly RoutingGroupConfig[], endpoints: readonly ModelEndpointConfig[]) {
  const coordinators = new Set(eligibleGroups(groups, endpoints, "coordinator"));
  return eligibleGroups(groups, endpoints, "worker").filter((group) => coordinators.has(group));
}

export function delegationOptions(
  groups: readonly RoutingGroupConfig[], endpoints: readonly ModelEndpointConfig[],
  role: RoutingRole | "swarm", isZh: boolean, current?: string,
) {
  const eligible = role === "swarm" ? swarmDefaultGroups(groups, endpoints) : eligibleGroups(groups, endpoints, role);
  const choices = [
    ...eligible.map((g) => ({ value: g.id, label: `${isZh ? "路由组" : "Group"} · ${g.label}` })),
    ...endpoints.filter((ep) => ep.enabled).map((ep) => ({
      value: `model/${ep.id}`,
      label: [ep.providerLabel, ep.model || ep.label].filter(Boolean).join(" · "),
    })),
  ];
  if (current && current !== "inherit" && !choices.some((item) => item.value === current)) {
    choices.push({ value: current, label: isZh ? "不可用" : "Unavailable" });
  }
  return choices;
}
