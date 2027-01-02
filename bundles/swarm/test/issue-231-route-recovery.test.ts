import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { SwarmRuntime, type WorkerExecutor } from "../src/coordinator.js";
import { createSwarmTools } from "../src/tools.js";

let root: string;
const instances: SwarmRuntime[] = [];
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-retry-")); });
afterEach(async () => {
  for (const runtime of instances.splice(0)) await runtime.dispose();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
});
function setup(workerExecutor: WorkerExecutor) {
  const runtime = new SwarmRuntime({ repoRoot: root, stateDir: path.join(root, "state"), sessionId: "owned",
    maxConcurrentWorkers: 1, workerExecutor });
  instances.push(runtime);
  const tool = createSwarmTools(runtime).find((t) => t.schema.name === "swarm")!;
  return { runtime, follow: (args: Record<string, unknown>, agentName = "coordinator") =>
    tool.execute({ action: "continue", name: "review", brief: "verify", tasks: [], n: 1, merge_back: "none", ...args },
      { cwd: root, agentName }) };
}

it("#231 accepts an empty batch envelope and reuses a blocked worker exactly once", async () => {
  const runs: string[] = [];
  const { runtime, follow } = setup(async (ctx) => {
    runs.push(`${ctx.brief}:${ctx.model}:${ctx.reasoningEffort}`);
    if (runs.length === 1) await ctx.postMessage("@coordinator [stall] route missing");
  });
  await runtime.addMember({ name: "review", model: "old", brief: "verify" });
  await runtime.waitForAllWorkers();
  const edit = { model: "new", reasoningEffort: "max" };
  for (const params of [{ tasks: ["conflict"] }, { n: 2 }, { brief: " " }, { name: "missing" }]) {
    expect((await follow({ ...edit, ...params })).isError).toBe(true);
  }
  expect((await follow(edit, "other")).isError).toBe(true);
  expect((await runtime.roster.getMember("review"))?.model).toBe("old");
  expect((await follow({ ...edit, n: 0 })).metadata?.accepted).toBe(1);
  await runtime.waitForAllWorkers();
  expect((await follow({ model: "unwanted" })).metadata?.accepted).toBe(0);
  expect(runs).toEqual(["verify:old:undefined", "verify:new:max"]);
  expect((await runtime.roster.getMember("review"))?.model).toBe("new");
});

it("#231 admits simultaneous continuations only once and keeps the winning route", async () => {
  const runs: string[] = [];
  const { runtime } = setup(async ({ model, brief }) => { runs.push(`${model}:${brief}`); });
  await runtime.addMember({ name: "review", model: "old", brief: "first" });
  await runtime.waitForAllWorkers();
  await runtime.pauseAll();
  const results = await Promise.all(["new", "duplicate"].map((model) =>
    runtime.queueWork("review", ["second"], "coordinator", true, { model })));
  expect(results.map((result) => result.accepted)).toEqual([1, 0]);
  expect((await runtime.roster.getMember("review"))?.model).toBe("new");
  await runtime.resumeAll();
  await runtime.waitForAllWorkers();
  expect(runs).toEqual(["old:first", "new:second"]);
});

it.each([false, true])("#231 retries only a known pre-provider failure on explicit resume after a route change (reopen %s)", async (reopen) => {
  const calls: string[] = [];
  const executor: WorkerExecutor = async (ctx) => {
    calls.push(`${ctx.name}:${ctx.model}:${ctx.brief}`);
    if (ctx.model !== "old") return;
    if (ctx.name === "route") throw Object.assign(new Error("Unavailable"), { code: "SWARM_ROUTE_UNAVAILABLE" });
    if (ctx.name === "approval") await ctx.postMessage("@coordinator [stall] Unrecognized model or routing reference");
  };
  let { runtime } = setup(executor);
  for (const name of ["route", "approval", "done"]) await runtime.addMember({ name, brief: "original", model: "old" });
  await runtime.waitForAllWorkers();
  expect(runtime.getWorkStatus().blocked.slice().sort()).toEqual(["approval", "route"]);
  await runtime.pauseAll();
  if (reopen) {
    await runtime.dispose();
    runtime = setup(executor).runtime;
    await runtime.init();
  }
  await runtime.resumeAll();
  await runtime.waitForAllWorkers();
  expect(calls).toHaveLength(3);
  await runtime.pauseAll();
  await runtime.updateMemberModels(["route", "approval", "done"].map((name) => ({ name, model: "new" })));
  expect(calls).toHaveLength(3);
  await Promise.all([runtime.resumeAll(), runtime.resumeAll()]);
  await runtime.waitForAllWorkers();
  expect(calls.slice(3)).toEqual(["route:new:original"]);
  expect(runtime.getWorkStatus().blocked).toEqual(["approval"]);
});

it("#231 never moves a live worker to another route while a follow-up is being submitted", async () => {
  const ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const { runtime, follow } = setup(async ({ signal }) => {
    signal.addEventListener("abort", () => release.resolve(), { once: true });
    ready.resolve(); await release.promise;
  });
  await runtime.addMember({ name: "review", brief: "first", model: "old" });
  await ready.promise;
  expect((await follow({ model: "new" })).isError).toBe(true);
  expect(runtime.getPendingCount()).toBe(0);
  expect((await runtime.roster.getMember("review"))?.model).toBe("old");
  release.resolve(); await runtime.waitForAllWorkers();
});
