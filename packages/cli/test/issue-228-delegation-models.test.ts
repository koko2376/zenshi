import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { AccountPool, createTokenUsage, SmartRouter, type GenerationRequest, type ModelEndpoint } from "@zenshi/ai";
import { createOrchestrationToolset, type SubagentTelemetrySnapshot } from "../src/orchestration-tools.js";
import { authoredSwarmSelection, presentSwarmResult, readDelegationSelection } from "../src/delegation-models.js";
import { createAgentSession } from "../src/sdk.js";

vi.mock("../../../bundles/swarm/dist/index.js", () => import("../../../bundles/swarm/src/index.js"));

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function workDir() {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "delegation-228-"));
  cleanup.push(() => fs.rm(cwd, { recursive: true, force: true, maxRetries: 3 }));
  return cwd;
}

const usage = createTokenUsage({ input: 3, output: 2 });
const endpoint = (id: string, providerLabel: string, extra: Partial<ModelEndpoint> = {}): ModelEndpoint => ({
  id, providerLabel, model: "gpt-6.2-sol", dialect: "openai-responses", baseUrl: "https://private.invalid",
  headers: { test: "private-header" }, proxyUrl: "https://private-proxy.invalid", ...extra,
});
const primary = endpoint("main", "对话", { model: "chat" });
const sol = endpoint("ep-a", "奶蛙", {
  reasoningEfforts: ["low", "high", "max"], label: "自定义版",
  apiKeyEntries: [{ id: "private-id", key: "private-key", allowedModels: ["gpt-6.2-sol"] }],
});
const other = endpoint("ep-b", "第二家");
const groups = [
  { id: "group/main", strategy: "sequential" as const, endpointIds: ["main"] },
  { id: "group/work", strategy: "sequential" as const, endpointIds: ["ep-a"], allowedRoles: ["worker" as const] },
  { id: "group/review", strategy: "sequential" as const, endpointIds: ["ep-b"], memberRoles: { "ep-b": ["subagent" as const] } },
];
const routerFor = (endpoints: ModelEndpoint[]) => new SmartRouter({ pool: new AccountPool({ endpoints, groups }) });
const call = (id: string, name: string, args: Record<string, unknown>) =>
  ({ type: "tool_call_end" as const, id, name, arguments: args, argumentsJson: JSON.stringify(args) });

