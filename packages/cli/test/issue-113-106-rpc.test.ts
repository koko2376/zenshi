import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { startRpcServer } from "../src/rpc-server.js";
import type { AgentSessionHandle } from "../src/sdk.js";

function createFakeRpcHarness(
  defaultAutoCompact?: boolean, onCreate?: () => Promise<void>, agentDefaults?: { subagentModel?: string; swarmModel?: string },
) {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Array<Record<string, unknown>> = [];
  let buf = "";
  output.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    let nl = buf.indexOf("\n");
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) frames.push(JSON.parse(line) as Record<string, unknown>);
      nl = buf.indexOf("\n");
    }
  });

  const memberEdits: Array<{ sessionId: string; updates: unknown }> = [];
  const sessionsCreated: Array<{
    sessionId: string;
    opts: Record<string, unknown>;
    subagentModel: string | undefined;
    swarmModel: string | undefined;
  }> = [];

  const mockActions = [
    {
      id: "demo:act",
      pluginId: "demo-plugin",
      label: "Demo Action",
      placement: "toolbar-left" as const,
      defaultPinned: true,
    },
  ];
  const mockSlots = [
    {
      id: "demo:slot",
      pluginId: "demo-plugin",
      slot: "composer.toolbar.left" as const,
      kind: "button" as const,
      label: "Slot Button",
    },
  ];
  const mockMascots = [
    {
      id: "demo:mascot",
      pluginId: "demo-plugin",
      name: "Demo Mascot",
      poses: { idle: { frames: ["a"] } },
    },
  ];

  const server = startRpcServer({
    input,
    output,
    defaultSessionOptions: { ...agentDefaults, ...(defaultAutoCompact !== undefined ? { autoCompact: defaultAutoCompact } : {}) },
    sessionFactory: async (opts) => {
      const sessionId = `sess_${sessionsCreated.length + 1}`;
      const record = {
        sessionId,
        opts: opts as unknown as Record<string, unknown>,
        subagentModel: opts.subagentModel,
        swarmModel: opts.swarmModel,
      };
      sessionsCreated.push(record);
      await onCreate?.();

      const handle = {
        sessionId,
        cwd: opts.cwd ?? "/tmp",
        agent: {
          model: opts.model ?? "group/g-main",
          reasoningEffort: opts.reasoningEffort ?? "medium",
          persistentReasoning: Boolean(opts.persistentReasoning),
          stablePrefix: { prefixHash: "hash" },
        },
        session: {
          getLeafId: () => null,
        },
        subscribe: () => () => undefined,
        routerTelemetry: undefined,
        getStats: () => ({
          turns: 0,
          toolCalls: 0,
          cacheHitRatio: 0,
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, estimatedCostUsd: 0 },
        }),
        listBranches: () => [],
        reconfigureRouter: async () => undefined,
        setSubagentModel: (m: string | undefined) => {
          record.subagentModel = m;
        },
        setSwarmModel: (m: string | undefined) => {
          record.swarmModel = m;
        },
        updateSwarmMemberModels: async (updates: unknown) => {
          memberEdits.push({ sessionId, updates });
        },
        setSubagentReasoningEffort: () => undefined,
        listPluginComposerActions: () => mockActions,
        listPluginUiSlots: () => mockSlots,
        listPluginMascots: () => mockMascots,
        abort: () => undefined,
        close: async () => undefined,
      } as unknown as AgentSessionHandle;

      return handle;
    },
  });

  let nextId = 1;
  const call = async (method: string, params: Record<string, unknown> = {}) => {
    const id = nextId++;
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const hit = frames.find((f) => f["id"] === id);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 5));
    }
    throw new Error(`RPC timeout for ${method} (id=${id})`);
  };

  return { server, call, sessionsCreated, memberEdits, mockActions, mockSlots, mockMascots };
}

