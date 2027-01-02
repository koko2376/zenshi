import type { ModelEndpointConfig, RoutingGroupConfig, SubagentItem } from "../../shared/contracts.js";
import { resolveProviderName, type FormattedEndpointDisplay } from "./model-grouping.js";
import { redactForStreamerMode } from "./streamer-redact.js";

/** Only project display fields. Never use a connection URL or an endpoint ID as a provider. */
export function safeModelLabel(value?: string): string | undefined {
  const text = value?.trim();
  if (!text || text.length > 200 || /[\p{Cc}\p{Cf}]|:\/\/|\bbearer\s+|\bsk-[\w-]{8}|(?:token|key|password|secret)\s*[:=]/iu.test(text)) return undefined;
  return redactForStreamerMode(text) === text ? text : undefined;
}

export function displayGroup(ref: string, groups: readonly RoutingGroupConfig[]) {
  // Explicit endpoint pins outrank synthetic groups with the same reference.
  if (ref.startsWith("model/")) return undefined;
  return groups.find((g) => g.id === ref) ??
    (ref.startsWith("group/") ? groups.find((g) => g.id === ref.slice(6)) : undefined);
}

export function displayEndpoint(ref: string, endpoints: readonly ModelEndpointConfig[]) {
  if (ref.startsWith("model/")) return endpoints.find((ep) => ep.id === ref.slice(6).trim());
  if (/^auto\//i.test(ref)) return undefined;
  const exact = endpoints.find((ep) => ep.id === ref);
  if (exact || ref.startsWith("group/")) return exact;
  const key = ref.toLowerCase();
  // A wire alias can occur on several providers. A roster entry alone cannot tell which was used.
  const matches = endpoints.filter((ep) => [ep.model, ep.wireModel?.replaceAll("*", ep.model), ep.label]
    .some((name) => name?.trim().toLowerCase() === key));
  return matches.length === 1 ? matches[0] : undefined;
}

export function endpointDisplay(ep: ModelEndpointConfig): FormattedEndpointDisplay {
  const label = safeModelLabel(ep.label);
  const model = safeModelLabel(ep.model) ?? (label !== ep.id ? label : undefined) ?? "—";
  const explicit = safeModelLabel(ep.providerLabel);
  const legacy = label !== ep.id && label !== ep.wireModel ? label : undefined;
  // A nonempty fallback lets the preset lookup match built-in providers without returning a host.
  const name = explicit && explicit !== ep.id && explicit !== `model/${ep.id}` ? explicit : resolveProviderName({
    baseUrl: ep.baseUrl ?? "", dialect: ep.dialect, model, label: "", providerLabel: legacy ?? "—",
  });
  const provider = name !== "—" && name.toLowerCase() !== model.toLowerCase() &&
    !model.toLowerCase().startsWith(`${name.toLowerCase()} · `) ? name : "";
  return { provider, model, combined: provider ? `${provider} · ${model}` : model };
}

export function modelDisplay(
  rawModel: string | undefined,
  endpoints: readonly ModelEndpointConfig[] = [],
  groups: readonly RoutingGroupConfig[] = [],
  isZh = false,
): FormattedEndpointDisplay {
  const ref = rawModel?.trim() || "default";
  const group = displayGroup(ref, groups);
  const auto = /^auto\//i.test(ref);
  if (!group && !auto && ref !== "default" && ref !== "inherit") {
    const ep = displayEndpoint(ref, endpoints);
    if (ep) return endpointDisplay(ep);
  }
  const bare = ref.replace(/^(?:model|group|auto)\//, "");
  const model = group ? safeModelLabel(group.label) ?? "—"
    : auto ? `${isZh ? "自动" : "Auto"} · ${safeModelLabel(ref.slice(5)) ?? "—"}`
    : /^(?:ep-|g-)[\w-]+$/i.test(bare) ? "—" : safeModelLabel(bare) ?? "—";
  return { provider: "", model, combined: model };
}

/** Plain model name for compact surfaces with their own provider column. */
export function formatModelDisplayName(rawModel: string | undefined, endpoints: readonly ModelEndpointConfig[] = []): string {
  return modelDisplay(rawModel, endpoints).model;
}

export function subagentModelDisplay(
  sub: Pick<SubagentItem, "model" | "requestedModel" | "resolvedEndpointId">,
  endpoints: readonly ModelEndpointConfig[],
  groups: readonly RoutingGroupConfig[],
  isZh: boolean,
) {
  const resolved = sub.resolvedEndpointId?.trim();
  const ep = resolved ? endpoints.find((item) => item.id === resolved) ??
    (resolved.startsWith("model/") ? displayEndpoint(resolved, endpoints) : undefined) : undefined;
  const request = sub.requestedModel?.trim();
  const requested = request && request !== "inherit" && request !== "default"
    ? modelDisplay(request, endpoints, groups, isZh).combined : undefined;
  // If the actual endpoint has since been removed, avoid attributing it to another endpoint with the same model.
  const actual = ep ? endpointDisplay(ep).combined
    : modelDisplay(sub.model, resolved ? [] : endpoints, groups, isZh).combined;
  const pinned = request && !displayGroup(request, groups) && endpoints.some((item) =>
    item.id === request || `model/${item.id}` === request);
  const label = !resolved && requested && (pinned || actual === "—" || sub.model === "inherit") ? requested : actual;
  return { label, title: requested && requested !== "—" && requested !== label ? `${requested} → ${label}` : label };
}
