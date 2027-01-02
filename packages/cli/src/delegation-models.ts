import {
  inferModelCapabilities, resolveWireEffort,
  type ModelEndpoint, type ReasoningEffort, type RoutingRole, type SmartRouter,
} from "@zenshi/ai";
import type { ToolResult } from "@zenshi/core";

export type DelegationRole = Exclude<RoutingRole, "main">;
export interface DelegationSelection {
  readonly provider?: string;
  readonly model?: string;
  readonly reasoningEffort?: ReasoningEffort;
}

const levels: readonly ReasoningEffort[] = ["none", "low", "medium", "high", "xhigh", "max"];
const efforts = new Map<string, ReasoningEffort>([
  ...levels.map((level) => [level, level] as const),
  ["关闭", "none"], ["无", "none"], ["低", "low"], ["中", "medium"], ["中等", "medium"],
  ["高", "high"], ["超高", "xhigh"], ["极高", "xhigh"], ["最大", "max"], ["最高", "max"],
]);
const normalize = (s: string) => s.normalize("NFKC").trim().toLowerCase();
const compact = (s: string) => normalize(s).replace(/[\s_·-]+/g, "");

export function readDelegationSelection(
  args: Readonly<Record<string, unknown>>, router?: SmartRouter,
): DelegationSelection | { error: string } {
  for (const key of ["provider", "model", "reasoningEffort"]) {
    if (args[key] != null && typeof args[key] !== "string") return { error: `Expected a string for ${key}.` };
  }
  const field = (key: string) => (args[key] as string | undefined)?.trim() || undefined;
  let model = field("model");
  const raw = field("reasoningEffort");
  let reasoningEffort = raw && efforts.get(compact(raw).replace(/^档位/, ""));
  if (raw && !reasoningEffort && !/^(?:default|inherit|默认)$/i.test(raw)) {
    return { error: `Unknown reasoning effort. Choose ${levels.join(", ")}.` };
  }
  // Accept an effort after a delimiter without truncating real model names ending in a tier.
  const suffix = model?.match(/(?:[,，;；(（]|\s)\s*(?:(?:推理)?档位|effort)?\s*[:：=]?\s*([a-z]+|[\u4e00-\u9fff]+)[)）]?$/i);
  const embedded = suffix && efforts.get(compact(suffix[1]!));
  if (model && suffix?.index && embedded && !router?.pool.hasGroupReference(model)) {
    const full = normalize(model);
    const bare = full.split(/[的·/]/).at(-1)?.trim();
    const known = router?.listEndpoints().some((ep) => [ep.id, ep.model, ep.label].some((name) =>
      name && (normalize(name) === full || normalize(name) === bare)));
    if (!known) {
      if (reasoningEffort && embedded !== reasoningEffort) return { error: "Conflicting reasoning efforts. Ask which level to use." };
      reasoningEffort = embedded;
      model = model.slice(0, suffix.index).trim();
    }
  }
  return { provider: field("provider"), model, ...(reasoningEffort ? { reasoningEffort } : {}) };
}

/**
 * Only fill omissions for a single, affirmative worker-wide directive at the end of an authored
 * /swarm command. Leave quoted examples, group/per-worker assignments and prose to the coordinator.
 * Resolve at the time of add so disabled or ambiguous choices cannot fall through to the default.
 */