describe("Issues #113 and #106 — sidecar RPC server", () => {
  it.each([undefined, false, true])("#221 forwards explicit autoCompact without disturbing the server default %s", async (fallback) => {
    const { server, call, sessionsCreated } = createFakeRpcHarness(fallback);
    try {
      for (const choice of [false, true, undefined, "false"]) {
        const reply = await call("session.create", { autoCompact: choice });
        expect(reply.error).toBeUndefined();
        expect(sessionsCreated.at(-1)?.opts.autoCompact).toBe(typeof choice === "boolean" ? choice : fallback);
      }
    } finally { await server.stop(); }
  });

  it("#143 routes sparse member changes to the owner and rejects malformed batches", async () => {
    const { server, call, sessionsCreated, memberEdits } = createFakeRpcHarness();
    try {
      await call("session.create", { cwd: "/tmp", swarmModel: "model/team" });
      await call("session.create", { cwd: "/other" });
      const sessionId = sessionsCreated[0]!.sessionId;
      const updates = [
        { name: "coordinator", model: null },
        { name: "a", reasoningEffort: "none" },
        { name: "b", model: "group/g-123", reasoningEffort: null },
      ];
      expect((await call("swarm.updateMemberModels", { sessionId, updates }))["result"]).toEqual({ ok: true, sessionId });
      for (const item of [{ name: "a", model: 12 }, { name: "a", model: " " }, { name: "a", reasoningEffort: "bad" }]) {
        const res = await call("swarm.updateMemberModels", { sessionId, updates: [updates[0], item] });
        expect(res["error"]).toBeDefined();
      }
      expect(memberEdits).toEqual([{ sessionId, updates }]);
      expect(sessionsCreated[0]!.swarmModel).toBe("model/team");
    } finally {
      server.stop();
    }
  });

  it("Issue #113: plugins.listComposerActions returns actions, slots, and mascots", async () => {
    const { server, call, mockActions, mockSlots, mockMascots } = createFakeRpcHarness();
    try {
      const created = await call("session.create", { cwd: "/tmp" });
      const sessionId = (created["result"] as { sessionId: string }).sessionId;

      const res = await call("plugins.listComposerActions", { sessionId });
      expect(res["error"]).toBeUndefined();
      expect(res["result"]).toEqual({
        actions: mockActions,
        slots: mockSlots,
        mascots: mockMascots,
      });
    } finally {
      server.stop();
    }
  });

  it("keeps independent group, pin and follow choices through live changes and resets", async () => {
    const { server, call, sessionsCreated } = createFakeRpcHarness();
    try {
      const configure = (defaultSubagentModel: string, defaultSwarmModel: string) =>
        call("router.configure", { endpoints: [], groups: [], defaultSubagentModel, defaultSwarmModel,
          delegationEndpointId: "old" });
      await configure("group/review", "model/fast");
      await call("session.create", { cwd: "/tmp" });
      const first = sessionsCreated[0]!;
      expect(first).toMatchObject({ subagentModel: "group/review", swarmModel: "model/fast" });
      await call("session.setAgentModels", { sessionId: first.sessionId, subagentModel: "inherit", swarmModel: "group/team" });
      await configure("model/new", "inherit");
      expect(first.subagentModel).toBeUndefined();
      expect(first.swarmModel).toBe("group/team");
      await call("session.create", { cwd: "/tmp" });
      expect(sessionsCreated[1]!.subagentModel).toBe("model/new");
      expect(sessionsCreated[1]!.swarmModel).toBeUndefined();
      await call("session.setAgentModels", { sessionId: first.sessionId, subagentModel: "", swarmModel: "" });
      expect(first.subagentModel).toBe("model/new");
      expect(first.swarmModel).toBeUndefined();
    } finally {
      server.stop();
    }
  });

  it("#232 updates defaults during startup without overriding conversation pins or explicit inheritance", async () => {
    const ready = Promise.withResolvers<void>();
    const { server, call, sessionsCreated } = createFakeRpcHarness(undefined, () => ready.promise);
    try {
      const configure = (swarm: string, subagent: string) => call("router.configure", {
        endpoints: [], groups: [{ id: "review", endpointIds: [] }], defaultSwarmModel: swarm,
        defaultSubagentModel: subagent, delegationEndpointId: "old",
      });
      await configure("model/initial", "group/old");
      const first = call("session.create", { group: "group/main" });
      const second = call("session.create", { swarmModel: "inherit", subagentModel: "model/pin" });
      const third = call("session.create", { swarmModel: "group/team" });
      expect(sessionsCreated).toHaveLength(3);
      await configure("auto/solver", "review");
      ready.resolve();
      for (const reply of await Promise.all([first, second, third])) expect(reply.error).toBeUndefined();
      const [global, main, pinned] = sessionsCreated;
      expect(global).toMatchObject({ swarmModel: "auto/solver", subagentModel: "review" });
      expect(main).toMatchObject({ swarmModel: undefined, subagentModel: "model/pin" });
      expect(pinned).toMatchObject({ swarmModel: "group/team", subagentModel: "review" });
      await call("session.setAgentModels", { sessionId: pinned!.sessionId, swarmModel: null });
      expect(pinned!.swarmModel).toBe("auto/solver");
      await configure("review", "auto/fast");
      expect(global).toMatchObject({ swarmModel: "review", subagentModel: "auto/fast" });
      expect(main).toMatchObject({ swarmModel: undefined, subagentModel: "model/pin" });
      expect(pinned).toMatchObject({ swarmModel: "review", subagentModel: "auto/fast" });
      await configure("inherit", "");
      expect(global).toMatchObject({ swarmModel: undefined, subagentModel: "model/old" });
      expect(pinned!.swarmModel).toBeUndefined();
    } finally {
      ready.resolve();
      await server.stop();
    }
  });

  it("#232 preserves per-create default snapshots across a reset without leaking them to another session", async () => {
    const { server, call, sessionsCreated } = createFakeRpcHarness();
    try {
      await call("session.create", { defaultSwarmModel: "auto/solver", defaultSubagentModel: "model/reviewer" });
      await call("session.create", { delegationEndpointId: "old" });
      const [first, second] = sessionsCreated;
      expect(first).toMatchObject({ swarmModel: "auto/solver", subagentModel: "model/reviewer" });
      expect(second).toMatchObject({ swarmModel: "model/old", subagentModel: "model/old" });
      for (const { sessionId } of sessionsCreated) {
        await call("session.setAgentModels", { sessionId, swarmModel: "inherit", subagentModel: "group/team" });
        await call("session.setAgentModels", { sessionId, swarmModel: "", subagentModel: null });
      }
      expect(first).toMatchObject({ swarmModel: "auto/solver", subagentModel: "model/reviewer" });
      expect(second).toMatchObject({ swarmModel: "model/old", subagentModel: "model/old" });
      await call("router.configure", { endpoints: [], groups: [], defaultSwarmModel: "model/new" });
      expect(first).toMatchObject({ swarmModel: "model/new", subagentModel: "model/reviewer" });
      expect(second).toMatchObject({ swarmModel: "model/new", subagentModel: "model/old" });
    } finally { await server.stop(); }
  });

  it("#232 preserves raw host choices, bypasses them for follow-main and rejects malformed sparse edits", async () => {
    const host = { subagentModel: "vendor/subagent", swarmModel: "vendor/worker" };
    const { server, call, sessionsCreated } = createFakeRpcHarness(undefined, undefined, host);
    try {
      await call("session.create", { swarmModel: "inherit" });
      const first = sessionsCreated[0]!;
      const sessionId = first.sessionId;
      expect(first).toMatchObject({ subagentModel: "vendor/subagent", swarmModel: undefined });
      await call("session.setAgentModels", { sessionId, swarmModel: null });
      expect(first).toMatchObject(host);
      const failure = await call("session.setAgentModels", { sessionId, subagentModel: "model/run", swarmModel: false });
      expect(failure.error).toMatchObject({ code: -32602 });
      expect(first).toMatchObject(host);
      await call("router.configure", { endpoints: [], groups: [], defaultSwarmModel: "exclusive" });
      expect(first.swarmModel).toBe("model/exclusive");
    } finally { await server.stop(); }
  });

  it("Issue #106: delegationEndpointId propagates to existing and new sessions while respecting overrides", async () => {
    const { server, call, sessionsCreated } = createFakeRpcHarness();
    try {
      // Session 1 created before delegationEndpointId is configured
      const s1Res = await call("session.create", { cwd: "/tmp", group: "group/g-main" });
      const s1Id = (s1Res["result"] as { sessionId: string }).sessionId;
      expect(sessionsCreated[0]!.subagentModel).toBeUndefined();
      expect(sessionsCreated[0]!.swarmModel).toBeUndefined();

      // Configure global delegationEndpointId -> updates existing non-overridden session immediately
      await call("router.configure", {
        endpoints: [],
        groups: [],
        delegationEndpointId: "ep-gpt-62-sol",
      });
      expect(sessionsCreated[0]!.subagentModel).toBe("model/ep-gpt-62-sol");
      expect(sessionsCreated[0]!.swarmModel).toBe("model/ep-gpt-62-sol");

      // Session 2 created after delegationEndpointId is configured -> inherits global delegation model
      await call("session.create", { cwd: "/tmp", group: "group/g-main" });
      expect(sessionsCreated[1]!.subagentModel).toBe("model/ep-gpt-62-sol");
      expect(sessionsCreated[1]!.swarmModel).toBe("model/ep-gpt-62-sol");

      // Set explicit per-session override on session 1 for swarmModel only
      await call("session.setAgentModels", {
        sessionId: s1Id,
        swarmModel: "model/ep-custom-swarm",
      });
      expect(sessionsCreated[0]!.swarmModel).toBe("model/ep-custom-swarm");
      expect(sessionsCreated[0]!.subagentModel).toBe("model/ep-gpt-62-sol");

      // Update global delegationEndpointId -> updates subagentModel everywhere and swarmModel only on non-overridden session 2
      await call("router.configure", {
        endpoints: [],
        groups: [],
        delegationEndpointId: "ep-new-default",
      });
      expect(sessionsCreated[0]!.subagentModel).toBe("model/ep-new-default");
      expect(sessionsCreated[0]!.swarmModel).toBe("model/ep-custom-swarm");
      expect(sessionsCreated[1]!.subagentModel).toBe("model/ep-new-default");
      expect(sessionsCreated[1]!.swarmModel).toBe("model/ep-new-default");

      // Clearing per-session override falls back to current global delegationEndpointId
      await call("session.setAgentModels", {
        sessionId: s1Id,
        swarmModel: "",
      });
      expect(sessionsCreated[0]!.swarmModel).toBe("model/ep-new-default");

      // Clearing global delegationEndpointId reverts non-overridden sessions to undefined (inherit main)
      await call("router.configure", {
        endpoints: [],
        groups: [],
        delegationEndpointId: "",
      });
      expect(sessionsCreated[0]!.subagentModel).toBeUndefined();
      expect(sessionsCreated[0]!.swarmModel).toBeUndefined();
      expect(sessionsCreated[1]!.subagentModel).toBeUndefined();
      expect(sessionsCreated[1]!.swarmModel).toBeUndefined();
    } finally {
      server.stop();
    }
  });
});
