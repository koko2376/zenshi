import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { SwarmRuntime } from "../src/coordinator.js";
import { createSwarmTools } from "../src/tools.js";

it("#228 applies model and effort to worker groups without changing the coordinator or unrelated routes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "swarm-model-edits-"));
  const runtime = new SwarmRuntime({ repoRoot: root, stateDir: path.join(root, "state"), defaultModel: "main" });
  const tool = createSwarmTools(runtime).find((t) => t.schema.name === "swarm")!;
  const call = (params: Record<string, unknown>, agentName = "coordinator") => tool.execute(params, { cwd: root, agentName });
  try {
    await runtime.init();
    const lead = await runtime.roster.getMember("coordinator");
    expect((await call({ action: "add", name: "review", n: 2, brief: "check", model: "model/one" })).isError).toBe(false);
    await runtime.addMember({ name: "doc", brief: "outline", model: "model/two" });
    expect((await call({ action: "model", name: "all", reasoningEffort: "max" })).isError).toBe(false);
    expect(await runtime.roster.getMember("coordinator")).toEqual(lead);
    expect(await runtime.roster.getMember("doc")).toMatchObject({ model: "model/two", reasoningEffort: "max" });
    expect(await runtime.roster.getMember("review-1")).toMatchObject({ model: "model/one", reasoningEffort: "max" });
    expect((await call({ action: "model", name: "review", model: "model/three", reasoningEffort: "high" })).isError).toBe(false);
    for (const name of ["review-1", "review-2"]) {
      expect(await runtime.roster.getMember(name)).toMatchObject({ model: "model/three", reasoningEffort: "high" });
    }
    expect((await call({ action: "model", name: "review", model: "model/bad", reasoningEffort: "invalid" })).isError).toBe(true);
    expect((await call({ action: "model", name: "review", reasoningEffort: "low" }, "review-1")).isError).toBe(true);
    expect(await runtime.roster.getMember("review-1")).toMatchObject({ model: "model/three", reasoningEffort: "high" });
    expect((await call({ action: "add", name: "bad", brief: "test", reasoningEffort: "invalid" })).isError).toBe(true);
    expect(await runtime.roster.getMember("bad")).toBeUndefined();
  } finally {
    await runtime.dispose();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
