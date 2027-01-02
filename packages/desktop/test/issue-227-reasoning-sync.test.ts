import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopMainRuntime } from "../src/main/index.js";
import type { DesktopIpcBus } from "../src/main/ipc-bus.js";
import { createDefaultSettings, WorkspaceService } from "../src/main/workspace-service.js";
import type { DesktopRpcMap } from "../src/shared/contracts.js";

const host = vi.hoisted(() => ({ dir: "", request: vi.fn() }));
vi.mock("electron", () => ({
  app: {
    setName: vi.fn(), setPath: vi.fn(), setAppUserModelId: vi.fn(), disableHardwareAcceleration: vi.fn(),
    getPath: () => host.dir || os.tmpdir(), getVersion: () => "0.0.0", getLocale: () => "en-US",
    isPackaged: true, commandLine: { appendSwitch: vi.fn() }, requestSingleInstanceLock: () => false,
    quit: vi.fn(), on: vi.fn(),
  },
  BrowserWindow: vi.fn(), clipboard: {}, dialog: {}, globalShortcut: { unregisterAll: vi.fn() },
  ipcMain: {}, Menu: {}, MenuItem: {}, nativeImage: {}, nativeTheme: {}, net: {},
  Notification: { isSupported: () => false }, powerSaveBlocker: {}, protocol: { registerSchemesAsPrivileged: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false }, screen: {}, session: {}, shell: {}, Tray: vi.fn(), WebContentsView: vi.fn(),
}));
vi.mock("../src/main/sidecar.js", async (original) => ({
  ...await original<typeof import("../src/main/sidecar.js")>(),
  SidecarSupervisor: class {
    getStatus() { return { state: "ready" }; }
    request = host.request;
  },
}));

let runtime: DesktopMainRuntime;
afterEach(() => {
  runtime?.shutdownSyncCleanup();
  vi.restoreAllMocks();
  fs.rmSync(host.dir, { recursive: true, force: true, maxRetries: 3 });
});

async function launch() {
  host.dir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-reasoning-"));
  vi.spyOn(os, "homedir").mockReturnValue(host.dir);
  vi.spyOn(WorkspaceService.prototype, "getGitStatus").mockRejectedValue(new Error("No repository"));
  const state = path.join(host.dir, "zenshi-state");
  fs.mkdirSync(state);
  const defaults = createDefaultSettings();
  fs.writeFileSync(path.join(state, "settings.json"), JSON.stringify({
    ...defaults, appearance: { ...defaults.appearance, desktopNotifications: false },
    routing: { ...defaults.routing, activeGroupId: "group/mock",
      groups: [{ id: "group/mock", label: "Mock", strategy: "sequential", endpointIds: ["mock"] }],
      endpoints: [{ id: "mock", model: "minimax-m4", label: "Mock", baseUrl: "http://localhost", enabled: true,
        billing: "local", dialect: "openai-chat", reasoningEfforts: ["high", "max"] }] },
  }));
  const started = Promise.withResolvers<void>();
  const created = Promise.withResolvers<void>();
  const update = vi.fn(async (params: object) => ({ ok: true, ...params }));
  host.request.mockReset().mockImplementation(async (method: string, params: Record<string, unknown>) => {
    if (method === "session.create") {
      started.resolve();
      await created.promise;
      return { sessionId: "remote", model: params.group };
    }
    if (method === "session.setReasoningEffort") return update(params);
    if (method === "session.followUp") return { ok: true, turnId: params.turnId };
    if (method === "session.prompt") return { finalText: "ok", stopReason: "end_turn" };
    return {};
  });
  runtime = new DesktopMainRuntime();
  const { ipcBus } = runtime as unknown as { ipcBus: DesktopIpcBus };
  const invoke = async <K extends keyof DesktopRpcMap>(method: K, params: DesktopRpcMap[K]["params"]) => {
    const result = await ipcBus.handleRpcInvoke("file:///desktop/index.html", { method, params });
    if (!result.ok) throw new Error(result.message);
    return result.data as DesktopRpcMap[K]["result"];
  };
  const { summary } = await invoke("session.create", { cwd: host.dir, reasoningEffort: "high", persistentReasoning: true });
  const sessionId = summary.id;
  await started.promise;
  return {
    created, update, summary,
    set: (reasoningEffort: "xhigh" | "max" | "high", persistentReasoning?: boolean) =>
      invoke("session.setReasoningEffort", { sessionId, reasoningEffort, persistentReasoning }),
    queue: () => invoke("session.followUp", { sessionId, instruction: "next" }),
    prompt: () => invoke("session.prompt", { sessionId, prompt: "start" }),
    get: () => invoke("session.get", { sessionId }),
    settings: () => invoke("settings.get", {}),
    methods: () => host.request.mock.calls.map(([method]) => method).filter((name) => name.startsWith("session.")),
  };
}

