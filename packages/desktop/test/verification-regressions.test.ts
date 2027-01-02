import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AppUpdaterService,
  HotSidecarRuntimeManager,
} from "../src/main/updater.js";
import { WorkspaceService } from "../src/main/workspace-service.js";
import {
  inferDesktopModelContextWindow,
  resolveRoutingGroupContextWindow,
  type RoutingPoolConfig,
} from "../src/shared/contracts.js";
import {
  EN_US_MESSAGES,
  translateMessage,
  ZH_CN_MESSAGES,
} from "../src/renderer/lib/i18n.js";
import {
  EXTRA_LOCALE_MESSAGES,
  SUPPORTED_LOCALES,
} from "../src/renderer/lib/locales-30.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("Desktop verification regressions: Swarm overview map, proxy-safe updater & 30-locale i18n parity", () => {
  it("reads MemberRosterStore Record<string, SwarmMemberRecord> object map in WorkspaceService.getSwarmOverview", () => {
    const stateDir = makeTempDir("zenshi-ws-state-");
    const projDir = makeTempDir("zenshi-ws-proj-");
    const swarmDir = path.join(projDir, ".zenshi", "swarm");
    fs.mkdirSync(swarmDir, { recursive: true });

    fs.writeFileSync(
      path.join(swarmDir, "members.json"),
      JSON.stringify({
        title: "Parallel Refactor Swarm",
        members: {
          coordinator: {
            name: "coordinator",
            role: "coordinator",
            model: "mock-1",
            state: "working",
            workspaceMode: "inherit",
            updatedAt: "2026-12-29T00:00:00.000Z",
          },
          w1: {
            name: "w1",
            role: "worker",
            model: "mock-1",
            state: "waiting",
            workspaceMode: "share",
            branchName: "swarm/w1",
            brief: "Audit auth flow",
            updatedAt: "2026-12-29T00:01:00.000Z",
          },
        },
      }),
      "utf8",
    );

    fs.writeFileSync(
      path.join(swarmDir, "board.jsonl"),
      `${JSON.stringify({
        seq: 1,
        timestamp: "2026-12-29T00:01:05.000Z",
        author: "w1",
        body: "[done] Auth flow audited",
      })}\n`,
      "utf8",
    );

    const svc = new WorkspaceService({ dataDir: stateDir });
    const overview = svc.getSwarmOverview(projDir);
    // Both members are reconciled to waiting after [done], so active reflects live working members only (#49).
    expect(overview.active).toBe(false);
    expect(overview.goal).toBe("Parallel Refactor Swarm");
    expect(overview.members.map((m) => `${m.name}:${m.state}`)).toEqual([
      "coordinator:waiting",
      "w1:waiting",
    ]);
    expect(overview.members[1]?.branch).toBe("swarm/w1");
    expect(overview.members[1]?.taskSummary).toBe("Audit auth flow");
    expect(overview.messages.length).toBe(1);
    expect(overview.messages[0]?.agent).toBe("w1");
    expect(overview.messages[0]?.text).toBe("[done] Auth flow audited");
  });

  it("fetches loopback update feed directly bypassing HTTP_PROXY and verifies SHA-512 download in unpackaged mode", async () => {
    const userDataDir = makeTempDir("zenshi-upd-state-");
    const payload = Buffer.from("ZENSHI-TEST-INSTALLER-BINARY-9.9.9", "utf8");
    const sha512 = crypto.createHash("sha512").update(payload).digest("base64");

    const server = http.createServer((req, res) => {
      if (req.url === "/desktop/latest.yml") {
        res.writeHead(200, { "Content-Type": "text/yaml" });
        res.end(
          `version: 9.9.9\npath: Zenshi-Setup-9.9.9.exe\nsha512: ${sha512}\nreleaseDate: '2026-12-29T00:00:00.000Z'\n`,
        );
        return;
      }
      if (req.url === "/desktop/Zenshi-Setup-9.9.9.exe") {
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const runtimeManager = new HotSidecarRuntimeManager({
        userDataDir,
        bundledVersion: "0.1.0",
        bundledCliPath: null,
      });
      const updater = new AppUpdaterService({
        currentVersion: "0.1.0",
        userDataDir,
        isPackaged: false,
        feedBaseUrl: `http://127.0.0.1:${port}/desktop`,
        runtimeManager,
      });

      const checked = await updater.checkForUpdates();
      expect(checked.status).toBe("available");
      expect(checked.availableRelease?.version).toBe("9.9.9");

      const downloaded = await updater.downloadUpdate();
      expect(downloaded.status).toBe("downloaded");
      expect(downloaded.downloadedPath && fs.existsSync(downloaded.downloadedPath)).toBe(true);
    } finally {
      server.close();
    }
  });

  it("enforces 100% key coverage across all 30 supported locales and unambiguous editor action labels", () => {
    const enKeys = Object.keys(EN_US_MESSAGES);
    expect(enKeys.length).toBeGreaterThanOrEqual(675);
    expect(SUPPORTED_LOCALES.length).toBe(30);

    for (const k of enKeys) {
      expect(typeof ZH_CN_MESSAGES[k as keyof typeof EN_US_MESSAGES]).toBe("string");
    }

    for (const opt of SUPPORTED_LOCALES) {
      if (opt.code === "en-US" || opt.code === "zh-CN") continue;
      const dict = EXTRA_LOCALE_MESSAGES[opt.code];
      expect(dict, `Missing bundle for ${opt.code}`).toBeDefined();
      const missing = enKeys.filter((k) => !(k in dict!));
      expect(missing, `Locale ${opt.code} missing keys: ${missing.slice(0, 5).join(", ")}`).toEqual([]);
    }

    expect(translateMessage("zh-CN", "editor.edit")).toBe("编辑");
    expect(translateMessage("zh-CN", "editor.doneEditing")).toBe("完成");
    expect(translateMessage("en-US", "editor.edit")).toBe("Edit");
    expect(translateMessage("en-US", "editor.doneEditing")).toBe("Done");
  });

  it("ingests live /v1/models context_length & max_completion_tokens metadata and resolves frontier routing group windows", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            data: [
              {
                id: "gpt-6.3a",
                context_length: 768_000,
                top_provider: { max_completion_tokens: 96_000 },
              },
              {
                id: "deepseek-v4.1-flash-1214",
                supported_reasoning_levels: [{ effort: "max" }, { effort: "low" }, { effort: "high" }],
                max_model_len: 262_144,
                max_output_tokens: 32_768,
              },
              { id: "custom-route", reasoning_efforts: [" HIGH ", "xhigh", "high", "invalid", null] },
              { id: "unknown-route", supported_reasoning_efforts: [false, {}, "not-a-level"] },
            ],
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    try {
      const ws = new WorkspaceService({ dataDir: makeTempDir("zenshi-ws-models-") });
      const probe = await ws.testEndpoint({
        dialect: "openai-chat",
        baseUrl: `http://127.0.0.1:${port}/v1`,
        model: "gpt-6.3a",
      });
      expect(probe.ok).toBe(true);
      expect(probe.discoveredModels).toEqual(["gpt-6.3a", "deepseek-v4.1-flash-1214", "custom-route", "unknown-route"]);
      expect(probe.discoveredModelLimits?.["custom-route"]).toEqual({ reasoningEfforts: ["high", "xhigh"] });
      expect(probe.discoveredModelLimits?.["unknown-route"]?.reasoningEfforts).toBeUndefined();
      expect(probe.discoveredModelLimits?.["gpt-6.3a"]).toEqual({
        contextWindow: 768_000,
        maxOutputTokens: 96_000,
      });
      expect(probe.discoveredModelLimits?.["deepseek-v4.1-flash-1214"]).toEqual({
        reasoningEfforts: ["low", "high", "max"],
        contextWindow: 262_144,
        maxOutputTokens: 32_768,
      });

      expect(inferDesktopModelContextWindow("gpt-6.3a")).toBe(1_050_000);
      expect(inferDesktopModelContextWindow("claude-opus-5.6")).toBe(1_000_000);
      expect(inferDesktopModelContextWindow("claude-fable-5.2")).toBe(1_000_000);
      expect(inferDesktopModelContextWindow("deepseek-v4.1-flash-1214")).toBe(1_000_000);
      expect(inferDesktopModelContextWindow("deepseek-flash")).toBe(1_000_000);
      expect(inferDesktopModelContextWindow("glm-5.3")).toBe(1_048_576);
      expect(inferDesktopModelContextWindow("kimi-k3")).toBe(1_048_576);
      expect(inferDesktopModelContextWindow("qwen3.8-max")).toBe(1_000_000);
      expect(inferDesktopModelContextWindow("minimax-m4")).toBe(1_000_000);

      const pool: RoutingPoolConfig = {
        activeGroupId: "smart-auto",
        secretMaskingEnabled: true,
        groups: [
          {
            id: "smart-auto",
            label: "Smart Auto",
            strategy: "smart",
            endpointIds: ["ep-1", "ep-2"],
          },
        ],
        endpoints: [
          {
            id: "ep-1",
            label: "GPT 6.3a Relay",
            dialect: "openai-responses",
            baseUrl: `http://127.0.0.1:${port}/v1`,
            model: "gpt-6.3a",
            tier: "flagship",
            billing: "payg",
            priority: 1,
            weight: 1,
            enabled: true,
            health: "healthy",
            contextWindow: 768_000,
          },
          {
            id: "ep-2",
            label: "Claude Opus 5.6",
            dialect: "anthropic-messages",
            baseUrl: "https://api.anthropic.com",
            model: "claude-opus-5.6",
            tier: "flagship",
            billing: "payg",
            priority: 2,
            weight: 1,
            enabled: true,
            health: "healthy",
          },
        ],
      };

      expect(resolveRoutingGroupContextWindow(pool, "smart-auto")).toBe(768_000);
      expect(resolveRoutingGroupContextWindow(pool, "model/ep-2")).toBe(1_000_000);
    } finally {
      server.close();
    }
  });
});