export function authoredSwarmSelection(source: string, router?: SmartRouter): DelegationSelection | undefined {
  const line = source.trim().match(/^\/swarm[ \t]+([^\r\n]{1,2048})$/i)?.[1]?.normalize("NFKC").trim();
  if (!line || /[@`"'“”‘’？?]|不要|不用|不选|禁止|别用|除外|除了|各自|分别|不同|一半|其余|其他|其中|组|主控|协调者|示例|例如|如果|或者|改用/.test(line) ||
      /\b(?:group|auto)\/|\b(?:not|except|instead|groups?|example|or|coordinator)\b/i.test(line)) return;
  const clauses = line.split(/[,;。!]/).map((s) => s.trim()).filter(Boolean);
  const effort = /^(?:推理档位|档位|effort)\s*[:=]?\s*(\S+)$/i;
  const level = clauses.at(-1)?.match(effort)?.[1];
  if (level) clauses.pop();
  const directive = clauses.pop()?.match(/^(?:(?:所有|全部|全体|all\s+)(?:的)?\s*)?(?:子代理|子智能体|工蜂|蜂群|workers|subagents)\s*(?:的|统一|全部|都)?\s*(.+)$/i)?.[1];
  if (!directive || clauses.some((s) => /模型|档位|\b(?:model|effort)\b|(?:子代理|工蜂|子智能体|workers|subagents).*(?:用|选|use)/i.test(s))) return;
  const effortOnly = directive.match(effort)?.[1];
  const named = directive.match(/^(?:(?:模型|model)\s*(?:选择|选用|使用|设为|指定|用|选|[:=])|使用|用|use\s+)\s*[:=]?\s*(.+)$/i)?.[1];
  if ((!named && !effortOnly) || (effortOnly && level)) return;
  const request = readDelegationSelection({ model: named, reasoningEffort: level ?? effortOnly }, router);
  if ("error" in request) return;
  if (request.model && !/^(?:[\p{L}\p{N}_.+-]+\s*[的·/]\s*)?[a-z0-9][a-z0-9_.+-]*$/iu.test(request.model)) return;
  if (request.model && (/^(?:default|inherit)$/i.test(request.model) ||
      (!/^(?:模型|model)/i.test(directive) && !/[的·/]/.test(request.model)))) return;
  return request;
}

// Only project public names. Never forward router diagnostics, provider URLs, key data or group descriptions.
function displayName(raw?: string): string | undefined {
  const text = raw?.trim();
  return text && text.length <= 200 && !/[\p{Cc}\p{Cf}]|:\/\/|\bbearer\s+|\bsk-[\w-]{8}|(?:token|key|password|secret)\s*[:=]/iu.test(text)
    ? text : undefined;
}

function choice(ep: ModelEndpoint) {
  const label = displayName(ep.label);
  const provider = displayName(ep.providerLabel) ?? (label !== ep.model ? label : undefined) ?? ep.id;
  const model = ep.wireModel?.trim().replaceAll("*", ep.model) || ep.model;
  const reasoningEfforts = ep.reasoningEfforts
    ? levels.filter((level) => ep.reasoningEfforts?.includes(level))
    : inferModelCapabilities(model, ep.baseUrl, ep.dialect).supportsReasoning
      ? levels.filter((level) => resolveWireEffort(level, { model, baseUrl: ep.baseUrl }, ep.dialect) === level)
      : ["none"];
  return {
    ref: `model/${ep.id}`, provider, model: ep.model, reasoningEfforts,
    ...(label && label !== ep.model ? { label } : {}),
  };
}

type Choice = ReturnType<typeof choice>;
const describe = (row: Choice) => row.ref === `model/${row.provider}` || row.provider === row.model
  ? row.model : `${row.provider} · ${row.model}`;

function matchesModel(row: Choice, model: string): boolean {
  const query = compact(model);
  if (!query) return false;
  return [row.model, row.model.split("/").at(-1), row.label].some((name) => {
    if (!name) return false;
    const key = compact(name);
    // Numeric shorthand drops only the family prefix. Preserve versions and variant suffixes.
    return query === key || (/^\d/.test(query) && query === key.replace(/^[a-z]+(?=\d)/, ""));
  });
}

export type SubagentModelResolutionResult =
  | { ok: true; executionModel: string; resolvedEndpointId?: string; resolvedModel?: string }
  | { ok: false; error: string };

/** One side-effect-free view per tool call. Re-read the live router after configuration or access changes. */
export function delegationModels(router: SmartRouter | undefined, role: DelegationRole) {
  function preview(ref: string): readonly ModelEndpoint[] {
    if (!router) return [];
    try {
      return router.resolveExplicitModelReference(ref, role).candidates;
    } catch {
      // Errors from the general router can include references unavailable to this role.
      return [];
    }
  }
  const groupRefs = () => router?.listGroups().map((g) => g.id)
    .filter((id) => !id.startsWith("model/") && displayName(id) && preview(id).length) ?? [];
  const canPin = (ep: ModelEndpoint) => displayName(ep.id) && displayName(ep.model) &&
    router?.pool.isRoutable(ep.id) && preview(`model/${ep.id}`).length > 0;

  function select({ model, provider }: DelegationSelection) {
    const explicit = (ref: string) => router?.pool.getEndpoint(ref) || router?.pool.hasGroupReference(ref) || /^(?:group|model|auto)\//i.test(ref);
    // Preserve namespaced canonical IDs before interpreting a slash as a provider separator.
    const separator = model?.match(/^(.+?)(?:[·/／]|的(?=[^的]*$))/)?.[1]?.length ?? -1;
    const full = model && normalize(model);
    if (model && separator > 0 && !explicit(model) &&
        !router?.listEndpoints().some((ep) => normalize(ep.model) === full || ep.label === model)) {
      const prefix = model.slice(0, separator).trim();
      if (provider && normalize(provider) !== normalize(prefix)) return { matches: [], provider };
      provider = prefix;
      model = model.slice(separator + 1).trim();
      if (!model) return { matches: [], provider };
    }
    const scoped = (row: Choice) => !provider || normalize(row.provider) === normalize(provider);
    if (model && explicit(model)) {
      const pooled = !model.startsWith("model/") && (router?.pool.hasGroupReference(model) || /^auto\//i.test(model));
      // A provider pin cannot safely retain a pool whose fallback membership may change.
      const endpoints = (provider && pooled) || !displayName(model) ? [] : preview(model);
      const matches = endpoints.filter(canPin).map(choice).filter(scoped);
      return { matches, provider, ref: model, pooled };
    }
    const available = (router?.listEndpoints() ?? []).filter(canPin).map(choice).filter(scoped);
    const matches = model ? available.filter((row) => matchesModel(row, model)) : available;
    return { matches, provider, available };
  }

  function resolve(model: string, provider?: string): SubagentModelResolutionResult {
    if (!router && !provider && !/[的·]|[\u4e00-\u9fff][/／]/.test(model)) return { ok: true, executionModel: model };
    const selected = select({ model, provider });
    const { matches, ref, pooled } = selected;
    const first = matches[0];
    if (!first || (!pooled && matches.length !== 1)) {
      const ambiguous = Boolean(first);
      const choices = ambiguous ? matches : selected.available ?? [];
      const message = ambiguous ? "Ambiguous model. Ask the user which route to use before delegating."
        : `No eligible ${role} route. Check available models or ask the user.`;
      // Keep legacy ID diagnostics for hosts whose subagent catalog has no provider labels.
      if (role === "subagent" && !selected.provider && !ambiguous && choices.every((row) => row.ref === `model/${row.provider}`)) {
        return { ok: false, error: `${message} ${JSON.stringify({ requested: displayName(model), groups: groupRefs().slice(0, 12), choices: choices.slice(0, 12) })}` };
      }
      const labels = [...new Set(choices.map(describe))].slice(0, 8);
      const lookup = role === "subagent" ? "list_subagent_models" : "swarm action=models";
      return { ok: false, error: `${message} ${labels.length ? `${labels.join(", ")}. ` : ""}Use ${lookup} for exact choices.` };
    }
    const id = first.ref.slice("model/".length);
    // Keep explicit group strategies and the existing subagent endpoint-ID contract. A named
    // provider always uses a strict pin, including when an endpoint and a group share an ID.
    const plainId = role === "subagent" && ref && !selected.provider && !pooled &&
      !router?.pool.hasGroupReference(ref) && !router?.pool.hasGroupReference(id) && !/^(?:model|auto)\//i.test(id);
    const executionModel = plainId ? id : selected.provider ? first.ref : ref ?? first.ref;
    return { ok: true, executionModel, resolvedEndpointId: id, resolvedModel: first.model };
  }

  function list(query: DelegationSelection, fallback: string, all: boolean): ToolResult {
    if (!router) {
      const models = !query.provider && (!query.model || query.model === fallback) && displayName(fallback) ? [fallback] : [];
      return { content: JSON.stringify({ models, routes: [] }), isError: false };
    }
    const { matches, ref, provider } = select(query);
    const routes = all ? matches : matches.slice(0, 50);
    const refs = routes.map((row) => row.ref);
    if (ref && routes.length) refs.push(ref);
    if (!provider && !query.model) {
      // Registered groups take priority over virtual pools and may restrict the current role.
      refs.push(...groupRefs(), ...routes.map((row) => `auto/${row.model}`).filter((id) => !router.pool.hasGroupReference(id)));
    }
    const providers = [...new Set(matches.map((row) => row.provider))];
    return {
      content: JSON.stringify({ models: [...new Set(refs)], providers, routes, ...(routes.length < matches.length ? { total: matches.length } : {}) }),
      isError: false,
    };
  }
  function label(ref: string): string {
    if (/^auto\//i.test(ref) && displayName(ref)) return `Auto · ${ref.slice(5)}`;
    const { matches, pooled } = select({ model: ref });
    if (matches.length > 1) return pooled ? `Routing pool (${matches.length} routes)` : "Ambiguous model";
    if (matches[0]) return describe(matches[0]);
    return /^(?:model\/|group\/|ep-|g-)/i.test(ref) ? "Unavailable model" : displayName(ref) ?? "Unavailable model";
  }
  return { resolve, list, label };
}

// Restrict presentation changes to runtime-authored records. Briefs, replies, pending tasks and
// the on-disk board are also inputs to later work and must never be rewritten.
export function presentSwarmResult(
  kind: string, content: string, router: SmartRouter | undefined, main: string, swarm?: string,
): string {
  if (!["add", "model", "status", "read_board", "swarm_wait"].includes(kind)) return content;
  const worker = delegationModels(router, "worker");
  const coordinator = delegationModels(router, "coordinator");
  function boardText(text: string, type: string) {
    if (type === "system" && text.startsWith("Updated member models: ")) {
      const groups = new Map<string, string[]>();
      for (const [, name, ref, effort] of text.matchAll(/(@[\w-]+) -> "([^"]+)"(?: \((\w+)\))?/g)) {
        const model = (name === "@coordinator" ? coordinator : worker).label(ref!);
        const label = effort ? `${model} (${effort})` : model;
        groups.set(label, [...(groups.get(label) ?? []), name!]);
      }
      if (groups.size) return [...groups].map(([model, names]) => `${names.join(", ")} → ${model}`).join("\n");
    }
    if (type === "system" && /^(?:Updated model |Switched model for )/.test(text)) {
      return text.replace(/"([^"]+)"/, (_, ref: string) => worker.label(ref));
    }
    if ((type === "stall" && /^@coordinator \[stall\] Worker encountered error: /.test(text)) ||
        (type === "system" && /^Worker "[\w-]+" exited with error: /.test(text))) {
      return text.replace(/Unrecognized model or routing reference "([^"]+)"\. Valid references[^]*$/, (_, ref: string) =>
        `Unavailable route (${worker.label(ref)}). Check swarm action=models.`);
    }
    return text;
  }
  let data;
  try { data = JSON.parse(content); } catch { return content; }
  const members = kind === "status" ? data?.members : data;
  if (Array.isArray(members)) {
    for (const member of members) {
      if (!member || typeof member.name !== "string") continue;
      const ref = member.modelSource === "default" ? swarm || main : member.modelSource === "main" ? main : member.model;
      if (typeof ref === "string") member.model = (member.name === "coordinator" ? coordinator : worker).label(ref);
    }
  }
  if (Array.isArray(data?.messages)) {
    for (const message of data.messages) {
      if (message?.agent !== "user" && typeof message?.text === "string") message.text = boardText(message.text, message.kind);
    }
  }
  return JSON.stringify(data, null, content.includes("\n") ? 2 : undefined);
}