describe("#227 desktop reasoning settings", () => {
  it("reconciles the latest choice before replaying the queue or dispatching the first turn", async () => {
    const h = await launch();
    expect(host.request).toHaveBeenCalledWith("session.create", expect.objectContaining({
      group: h.summary.groupId, reasoningEffort: "high", persistentReasoning: true,
    }));
    const row = (await h.queue()).queuedTurns[0]!;
    const first = h.prompt();
    await h.set("xhigh", false);
    await h.set("max");
    h.created.resolve();
    await first;
    expect(h.methods()).toEqual(["session.create", "session.setReasoningEffort", "session.followUp", "session.prompt"]);
    expect(h.update).toHaveBeenCalledWith({ sessionId: "remote", reasoningEffort: "max", persistentReasoning: false });
    expect(host.request).toHaveBeenCalledWith("session.followUp", expect.objectContaining({ turnId: row.id }));
    expect((await h.get()).summary).toMatchObject({
      model: h.summary.model, groupId: h.summary.groupId, reasoningEffort: "max", persistentReasoning: false,
    });
    expect((await h.settings()).appearance).toMatchObject({ defaultReasoningEffort: "max", defaultPersistentReasoning: false });
  });

  it("forwards the configured model's effort levels through router setup", async () => {
    const h = await launch();
    h.created.resolve();
    await h.prompt();
    expect(host.request).toHaveBeenCalledWith("router.configure", expect.objectContaining({
      endpoints: [expect.objectContaining({ model: "minimax-m4", reasoningEfforts: ["high", "max"] })],
    }));
  });

  it("rechecks the toggle during reconciliation even when the effort stays the same", async () => {
    const h = await launch();
    h.update.mockImplementationOnce(async (params) => {
      await h.set("max", false);
      return { ok: true, ...params };
    });
    await h.set("max");
    h.created.resolve();
    await h.prompt();
    expect(h.update.mock.calls).toEqual([
      [{ sessionId: "remote", reasoningEffort: "max", persistentReasoning: true }],
      [{ sessionId: "remote", reasoningEffort: "max", persistentReasoning: false }],
    ]);
    expect(h.methods().at(-1)).toBe("session.prompt");
  });

  it("holds queued work on a mismatched startup acknowledgement and retries the same row once", async () => {
    const h = await launch();
    const row = (await h.queue()).queuedTurns[0]!;
    await h.set("max", false);
    h.update.mockImplementationOnce(async (params) => ({ ok: true, ...params, reasoningEffort: "high" }));
    const first = h.prompt();
    h.created.resolve();
    await expect(first).resolves.toMatchObject({ ok: false });
    expect(h.methods()).toEqual(["session.create", "session.setReasoningEffort", "session.dispose"]);
    expect((await h.get()).summary.status).toBe("error");
    await h.prompt();
    expect(h.methods().slice(3)).toEqual(["session.create", "session.followUp", "session.prompt"]);
    expect(host.request).toHaveBeenCalledWith("session.create", expect.objectContaining({
      group: h.summary.groupId, reasoningEffort: "max", persistentReasoning: false,
    }));
    expect(host.request).toHaveBeenCalledWith("session.followUp", expect.objectContaining({ turnId: row.id }));
  });

  it("keeps a live disable followed immediately by a slider change ahead of the next turn", async () => {
    const h = await launch();
    h.created.resolve();
    await h.prompt();
    const waiting = Promise.withResolvers<void>();
    h.update.mockImplementationOnce(async (params) => {
      await waiting.promise;
      return { ok: true, ...params };
    });
    const toggle = h.set("high", false);
    const slider = h.set("max");
    const queued = h.queue();
    const send = h.prompt();
    waiting.resolve();
    await Promise.all([toggle, slider, queued, send]);
    expect(h.update).toHaveBeenLastCalledWith({ sessionId: "remote", reasoningEffort: "max", persistentReasoning: false });
    expect(h.methods().slice(2)).toEqual([
      "session.setReasoningEffort", "session.setReasoningEffort", "session.followUp", "session.prompt",
    ]);
  });

  it("skips redundant startup updates and rejects a failed live change without claiming it was applied", async () => {
    const h = await launch();
    h.created.resolve();
    await h.prompt();
    expect(h.update).not.toHaveBeenCalled();
    await h.set("xhigh", false);
    h.update.mockRejectedValueOnce(new Error("rejected by engine"));
    await expect(h.set("max", true)).rejects.toThrow("rejected by engine");
    expect((await h.get()).summary).toMatchObject({ reasoningEffort: "xhigh", persistentReasoning: false });
    expect((await h.settings()).appearance).toMatchObject({ defaultReasoningEffort: "xhigh", defaultPersistentReasoning: false });
    await h.set("max");
    expect(h.update).toHaveBeenLastCalledWith({ sessionId: "remote", reasoningEffort: "max", persistentReasoning: false });
  });
});