async function harness(endpoints = [primary, sol, other]) {
  const cwd = await workDir();
  let router = routerFor(endpoints);
  let swarm: string | undefined = "group/work";
  const requests: GenerationRequest[] = [];
  const updates: SubagentTelemetrySnapshot[] = [];
  const handle = createOrchestrationToolset({
    cwd, parentSessionId: "session", getModel: () => "group/main", getRouter: () => router,
    getSubagentModel: () => "group/review", getSubagentReasoningEffort: () => "medium", getSwarmModel: () => swarm,
    getReasoningEffort: () => "low", searchTools: [], onSubagentUpdate: (s) => updates.push(s),
    streamFn: async function* (req) {
      requests.push(req);
      yield { type: "text_delta", text: "done" };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  });
  cleanup.push(() => handle.dispose());
  const run = (args: Record<string, unknown>, tool = "swarm") =>
    handle.tools.find((t) => t.schema.name === tool)!.execute(args, { cwd });
  const ok = async (args: Record<string, unknown>, tool?: string) => {
    const result = await run(args, tool);
    expect(result.isError, result.content).toBe(false);
    return JSON.parse(result.content);
  };
  const drain = async () => {
    let since = 0;
    for (let i = 0; i < 20; i++) {
      const status = await ok({ since, timeout_ms: 2000 }, "swarm_wait");
      if (!status.work.active.length) return;
      since = status.since;
    }
    throw new Error("Workers did not settle");
  };
  return { cwd, requests, updates, run, ok, drain, handle,
    setDefault: (value?: string) => { swarm = value; },
    replace: (next: ModelEndpoint[]) => { router = routerFor(next); },
  };
}

it("#228 discovers role-eligible routes without starting a swarm or exposing connection details", async () => {
  const { cwd, run, ok, replace, requests } = await harness([
    primary, sol, other, endpoint("hidden-off", "disabled", { enabled: false }),
    endpoint("hidden-pause", "paused", { pausedUntil: -1 }),
    endpoint("hidden-empty", "empty", { apiKeyEntries: [] }),
    endpoint("hidden-key", "denied", { apiKeyEntries: [{ id: "x", key: "private-key", allowedModels: [] }] }),
    endpoint("untrusted", "https://private.invalid", { model: "local-model", label: "key=private-label" }),
    endpoint("hidden-key-pause", "paused key", { apiKeyEntries: [{ id: "z", key: "private-key", pausedUntil: -1 }] }),
  ]);
  const worker = await ok({ action: "models", all: true });
  const child = await ok({}, "list_subagent_models");
  expect(worker.models).toEqual(expect.arrayContaining(["group/work", "model/ep-a", "auto/gpt-6.2-sol"]));
  expect(worker.models).not.toContain("group/review");
  expect(child.models).toContain("group/review");
  expect(child.models).not.toContain("group/work");
  expect(JSON.stringify([worker, child])).not.toMatch(/private|hidden|apiKey|baseUrl|proxyUrl|headers|paused|disabled/);
  const filtered = await ok({ action: "models", provider: "奶蛙", model: "6.2sol" });
  expect(filtered.routes).toEqual([{ provider: "奶蛙", ref: "model/ep-a", model: "gpt-6.2-sol", label: "自定义版", reasoningEfforts: ["low", "high", "max"] }]);
  expect(filtered.models).toEqual(["model/ep-a"]);
  expect((await ok({ model: "自定义版" }, "list_subagent_models")).models).toEqual(["model/ep-a"]);
  expect((await ok({ model: "第二家的6.2 SOL" }, "list_subagent_models")).routes[0].reasoningEfforts).toContain("max");
  replace([primary, endpoint("changed", "奶蛙")]);
  expect((await ok({ provider: "奶蛙" }, "list_subagent_models")).models).toEqual(["model/changed"]);
  expect((await run({ action: "models", all: true })).content).not.toMatch(/ep-a|ep-b/);
  expect(requests).toEqual([]);
  expect(await fs.readdir(cwd)).toEqual([]);
});

it("#228 resolves the named provider for every worker in a ten-way split and changes workers independently", async () => {
  const { requests, ok, drain } = await harness();
  const tasks = Array.from({ length: 10 }, (_, n) => `slice-${n + 1}`);
  const roster = await ok({ action: "add", name: "audit", brief: "Review", tasks, model: "奶蛙的6.2sol", reasoningEffort: "最大" });
  expect(roster).toHaveLength(10);
  await drain();
  expect(requests).toHaveLength(10);
  for (const req of requests) expect(req).toMatchObject({ model: "model/ep-a", reasoningEffort: "max", routingRole: "worker" });
  const changed = await ok({ action: "model", name: "all", provider: "第二家", model: "GPT-6.2 Sol", reasoningEffort: "高" });
  expect(changed).toHaveLength(10);
  for (const member of changed) expect(member).toMatchObject({ model: "第二家 · gpt-6.2-sol", reasoningEffort: "high" });
  const one = await ok({ action: "model", name: "audit-2", reasoningEffort: "超高" });
  expect(one[0]).toMatchObject({ model: "第二家 · gpt-6.2-sol", reasoningEffort: "xhigh" });
  const status = await ok({ action: "status" });
  expect(status.members.find((m: { name: string }) => m.name === "coordinator")).toMatchObject({ modelSource: "default" });
  await ok({ action: "continue", name: "audit-2", brief: "Check again" });
  await drain();
  expect(requests.at(-1)).toMatchObject({ model: "model/ep-b", reasoningEffort: "xhigh" });
});

it("#228 asks for an exact choice on ambiguity and refuses unavailable or mismatched provider routes before spawning", async () => {
  const { cwd, run, requests, updates } = await harness([primary, sol, other, endpoint("blocked", "暂停", { pausedUntil: -1 })]);
  const add = { action: "add", name: "audit", n: 10, brief: "Review" };
  const ambiguous = await run({ ...add, model: "6.2sol" });
  expect(ambiguous.isError).toBe(true);
  expect(ambiguous.content).toMatch(/Ambiguous.*Ask.*奶蛙 · gpt-6.2-sol.*第二家 · gpt-6.2-sol/);
  expect(ambiguous.content).not.toMatch(/private|blocked|group\/main|model\/ep-/);
  for (const selection of [
    { provider: "暂停", model: "6.2sol" }, { model: "暂停的6.2sol" }, { model: "不存在的6.2sol" },
    { provider: "奶蛙", model: "model/ep-b" }, { provider: "奶蛙", model: "第二家的6.2sol" },
    { provider: "奶蛙", model: "auto/gpt-6.2-sol" }, { provider: "奶蛙" },
    { model: "group/review" }, { model: "group/missing" }, { model: "model/blocked" }, { reasoningEffort: "invalid" },
  ]) {
    const result = await run({ ...add, ...selection });
    expect(result.isError, JSON.stringify(selection)).toBe(true);
    expect(result.content).not.toContain("private");
  }
  const invalidChild = await run({ typeName: "explore", role: "check", prompt: "review", model: "gpt-6.2-sol" }, "invoke_subagent");
  expect(invalidChild.isError).toBe(true);
  expect(requests).toEqual([]);
  expect(updates).toEqual([]);
  expect(await fs.readdir(cwd)).toEqual([]);
});

it("#228 rechecks paused pins on continuation and validates the whole host update before applying it", async () => {
  const { ok, drain, handle, replace, requests, updates } = await harness();
  await ok({ action: "add", name: "audit", brief: "First pass", model: "奶蛙的6.2sol" });
  await drain();
  await expect(handle.updateMemberModels([
    { name: "audit", model: "第二家的6.2sol" }, { name: "coordinator", model: "group/work" },
  ])).rejects.toThrow(/No eligible coordinator/);
  replace([primary, { ...sol, pausedUntil: -1 }, other]);
  await ok({ action: "continue", name: "audit", brief: "Second pass" });
  await drain();
  expect(requests).toHaveLength(1);
  expect(updates.at(-1)?.status).toBe("error");
  await handle.pauseSwarmWorkers();
  await handle.updateMemberModels([{ name: "audit", model: "第二家/gpt6.2sol", reasoningEffort: "max" }]);
  await handle.resumeSwarmWorkers();
  await drain();
  expect(requests).toHaveLength(2);
  expect(requests[1]).toMatchObject({ model: "model/ep-b", reasoningEffort: "max" });
  expect(JSON.stringify(requests[1]?.messages)).toContain("Second pass");
});

it("#228 preserves configured defaults, exact references and group or automatic strategy selection", async () => {
  const { run, ok, drain, requests } = await harness();
  const args = { typeName: "explore", role: "check", prompt: "review" };
  expect((await run(args, "invoke_subagent")).isError).toBe(false);
  expect(requests.at(-1)).toMatchObject({ model: "group/review", routingRole: "subagent", reasoningEffort: "medium" });
  for (const [name, model] of [["first", undefined], ["second", "ep-a"], ["third", "model/ep-b"], ["fourth", "auto/gpt-6.2-sol"]]) {
    await ok({ action: "add", name, brief: "review", model });
    await drain();
    expect(requests.at(-1)).toMatchObject({ model: model ?? "group/work", routingRole: "worker", reasoningEffort: "medium" });
  }
});

it("#228 exposes discovery in ordinary Chinese requests and resolves separate provider and model through the live SDK", async () => {
  const cwd = await workDir();
  const requests: GenerationRequest[] = [];
  const childUpdates: SubagentTelemetrySnapshot[] = [];
  let next = 0;
  const handle = await createAgentSession({
    cwd, homeDir: cwd, router: routerFor([primary, sol, other]), group: "group/main", enableOrchestrationTools: true,
    enableLifecycleHooks: false, enableLocalPlugins: false, autoMemory: false, onSubagentUpdate: (s) => childUpdates.push(s),
    streamFn: async function* (req) {
      requests.push(req);
      if (req.routingRole !== "subagent" && next < 2) {
        if (next++ === 0) yield call("discover", "list_subagent_models", { provider: "奶蛙" });
        else yield call("delegate", "invoke_subagent", {
          typeName: "explore", role: "audit", prompt: "Review", provider: "奶蛙", model: "６．２ Sol", reasoningEffort: "MAX",
        });
        yield { type: "done", stopReason: "tool_use", usage };
        return;
      }
      yield { type: "text_delta", text: "done" };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  });
  cleanup.push(() => handle.close());
  await handle.reconfigureRouter({ endpoints: [primary, other, { ...sol, id: "replacement" }], groups });
  await handle.prompt("子代理模型选择奶蛙的6.2sol，档位max");
  expect(requests[0]!.tools?.map((t) => t.name)).toContain("list_subagent_models");
  expect(JSON.stringify(requests[1]!.messages)).toContain("model/replacement");
  expect(requests.find((r) => r.routingRole === "subagent")).toMatchObject({ model: "model/replacement", reasoningEffort: "max" });
  expect(childUpdates.at(-1)).toMatchObject({ model: "gpt-6.2-sol", resolvedEndpointId: "replacement" });
  expect(handle.agent.model).toBe("group/main");
});

it("#228 keeps the coordinator on the conversation model when the /swarm request names a worker model", async () => {
  const cwd = await workDir();
  const requests: GenerationRequest[] = [];
  const workers: GenerationRequest[] = [];
  let completed!: () => void;
  const ready = new Promise<void>((resolve) => { completed = resolve; });
  let count = 0;
  const handle = await createAgentSession({
    cwd, homeDir: cwd, router: routerFor([primary, sol, other]), group: "group/main", reasoningEffort: "low",
    enableOrchestrationTools: true, enableLocalPlugins: false, enableLifecycleHooks: false, autoMemory: false,
    onSubagentUpdate: (update) => { if (update.status === "done" && ++count === 10) completed(); },
    streamFn: async function* (req) {
      if (req.routingRole === "worker") workers.push(req);
      else if (requests.push(req) <= 2) {
        if (requests.length === 1) yield call("models", "swarm", { action: "models", provider: "奶蛙" });
        else yield call("add", "swarm", { action: "add", name: "audit", brief: "Review", n: 10, model: "", reasoningEffort: "" });
        yield { type: "done", stopReason: "tool_use", usage };
        return;
      }
      yield { type: "text_delta", text: "done" };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  });
  cleanup.push(() => handle.close());
  await handle.prompt("/swarm 创建10个子代理，拆分任务给这些子代理，子代理模型选择奶蛙的6.2sol，档位max");
  expect(JSON.stringify(requests[0]!.messages)).toContain("action=models");
  expect(JSON.stringify(requests[0]!.messages)).toContain("provider · model");
  expect(JSON.stringify(requests[1]!.messages)).toContain("model/ep-a");
  await ready;
  for (const req of requests) expect(req).toMatchObject({ routingRole: "coordinator", model: "group/main", reasoningEffort: "low" });
  expect(workers).toHaveLength(10);
  for (const req of workers) expect(req).toMatchObject({ model: "model/ep-a", reasoningEffort: "max" });
});

it("#229 shows provider and model in the roster and generated board notices without touching assignment or user text", async () => {
  const { ok, drain, handle, requests } = await harness();
  const brief = "Preserve model/ep-b verbatim in this assignment";
  const added = await ok({ action: "add", name: "audit", brief, model: "奶蛙/gpt6.2sol，档位max" });
  await drain();
  expect(added[0]).toMatchObject({ model: "奶蛙 · gpt-6.2-sol", reasoningEffort: "max", brief });
  expect(requests[0]).toMatchObject({ model: "model/ep-a", reasoningEffort: "max" });
  expect(JSON.stringify(requests[0]?.messages)).toContain(brief);
  const text = 'Updated model "model/ep-b" for @audit';
  await ok({ text }, "post_message");
  await handle.updateMemberModels([{ name: "audit", model: "model/ep-b" }]);
  await ok({ action: "model", name: "audit", model: "奶蛙 · gpt-6.2-sol" });
  const board = await ok({ since: 0 }, "read_board");
  expect(board.messages.find((m: { kind: string }) => m.kind === "brief").text).toContain(brief);
  expect(board.messages.some((m: { text: string }) => m.text === text)).toBe(true);
  const generated = JSON.stringify(board.messages.filter((m: { kind: string }) => m.kind === "system"));
  expect(generated).toContain("奶蛙 · gpt-6.2-sol");
  expect(generated).toContain("第二家 · gpt-6.2-sol");
  expect(generated).not.toContain("model/ep-");
  const status = JSON.parse(await handle.getSwarmStatus());
  expect(status.members.find((m: { name: string }) => m.name === "audit")).toMatchObject({ model: "奶蛙 · gpt-6.2-sol", brief });
  const legacy = '@coordinator [stall] Worker encountered error: Unrecognized model or routing reference "奶蛙/gpt6.2sol". Valid references — groups: group/main, model/ep-b.';
  const raw = JSON.stringify({ messages: [{ kind: "stall", text: legacy, agent: "audit" }, { kind: "stall", text: legacy, agent: "user" }] });
  const presented = JSON.parse(presentSwarmResult("swarm_wait", raw, routerFor([primary, sol, other]), "group/main"));
  expect(presented.messages[0].text).toContain("奶蛙 · gpt-6.2-sol");
  expect(presented.messages[0].text).not.toMatch(/Valid references|model\/ep-/);
  expect(presented.messages[1].text).toBe(legacy);
});

it("#231 tolerates empty optional fields and applies only valid single-worker continuation overrides", async () => {
  const { ok, drain, run, requests } = await harness();
  const defaults = { provider: "", model: "", reasoningEffort: " ", tasks: [], n: 0, title: "", merge_back: "none", workspace: "inherit" };
  await ok({ ...defaults, action: "add", name: "audit", brief: "original" });
  await drain();
  expect(requests[0]).toMatchObject({ model: "group/work", reasoningEffort: "medium" });
  const next = { ...defaults, action: "continue", name: "audit", brief: "resume" };
  for (const invalid of [
    { model: "6.2sol" }, { model: "不存在/gpt6.2sol" }, { name: "all" }, { brief: " " },
    { n: 2 }, { tasks: ["extra"] }, { name: "missing", model: "model/ep-b" },
    { model: "奶蛙/gpt6.2sol (max)", reasoningEffort: "high" },
  ]) expect((await run({ ...next, ...invalid })).isError).toBe(true);
  expect(requests).toHaveLength(1);
  await ok({ ...next, n: 1 });
  await drain();
  expect(requests[1]).toMatchObject({ model: "group/work", reasoningEffort: "medium" });
  await ok({ ...next, brief: "switch", model: "第二家/gpt6.2sol", reasoningEffort: "最大" });
  await drain();
  expect(requests[2]).toMatchObject({ model: "model/ep-b", reasoningEffort: "max" });
  await ok({ ...next, brief: "same route", reasoningEffort: "低" });
  await drain();
  expect(requests[3]).toMatchObject({ model: "model/ep-b", reasoningEffort: "low" });
  expect(JSON.stringify(requests[3]?.messages)).toContain("original");
});

it("#232 gives explicit worker requests precedence over the live chat setting and main fallback", async () => {
  const { requests, setDefault, ok, drain } = await harness();
  const add = async (name: string, model?: string) => {
    await ok({ action: "add", name, model, brief: name });
    await drain();
  };
  setDefault("model/ep-b");
  await add("explicit", "奶蛙/gpt6.2sol");
  await add("chat");
  setDefault("group/work");
  await add("global");
  setDefault();
  await add("main");
  expect(requests.map((r) => r.model)).toEqual(["model/ep-a", "model/ep-b", "group/work", "group/main"]);
  expect(readDelegationSelection({ model: "model/ep-a (max)" })).toMatchObject({ model: "model/ep-a", reasoningEffort: "max" });
  const router = routerFor([endpoint("full", "奶蛙", { model: "Large Max" })]);
  expect(readDelegationSelection({ model: "奶蛙/Large Max" }, router)).toMatchObject({ model: "奶蛙/Large Max" });
});

it("#232 recognizes one worker-wide clause and leaves mixed, quoted and unrelated requests to the coordinator", () => {
  expect(authoredSwarmSelection("/swarm 核对清单，全部工蜂模型选择奶蛙/gpt6.2sol，档位最大"))
    .toMatchObject({ model: "奶蛙/gpt6.2sol", reasoningEffort: "max" });
  expect(authoredSwarmSelection("/swarm 核对清单，子代理档位超高")).toMatchObject({ reasoningEffort: "xhigh" });
  for (const input of [
    "子代理模型选择奶蛙的6.2sol", "/swarm 不要选择奶蛙，子代理模型选择奶蛙的6.2sol", "/swarm 研究奶蛙/gpt6.2sol 的接口",
    "/swarm 工蜂模型选择奶蛙的6.2sol，子代理模型选择第二家的6.2sol", "/swarm 工蜂分别使用奶蛙与第二家",
    "/swarm 审查示例，子代理模型选择奶蛙的6.2sol", "/swarm 读文件\n子代理模型选择奶蛙的6.2sol",
    "/swarm workers use group/work", "/swarm @audit，子代理模型选择奶蛙的6.2sol", "/swarm 讨论子代理模型选择奶蛙的6.2sol",
    "/swarm workers use git", "/swarm 子代理使用git", "/swarm A组用第二家，子代理模型选择奶蛙的6.2sol",
  ]) expect(authoredSwarmSelection(input), input).toBeUndefined();
});

it("#232 never falls back from an unavailable user choice, and scopes omissions to one authored prompt", async () => {
  const cwd = await workDir();
  const workers: GenerationRequest[] = [];
  const attempts: string[] = [];
  let add: Record<string, unknown> | undefined;
  let ready!: () => void;
  const settled = new Promise<void>((resolve) => { ready = resolve; });
  const handle = await createAgentSession({
    cwd, homeDir: cwd, group: "group/main", swarmModel: "model/ep-b", reasoningEffort: "low",
    router: routerFor([primary, sol, other, endpoint("off", "暂停", { enabled: false })]),
    enableOrchestrationTools: true, enableLocalPlugins: false, enableLifecycleHooks: false, autoMemory: false,
    streamFn: async function* (req) {
      if (req.routingRole === "worker") {
        workers.push(req);
        if (workers.length === 3) ready();
      } else if (add) {
        const args = add;
        add = undefined;
        yield call(String(args.name), "swarm", args);
        yield { type: "done", stopReason: "tool_use", usage };
        return;
      } else attempts.push(JSON.stringify(req.messages.at(-1)));
      yield { type: "text_delta", text: "done" };
      yield { type: "done", stopReason: "end_turn", usage };
    },
  });
  cleanup.push(() => handle.close());
  const prompt = (name: string, text: string, args: Record<string, unknown> = {}, sourceLength?: number) => {
    add = { action: "add", name, brief: name, ...args };
    return handle.prompt(text, sourceLength !== undefined ? { fileMentions: { sourceLength, handledPaths: [] } } : {});
  };
  await prompt("ambiguous", "/swarm 审查，子代理模型选择6.2sol");
  await prompt("disabled", "/swarm 审查，子代理模型选择暂停的6.2sol");
  expect(attempts[0]).toContain("Ambiguous model");
  expect(attempts[1]).toContain("No eligible worker");
  expect(workers).toHaveLength(0);
  await prompt("overridden", "/swarm 审查，子代理模型选择奶蛙的6.2sol，档位max", { model: "model/main", reasoningEffort: "high" });
  const authored = "/swarm 审查附件";
  await prompt("attached", `${authored}，子代理模型选择奶蛙的6.2sol，档位max`, {}, authored.length);
  await prompt("next", "/swarm 独立任务");
  await settled;
  const worker = (name: string) => workers.find((req) => JSON.stringify(req.messages).includes(name));
  expect(worker("overridden")).toMatchObject({ model: "model/main", reasoningEffort: "high" });
  for (const name of ["attached", "next"]) expect(worker(name)).toMatchObject({ model: "model/ep-b", reasoningEffort: "low" });
});
