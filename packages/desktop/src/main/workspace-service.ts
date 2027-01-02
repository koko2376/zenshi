import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createLocalAwareFetch, resolveEndpointFetch } from "../../../ai/src/router/transport.js";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { parseMcpConfigJson, parseMcpTimeouts } from "@zenshi/bundle-mcp-client";
import { mcpDescription, probeMcpServer } from "./mcp-probe.js";
import { withRoutingEndpoints } from "../shared/routing-membership.js";
import { gitHunkPatches } from "../shared/git-hunks.js";
import { decodeWorkspaceText, encodeWorkspaceText, fileRevision, INLINE_IMAGE_LIMIT, TEXT_LIMIT } from "./workspace-file-text.js";
import { SwarmBoardReader } from "./swarm-board-reader.js";
import { findPluginBundleEntries, findPluginManifest, readPluginDirectory, type PluginDirectory } from "@zenshi/plugin-host";
import { discoverSkillsAndRules } from "../../../skills/src/discovery.js";
import {
  marketplaceListings, matchMarketplaceInstalls, selectedListing, withListing, type InstalledPlugin,
} from "./plugin-catalog-identity.js";
import { newSkillSlug, type SkillSave } from "../shared/skill-editor.js";
import { readEditableSkill, writeSkillSource } from "./skill-file.js";
import { isRoutingPaused, keyAllowsModel, noEligibleKeyMessage, resolveWireModel } from "../shared/provider-defaults.js";
import {
  engineKeyPool,
  isEndpointPaused,
  keyOverrides,
  mapConnectionValues,
  normalizeProviderModels,
  portableConnection,
  defaultsByProvider,
  providerGroupKey as normalizeProviderGroupKey,
  providerPauses,
  publicConnection,
} from "./routing-connection.js";
import {
  DEFAULT_MARKETPLACE_REGISTRY_URL,
  fetchCuratedMarketplaceIndex,
  fetchGitHubTopicPlugins,
  resolveLocalPluginIconAsset,
} from "./plugin-marketplace-service.js";
import {
  inferDesktopModelContextWindow,
  type AppIconId,
  type BillingMode,
  type ContextMentionCandidate,
  DesktopEvent,
  DesktopSettings,
  DetectedExternalEditor,
  DiscoveredModelLimit,
  type ReasoningEffort,
  EffectiveProjectSettings,
  EndpointTestResult,
  ExtensionSourceSnapshot,
  ExternalEditorId,
  FileChangeStatus,
  GitChangedFile,
  LocalAuthStatus,
  LocalUserProfile,
  McpConnectionTestResult,
  type DesktopRpcMap,
  MemoryRuleFileEntry,
  MemoryRuleTargetId,
  ModelEndpointConfig,
  PluginCatalogItem,
  PluginCategory,
  PluginMarketplaceShelf,
  ProjectSettingsOverride,
  ProjectWorkspace,
  ProjectWorktreeInfo,
  ProtocolDialect,
  ProviderKeyEntry,
  RoutingPoolConfig,
  ScheduledTaskItem,
  SlashCommandItem,
  SubscriptionAccountStatus,
  SubscriptionVendorId,
  SwarmBoardPageRequest,
  SwarmMemberItem,
  SwarmOverviewSnapshot,
  SwarmPlanThreadItem,
  SwarmScreenshotItem,
  VoiceTranscriptionResult,
  WorkspaceFileDocument,
  type WorkspaceFileWriteOptions,
  type WorkspaceFileWriteResult,
  WorkspaceGitStatus,
  WorkspaceTreeEntry,
} from "../shared/contracts.js";

const execFileAsync = promisify(execFile);

export const DEFAULT_SLASH_COMMANDS: readonly SlashCommandItem[] = Object.freeze([
  { name: "/goal", description: "Relentless autonomous loop with quality gates & verification judge", category: "workflow", usage: "/goal <objective|status|pause|clear|gate add <cmd>>" },
  { name: "/subgoal", description: "Add or manage acceptance criteria on the active /goal", category: "workflow", usage: "/subgoal <criterion|remove N|clear>" },
  { name: "/moa", description: "Parallel multi-model Mixture-of-Agents advisory consultation", category: "workflow", usage: "/moa <question or task>" },
  { name: "/boost", description: "Alias for /moa multi-perspective deep architectural synthesis", category: "workflow", usage: "/boost <task>" },
  { name: "/review", description: "Independent read-only audit of current workspace git diff", category: "workflow", usage: "/review [focus]" },
  { name: "/grill-me", description: "Interactive specification interview before coding", category: "workflow", usage: "/grill-me <topic>" },
  { name: "/swarm", description: "Coordinate multi-agent workers over shared board", category: "workflow", usage: "/swarm <goal>" },
  { name: "/ui-craft", description: "Generate token-verified, anti-slop checked UI", category: "skill", usage: "/ui-craft <view>" },
  { name: "/plan", description: "Create a read-only dependency-ordered implementation plan", category: "workflow", usage: "/plan <feature>" },
  { name: "/workflow", description: "Run a staged multi-step orchestration script", category: "workflow", usage: "/workflow <script>" },
  { name: "/btw", description: "Ask an ephemeral side-question without mutating conversation history", category: "session", usage: "/btw <question>" },
  { name: "/rollback", description: "Restore pre-edit file checkpoints while preserving manual edits", category: "session", usage: "/rollback [N|--all]" },
  { name: "/undo", description: "Rewind N turns and restore modified workspace files", category: "session", usage: "/undo [N]" },
  { name: "/init", description: "Scan repository manifests and synthesize or update AGENTS.md", category: "skill", usage: "/init [notes]" },
  { name: "/refine", description: "Distill session fixes into MEMORY.md and reusable SKILL.md", category: "skill", usage: "/refine [focus]" },
  { name: "/loop", description: "Run a recurring proactive check when the session is idle", category: "workflow", usage: "/loop <interval> <prompt>" },
  { name: "/verify", description: "Toggle automatic verify-on-stop check after code edits", category: "system", usage: "/verify [on|off]" },
  { name: "/browser", description: "Open built-in visual browser pane and optionally navigate", category: "system", usage: "/browser [url]" },
  { name: "/lang", description: "Switch interface language (30 locales supported)", category: "system", usage: "/lang [code]" },
  { name: "/context", description: "Inspect context token breakdown across system, tools, memory, and turns", category: "session", usage: "/context" },
  { name: "/mcp", description: "Inspect connected MCP servers, mounted mcp_* tools, and errors", category: "system", usage: "/mcp" },
  { name: "/hooks", description: "Inspect active workspace and user lifecycle hook configurations", category: "system", usage: "/hooks" },
  { name: "/doctor", description: "Run workspace, router, MCP, skill, and prompt prefix diagnostics", category: "system", usage: "/doctor" },
  { name: "/theme", description: "Switch Light, Dark, or System desktop palette", category: "system", usage: "/theme [light|dark|system]" },
  { name: "/plugin", description: "Inspect, enable, or install local plugins", category: "system", usage: "/plugin [list|install]" },
  { name: "/ui", description: "Generate interactive token-synced HTML widget or artifact", category: "skill", usage: "/ui <widget>" },
  { name: "/layout", description: "Toggle workbench panes and layout density", category: "system", usage: "/layout [aux|sidebar]" },
  { name: "/learn", description: "Propose a workspace memory entry from this session", category: "skill", usage: "/learn <insight>" },
  { name: "/memory", description: "Review or curate project memory rules with confirmation", category: "skill", usage: "/memory [list|review]" },
  { name: "/compact", description: "Summarize older turns while keeping the prefix cache stable", category: "session", usage: "/compact" },
  { name: "/fork", description: "Fork the conversation tree from the active or selected turn", category: "session", usage: "/fork [entryId]" },
  { name: "/tree", description: "Inspect branches and switch leaf nodes in this session", category: "session", usage: "/tree" },
  { name: "/reload", description: "Reload skills, plugins, and workspace configuration", category: "system", usage: "/reload" },
]);

function detectEnvApiKeyMeta(envNames: readonly string[]): {
  readonly hasApiKey: boolean;
  readonly apiKeyMasked?: string;
} {
  for (const name of envNames) {
    const raw = process.env[name]?.trim();
    if (raw && raw.length >= 8) {
      const prefix = raw.slice(0, Math.min(6, raw.length));
      const suffix = raw.slice(-4);
      return {
        hasApiKey: true,
        apiKeyMasked: `${prefix}••••••${suffix}`,
      };
    }
  }
  return { hasApiKey: false };
}

const LEGACY_PLACEHOLDER_ENDPOINT_IDS = new Set([
  "ep-flagship-primary",
  "ep-reasoning-backup",
  "ep-fast-worker",
  "ep-local-free",
]);

function stripLegacyPlaceholderEndpoints(
  endpoints: readonly import("../shared/contracts.js").ModelEndpointConfig[] | undefined,
): readonly import("../shared/contracts.js").ModelEndpointConfig[] {
  if (!Array.isArray(endpoints)) return [];
  return endpoints.filter((ep) => {
    if (!LEGACY_PLACEHOLDER_ENDPOINT_IDS.has(ep.id)) return true;
    const hasRealKey =
      Boolean(ep.hasApiKey) ||
      Boolean(ep.apiKey && ep.apiKey.trim().length > 0) ||
      Boolean(ep.apiKeyMasked && ep.apiKeyMasked.trim().length > 0);
    return hasRealKey;
  });
}

// Providers publish either strings or model-catalog descriptors such as { effort: "high" }.
function discoveredReasoningEfforts(model: Record<string, unknown>): ReasoningEffort[] | undefined {
  const raw = model["supported_reasoning_efforts"] ?? model["supported_reasoning_levels"] ??
    model["reasoning_efforts"] ?? model["reasoningEfforts"];
  if (!Array.isArray(raw)) return undefined;
  const listed = new Set(raw.map((item: unknown) => {
    const value = item && typeof item === "object" ? (item as Record<string, unknown>)["effort"] : item;
    return typeof value === "string" ? value.trim().toLowerCase() : "";
  }));
  const levels = (["none", "low", "medium", "high", "xhigh", "max"] as const).filter((level) => listed.has(level));
  return levels.length ? levels : undefined;
}

export function createDefaultRoutingConfig(): RoutingPoolConfig {
  const anthropicEnv = detectEnvApiKeyMeta(["ANTHROPIC_API_KEY"]);
  const openaiEnv = detectEnvApiKeyMeta(["OPENAI_API_KEY"]);
  const geminiEnv = detectEnvApiKeyMeta(["GEMINI_API_KEY"]);

  const seededEndpoints: import("../shared/contracts.js").ModelEndpointConfig[] = [];
  if (anthropicEnv.hasApiKey) {
    seededEndpoints.push({
      id: "ep-env-anthropic",
      label: "Claude Sonnet 4.5",
      dialect: "anthropic-messages",
      baseUrl: "https://api.anthropic.com",
      model: "claude-sonnet-4-5",
      ...(anthropicEnv.apiKeyMasked ? { apiKeyMasked: anthropicEnv.apiKeyMasked } : {}),
      hasApiKey: true,
      tier: "flagship",
      billing: "payg",
      priority: 1,
      weight: 50,
      enabled: true,
      health: "healthy",
      quotaUsedPct: 0,
      costPer1kTokensUsd: 0.009,
    });
  }
  if (openaiEnv.hasApiKey) {
    seededEndpoints.push({
      id: "ep-env-openai",
      label: "GPT-4.1",
      dialect: "openai-responses",
      baseUrl: "https://api.openai.com",
      model: "gpt-4.1",
      ...(openaiEnv.apiKeyMasked ? { apiKeyMasked: openaiEnv.apiKeyMasked } : {}),
      hasApiKey: true,
      tier: "reasoning",
      billing: "payg",
      priority: 2,
      weight: 30,
      enabled: true,
      health: "healthy",
      quotaUsedPct: 0,
      costPer1kTokensUsd: 0.012,
    });
  }
  if (geminiEnv.hasApiKey) {
    seededEndpoints.push({
      id: "ep-env-gemini",
      label: "Gemini 2.5 Pro",
      dialect: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-2.5-pro",
      ...(geminiEnv.apiKeyMasked ? { apiKeyMasked: geminiEnv.apiKeyMasked } : {}),
      hasApiKey: true,
      tier: "fast",
      billing: "payg",
      priority: 3,
      weight: 20,
      enabled: true,
      health: "healthy",
      quotaUsedPct: 0,
      costPer1kTokensUsd: 0.0015,
    });
  }

  const endpointIds = seededEndpoints.map((e) => e.id);

  return {
    activeGroupId: "group/smart-default",
    secretMaskingEnabled: true,
    cacheAffinityEnabled: true,
    cacheAffinityTtlSec: 300,
    rules: [],
    groups: [
      {
        id: "group/orchestrator",
        label: "Orchestrator",
        description: "Pairs a flagship planner model with a fast executor model across planning and execution turns.",
        strategy: "orchestrator",
        enableFailover: true,
        endpointIds,
      },
      {
        id: "group/smart-default",
        label: "Smart Auto-Router",
        description: "Routes prompts across configured endpoints with automatic 429 failover.",
        strategy: "smart",
        enableFailover: true,
        endpointIds,
      },
      {
        id: "group/free-first",
        label: "Free & Local First",
        description: "Prioritizes zero-cost and local models before metered endpoints.",
        strategy: "free-first",
        enableFailover: true,
        endpointIds,
      },
      {
        id: "group/high-throughput",
        label: "Weighted Parallel Pool",
        description: "Distributes multi-agent swarm requests across endpoints by configured weight.",
        strategy: "weighted",
        enableFailover: true,
        endpointIds,
      },
    ],
    endpoints: seededEndpoints,
  };
}

export function createDefaultSettings(): DesktopSettings {
  return {
    schemaVersion: 1,
    routing: createDefaultRoutingConfig(),
    execution: {
      policy: "proceed-in-sandbox",
      nonWorkspaceFileAccess: "ask",
      internetPolicy: "allow",
      commandAllowlist: ["git status", "git diff", "pnpm test", "pnpm typecheck"],
      commandDenylist: ["rm -rf /", "format c:"],
      pathAllowlist: [],
      pathDenylist: [],
      urlAllowlist: [],
      urlDenylist: [],
      mcpAllowlist: [],
      mcpDenylist: [],
      presetMigratedV2: true,
    },
    appearance: {
      theme: "system",
      surfacePalette: "default",
      mascotStyle: "obsidian",
      smoothCaret: true,
      streamChoreography: true,
      autoMemory: true,
      shareAgentsAcrossSessions: false,
      appIcon: "portrait-light",
      conversationWidth: "760px",
      zoomLevel: 0,
      reducedMotion: false,
      keepAwake: false,
      backgroundRun: true,
      desktopNotifications: true,
    },
    pluginsRegistry: {
      localPluginDirs: ["./bundles", "./skills"],
      registryUrl: "https://raw.githubusercontent.com/Zenshi-dev/zenshi-plugins/main/index.json",
      requireEd25519Signature: true,
      quarantineEnabled: true,
      autoRollbackOnCrash: true,
    },
    webSearch: {
      preferredBackend: "auto",
    },
    projectOverrides: {},
  };
}

/**
 * Pure deterministic merge of Global Settings with optional Project-Level overrides.
 */
export function mergeProjectSettings(
  settings: DesktopSettings,
  projectId: string,
): EffectiveProjectSettings {
  const override = settings.projectOverrides[projectId];
  if (!override) {
    return {
      projectId,
      hasOverride: false,
      execution: { ...settings.execution },
      activeRoutingGroupId: settings.routing.activeGroupId,
      reasoningEffort: "medium",
    };
  }

  return {
    projectId,
    hasOverride: true,
    execution: {
      policy: override.execution?.policy ?? settings.execution.policy,
      nonWorkspaceFileAccess:
        override.execution?.nonWorkspaceFileAccess ?? settings.execution.nonWorkspaceFileAccess,
      internetPolicy: override.execution?.internetPolicy ?? settings.execution.internetPolicy,
      commandAllowlist:
        override.execution?.commandAllowlist ?? settings.execution.commandAllowlist,
      commandDenylist:
        override.execution?.commandDenylist ?? settings.execution.commandDenylist,
      pathAllowlist:
        override.execution?.pathAllowlist ?? settings.execution.pathAllowlist ?? [],
      pathDenylist:
        override.execution?.pathDenylist ?? settings.execution.pathDenylist ?? [],
      urlAllowlist:
        override.execution?.urlAllowlist ?? settings.execution.urlAllowlist ?? [],
      urlDenylist:
        override.execution?.urlDenylist ?? settings.execution.urlDenylist ?? [],
      mcpAllowlist:
        override.execution?.mcpAllowlist ?? settings.execution.mcpAllowlist ?? [],
      mcpDenylist:
        override.execution?.mcpDenylist ?? settings.execution.mcpDenylist ?? [],
      presetMigratedV2: true,
    },
    activeRoutingGroupId: override.activeRoutingGroupId ?? settings.routing.activeGroupId,
    reasoningEffort: override.reasoningEffort ?? "medium",
  };
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function parseGitPorcelainStatusCode(code: string): FileChangeStatus {
  if (code.includes("?")) return "untracked";
  if (code.includes("R")) return "renamed";
  if (code.includes("A")) return "added";
  if (code.includes("D")) return "deleted";
  return "modified";
}

// --patch-with-raw -z lists the exact names in patch order, followed by a
// double NUL and the patches. Textual diff headers are not path delimiters.
function splitUnifiedDiffByFile(fullDiff: string): ReadonlyMap<string, string> {
  const byFile = new Map<string, string>();
  const end = fullDiff.indexOf("\0\0");
  if (end < 0) return byFile;
  const raw = fullDiff.slice(0, end).split("\0");
  const patches = fullDiff.slice(end + 2).split(/(?=^diff --(?:git|cc|combined) )/m);
  let i = 0;
  for (const patch of patches) {
    const info = raw[i++];
    if (!info?.startsWith(":")) return new Map();
    if (/ [RC]\d+$/.test(info)) i++; // raw diff emits source before destination
    const target = raw[i++];
    if (!target) return new Map();
    byFile.set(target, patch);
  }
  return i === raw.length ? byFile : new Map();
}

// undefined = unsupported or outside the project, null = an absent file.
// A deleted path may still have a symlink or junction in place of a parent.
function gitFileTarget(root: string, prefix: string, name: string): string | null | undefined {
  if (!name.startsWith(prefix) || name.includes("\\") || name.includes("\uFFFD")) return undefined;
  const parts = name.slice(prefix.length).split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git" ||
    (process.platform === "win32" && /:|[. ]$/.test(part)))) return undefined;
  let current = root;
  try {
    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]!);
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat) return null;
      if (i === parts.length - 1) return stat.isFile() ? current : undefined;
      if (!stat.isDirectory()) return undefined;
    }
  } catch {
    // Do not enable file operations when a component cannot be verified.
  }
  return undefined;
}

function selectedGitFiles(status: WorkspaceGitStatus, paths: readonly string[]) {
  if (!status.repositoryRoot || !Array.isArray(paths) || !paths.length) {
    throw new Error("Missing Git repository or selection.");
  }
  const byPath = new Map(status.files.map((file) => [file.path, file]));
  const files = [...new Set(paths)].map((name) => {
    const file = byPath.get(name);
    if (!file || file.readOnly) throw new Error("Git selection is unavailable in this project.");
    return file;
  });
  return { root: status.repositoryRoot, files };
}

function gitRestorePaths(files: readonly GitChangedFile[]): string[] {
  return files.flatMap((file) => file.status === "renamed" && file.oldPath
    ? [file.oldPath, file.path] : [file.path]);
}

function countDiffLines(diff: string): { readonly additions: number; readonly deletions: number } {
  let additions = 0;
  let deletions = 0;
  let inHunk = false;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("@@ ")) inHunk = true;
    if (!inHunk) continue;
    if (line.startsWith("+")) additions += 1;
    else if (line.startsWith("-")) deletions += 1;
  }
  return { additions, deletions };
}

function parseWorktreesPorcelain(stdout: string): ProjectWorktreeInfo[] {
  const blocks = stdout.trim().split(/\r?\n\r?\n/);
  const list: ProjectWorktreeInfo[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!block) continue;
    let wtPath = "";
    let branch = "HEAD";
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith("worktree ")) wtPath = line.slice("worktree ".length).trim();
      else if (line.startsWith("branch ")) {
        branch = line.slice("branch ".length).trim().replace(/^refs\/heads\//, "");
      }
    }
    if (wtPath) {
      list.push({
        path: wtPath,
        branch,
        isMain: i === 0,
        dirtyCount: 0,
      });
    }
  }
  return list;
}

export interface SecretVaultAdapter {
  encrypt(plainText: string): string;
  decrypt(cipherText: string): string;
}

export interface WorkspaceServiceOptions {
  readonly dataDir: string;
  readonly defaultWorkspacePath?: string;
  readonly emitEvent?: (event: DesktopEvent) => void;
  readonly secretVault?: SecretVaultAdapter;
  readonly marketplaceFetch?: typeof fetch;
}

function maskApiKeyValue(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (clean.includes("••••")) return clean;
  if (clean.length <= 8) return "••••••••";
  return `${clean.slice(0, Math.min(6, clean.length))}••••••${clean.slice(-4)}`;
}

function isRealSecretValue(raw: string | undefined): raw is string {
  if (typeof raw !== "string") return false;
  const clean = raw.trim();
  return clean.length > 0 && !clean.includes("••••") && !clean.startsWith("enc:");
}

function makeStableKeyEntryId(secret: string): string {
  const hash = crypto.createHash("sha256").update(secret.trim()).digest("hex").slice(0, 10);
  return `k-${hash}`;
}

function extractRealKeyEntries(ep: ModelEndpointConfig): ProviderKeyEntry[] {
  const result: ProviderKeyEntry[] = [];
  const seenSecrets = new Set<string>();
  const pushSecret = (
    secret: string | undefined,
    meta?: Partial<ProviderKeyEntry>,
  ): void => {
    if (!isRealSecretValue(secret)) return;
    const clean = secret.trim();
    if (seenSecrets.has(clean)) return;
    seenSecrets.add(clean);
    result.push({
      ...(meta ? keyOverrides(meta) : {}),
      id: meta?.id?.trim() || makeStableKeyEntryId(clean),
      key: clean,
      keyMasked: maskApiKeyValue(clean),
      ...(meta?.note?.trim() ? { note: meta.note.trim() } : {}),
      enabled: meta?.enabled !== false,
      ...(meta?.isPrimary ? { isPrimary: true } : {}),
    });
  };

  if (ep.apiKeyEntries?.length) {
    for (const entry of ep.apiKeyEntries) {
      pushSecret(entry.key, entry);
    }
    return result;
  }
  pushSecret(ep.apiKey, { isPrimary: result.every((e) => !e.isPrimary) });
  if (Array.isArray(ep.apiKeys)) {
    for (const rawKey of ep.apiKeys) {
      pushSecret(rawKey);
    }
  }
  return result;
}

function syncEndpointKeyFields(
  ep: ModelEndpointConfig,
  entries: readonly ProviderKeyEntry[],
): ModelEndpointConfig {
  const realEntries = entries.filter((e) => isRealSecretValue(e.key));
  const normalizedEntries: ProviderKeyEntry[] = [];
  const seen = new Set<string>();
  let explicitPrimaryIdx = -1;

  for (const entry of realEntries) {
    const cleanKey = entry.key!.trim();
    if (seen.has(cleanKey)) continue;
    seen.add(cleanKey);
    const enabled = entry.enabled !== false;
    if (entry.isPrimary && explicitPrimaryIdx === -1 && enabled) {
      explicitPrimaryIdx = normalizedEntries.length;
    }
    normalizedEntries.push({
      ...keyOverrides(entry),
      id: entry.id?.trim() || makeStableKeyEntryId(cleanKey),
      key: cleanKey,
      keyMasked: maskApiKeyValue(cleanKey),
      ...(entry.note?.trim() ? { note: entry.note.trim() } : {}),
      enabled,
    });
  }

  const firstEnabledIdx = normalizedEntries.findIndex((e) => e.enabled !== false);
  const primaryIdx =
    explicitPrimaryIdx !== -1
      ? explicitPrimaryIdx
      : firstEnabledIdx !== -1
        ? firstEnabledIdx
        : normalizedEntries.length > 0
          ? 0
          : -1;

  const finalizedEntries = normalizedEntries.map((entry, idx) => ({
    ...entry,
    isPrimary: idx === primaryIdx,
  }));

  // Keep the configured primary and model access stable across pauses. Check deadlines at dispatch.
  const model = resolveWireModel(ep);
  const eligible = finalizedEntries.filter((e) => e.enabled && keyAllowsModel(e, model));
  const primary = eligible.find((e) => e.isPrimary) ?? eligible[0];
  const primaryEnabledKey = primary?.key;
  const orderedEnabledKeys = primaryEnabledKey
    ? [primaryEnabledKey, ...eligible.filter((e) => e !== primary).map((e) => e.key!)]
    : [];
  const displayMasked = primary?.keyMasked;
  const hasApiKey = Boolean(primaryEnabledKey);

  const {
    apiKey: _omitKey,
    apiKeys: _omitKeys,
    apiKeyEntries: _omitEntries,
    apiKeyMasked: _omitMasked,
    ...rest
  } = ep;

  return {
    ...rest,
    // A live health snapshot must never turn a temporary pause into a saved status.
    ...(ep.health === "paused" ? { health: (ep.cooldownUntil ?? 0) > Date.now() ? "cooldown" : "healthy" } : {}),
    ...(primaryEnabledKey ? { apiKey: primaryEnabledKey } : {}),
    ...(orderedEnabledKeys.length > 0 ? { apiKeys: orderedEnabledKeys } : {}),
    ...(finalizedEntries.length > 0 ? { apiKeyEntries: finalizedEntries } : {}),
    ...(displayMasked ? { apiKeyMasked: displayMasked } : {}),
    hasApiKey,
  };
}

function consolidateRoutingDuplicates(routing: RoutingPoolConfig, previous?: readonly ModelEndpointConfig[]): {
  readonly routing: RoutingPoolConfig;
  readonly changed: boolean;
} {
  const byModelKey = new Map<string, ModelEndpointConfig>();
  const idRemap = new Map<string, string>();
  const ordered: ModelEndpointConfig[] = [];
  let changed = false;

  for (const ep of routing.endpoints) {
    const dedupKey = `${normalizeProviderGroupKey(ep.dialect, ep.baseUrl)}::${ep.model.trim().toLowerCase()}`;
    const existing = byModelKey.get(dedupKey);
    if (!existing) {
      const normalized = syncEndpointKeyFields(ep, extractRealKeyEntries(ep));
      byModelKey.set(dedupKey, normalized);
      ordered.push(normalized);
      idRemap.set(ep.id, normalized.id);
      if (normalized.hasApiKey !== ep.hasApiKey) changed = true;
      continue;
    }

    changed = true;
    idRemap.set(ep.id, existing.id);
    const mergedKeys = [...extractRealKeyEntries(existing)];
    const existingSecrets = new Set(mergedKeys.map((k) => k.key!.trim()));
    for (const candidate of extractRealKeyEntries(ep)) {
      if (!existingSecrets.has(candidate.key!.trim())) {
        existingSecrets.add(candidate.key!.trim());
        mergedKeys.push({ ...candidate, isPrimary: false });
      }
    }
    const preferredProviderLabel =
      existing.providerLabel?.trim() ||
      ep.providerLabel?.trim() ||
      (existing.label.trim() && existing.label.trim() !== existing.model.trim()
        ? existing.label.trim()
        : ep.label.trim() && ep.label.trim() !== ep.model.trim()
          ? ep.label.trim()
          : undefined);
    const merged = syncEndpointKeyFields(
      {
        ...existing,
        ...(preferredProviderLabel ? { providerLabel: preferredProviderLabel } : {}),
        ...(existing.contextWindow === undefined && ep.contextWindow !== undefined
          ? { contextWindow: ep.contextWindow }
          : {}),
        ...(existing.maxOutputTokens === undefined && ep.maxOutputTokens !== undefined
          ? { maxOutputTokens: ep.maxOutputTokens }
          : {}),
        enabled: existing.enabled || ep.enabled,
      },
      mergedKeys,
    );
    byModelKey.set(dedupKey, merged);
    const idx = ordered.findIndex((item) => item.id === existing.id);
    if (idx !== -1) ordered[idx] = merged;
  }

  // Ensure every endpoint sharing a provider keeps its custom providerLabel if one exists
  const labelByProvider = new Map<string, string>();
  for (const ep of ordered) {
    const pKey = normalizeProviderGroupKey(ep.dialect, ep.baseUrl);
    if (!labelByProvider.has(pKey) && ep.providerLabel?.trim()) {
      labelByProvider.set(pKey, ep.providerLabel.trim());
    }
  }
  const pauses = providerPauses(routing.endpoints, previous);
  const finalized = ordered.map(({ pausedUntil, ...ep }) => {
    const pKey = normalizeProviderGroupKey(ep.dialect, ep.baseUrl);
    const sharedLabel = !ep.providerLabel?.trim() && labelByProvider.get(pKey);
    const pause = pauses.get(pKey) || undefined;
    if (sharedLabel || pausedUntil !== pause) changed = true;
    return {
      ...ep,
      ...(sharedLabel ? { providerLabel: sharedLabel } : {}),
      ...(pause ? { pausedUntil: pause } : {}),
    };
  });

  const endpoints = normalizeProviderModels(finalized);
  if (!changed) {
    return { routing: { ...routing, endpoints }, changed: false };
  }

  const remapId = (id: string): string => {
    if (!id.startsWith("model/")) return idRemap.get(id) ?? id;
    const endpoint = idRemap.get(id.slice("model/".length));
    return endpoint ? `model/${endpoint}` : id;
  };
  const groups = routing.groups.map((g) => ({
    ...g,
    endpointIds: Array.from(new Set(g.endpointIds.map(remapId))),
    ...(g.memberRoles ? { memberRoles: Object.fromEntries(
      Object.entries(g.memberRoles).map(([id, roles]) => [remapId(id), roles]),
    ) } : {}),
    ...(g.pinnedEndpointId ? { pinnedEndpointId: remapId(g.pinnedEndpointId) } : {}),
    ...(g.orchestratorEndpointId
      ? { orchestratorEndpointId: remapId(g.orchestratorEndpointId) }
      : {}),
    ...(g.executorEndpointId ? { executorEndpointId: remapId(g.executorEndpointId) } : {}),
  }));
  const activeGroupId = routing.activeGroupId.startsWith("model/")
    ? remapId(routing.activeGroupId) : routing.activeGroupId;

  return {
    routing: {
      ...routing,
      endpoints,
      groups,
      activeGroupId,
    },
    changed: true,
  };
}

function createLocalAesVault(dataDir: string): SecretVaultAdapter {
  const keyFile = path.join(dataDir, ".vault.key");
  let keyBuf: Buffer | null = null;
  const ensureKey = (): Buffer => {
    if (keyBuf) return keyBuf;
    try {
      if (fs.existsSync(keyFile)) {
        const hex = fs.readFileSync(keyFile, "utf8").trim();
        if (hex.length === 64) {
          keyBuf = Buffer.from(hex, "hex");
          return keyBuf;
        }
      }
      fs.mkdirSync(dataDir, { recursive: true });
      const generated = crypto.randomBytes(32);
      fs.writeFileSync(keyFile, generated.toString("hex"), { encoding: "utf8", mode: 0o600 });
      keyBuf = generated;
      return keyBuf;
    } catch {
      keyBuf = crypto.scryptSync(`${os.hostname()}:${dataDir}`, "zenshi-local-vault", 32);
      return keyBuf;
    }
  };

  return {
    encrypt(plainText: string): string {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", ensureKey(), iv);
      const enc = Buffer.concat([cipher.update(plainText, "utf8"), cipher.final()]);
      const tag = cipher.getAuthTag();
      return `enc:aes256gcm:${iv.toString("base64")}:${tag.toString("base64")}:${enc.toString("base64")}`;
    },
    decrypt(cipherText: string): string {
      if (!cipherText.startsWith("enc:aes256gcm:")) return cipherText;
      const parts = cipherText.split(":");
      if (parts.length !== 5) return "";
      const iv = Buffer.from(parts[2]!, "base64");
      const tag = Buffer.from(parts[3]!, "base64");
      const body = Buffer.from(parts[4]!, "base64");
      const decipher = crypto.createDecipheriv("aes-256-gcm", ensureKey(), iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    },
  };
}

/**
 * Local filesystem, Git status/diff, Swarm file reader, Settings persistence
 * (Global + Project overrides), Scheduled Tasks persistence, and Plugin catalog
 * service for the Electron Main process.
 */
interface StoredLocalAccountRecord {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly saltHex: string;
  readonly passwordHashHex: string;
  readonly createdAt: number;
  readonly lastLoginAt: number;
}

interface StoredAccountsFile {
  readonly schemaVersion: 1;
  readonly activeUserId: string | null;
  readonly accounts: readonly StoredLocalAccountRecord[];
}

function hashLocalPassword(password: string, saltHex: string): string {
  return crypto.scryptSync(password, saltHex, 64).toString("hex");
}

function verifyLocalPassword(password: string, saltHex: string, expectedHex: string): boolean {
  try {
    const derived = Buffer.from(hashLocalPassword(password, saltHex), "hex");
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export class WorkspaceService {
  private readonly dataDir: string;
  private readonly settingsFile: string;
  private readonly accountsFile: string;
  private readonly scheduledFile: string;
  private readonly projectsFile: string;
  private readonly pluginsStateFile: string;
  private readonly customPluginsFile: string;
  private readonly marketplaceCacheFile: string;
  private readonly topicDiscoveryCacheFile: string;
  private readonly extensionsDir: string;
  private marketplacePlugins: PluginCatalogItem[] = [];
  private marketplaceUpdatedAt = "";
  private discoveredTopicPlugins: PluginCatalogItem[] = [];
  private discoveredTopicUpdatedAt = "";
  private readonly emitEvent?: (event: DesktopEvent) => void;
  private readonly secretVault: SecretVaultAdapter;
  private readonly fallbackAesVault: SecretVaultAdapter;
  private readonly marketplaceFetch?: typeof fetch;

  private settings: DesktopSettings;
  private accountsState: StoredAccountsFile;
  private scheduledTasks: ScheduledTaskItem[];
  private projects: ProjectWorkspace[];
  private pluginEnabledMap: Record<string, boolean>;
  private customLocalPlugins: InstalledPlugin[] = [];
  private modelsDevLimitsIndex: Record<string, DiscoveredModelLimit> | null = null;
  private modelsDevLastRefreshAt = 0;
  private modelsDevRetryAfter = 0;
  private modelsDevRefreshing = false;
  private readonly contextWalkCache = new Map<
    string,
    {
      readonly expiresAt: number;
      readonly entries: readonly {
        readonly rel: string;
        readonly name: string;
        readonly kind: "file" | "folder";
      }[];
    }
  >();

  constructor(options: WorkspaceServiceOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.settingsFile = path.join(this.dataDir, "settings.json");
    this.accountsFile = path.join(this.dataDir, "accounts.json");
    this.scheduledFile = path.join(this.dataDir, "scheduled-tasks.json");
    this.projectsFile = path.join(this.dataDir, "projects.json");
    this.pluginsStateFile = path.join(this.dataDir, "plugins-state.json");
    this.customPluginsFile = path.join(this.dataDir, "custom-plugins.json");
    this.marketplaceCacheFile = path.join(this.dataDir, "marketplace-cache.json");
    this.topicDiscoveryCacheFile = path.join(this.dataDir, "topic-discovery-cache.json");
    this.extensionsDir = path.join(this.dataDir, "extensions");
    this.emitEvent = options.emitEvent;
    this.fallbackAesVault = createLocalAesVault(this.dataDir);
    this.secretVault = options.secretVault ?? this.fallbackAesVault;
    this.marketplaceFetch = options.marketplaceFetch;

    this.settings = this.loadSettings();
    this.accountsState = this.loadAccounts();
    this.scheduledTasks = this.loadScheduledTasks();
    this.pluginEnabledMap = readJsonSafe<Record<string, boolean>>(this.pluginsStateFile) ?? {};
    this.customLocalPlugins = (readJsonSafe<InstalledPlugin[]>(this.customPluginsFile) ?? []).map((item) => {
      if (item.category !== "plugin" || !item.path) return item;
      try {
        const info = readPluginDirectory(item.path);
        if (!info) return item;
        const enabled = this.pluginEnabledMap[info.id] ?? this.pluginEnabledMap[item.id] ?? this.directoryEnabled(info, item.enabled);
        this.pluginEnabledMap[info.id] = enabled;
        // A manifest's self-reported repository cannot replace the source recorded by the installer.
        const metadata = this.directoryMetadata(info);
        return {
          ...item, ...metadata, enabled,
          ...(!item.installSource && !item.repository ? { installSource: "local" } : {}),
          ...(item.repository && (item.installSpec || !item.installSource) ? { repository: item.repository } : {}),
        };
      } catch {
        return item;
      }
    });
    const cachedMarketplace = readJsonSafe<{
      readonly updatedAt?: string;
      readonly plugins?: PluginCatalogItem[];
    }>(this.marketplaceCacheFile);
    this.marketplacePlugins = Array.isArray(cachedMarketplace?.plugins)
      ? cachedMarketplace.plugins
      : [];
    this.marketplaceUpdatedAt =
      typeof cachedMarketplace?.updatedAt === "string" ? cachedMarketplace.updatedAt : "";
    const cachedTopics = readJsonSafe<{
      readonly updatedAt?: string;
      readonly plugins?: PluginCatalogItem[];
    }>(this.topicDiscoveryCacheFile);
    this.discoveredTopicPlugins = Array.isArray(cachedTopics?.plugins)
      ? cachedTopics.plugins
      : [];
    this.discoveredTopicUpdatedAt =
      typeof cachedTopics?.updatedAt === "string" ? cachedTopics.updatedAt : "";
    this.projects = this.loadProjects(options.defaultWorkspacePath);
    this.syncManagedExtensions();
  }

  getExtensionsDir(): string {
    return this.extensionsDir;
  }

  private getModelsDevCachePaths(): { readonly jsonPath: string; readonly etagPath: string } {
    const cacheDir = path.join(this.dataDir, "cache");
    return {
      jsonPath: path.join(cacheDir, "models_dev_limits.json"),
      etagPath: path.join(cacheDir, "models_dev_limits.etag"),
    };
  }

  private getCachedModelsDevLimits(): Readonly<Record<string, DiscoveredModelLimit>> {
    if (this.modelsDevLimitsIndex) return this.modelsDevLimitsIndex;
    const { jsonPath } = this.getModelsDevCachePaths();
    const loaded = readJsonSafe<Record<string, DiscoveredModelLimit>>(jsonPath);
    if (loaded && typeof loaded === "object") {
      try {
        const stat = fs.statSync(jsonPath);
        this.modelsDevLastRefreshAt = stat.mtimeMs;
      } catch {
        // Ignore stat race
      }
      this.modelsDevLimitsIndex = loaded;
      return loaded;
    }
    this.modelsDevLimitsIndex = {};
    return this.modelsDevLimitsIndex;
  }

  private triggerBackgroundModelsDevRefresh(): void {
    const now = Date.now();
    const FOUR_HOURS_MS = 4 * 3600 * 1000;
    if (
      this.modelsDevRefreshing ||
      now < this.modelsDevRetryAfter ||
      (this.modelsDevLastRefreshAt > 0 && now - this.modelsDevLastRefreshAt < FOUR_HOURS_MS)
    ) {
      return;
    }
    this.modelsDevRefreshing = true;
    const { jsonPath, etagPath } = this.getModelsDevCachePaths();
    let prevEtag = "";
    try {
      if (fs.existsSync(etagPath)) prevEtag = fs.readFileSync(etagPath, "utf8").trim();
    } catch {
      // Ignore missing etag
    }

    void (async () => {
      try {
        const reqHeaders: Record<string, string> = { Accept: "application/json" };
        if (prevEtag) reqHeaders["If-None-Match"] = prevEtag;
        const res = await fetch("https://models.dev/api.json", {
          headers: reqHeaders,
          signal: AbortSignal.timeout(12_000),
        });
        if (res.status === 304) {
          this.modelsDevLastRefreshAt = Date.now();
          return;
        }
        if (!res.ok) {
          this.modelsDevRetryAfter = Date.now() + 5 * 60 * 1000;
          return;
        }
        const raw = (await res.json()) as Record<string, unknown>;
        const nextIndex: Record<string, DiscoveredModelLimit> = {};
        for (const [provId, provVal] of Object.entries(raw)) {
          if (typeof provVal !== "object" || provVal === null) continue;
          const modelsObj = (provVal as Record<string, unknown>)["models"];
          if (typeof modelsObj !== "object" || modelsObj === null) continue;
          for (const [mKey, mVal] of Object.entries(modelsObj as Record<string, unknown>)) {
            if (typeof mVal !== "object" || mVal === null) continue;
            const limitObj = (mVal as Record<string, unknown>)["limit"] as
              | Record<string, unknown>
              | undefined;
            const ctx = typeof limitObj?.["context"] === "number" ? limitObj["context"] : undefined;
            const out = typeof limitObj?.["output"] === "number" ? limitObj["output"] : undefined;
            if (
              (ctx !== undefined && ctx >= 1024 && ctx <= 10_000_000) ||
              (out !== undefined && out >= 256 && out <= 1_000_000)
            ) {
              const entry: DiscoveredModelLimit = {
                ...(ctx !== undefined && ctx >= 1024 && ctx <= 10_000_000
                  ? { contextWindow: Math.floor(ctx) }
                  : {}),
                ...(out !== undefined && out >= 256 && out <= 1_000_000
                  ? { maxOutputTokens: Math.floor(out) }
                  : {}),
              };
              const lowerId = mKey.trim().toLowerCase();
              if (lowerId) {
                nextIndex[`${provId.toLowerCase()}/${lowerId}`] = entry;
                nextIndex[lowerId] ??= entry;
              }
            }
          }
        }
        if (Object.keys(nextIndex).length > 0) {
          this.modelsDevLimitsIndex = nextIndex;
          this.modelsDevLastRefreshAt = Date.now();
          writeJsonAtomic(jsonPath, nextIndex);
          const etag = res.headers.get("etag")?.trim();
          if (etag) {
            fs.mkdirSync(path.dirname(etagPath), { recursive: true });
            fs.writeFileSync(etagPath, etag, "utf8");
          }
        }
      } catch {
        this.modelsDevRetryAfter = Date.now() + 5 * 60 * 1000;
      } finally {
        this.modelsDevRefreshing = false;
      }
    })();
  }

  private loadAccounts(): StoredAccountsFile {
    const loaded = readJsonSafe<StoredAccountsFile>(this.accountsFile);
    if (!loaded || !Array.isArray(loaded.accounts)) {
      return { schemaVersion: 1, activeUserId: null, accounts: [] };
    }
    const validAccounts = loaded.accounts.filter(
      (a) =>
        Boolean(a?.id) &&
        typeof a.username === "string" &&
        typeof a.saltHex === "string" &&
        typeof a.passwordHashHex === "string",
    );
    const activeExists =
      loaded.activeUserId && validAccounts.some((a) => a.id === loaded.activeUserId);
    return {
      schemaVersion: 1,
      activeUserId: activeExists ? loaded.activeUserId : null,
      accounts: validAccounts,
    };
  }

  getAuthStatus(): LocalAuthStatus {
    const activeRec = this.accountsState.activeUserId
      ? (this.accountsState.accounts.find((a) => a.id === this.accountsState.activeUserId) ?? null)
      : null;
    const currentUser: LocalUserProfile | null = activeRec
      ? {
          id: activeRec.id,
          username: activeRec.username,
          displayName: activeRec.displayName,
          createdAt: activeRec.createdAt,
          lastLoginAt: activeRec.lastLoginAt,
        }
      : null;
    return {
      authenticated: currentUser !== null,
      hasAccounts: this.accountsState.accounts.length > 0,
      currentUser,
      accounts: this.accountsState.accounts.map((a) => ({
        id: a.id,
        username: a.username,
        displayName: a.displayName,
      })),
    };
  }

  registerLocalAccount(input: {
    readonly username: string;
    readonly password: string;
    readonly displayName?: string;
    readonly theme?: import("../shared/contracts.js").ThemeMode;
  }): LocalAuthStatus {
    const cleanUsername = input.username.trim();
    if (cleanUsername.length < 2 || cleanUsername.length > 32) {
      throw new Error("Username must be between 2 and 32 characters.");
    }
    if (!/^[A-Za-z0-9_.\-\u4e00-\u9fa5]+$/.test(cleanUsername)) {
      throw new Error("Username may only contain letters, numbers, CJK characters, _, -, or .");
    }
    if (input.password.length < 4) {
      throw new Error("Password must be at least 4 characters.");
    }
    const duplicate = this.accountsState.accounts.some(
      (a) => a.username.toLowerCase() === cleanUsername.toLowerCase(),
    );
    if (duplicate) {
      throw new Error(`Account "${cleanUsername}" already exists on this machine.`);
    }

    const now = Date.now();
    const saltHex = crypto.randomBytes(16).toString("hex");
    const passwordHashHex = hashLocalPassword(input.password, saltHex);
    const id = `usr-${crypto.randomUUID().slice(0, 8)}`;
    const displayName = input.displayName?.trim() || cleanUsername;
    const record: StoredLocalAccountRecord = {
      id,
      username: cleanUsername,
      displayName,
      saltHex,
      passwordHashHex,
      createdAt: now,
      lastLoginAt: now,
    };

    this.accountsState = {
      schemaVersion: 1,
      activeUserId: id,
      accounts: [...this.accountsState.accounts, record],
    };
    writeJsonAtomic(this.accountsFile, this.accountsState);

    this.updateSettings({
      appearance: {
        ...this.settings.appearance,
        displayName,
        ...(input.theme ? { theme: input.theme } : {}),
      },
    });

    const status = this.getAuthStatus();
    this.emitEvent?.({ type: "auth:updated", payload: status });
    return status;
  }

  loginLocalAccount(input: {
    readonly username: string;
    readonly password: string;
  }): LocalAuthStatus {
    const cleanUsername = input.username.trim().toLowerCase();
    const target = this.accountsState.accounts.find(
      (a) => a.username.toLowerCase() === cleanUsername,
    );
    if (!target || !verifyLocalPassword(input.password, target.saltHex, target.passwordHashHex)) {
      throw new Error("Invalid username or password.");
    }

    const now = Date.now();
    this.accountsState = {
      schemaVersion: 1,
      activeUserId: target.id,
      accounts: this.accountsState.accounts.map((a) =>
        a.id === target.id ? { ...a, lastLoginAt: now } : a,
      ),
    };
    writeJsonAtomic(this.accountsFile, this.accountsState);

    this.updateSettings({
      appearance: {
        ...this.settings.appearance,
        displayName: target.displayName,
      },
    });

    const status = this.getAuthStatus();
    this.emitEvent?.({ type: "auth:updated", payload: status });
    return status;
  }

  logoutLocalAccount(): LocalAuthStatus {
    this.accountsState = {
      ...this.accountsState,
      activeUserId: null,
    };
    writeJsonAtomic(this.accountsFile, this.accountsState);
    const status = this.getAuthStatus();
    this.emitEvent?.({ type: "auth:updated", payload: status });
    return status;
  }

  updateLocalAccountProfile(input: {
    readonly displayName?: string;
    readonly currentPassword?: string;
    readonly newPassword?: string;
  }): LocalAuthStatus {
    const activeId = this.accountsState.activeUserId;
    const activeRec = activeId
      ? (this.accountsState.accounts.find((a) => a.id === activeId) ?? null)
      : null;

    if (!activeRec) {
      // Allow updating displayName in settings even if running in skipOnboarding dev preview
      if (input.displayName !== undefined && input.displayName.trim()) {
        this.updateSettings({
          appearance: {
            ...this.settings.appearance,
            displayName: input.displayName.trim(),
          },
        });
      }
      return this.getAuthStatus();
    }

    let nextSaltHex = activeRec.saltHex;
    let nextPasswordHashHex = activeRec.passwordHashHex;

    if (input.newPassword !== undefined && input.newPassword.length > 0) {
      if (!input.currentPassword || !verifyLocalPassword(input.currentPassword, activeRec.saltHex, activeRec.passwordHashHex)) {
        throw new Error("Current password is incorrect.");
      }
      if (input.newPassword.length < 4) {
        throw new Error("New password must be at least 4 characters.");
      }
      nextSaltHex = crypto.randomBytes(16).toString("hex");
      nextPasswordHashHex = hashLocalPassword(input.newPassword, nextSaltHex);
    }

    const nextDisplayName =
      input.displayName !== undefined && input.displayName.trim().length > 0
        ? input.displayName.trim().slice(0, 48)
        : activeRec.displayName;

    const updatedRecord: StoredLocalAccountRecord = {
      ...activeRec,
      displayName: nextDisplayName,
      saltHex: nextSaltHex,
      passwordHashHex: nextPasswordHashHex,
    };

    this.accountsState = {
      ...this.accountsState,
      accounts: this.accountsState.accounts.map((a) =>
        a.id === activeRec.id ? updatedRecord : a,
      ),
    };
    writeJsonAtomic(this.accountsFile, this.accountsState);

    this.updateSettings({
      appearance: {
        ...this.settings.appearance,
        displayName: nextDisplayName,
      },
    });

    const status = this.getAuthStatus();
    this.emitEvent?.({ type: "auth:updated", payload: status });
    return status;
  }

  private resolveMemoryTargets(cwd?: string): readonly {
    readonly id: MemoryRuleTargetId;
    readonly label: string;
    readonly path: string;
  }[] {
    const zenshiHome = path.join(os.homedir(), ".zenshi");
    const explicitRoot =
      cwd && cwd.trim().length > 0 && cwd !== "."
        ? path.resolve(cwd)
        : null;

    const targets: {
      readonly id: MemoryRuleTargetId;
      readonly label: string;
      readonly path: string;
    }[] = [
      {
        id: "user-memory",
        label: "USER.md",
        path: path.join(zenshiHome, "USER.md"),
      },
      {
        id: "global-agents",
        label: "AGENTS.md (Global)",
        path: path.join(zenshiHome, "AGENTS.md"),
      },
      {
        id: "workspace-memory",
        label: explicitRoot ? ".zenshi/MEMORY.md" : "MEMORY.md",
        path: explicitRoot
          ? path.join(explicitRoot, ".zenshi", "MEMORY.md")
          : path.join(zenshiHome, "MEMORY.md"),
      },
    ];

    if (explicitRoot) {
      targets.push({
        id: "workspace-agents",
        label: "AGENTS.md (Project)",
        path: path.join(explicitRoot, "AGENTS.md"),
      });
    }

    return targets;
  }

  getMemoryFiles(cwd?: string): readonly MemoryRuleFileEntry[] {
    return this.resolveMemoryTargets(cwd).map((target) => {
      try {
        if (fs.existsSync(target.path) && fs.statSync(target.path).isFile()) {
          const st = fs.statSync(target.path);
          const content = fs.readFileSync(target.path, "utf8");
          return {
            id: target.id,
            label: target.label,
            path: target.path,
            exists: true,
            content,
            sizeBytes: st.size,
            updatedAt: st.mtimeMs,
          };
        }
      } catch {
        // Return clean empty snapshot if unreadable
      }
      return {
        id: target.id,
        label: target.label,
        path: target.path,
        exists: false,
        content: "",
        sizeBytes: 0,
        updatedAt: 0,
      };
    });
  }

  saveMemoryFile(input: {
    readonly id: MemoryRuleTargetId;
    readonly content: string;
    readonly cwd?: string;
  }): MemoryRuleFileEntry {
    const target = this.resolveMemoryTargets(input.cwd).find((t) => t.id === input.id);
    if (!target) {
      throw new Error(`Unknown memory target "${String(input.id)}".`);
    }
    fs.mkdirSync(path.dirname(target.path), { recursive: true });
    const tmp = `${target.path}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, input.content, "utf8");
    fs.renameSync(tmp, target.path);
    const st = fs.statSync(target.path);
    this.contextWalkCache.clear();
    return {
      id: target.id,
      label: target.label,
      path: target.path,
      exists: true,
      content: input.content,
      sizeBytes: st.size,
      updatedAt: st.mtimeMs,
    };
  }

  async transcribeVoice(input: {
    readonly audioWavBase64: string;
    readonly locale?: string;
    readonly engine?: "auto" | "local";
  }): Promise<VoiceTranscriptionResult> {
    const cleanB64 = input.audioWavBase64.replace(/^data:audio\/[a-z0-9.+-]+;base64,/i, "").trim();
    const wavBuf = Buffer.from(cleanB64, "base64");
    if (wavBuf.length < 128) {
      return {
        ok: false,
        text: "",
        provider: "windows-speech",
        error: "Audio clip too short.",
      };
    }

    // 1. Try configured OpenAI-compatible /v1/audio/transcriptions Whisper endpoint when engine !== "local"
    const effectiveEngine = input.engine ?? this.settings.appearance.voiceEngine ?? "auto";
    if (effectiveEngine !== "local") {
      let apiKey: string | undefined;
      const sttEndpoint = this.settings.routing.endpoints.find((ep) => {
        if (!ep.enabled || isRoutingPaused(ep.pausedUntil)) return false;
        if (ep.dialect !== "openai-chat" && ep.dialect !== "openai-responses") return false;
        const host = ep.baseUrl.toLowerCase();
        const whisperCapableHost =
          host.includes("api.openai.com") ||
          host.includes("api.groq.com") ||
          host.includes("127.0.0.1") ||
          host.includes("localhost");
        if (!whisperCapableHost) return false;
        apiKey = ep.apiKeyEntries?.length
          ? engineKeyPool({ ...ep, wireModel: "whisper-1" }).apiKeyEntries.find((e) => !isRoutingPaused(e.pausedUntil))?.key
          : (isRealSecretValue(ep.apiKey) ? ep.apiKey : process.env["OPENAI_API_KEY"] || process.env["ZENSHI_API_KEY"]);
        return Boolean(apiKey);
      });
      if (sttEndpoint && apiKey) {
        try {
          const base = sttEndpoint.baseUrl.replace(/\/+$/, "");
          const sttUrl = base.endsWith("/v1")
            ? `${base}/audio/transcriptions`
            : `${base}/v1/audio/transcriptions`;
          const form = new FormData();
          form.append("file", new Blob([wavBuf], { type: "audio/wav" }), "dictation.wav");
          form.append("model", "whisper-1");
          if (input.locale) {
            const langPrefix = input.locale.split("-")[0]?.toLowerCase();
            if (langPrefix) form.append("language", langPrefix);
          }
          const resp = await fetch(sttUrl, {
            method: "POST",
            headers: { Authorization: `Bearer ${apiKey}` },
            body: form,
            signal: AbortSignal.timeout(15_000),
          });
          if (resp.ok) {
            const json = (await resp.json()) as { text?: string };
            const recognized = (json.text ?? "").trim();
            if (recognized) {
              return { ok: true, text: recognized, provider: "whisper-api" };
            }
          }
        } catch {
          // Fall through cleanly to local offline OS speech recognizer
        }
      }
    }

    // 2. Zero-key offline Windows System.Speech WAV recognition fallback
    if (process.platform === "win32") {
      const tmpWav = path.join(
        os.tmpdir(),
        `zenshi-voice-${process.pid}-${Date.now()}.wav`,
      );
      try {
        fs.writeFileSync(tmpWav, wavBuf);
        const preferredLang = (input.locale ?? "zh-CN").toLowerCase().startsWith("zh")
          ? "zh"
          : "en";
        const psScript = [
          "$ProgressPreference = 'SilentlyContinue'",
          "$WarningPreference = 'SilentlyContinue'",
          "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
          "Add-Type -AssemblyName System.Speech",
          "$installed = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()",
          "if ($installed.Count -eq 0) { Write-Output ''; exit 0 }",
          `$pick = $installed | Where-Object { $_.Culture.TwoLetterISOLanguageName -eq '${preferredLang}' } | Select-Object -First 1`,
          "if (-not $pick) { $pick = $installed | Select-Object -First 1 }",
          "$eng = New-Object System.Speech.Recognition.SpeechRecognitionEngine($pick.Id)",
          "$gram = New-Object System.Speech.Recognition.DictationGrammar",
          "$eng.LoadGrammar($gram)",
          `$eng.SetInputToWaveFile('${tmpWav.replace(/'/g, "''")}')`,
          "$chunks = New-Object System.Collections.Generic.List[string]",
          "for ($i = 0; $i -lt 64; $i++) { try { $res = $eng.Recognize() } catch { break }; if (-not $res) { break }; if ($res.Text) { $chunks.Add($res.Text) } }",
          "$eng.Dispose()",
          "Write-Output ($chunks -join ' ')",
        ].join("; ");

        const { stdout } = await execFileAsync(
          "powershell.exe",
          ["-NoLogo", "-NoProfile", "-NonInteractive", "-OutputFormat", "Text", "-Command", psScript],
          { windowsHide: true, timeout: 15_000, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
        );
        const text = stdout.trim();
        if (text.length > 0) {
          return { ok: true, text, provider: "windows-speech" };
        }
        return { ok: false, text: "", provider: "windows-speech" };
      } catch (err) {
        return {
          ok: false,
          text: "",
          provider: "windows-speech",
          error: err instanceof Error ? err.message : "Local speech engine unavailable.",
        };
      } finally {
        try {
          if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
        } catch {
          // Ignore temp cleanup error
        }
      }
    }

    return {
      ok: false,
      text: "",
      provider: "windows-speech",
      error: "Configure an OpenAI Whisper-compatible endpoint in Settings -> Models for speech transcription.",
    };
  }

  private encryptStoredApiKey(plain: string): string {
    const trimmed = plain.trim();
    if (!trimmed || trimmed.startsWith("enc:")) return trimmed;
    try {
      return this.secretVault.encrypt(trimmed);
    } catch {
      return this.fallbackAesVault.encrypt(trimmed);
    }
  }

  private decryptStoredApiKey(stored: string | undefined): string | undefined {
    if (!stored) return undefined;
    const trimmed = stored.trim();
    if (!trimmed) return undefined;
    if (trimmed.startsWith("enc:aes256gcm:")) {
      try {
        return this.fallbackAesVault.decrypt(trimmed);
      } catch {
        return undefined;
      }
    }
    if (trimmed.startsWith("enc:")) {
      try {
        return this.secretVault.decrypt(trimmed);
      } catch {
        return undefined;
      }
    }
    return trimmed;
  }

  private serializeWebSearchForDisk(
    ws: DesktopSettings["webSearch"],
  ): DesktopSettings["webSearch"] {
    if (!ws) return { preferredBackend: "auto" };
    const encodeKey = (raw: string | undefined, prevMasked: string | undefined) => {
      if (!raw || !raw.trim() || raw.includes("••••")) return undefined;
      return {
        enc: this.encryptStoredApiKey(raw),
        masked: prevMasked && !raw.startsWith("enc:") ? maskApiKeyValue(raw) : prevMasked || maskApiKeyValue(raw),
      };
    };
    const exa = encodeKey(ws.exaApiKey, ws.exaApiKeyMasked);
    const tavily = encodeKey(ws.tavilyApiKey, ws.tavilyApiKeyMasked);
    const firecrawl = encodeKey(ws.firecrawlApiKey, ws.firecrawlApiKeyMasked);
    const brave = encodeKey(ws.braveApiKey, ws.braveApiKeyMasked);
    const perplexity = encodeKey(ws.perplexityApiKey, ws.perplexityApiKeyMasked);
    return {
      preferredBackend: ws.preferredBackend ?? "auto",
      ...(exa ? { exaApiKey: exa.enc, exaApiKeyMasked: exa.masked } : {}),
      ...(tavily ? { tavilyApiKey: tavily.enc, tavilyApiKeyMasked: tavily.masked } : {}),
      ...(firecrawl
        ? { firecrawlApiKey: firecrawl.enc, firecrawlApiKeyMasked: firecrawl.masked }
        : {}),
      ...(brave ? { braveApiKey: brave.enc, braveApiKeyMasked: brave.masked } : {}),
      ...(perplexity
        ? { perplexityApiKey: perplexity.enc, perplexityApiKeyMasked: perplexity.masked }
        : {}),
      ...(ws.searxngUrl?.trim() ? { searxngUrl: ws.searxngUrl.trim() } : {}),
    };
  }

  private serializeSettingsForDisk(source: DesktopSettings): DesktopSettings {
    const serializedWeb = this.serializeWebSearchForDisk(source.webSearch);
    return {
      ...source,
      ...(serializedWeb ? { webSearch: serializedWeb } : {}),
      routing: {
        ...source.routing,
        endpoints: source.routing.endpoints.map((ep) => {
          const realEntries = extractRealKeyEntries(ep);
          const synced = syncEndpointKeyFields(ep, realEntries);
          const encEntries = synced.apiKeyEntries?.map((entry) => ({
            ...entry,
            ...mapConnectionValues(entry, (value) => this.encryptStoredApiKey(value)),
            ...(entry.key ? { key: this.encryptStoredApiKey(entry.key) } : {}),
            ...(entry.keyMasked ? { keyMasked: entry.keyMasked } : {}),
          }));
          const encApiKey = synced.apiKey ? this.encryptStoredApiKey(synced.apiKey) : undefined;
          const encApiKeys = synced.apiKeys?.map((k) => this.encryptStoredApiKey(k));
          return {
            ...synced,
            ...(encApiKey ? { apiKey: encApiKey } : {}),
            ...(encApiKeys && encApiKeys.length > 0 ? { apiKeys: encApiKeys } : {}),
            ...(encEntries && encEntries.length > 0 ? { apiKeyEntries: encEntries } : {}),
          };
        }),
      },
    };
  }

  getPublicSettings(): DesktopSettings {
    const ws = this.settings.webSearch;
    const maskField = (raw: string | undefined, masked: string | undefined) =>
      masked || (raw && raw.trim() ? maskApiKeyValue(raw) : undefined);
    const publicWebSearch: DesktopSettings["webSearch"] = {
      preferredBackend: ws?.preferredBackend ?? "auto",
      ...(maskField(ws?.exaApiKey, ws?.exaApiKeyMasked)
        ? { exaApiKeyMasked: maskField(ws?.exaApiKey, ws?.exaApiKeyMasked)! }
        : {}),
      ...(maskField(ws?.tavilyApiKey, ws?.tavilyApiKeyMasked)
        ? { tavilyApiKeyMasked: maskField(ws?.tavilyApiKey, ws?.tavilyApiKeyMasked)! }
        : {}),
      ...(maskField(ws?.firecrawlApiKey, ws?.firecrawlApiKeyMasked)
        ? { firecrawlApiKeyMasked: maskField(ws?.firecrawlApiKey, ws?.firecrawlApiKeyMasked)! }
        : {}),
      ...(maskField(ws?.braveApiKey, ws?.braveApiKeyMasked)
        ? { braveApiKeyMasked: maskField(ws?.braveApiKey, ws?.braveApiKeyMasked)! }
        : {}),
      ...(maskField(ws?.perplexityApiKey, ws?.perplexityApiKeyMasked)
        ? { perplexityApiKeyMasked: maskField(ws?.perplexityApiKey, ws?.perplexityApiKeyMasked)! }
        : {}),
      ...(ws?.searxngUrl ? { searxngUrl: ws.searxngUrl } : {}),
    };
    return {
      ...this.settings,
      webSearch: publicWebSearch,
      routing: {
        ...this.settings.routing,
        endpoints: this.settings.routing.endpoints.map((ep) => {
          const realEntries = extractRealKeyEntries(ep);
          const synced = syncEndpointKeyFields(ep, realEntries);
          const publicEntries = synced.apiKeyEntries?.map((entry) => ({
            ...keyOverrides(entry),
            ...publicConnection(entry),
            id: entry.id,
            key: entry.keyMasked || maskApiKeyValue(entry.key ?? ""),
            keyMasked: entry.keyMasked || maskApiKeyValue(entry.key ?? ""),
            ...(entry.note ? { note: entry.note } : {}),
            enabled: entry.enabled !== false,
            isPrimary: Boolean(entry.isPrimary),
          }));
          const maskedPool = synced.apiKeys?.map((k) => maskApiKeyValue(k));
          const { apiKey: _k, apiKeys: _ks, apiKeyEntries: _ke, ...base } = synced;
          return {
            ...base,
            ...(synced.apiKeyMasked
              ? { apiKey: synced.apiKeyMasked, apiKeyMasked: synced.apiKeyMasked }
              : { apiKey: "" }),
            ...(maskedPool && maskedPool.length > 0 ? { apiKeys: maskedPool } : {}),
            ...(publicEntries && publicEntries.length > 0 ? { apiKeyEntries: publicEntries } : {}),
            hasApiKey: Boolean(synced.hasApiKey),
          };
        }),
      },
    };
  }

  private loadSettings(): DesktopSettings {
    const defaults = createDefaultSettings();
    const loaded = readJsonSafe<Partial<DesktopSettings>>(this.settingsFile);
    if (!loaded || typeof loaded !== "object") return defaults;
    const rawEndpoints = loaded.routing?.endpoints;
    let migratedPlaintext = false;
    const cleanedEndpoints = (
      rawEndpoints !== undefined
        ? stripLegacyPlaceholderEndpoints(rawEndpoints)
        : defaults.routing.endpoints
    ).map((ep) => {
      const decryptedEntries: ProviderKeyEntry[] = [];
      if (Array.isArray(ep.apiKeyEntries)) {
        for (const entry of ep.apiKeyEntries) {
          const rawKey = typeof entry?.key === "string" ? entry.key.trim() : undefined;
          if (!rawKey) continue;
          if (!rawKey.startsWith("enc:") && !rawKey.includes("••••")) {
            migratedPlaintext = true;
          }
          const dec = this.decryptStoredApiKey(rawKey);
          if (isRealSecretValue(dec)) {
            decryptedEntries.push({
              ...keyOverrides({
                ...entry,
                ...mapConnectionValues(entry, (value) => {
                  if (value && !value.startsWith("enc:")) migratedPlaintext = true;
                  return this.decryptStoredApiKey(value) ?? (value === "" ? "" : undefined);
                }),
              }),
              id: (typeof entry.id === "string" && entry.id.trim()) || makeStableKeyEntryId(dec),
              key: dec,
              keyMasked: maskApiKeyValue(dec),
              ...(typeof entry.note === "string" && entry.note.trim() ? { note: entry.note.trim() } : {}),
              enabled: entry.enabled !== false,
              ...(entry.isPrimary ? { isPrimary: true } : {}),
            });
          }
        }
      }

      if (!ep.apiKeyEntries?.length && ep.apiKey) {
        if (!ep.apiKey.startsWith("enc:") && !ep.apiKey.includes("••••")) {
          migratedPlaintext = true;
        }
        const plain = this.decryptStoredApiKey(ep.apiKey);
        if (isRealSecretValue(plain) && !decryptedEntries.some((e) => e.key === plain)) {
          decryptedEntries.push({
            id: makeStableKeyEntryId(plain),
            key: plain,
            keyMasked: maskApiKeyValue(plain),
            enabled: true,
            ...(decryptedEntries.every((e) => !e.isPrimary) ? { isPrimary: true } : {}),
          });
        }
      }

      if (!ep.apiKeyEntries?.length && Array.isArray(ep.apiKeys) && ep.apiKeys.length > 0) {
        for (const rawKey of ep.apiKeys) {
          const trimmed = rawKey.trim();
          if (!trimmed) continue;
          if (!trimmed.startsWith("enc:") && !trimmed.includes("••••")) {
            migratedPlaintext = true;
          }
          const dec = this.decryptStoredApiKey(trimmed);
          if (isRealSecretValue(dec) && !decryptedEntries.some((e) => e.key === dec)) {
            decryptedEntries.push({
              id: makeStableKeyEntryId(dec),
              key: dec,
              keyMasked: maskApiKeyValue(dec),
              enabled: true,
              ...(decryptedEntries.every((e) => !e.isPrimary) ? { isPrimary: true } : {}),
            });
          }
        }
      }

      const customLabel =
        ep.providerLabel?.trim() ||
        (ep.label.trim() && ep.label.trim() !== ep.model.trim() ? ep.label.trim() : undefined);
      const synced = syncEndpointKeyFields(
        {
          ...ep,
          ...(customLabel ? { providerLabel: customLabel } : {}),
        },
        decryptedEntries,
      );
      if (ep.health === "paused" || Boolean(ep.hasApiKey) !== Boolean(synced.hasApiKey)) {
        migratedPlaintext = true;
      }
      return synced;
    });
    // Remove only legacy placeholders actually stripped above. Other references
    // may be nested groups or virtual pools with no currently enabled endpoint.
    const consolidated = consolidateRoutingDuplicates(withRoutingEndpoints({
      ...defaults.routing,
      ...(loaded.routing ?? {}),
      endpoints: Array.isArray(rawEndpoints) ? rawEndpoints : defaults.routing.endpoints,
      groups: loaded.routing?.groups ?? defaults.routing.groups,
    }, cleanedEndpoints));
    if (consolidated.changed) {
      migratedPlaintext = true;
    }
    const isLegacyBrokenTurboDefault =
      !loaded.execution?.presetMigratedV2 &&
      loaded.execution?.policy === "always-proceed" &&
      loaded.execution?.nonWorkspaceFileAccess === "ask" &&
      loaded.execution?.internetPolicy === "ask";
    const migratedExecution = isLegacyBrokenTurboDefault
      ? {
          ...defaults.execution,
          ...loaded.execution,
          policy: "proceed-in-sandbox" as const,
          nonWorkspaceFileAccess: "ask" as const,
          internetPolicy: "allow" as const,
          presetMigratedV2: true,
        }
      : {
          ...defaults.execution,
          ...(loaded.execution ?? {}),
          ...(loaded.execution?.policy === "always-proceed" && !loaded.execution?.presetMigratedV2
            ? {
                nonWorkspaceFileAccess: "allow" as const,
                internetPolicy: "allow" as const,
              }
            : {}),
          presetMigratedV2: true,
        };
    const rawWs = loaded.webSearch;
    const decWsKey = (val: string | undefined) =>
      val && !val.includes("••••") ? this.decryptStoredApiKey(val) : undefined;
    const exaPlain = decWsKey(rawWs?.exaApiKey);
    const tavilyPlain = decWsKey(rawWs?.tavilyApiKey);
    const firecrawlPlain = decWsKey(rawWs?.firecrawlApiKey);
    const bravePlain = decWsKey(rawWs?.braveApiKey);
    const perplexityPlain = decWsKey(rawWs?.perplexityApiKey);
    const loadedWebSearch: DesktopSettings["webSearch"] = {
      preferredBackend: rawWs?.preferredBackend ?? "auto",
      ...(exaPlain
        ? {
            exaApiKey: exaPlain,
            exaApiKeyMasked: rawWs?.exaApiKeyMasked || maskApiKeyValue(exaPlain),
          }
        : {}),
      ...(tavilyPlain
        ? {
            tavilyApiKey: tavilyPlain,
            tavilyApiKeyMasked: rawWs?.tavilyApiKeyMasked || maskApiKeyValue(tavilyPlain),
          }
        : {}),
      ...(firecrawlPlain
        ? {
            firecrawlApiKey: firecrawlPlain,
            firecrawlApiKeyMasked: rawWs?.firecrawlApiKeyMasked || maskApiKeyValue(firecrawlPlain),
          }
        : {}),
      ...(bravePlain
        ? {
            braveApiKey: bravePlain,
            braveApiKeyMasked: rawWs?.braveApiKeyMasked || maskApiKeyValue(bravePlain),
          }
        : {}),
      ...(perplexityPlain
        ? {
            perplexityApiKey: perplexityPlain,
            perplexityApiKeyMasked:
              rawWs?.perplexityApiKeyMasked || maskApiKeyValue(perplexityPlain),
          }
        : {}),
      ...(rawWs?.searxngUrl?.trim() ? { searxngUrl: rawWs.searxngUrl.trim() } : {}),
    };

    const rawIcon = (loaded.appearance as { appIcon?: string } | undefined)?.appIcon;
    const safeAppIcon: AppIconId =
      rawIcon === "portrait-light" ||
      rawIcon === "starflower-dark" ||
      rawIcon === "starflower-light"
        ? rawIcon
        : "portrait-light";

    const finalEndpoints = consolidated.routing.endpoints;
    const finalGroups = consolidated.routing.groups;
    const hasOrchestratorGroup = finalGroups.some(
      (g) => g.id === "group/orchestrator" || g.strategy === "orchestrator",
    );
    const hydratedGroups = hasOrchestratorGroup
      ? finalGroups
      : [
          {
            id: "group/orchestrator",
            label: "Orchestrator",
            description:
              "Pairs a flagship planner model with a fast executor model across planning and execution turns.",
            strategy: "orchestrator" as const,
            enableFailover: true,
            endpointIds: finalEndpoints.filter((e) => e.enabled).map((e) => e.id),
          },
          ...finalGroups,
        ];

    const merged: DesktopSettings = {
      schemaVersion: 1,
      routing: {
        ...defaults.routing,
        ...(loaded.routing ?? {}),
        activeGroupId: consolidated.routing.activeGroupId,
        endpoints: finalEndpoints,
        groups: hydratedGroups,
      },
      execution: migratedExecution,
      appearance: {
        ...defaults.appearance,
        ...(loaded.appearance ?? {}),
        appIcon: safeAppIcon,
      },
      pluginsRegistry: {
        ...defaults.pluginsRegistry,
        ...(loaded.pluginsRegistry ?? {}),
      },
      webSearch: loadedWebSearch,
      projectOverrides: loaded.projectOverrides ?? {},
    };
    if (
      migratedPlaintext ||
      consolidated.changed ||
      isLegacyBrokenTurboDefault ||
      !loaded.execution?.presetMigratedV2 ||
      rawIcon === "portrait-dark" ||
      (rawEndpoints && finalEndpoints.length !== rawEndpoints.length)
    ) {
      writeJsonAtomic(this.settingsFile, this.serializeSettingsForDisk(merged));
    }
    return merged;
  }

  private loadScheduledTasks(): ScheduledTaskItem[] {
    const loaded = readJsonSafe<ScheduledTaskItem[]>(this.scheduledFile);
    if (!Array.isArray(loaded)) return [];
    const cleaned = loaded.filter(
      (t) =>
        !(
          (t.id === "sched-nightly-audit" || t.id === "sched-diff-summary") &&
          t.lastRunAt === undefined
        ),
    );
    if (cleaned.length !== loaded.length) {
      writeJsonAtomic(this.scheduledFile, cleaned);
    }
    return cleaned;
  }

  private isEphemeralAppRuntimeDir(dirPath: string): boolean {
    const normalized = path.resolve(dirPath).replace(/\\/g, "/").toLowerCase();
    const execDir = path.dirname(process.execPath).replace(/\\/g, "/").toLowerCase();
    if (normalized === execDir && (normalized.includes("/temp/") || normalized.includes("/programs/zenshi"))) {
      return true;
    }
    if (
      normalized === "/" ||
      /^[a-z]:\/windows(?:\/|$)/i.test(normalized) ||
      /\/appdata\/local\/programs\/zenshi(?:\/|$)/i.test(normalized) ||
      normalized.startsWith("/tmp/.mount_") ||
      normalized.includes(".app/contents/")
    ) {
      return true;
    }
    // Stale NSIS portable extraction dir under %LOCALAPPDATA%/Temp/<random> that no longer exists
    if (/\/appdata\/local\/temp\/[^/]+$/i.test(normalized) && !fs.existsSync(dirPath)) {
      return true;
    }
    return false;
  }

  private loadProjects(defaultPath?: string): ProjectWorkspace[] {
    const loaded = readJsonSafe<ProjectWorkspace[]>(this.projectsFile);
    if (Array.isArray(loaded) && loaded.length > 0) {
      const cleaned = loaded.filter((p) => p?.path && !this.isEphemeralAppRuntimeDir(p.path));
      if (cleaned.length !== loaded.length) {
        writeJsonAtomic(this.projectsFile, cleaned);
      }
      return cleaned;
    }
    if (!defaultPath || !defaultPath.trim() || this.isEphemeralAppRuntimeDir(defaultPath)) {
      return [];
    }
    const rootPath = path.resolve(defaultPath);
    return [
      {
        id: `proj-${crypto.createHash("sha256").update(rootPath).digest("hex").slice(0, 8)}`,
        name: path.basename(rootPath) || "Workspace",
        path: rootPath,
        gitBranch: "main",
        worktrees: [
          {
            path: rootPath,
            branch: "main",
            isMain: true,
            dirtyCount: 0,
          },
        ],
        lastOpenedAt: Date.now(),
      },
    ];
  }

  // -------------------------------------------------------------------------
  // Settings (Global + Project Overrides)
  // -------------------------------------------------------------------------

  getSettings(): DesktopSettings {
    return this.settings;
  }

  updateSettings(
    patch: Partial<
      Omit<DesktopSettings, "schemaVersion" | "appearance"> & {
        readonly appearance: Partial<DesktopSettings["appearance"]>;
      }
    >,
  ): DesktopSettings {
    const mergeWebKey = (
      incoming: string | undefined,
      prevPlain: string | undefined,
      prevMasked: string | undefined,
    ): { readonly plain?: string; readonly masked?: string } => {
      if (incoming === undefined || incoming.includes("••••")) {
        return {
          ...(prevPlain ? { plain: prevPlain } : {}),
          ...(prevMasked ? { masked: prevMasked } : {}),
        };
      }
      const trimmed = incoming.trim();
      if (!trimmed) return {};
      return { plain: trimmed, masked: maskApiKeyValue(trimmed) };
    };
    const prevWs = this.settings.webSearch;
    let nextWebSearch = prevWs;
    if (patch.webSearch) {
      const exa = mergeWebKey(
        patch.webSearch.exaApiKey,
        prevWs?.exaApiKey,
        prevWs?.exaApiKeyMasked,
      );
      const tavily = mergeWebKey(
        patch.webSearch.tavilyApiKey,
        prevWs?.tavilyApiKey,
        prevWs?.tavilyApiKeyMasked,
      );
      const firecrawl = mergeWebKey(
        patch.webSearch.firecrawlApiKey,
        prevWs?.firecrawlApiKey,
        prevWs?.firecrawlApiKeyMasked,
      );
      const brave = mergeWebKey(
        patch.webSearch.braveApiKey,
        prevWs?.braveApiKey,
        prevWs?.braveApiKeyMasked,
      );
      const perplexity = mergeWebKey(
        patch.webSearch.perplexityApiKey,
        prevWs?.perplexityApiKey,
        prevWs?.perplexityApiKeyMasked,
      );
      const searxUrl =
        patch.webSearch.searxngUrl !== undefined
          ? patch.webSearch.searxngUrl.trim()
          : prevWs?.searxngUrl;
      nextWebSearch = {
        preferredBackend:
          patch.webSearch.preferredBackend ?? prevWs?.preferredBackend ?? "auto",
        ...(exa.plain ? { exaApiKey: exa.plain, exaApiKeyMasked: exa.masked! } : {}),
        ...(tavily.plain ? { tavilyApiKey: tavily.plain, tavilyApiKeyMasked: tavily.masked! } : {}),
        ...(firecrawl.plain
          ? { firecrawlApiKey: firecrawl.plain, firecrawlApiKeyMasked: firecrawl.masked! }
          : {}),
        ...(brave.plain ? { braveApiKey: brave.plain, braveApiKeyMasked: brave.masked! } : {}),
        ...(perplexity.plain
          ? { perplexityApiKey: perplexity.plain, perplexityApiKeyMasked: perplexity.masked! }
          : {}),
        ...(searxUrl ? { searxngUrl: searxUrl } : {}),
      };
    }

    this.settings = {
      schemaVersion: 1,
      routing: patch.routing ? this.mergeRoutingSecrets(patch.routing) : this.settings.routing,
      execution: patch.execution
        ? { ...this.settings.execution, ...patch.execution }
        : this.settings.execution,
      appearance: patch.appearance
        ? { ...this.settings.appearance, ...patch.appearance }
        : this.settings.appearance,
      pluginsRegistry: patch.pluginsRegistry
        ? { ...this.settings.pluginsRegistry, ...patch.pluginsRegistry }
        : this.settings.pluginsRegistry,
      ...(nextWebSearch ? { webSearch: nextWebSearch } : {}),
      projectOverrides: patch.projectOverrides ?? this.settings.projectOverrides,
    };
    writeJsonAtomic(this.settingsFile, this.serializeSettingsForDisk(this.settings));
    this.emitEvent?.({ type: "settings:updated", payload: this.getPublicSettings() });
    return this.settings;
  }

  getEffectiveProjectSettings(projectId: string): EffectiveProjectSettings {
    return mergeProjectSettings(this.settings, projectId);
  }

  updateProjectOverride(override: ProjectSettingsOverride): DesktopSettings {
    const existing = this.settings.projectOverrides[override.projectId];
    const mergedOverride: ProjectSettingsOverride = {
      projectId: override.projectId,
      ...(override.customName !== undefined
        ? { customName: override.customName }
        : existing?.customName !== undefined
          ? { customName: existing.customName }
          : {}),
      ...(override.trusted !== undefined
        ? { trusted: override.trusted }
        : existing?.trusted !== undefined
          ? { trusted: existing.trusted }
          : {}),
      ...(override.extraFolders !== undefined
        ? { extraFolders: override.extraFolders }
        : existing?.extraFolders !== undefined
          ? { extraFolders: existing.extraFolders }
          : {}),
      ...(override.execution || existing?.execution
        ? {
            execution: {
              ...(existing?.execution ?? {}),
              ...(override.execution ?? {}),
            },
          }
        : {}),
      ...(override.activeRoutingGroupId !== undefined
        ? { activeRoutingGroupId: override.activeRoutingGroupId }
        : existing?.activeRoutingGroupId !== undefined
          ? { activeRoutingGroupId: existing.activeRoutingGroupId }
          : {}),
      ...(override.reasoningEffort !== undefined
        ? { reasoningEffort: override.reasoningEffort }
        : existing?.reasoningEffort !== undefined
          ? { reasoningEffort: existing.reasoningEffort }
          : {}),
    };

    return this.updateSettings({
      projectOverrides: {
        ...this.settings.projectOverrides,
        [override.projectId]: mergedOverride,
      },
    });
  }

  resetProjectOverride(projectId: string): DesktopSettings {
    const next: Record<string, ProjectSettingsOverride> = { ...this.settings.projectOverrides };
    delete next[projectId];
    return this.updateSettings({ projectOverrides: next });
  }

  private mergeRoutingSecrets(routing: RoutingPoolConfig): RoutingPoolConfig {
    const existingById = new Map(this.settings.routing.endpoints.map((ep) => [ep.id, ep]));
    const prevEntriesByProvider = new Map<string, ProviderKeyEntry[]>();
    const prevLabelByProvider = new Map<string, string>();
    const templates = defaultsByProvider(this.settings.routing.endpoints);
    for (const prevEp of this.settings.routing.endpoints) {
      const pKey = normalizeProviderGroupKey(prevEp.dialect, prevEp.baseUrl);
      const list = prevEntriesByProvider.get(pKey) ?? [];
      const seen = new Set(list.map((e) => e.key!.trim()));
      for (const entry of extractRealKeyEntries(prevEp)) {
        if (!seen.has(entry.key!.trim())) {
          seen.add(entry.key!.trim());
          list.push(entry);
        }
      }
      prevEntriesByProvider.set(pKey, list);
      if (!prevLabelByProvider.has(pKey)) {
        const lbl =
          prevEp.providerLabel?.trim() ||
          (prevEp.label.trim() && prevEp.label.trim() !== prevEp.model.trim()
            ? prevEp.label.trim()
            : undefined);
        if (lbl) prevLabelByProvider.set(pKey, lbl);
      }
    }

    const resolveMaskedSecret = (
      rawOrMasked: string | undefined,
      entryId: string | undefined,
      idx: number,
      candidates: readonly ProviderKeyEntry[],
    ): ProviderKeyEntry | undefined => {
      const rawStr = typeof rawOrMasked === "string" ? rawOrMasked.trim() : "";
      if (rawStr.length > 0 && !rawStr.includes("••••") && !rawStr.startsWith("enc:")) {
        const clean = rawStr;
        const existingMatch = candidates.find((c) => c.key === clean);
        return {
          ...(existingMatch ? keyOverrides(existingMatch) : {}),
          id: existingMatch?.id || entryId || makeStableKeyEntryId(clean),
          key: clean,
          keyMasked: maskApiKeyValue(clean),
          ...(existingMatch?.note ? { note: existingMatch.note } : {}),
          enabled: existingMatch?.enabled !== false,
          ...(existingMatch?.isPrimary ? { isPrimary: true } : {}),
        };
      }
      if (entryId) {
        const byId = candidates.find((c) => c.id === entryId);
        if (byId) return byId;
      }
      if (rawStr && rawStr.includes("••••")) {
        const matches = candidates.filter((c) => maskApiKeyValue(c.key!) === rawStr);
        if (matches.length === 1) return matches[0];
        if (!entryId && matches.includes(candidates[idx]!)) return candidates[idx];
      }
      return undefined;
    };

    const mergedEndpoints = routing.endpoints.map((ep) => {
      const prev = existingById.get(ep.id);
      const pKey = normalizeProviderGroupKey(ep.dialect, ep.baseUrl);
      const template = !prev ? templates.get(pKey) : undefined;
      const prevEpEntries = prev ? extractRealKeyEntries(prev) : [];
      const providerEntries = prevEntriesByProvider.get(pKey) ?? [];
      const candidates = [...prevEpEntries];
      const candSeen = new Set(candidates.map((c) => c.key!));
      for (const pe of providerEntries) {
        if (!candSeen.has(pe.key!)) {
          candSeen.add(pe.key!);
          candidates.push(pe);
        }
      }

      let resolvedEntries: ProviderKeyEntry[];
      if (Array.isArray(ep.apiKeyEntries)) {
        resolvedEntries = [];
        ep.apiKeyEntries.forEach((incoming, idx) => {
          if (!incoming || typeof incoming !== "object") return;
          const id = typeof incoming.id === "string" ? incoming.id.trim() : undefined;
          const match = resolveMaskedSecret(incoming.key ?? incoming.keyMasked, id, idx, candidates);
          if (!match || !isRealSecretValue(match.key)) return;
          resolvedEntries.push({
            ...keyOverrides(prev ? incoming : { ...match, ...incoming }, match),
            id: match.id,
            key: match.key.trim(),
            keyMasked: maskApiKeyValue(match.key.trim()),
            ...(typeof incoming.note === "string"
              ? incoming.note.trim()
                ? { note: incoming.note.trim() }
                : {}
              : match.note
                ? { note: match.note }
                : {}),
            enabled: typeof incoming.enabled === "boolean" ? incoming.enabled : match.enabled !== false,
            ...(incoming.isPrimary === true ? { isPrimary: true } : {}),
          });
        });
      } else if (Array.isArray(ep.apiKeys)) {
        resolvedEntries = [];
        ep.apiKeys.forEach((rawKey, idx) => {
          const match = resolveMaskedSecret(rawKey, undefined, idx, candidates);
          if (!match || !isRealSecretValue(match.key)) return;
          resolvedEntries.push({ ...match, isPrimary: idx === 0 });
        });
      } else if (isRealSecretValue(ep.apiKey)) {
        const clean = ep.apiKey.trim();
        const others = (prevEpEntries.length > 0 ? prevEpEntries : providerEntries).filter(
          (e) => e.key !== clean,
        );
        const existingMatch = candidates.find((e) => e.key === clean);
        resolvedEntries = [
          {
            ...(existingMatch ? keyOverrides(existingMatch) : {}),
            id: existingMatch?.id || makeStableKeyEntryId(clean),
            key: clean,
            keyMasked: maskApiKeyValue(clean),
            ...(existingMatch?.note ? { note: existingMatch.note } : {}),
            enabled: true,
            isPrimary: true,
          },
          ...others.map((o) => ({ ...o, isPrimary: false })),
        ];
      } else {
        resolvedEntries = prevEpEntries.length > 0 ? prevEpEntries : providerEntries;
      }

      const providerLabel =
        ep.providerLabel?.trim() ||
        prev?.providerLabel?.trim() ||
        prevLabelByProvider.get(pKey);

      return syncEndpointKeyFields(
        {
          ...template,
          ...ep,
          ...(ep.health === "paused" && prev ? { health: prev.health } : {}),
          ...(providerLabel ? { providerLabel } : {}),
        },
        resolvedEntries,
      );
    });

    return consolidateRoutingDuplicates(withRoutingEndpoints(
      { ...routing, endpoints: this.settings.routing.endpoints }, mergedEndpoints,
    ), this.settings.routing.endpoints).routing;
  }

  getEndpointKeysForCopy(params: {
    readonly dialect: ProtocolDialect;
    readonly baseUrl: string;
    readonly keyId?: string;
    readonly all?: boolean;
  }): string[] {
    return this.getEndpointKeyEntriesForCopy(params).map((entry) => entry.key!);
  }

  getEndpointKeyEntriesForCopy(params: {
    readonly dialect: ProtocolDialect;
    readonly baseUrl: string;
    readonly keyId?: string;
    readonly all?: boolean;
  }): ProviderKeyEntry[] {
    const targetGroup = normalizeProviderGroupKey(params.dialect, params.baseUrl);
    const seen = new Set<string>();
    const entries: ProviderKeyEntry[] = [];
    for (const ep of this.settings.routing.endpoints) {
      if (normalizeProviderGroupKey(ep.dialect, ep.baseUrl) !== targetGroup) continue;
      for (const entry of extractRealKeyEntries(ep)) {
        if (!entry.key || seen.has(entry.key)) continue;
        seen.add(entry.key);
        entries.push(entry);
      }
    }
    if (params.keyId) {
      const matched = entries.find((e) => e.id === params.keyId);
      return matched ? [matched] : [];
    }
    return params.all ? entries : entries.slice(0, 1);
  }

  updateRoutingConfig(routing: RoutingPoolConfig): RoutingPoolConfig {
    const merged = this.mergeRoutingSecrets(routing);
    this.settings = {
      ...this.settings,
      routing: merged,
    };
    writeJsonAtomic(this.settingsFile, this.serializeSettingsForDisk(this.settings));
    this.emitEvent?.({ type: "settings:updated", payload: this.getPublicSettings() });
    return this.settings.routing;
  }

  // -------------------------------------------------------------------------
  // Projects & Git Status / Diff
  // -------------------------------------------------------------------------

  listProjects(): readonly ProjectWorkspace[] {
    return this.projects;
  }

  async openProject(targetPath: string): Promise<ProjectWorkspace> {
    const resolved = path.resolve(targetPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      throw new Error(`Project directory does not exist: ${resolved}`);
    }

    let branch = "";
    let worktrees: ProjectWorktreeInfo[] = [
      { path: resolved, branch: "", isMain: true, dirtyCount: 0 },
    ];

    try {
      const { stdout: branchOut } = await execFileAsync(
        "git",
        ["rev-parse", "--abbrev-ref", "HEAD"],
        { cwd: resolved, windowsHide: true },
      );
      if (branchOut.trim()) branch = branchOut.trim();

      const { stdout: wtOut } = await execFileAsync(
        "git",
        ["worktree", "list", "--porcelain"],
        { cwd: resolved, windowsHide: true },
      );
      const parsed = parseWorktreesPorcelain(wtOut);
      if (parsed.length > 0) worktrees = parsed;
    } catch {
      // Non-git folder is allowed.
    }

    const id = `proj-${crypto.createHash("sha256").update(resolved).digest("hex").slice(0, 8)}`;
    const project: ProjectWorkspace = {
      id,
      name: path.basename(resolved) || resolved,
      path: resolved,
      gitBranch: branch,
      worktrees,
      lastOpenedAt: Date.now(),
    };

    this.projects = [project, ...this.projects.filter((p) => p.id !== id)];
    writeJsonAtomic(this.projectsFile, this.projects);
    return project;
  }

  forgetWorktrees(paths: readonly string[]): readonly ProjectWorkspace[] {
    if (!paths.length) return this.listProjects();
    const keep = (p: string) => !paths.some((removed) => !path.relative(removed, p));
    this.projects = this.projects.filter((p) => keep(p.path)).map((p) => ({
      ...p, worktrees: p.worktrees.filter((tree) => keep(tree.path)),
    }));
    writeJsonAtomic(this.projectsFile, this.projects);
    return this.listProjects();
  }

  removeProject(projectId: string): readonly ProjectWorkspace[] {
    this.projects = this.projects.filter((p) => p.id !== projectId);
    writeJsonAtomic(this.projectsFile, this.projects);
    return [...this.projects];
  }

  async getGitStatus(cwd: string): Promise<WorkspaceGitStatus> {
    const resolved = path.resolve(cwd);
    const fallback: WorkspaceGitStatus = {
      cwd: resolved,
      branch: "",
      ahead: 0,
      behind: 0,
      files: [],
      updatedAt: Date.now(),
    };
    if (!fs.existsSync(resolved)) return fallback;

    try {
      const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
        cwd: resolved, windowsHide: true,
      });
      // Git expands Windows short names (including 8.3 TEMP aliases). Compare both
      // directories in their native form before deciding which files are in scope.
      const repositoryRoot = fs.realpathSync.native(stdout.replace(/\r?\n$/, ""));
      const project = fs.realpathSync.native(resolved);
      const relative = path.relative(repositoryRoot, project);
      if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) return fallback;
      const prefix = relative ? `${relative.split(path.sep).join("/")}/` : "";
      const gitOptions = { cwd: repositoryRoot, windowsHide: true, maxBuffer: 8 * 1024 * 1024 };
      const diffArgs = [
        "diff", "--patch-with-raw", "-z", "--no-color", "--no-relative", "--no-ext-diff",
        "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/", "--submodule=short", "--find-renames",
      ];
      const [statusOut, workingDiffOut, stagedDiffOut] = await Promise.all([
        execFileAsync("git", ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-b",
          "--untracked-files=all", "--renames"], gitOptions).then((r) => r.stdout),
        execFileAsync("git", diffArgs, gitOptions).then((r) => r.stdout).catch(() => ""),
        execFileAsync("git", [...diffArgs, "--cached"], gitOptions).then((r) => r.stdout).catch(() => ""),
      ]);

      const workingByFile = splitUnifiedDiffByFile(workingDiffOut);
      const stagedByFile = splitUnifiedDiffByFile(stagedDiffOut);
      const lines = statusOut.split("\0");
      let branch = "main";
      let ahead = 0;
      let behind = 0;
      const files = new Map<string, GitChangedFile>();

      for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!;
        if (line.startsWith("## ")) {
          const header = line.slice(3);
          const branchPart = header.split("...")[0] ?? "main";
          branch = branchPart.replace(/^No commits yet on /, "").trim() || "main";
          const aheadMatch = /ahead (\d+)/.exec(header);
          const behindMatch = /behind (\d+)/.exec(header);
          if (aheadMatch) ahead = Number.parseInt(aheadMatch[1]!, 10);
          if (behindMatch) behind = Number.parseInt(behindMatch[1]!, 10);
          continue;
        }

        const xy = line.slice(0, 2);
        const filePath = line.slice(3);
        if (!filePath) continue;
        // In porcelain -z a rename has destination first and a separate source record.
        const oldPath = /[RC]/.test(xy) ? lines[++i] : undefined;
        // A staged deletion and an untracked replacement can share the same name.
        const previous = files.get(filePath);
        if (previous) {
          files.set(filePath, { ...previous, readOnly: true, openPath: null });
          continue;
        }
        const status = parseGitPorcelainStatusCode(xy);
        const staged = xy[0] !== " " && xy[0] !== "?";
        const target = gitFileTarget(project, prefix, filePath);
        const readOnly = target === undefined || (target === null) !== xy.includes("D") ||
          (status === "renamed" && (!oldPath || gitFileTarget(project, prefix, oldPath) !== null));
        let diff = status === "untracked" ? "" : (workingByFile.get(filePath) ?? stagedByFile.get(filePath) ?? "");

        if (status === "untracked" && target) {
          try {
            const st = fs.lstatSync(target);
            if (st.isFile()) {
              if (st.size <= 128 * 1024) {
                const rawBuf = fs.readFileSync(target);
                if (!rawBuf.includes(0)) {
                  const rawLines = rawBuf.toString("utf8").replace(/\r\n/g, "\n").split("\n");
                  const preview = rawLines.slice(0, 160).map((l) => `+${l}`);
                  if (rawLines.length > 160) {
                    preview.push(`+... (${rawLines.length - 160} more lines)`);
                  }
                  diff = [
                    `diff --git a/${filePath} b/${filePath}`,
                    "new file mode 100644",
                    "--- /dev/null",
                    `+++ b/${filePath}`,
                    `@@ -0,0 +1,${rawLines.length} @@`,
                    ...preview,
                  ].join("\n");
                }
              }
            }
          } catch {
            // Keep empty diff on unreadable untracked file
          }
        }

        const counts = countDiffLines(diff);
        files.set(filePath, {
          path: filePath,
          ...(oldPath !== undefined ? { oldPath } : {}),
          readOnly,
          openPath: readOnly ? null : target,
          status,
          additions: counts.additions,
          deletions: counts.deletions,
          staged,
          diff,
        });
      }

      // Even literal Git pathspecs include descendants. A file/directory swap
      // cannot be resolved by acting on just one of its rows.
      for (const [name, file] of files) {
        for (let end = name.indexOf("/"); end > 0; end = name.indexOf("/", end + 1)) {
          const parent = files.get(name.slice(0, end));
          if (!parent) continue;
          files.set(parent.path, { ...parent, readOnly: true, openPath: null });
          files.set(name, { ...file, readOnly: true, openPath: null });
        }
      }

      return {
        cwd: resolved,
        repositoryRoot,
        branch,
        ahead,
        behind,
        files: [...files.values()],
        updatedAt: Date.now(),
      };
    } catch {
      return fallback;
    }
  }

  async gitStage(
    cwd: string,
    paths: readonly string[],
    stage: boolean,
  ): Promise<WorkspaceGitStatus> {
    const resolved = path.resolve(cwd);
    const status = await this.getGitStatus(resolved);
    if (paths.length === 0) return status;
    const { root, files } = selectedGitFiles(status, paths);
    const opts = { cwd: root, windowsHide: true, timeout: 6000 };
    if (stage) {
      const targets = files.filter((file) => !(file.staged && file.status === "deleted"));
      if (!targets.length) return status;
      await execFileAsync("git", ["--literal-pathspecs", "add", "--", ...targets.map((f) => f.path)], opts);
    } else {
      const names = gitRestorePaths(files);
      await execFileAsync("git", ["--literal-pathspecs", "restore", "--staged", "--", ...names], opts)
        .catch(() => execFileAsync("git", ["--literal-pathspecs", "reset", "--", ...names], opts));
    }
    return this.getGitStatus(resolved);
  }

  async gitDiscard(
    cwd: string,
    options: {
      readonly paths?: readonly string[];
      readonly patch?: string;
      readonly reverse?: boolean;
    },
  ): Promise<WorkspaceGitStatus> {
    const resolved = path.resolve(cwd);
    const status = await this.getGitStatus(resolved);
    // A hunk request missing its patch must never become a file discard.
    const isHunk = options.patch !== undefined || options.reverse !== undefined;
    if (!options.paths?.length && !isHunk) return status;
    const { root, files } = selectedGitFiles(status, options.paths ?? []);
    const opts = { cwd: root, windowsHide: true, timeout: 6000 };
    if (isHunk) {
      const [file] = files;
      const patch = files.length === 1 && file?.status === "modified"
        ? gitHunkPatches(file.diff).find((hunk) => hunk === options.patch) : undefined;
      if (!patch || options.reverse === false) throw new Error("Git hunk no longer matches the selection.");
      const tmpPatch = path.join(os.tmpdir(), `zenshi-hunk-${crypto.randomUUID()}.patch`);
      fs.writeFileSync(tmpPatch, patch, { flag: "wx" });
      try {
        await execFileAsync("git", ["apply", "--whitespace=nowarn", "-R", tmpPatch], opts);
      } finally {
        fs.rmSync(tmpPatch, { force: true });
      }
      return this.getGitStatus(resolved);
    }

    const tracked = gitRestorePaths(files.filter((file) => file.status !== "untracked"));
    if (tracked.length > 0) {
      await execFileAsync("git", ["--literal-pathspecs", "restore", "--staged", "--worktree", "--", ...tracked], opts)
        .catch(() => execFileAsync("git", ["--literal-pathspecs", "checkout", "HEAD", "--", ...tracked], opts));
    }
    for (const file of files) {
      if (file.status !== "untracked") continue;
      // Never recurse into a directory or follow a replaced ancestor after Git ran.
      if (!file.openPath || gitFileTarget(root, "", file.path) !== file.openPath) {
        throw new Error("Untracked file is no longer available.");
      }
      fs.unlinkSync(file.openPath);
    }

    return this.getGitStatus(resolved);
  }

  async gitCommit(
    cwd: string,
    message: string,
  ): Promise<{
    readonly ok: boolean;
    readonly commitHash?: string;
    readonly summary: string;
    readonly status: WorkspaceGitStatus;
  }> {
    const resolved = path.resolve(cwd);
    const trimmed = message.trim();
    if (!trimmed) {
      throw new Error("Commit message cannot be empty.");
    }
    const { stdout } = await execFileAsync("git", ["commit", "-m", trimmed], {
      cwd: resolved,
      timeout: 10_000,
    });
    const firstLine = stdout.trim().split(/\r?\n/)[0] ?? "Committed changes.";
    const hashMatch = /\[[^\]]+\s+([0-9a-f]{7,40})\]/i.exec(firstLine);
    const status = await this.getGitStatus(resolved);
    return {
      ok: true,
      ...(hashMatch?.[1] ? { commitHash: hashMatch[1] } : {}),
      summary: firstLine,
      status,
    };
  }

  async testEndpoint(params: {
    readonly dialect: ProtocolDialect;
    readonly baseUrl: string;
    readonly model: string;
    readonly apiKey?: string;
    readonly authMode?: "auto" | "api-key" | "bearer" | "oauth";
    readonly headers?: Readonly<Record<string, string>>;
    readonly billing?: BillingMode;
    readonly proxyUrl?: string;
  }): Promise<EndpointTestResult> {
    const startedAt = Date.now();
    const rawBase = params.baseUrl.trim().replace(/\/+$/, "");
    // Strip pasted full endpoint suffixes so probing /models or /messages never doubles paths.
    const cleanBase = rawBase
      .replace(/\/(?:chat\/completions|responses|messages|models)$/i, "")
      .replace(/\/+$/, "");
    if (!cleanBase) {
      return {
        ok: false,
        status: 0,
        latencyMs: 0,
        message: "Base URL is required.",
      };
    }

    const matchingProvider = (url: string) => {
      const group = normalizeProviderGroupKey(params.dialect, url);
      return this.settings.routing.endpoints.filter((ep) => normalizeProviderGroupKey(ep.dialect, ep.baseUrl) === group);
    };
    const original = matchingProvider(rawBase);
    const peers = original.length || rawBase === cleanBase ? original : matchingProvider(cleanBase);
    const pausedResult: EndpointTestResult = {
      ok: false, status: 0, latencyMs: 0,
      message: this.settings.appearance.locale?.startsWith("zh")
        ? "供应商或 API 密钥已暂停。请恢复后再试。"
        : "The provider or API key is paused. Resume it before testing.",
    };
    if (peers.some((ep) => isRoutingPaused(ep.pausedUntil, startedAt))) return pausedResult;
    const providerModels = peers.filter((ep) => ep.hasApiKey || ep.apiKeyEntries?.length);
    const exact = providerModels.find((ep) => ep.model === params.model);
    const storedMatch = exact ?? providerModels[0];
    const cleanModel = exact ? resolveWireModel(exact) : params.model?.trim() ?? "";
    const entries = storedMatch ? extractRealKeyEntries(storedMatch) : [];
    const explicit = isRealSecretValue(params.apiKey) ? params.apiKey.trim() : undefined;
    const eligible = entries.filter((e) => e.enabled !== false && (!explicit || e.key === explicit) &&
      (cleanModel ? keyAllowsModel(e, cleanModel) : e.allowedModels?.length !== 0));
    const active = eligible.filter((e) => !isRoutingPaused(e.pausedUntil, startedAt));
    if (eligible.length && !active.length) return pausedResult;
    const selected = active.find((entry) => entry.isPrimary) ?? active[0];
    if (!selected && entries.length && (!explicit || entries.some((entry) => entry.key === explicit))) {
      const message = this.settings.appearance.locale?.startsWith("zh")
        ? `没有已启用的密钥允许使用模型「${cleanModel}」。请检查供应商的「允许的模型」设置。`
        : noEligibleKeyMessage(cleanModel);
      return { ok: false, status: 0, latencyMs: 0, message };
    }
    const key = explicit ?? selected?.key ?? (params.dialect === "anthropic-messages"
      ? process.env["ANTHROPIC_API_KEY"]
      : params.dialect === "gemini"
        ? process.env["GEMINI_API_KEY"]
        : process.env["OPENAI_API_KEY"]);

    const effectiveAuthMode = params.authMode ?? storedMatch?.authMode ?? "auto";
    const effectiveBilling = params.billing ?? storedMatch?.billing;
    let probeUrl = `${cleanBase}/models`;
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(storedMatch?.headers ?? {}),
      ...(params.headers ?? {}),
    };

    if (params.dialect === "anthropic-messages") {
      probeUrl = cleanBase.endsWith("/v1") ? `${cleanBase}/models` : `${cleanBase}/v1/models`;
      headers["anthropic-version"] = "2023-06-01";
      if (key) {
        const useOAuth =
          effectiveAuthMode === "oauth" ||
          (effectiveAuthMode === "auto" &&
            (key.startsWith("sk-ant-oat") || effectiveBilling === "subscription"));
        const useBearer = effectiveAuthMode === "bearer";
        if (useOAuth) {
          headers["Authorization"] = `Bearer ${key}`;
          headers["anthropic-beta"] = "oauth-2025-04-20";
        } else if (useBearer) {
          headers["Authorization"] = `Bearer ${key}`;
        } else {
          headers["x-api-key"] = key;
        }
      }
    } else if (params.dialect === "gemini") {
      const root = cleanBase.endsWith("/v1beta") ? cleanBase : `${cleanBase}/v1beta`;
      if (key && (key.startsWith("ya29.") || effectiveAuthMode === "bearer" || effectiveAuthMode === "oauth")) {
        probeUrl = `${root}/models`;
        headers["Authorization"] = `Bearer ${key}`;
      } else {
        probeUrl = key ? `${root}/models?key=${encodeURIComponent(key)}` : `${root}/models`;
      }
    } else {
      probeUrl = cleanBase.endsWith("/v1") ? `${cleanBase}/models` : `${cleanBase}/v1/models`;
      if (cleanBase.toLowerCase().includes("nano-gpt.com") && !probeUrl.includes("?")) {
        probeUrl = `${probeUrl}?detailed=true`;
      }
      if (key) headers["Authorization"] = `Bearer ${key}`;
    }

    for (const [name, value] of Object.entries(selected?.headers ?? {})) {
      for (const other of Object.keys(headers)) {
        if (name.toLowerCase() === other.toLowerCase()) delete headers[other];
      }
      headers[name] = value;
    }

    const isLoopbackProbe =
      cleanBase.includes("127.0.0.1") ||
      cleanBase.includes("localhost") ||
      cleanBase.includes("[::1]");
    if (!isLoopbackProbe) {
      this.triggerBackgroundModelsDevRefresh();
    }
    const cachedModelsDev = this.getCachedModelsDevLimits();

    try {
      const proxyUrl = selected?.proxyUrl ?? params.proxyUrl ?? storedMatch?.proxyUrl;
      const probeRes = await probeEndpointHttpGet(probeUrl, headers, 5500, proxyUrl);
      const latencyMs = Date.now() - startedAt;
      const bodyText = probeRes.bodyText;
      let discoveredModels: string[] | undefined;
      let discoveredModelLimits: Record<string, DiscoveredModelLimit> | undefined;
      try {
        const parsed = JSON.parse(bodyText) as Record<string, unknown>;
        const arr = Array.isArray(parsed["data"])
          ? parsed["data"]
          : Array.isArray(parsed["models"])
            ? parsed["models"]
            : [];
        const limitsMap: Record<string, DiscoveredModelLimit> = {};
        const pickValidPositiveInt = (
          val: unknown,
          min: number,
          max: number,
        ): number | undefined => {
          const num =
            typeof val === "number"
              ? val
              : typeof val === "string" && /^\d+$/.test(val.trim())
                ? Number.parseInt(val.trim(), 10)
                : Number.NaN;
          return Number.isFinite(num) && num >= min && num <= max ? Math.floor(num) : undefined;
        };

        const CONTEXT_KEYS = [
          "context_length",
          "context_window",
          "context_size",
          "max_context_length",
          "max_position_embeddings",
          "max_model_len",
          "inputTokenLimit",
          "max_input_tokens",
          "max_sequence_length",
          "max_seq_len",
          "n_ctx_train",
          "n_ctx",
          "ctx_size",
        ] as const;

        const rawIds = arr
          .map((item) => {
            if (typeof item === "string") {
              const cleanStrId = item.trim().replace(/^models\//, "");
              const mdev = cachedModelsDev[cleanStrId.toLowerCase()];
              if (cleanStrId && mdev) {
                limitsMap[cleanStrId] = mdev;
              }
              return cleanStrId;
            }
            if (typeof item !== "object" || item === null) return "";
            const rec = item as Record<string, unknown>;
            const rawId = typeof rec["id"] === "string" ? rec["id"].trim() : "";
            const rawName = typeof rec["name"] === "string" ? rec["name"].trim() : "";
            const chosen =
              /^\d+$/.test(rawId) && rawName.length > 0 ? rawName : rawId || rawName;
            const cleanId = chosen.replace(/^models\//, "");
            if (cleanId) {
              const topProvider =
                typeof rec["top_provider"] === "object" && rec["top_provider"] !== null
                  ? (rec["top_provider"] as Record<string, unknown>)
                  : undefined;
              const limitsObj =
                typeof rec["limits"] === "object" && rec["limits"] !== null
                  ? (rec["limits"] as Record<string, unknown>)
                  : typeof rec["limit"] === "object" && rec["limit"] !== null
                    ? (rec["limit"] as Record<string, unknown>)
                    : undefined;
              let ctxWin: number | undefined;
              for (const k of CONTEXT_KEYS) {
                ctxWin = pickValidPositiveInt(rec[k], 1024, 10_000_000);
                if (ctxWin !== undefined) break;
              }
              ctxWin ??=
                pickValidPositiveInt(topProvider?.["context_length"], 1024, 10_000_000) ??
                pickValidPositiveInt(limitsObj?.["context_window"], 1024, 10_000_000) ??
                pickValidPositiveInt(limitsObj?.["context"], 1024, 10_000_000);

              const maxOut =
                pickValidPositiveInt(rec["max_completion_tokens"], 256, 1_000_000) ??
                pickValidPositiveInt(rec["max_output_tokens"], 256, 1_000_000) ??
                pickValidPositiveInt(rec["outputTokenLimit"], 256, 1_000_000) ??
                pickValidPositiveInt(topProvider?.["max_completion_tokens"], 256, 1_000_000) ??
                pickValidPositiveInt(limitsObj?.["max_output_tokens"], 256, 1_000_000) ??
                pickValidPositiveInt(limitsObj?.["output"], 256, 1_000_000);

              const mdevFallback =
                cachedModelsDev[cleanId.toLowerCase()] ??
                cachedModelsDev[(cleanId.toLowerCase().split("/").pop() ?? "").trim()];
              const finalCtx = ctxWin ?? mdevFallback?.contextWindow;
              const finalOut = maxOut ?? mdevFallback?.maxOutputTokens;
              const reasoningEfforts = discoveredReasoningEfforts(rec) ??
                (topProvider && discoveredReasoningEfforts(topProvider));
              if (finalCtx !== undefined || finalOut !== undefined || reasoningEfforts) {
                limitsMap[cleanId] = {
                  ...(reasoningEfforts ? { reasoningEfforts } : {}),
                  ...(finalCtx !== undefined ? { contextWindow: finalCtx } : {}),
                  ...(finalOut !== undefined ? { maxOutputTokens: finalOut } : {}),
                };
              }
            }
            return cleanId;
          })
          .filter(Boolean);
        const ids = [...new Set(rawIds)].slice(0, 2000);
        if (ids.length > 0) discoveredModels = ids;
        if (Object.keys(limitsMap).length > 0) discoveredModelLimits = limitsMap;
      } catch {
        // Ignore non-JSON body
      }

      if (probeRes.status >= 200 && probeRes.status < 300) {
        return {
          ok: true,
          status: probeRes.status,
          latencyMs,
          message: `Connected (${probeRes.status}) in ${latencyMs}ms${discoveredModels ? ` · ${discoveredModels.length} models` : ""}`,
          ...(discoveredModels ? { discoveredModels } : {}),
          ...(discoveredModelLimits ? { discoveredModelLimits } : {}),
        };
      }

      // Relay fallback: many OpenAI/Anthropic/Responses relays omit or restrict GET /models (400/403/404/405/501).
      // Probe actual inference endpoint with a 1-token ping when a real model ID is supplied.
      if (
        (probeRes.status === 400 ||
          probeRes.status === 403 ||
          probeRes.status === 404 ||
          probeRes.status === 405 ||
          probeRes.status === 501) &&
        cleanModel.length > 0 &&
        cleanModel.toLowerCase() !== "auto"
      ) {
        const modelId = cleanModel;
        let chatUrl = "";
        let chatBody = "";
        const postHeaders: Record<string, string> = {
          ...headers,
          "Content-Type": "application/json",
        };
        if (params.dialect === "anthropic-messages") {
          chatUrl = cleanBase.endsWith("/v1") ? `${cleanBase}/messages` : `${cleanBase}/v1/messages`;
          chatBody = JSON.stringify({
            model: modelId,
            max_tokens: 1,
            messages: [{ role: "user", content: "ping" }],
          });
        } else if (params.dialect === "openai-responses") {
          chatUrl = cleanBase.endsWith("/v1") ? `${cleanBase}/responses` : `${cleanBase}/v1/responses`;
          chatBody = JSON.stringify({
            model: modelId,
            max_output_tokens: 16,
            input: "ping",
          });
        } else if (params.dialect === "gemini") {
          const root = cleanBase.endsWith("/v1beta") ? cleanBase : `${cleanBase}/v1beta`;
          const baseAction = `${root}/models/${encodeURIComponent(modelId)}:generateContent`;
          chatUrl = key ? `${baseAction}?key=${encodeURIComponent(key)}` : baseAction;
          chatBody = JSON.stringify({
            contents: [{ role: "user", parts: [{ text: "ping" }] }],
            generationConfig: { maxOutputTokens: 1 },
          });
        } else {
          chatUrl = cleanBase.endsWith("/v1")
            ? `${cleanBase}/chat/completions`
            : `${cleanBase}/v1/chat/completions`;
          chatBody = JSON.stringify({
            model: modelId,
            max_tokens: 1,
            messages: [{ role: "user", content: "ping" }],
          });
        }

        const postRes = await fetch(chatUrl, {
          method: "POST",
          headers: postHeaders,
          body: chatBody,
          signal: AbortSignal.timeout(6500),
        });
        const totalMs = Date.now() - startedAt;
        if (postRes.status >= 200 && postRes.status < 300) {
          return {
            ok: true,
            status: postRes.status,
            latencyMs: totalMs,
            message: `Connected (${postRes.status}) in ${totalMs}ms · model "${modelId}" verified`,
            discoveredModels: [modelId],
          };
        }
        return {
          ok: false,
          status: postRes.status,
          latencyMs: totalMs,
          message: `HTTP ${postRes.status} (${totalMs}ms)${postRes.status === 401 || postRes.status === 403 ? " — check API key" : ""}`,
        };
      }

      return {
        ok: false,
        status: probeRes.status,
        latencyMs,
        message: `HTTP ${probeRes.status} (${latencyMs}ms)${probeRes.status === 401 || probeRes.status === 403 ? " — check API key" : ""}`,
      };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : "Endpoint unreachable",
      };
    }
  }

  getDisabledPluginIds(): readonly string[] {
    const disabled = new Set(this.listPlugins().filter((p) => p.installed && !p.enabled).map((p) => p.id));
    for (const [id, enabled] of Object.entries(this.pluginEnabledMap)) {
      // The current catalog covers one project. Other projects can still have live sessions.
      if (!enabled) disabled.add(id);
    }
    return [...disabled];
  }

  async listContextCandidatesAsync(
    cwd: string,
    query = "",
  ): Promise<readonly ContextMentionCandidate[]> {
    const resolved = path.resolve(cwd);
    const needle = query.trim().toLowerCase();
    const now = Date.now();
    const cached = this.contextWalkCache.get(resolved);
    let collected: readonly {
      readonly rel: string;
      readonly name: string;
      readonly kind: "file" | "folder";
    }[];

    if (cached && cached.expiresAt > now) {
      collected = cached.entries;
    } else {
      const skip = new Set([
        "node_modules",
        ".git",
        "dist",
        "out",
        "build",
        ".vitest",
        ".next",
        ".turbo",
        "coverage",
      ]);
      const acc: {
        readonly rel: string;
        readonly name: string;
        readonly kind: "file" | "folder";
      }[] = [];

      const walkAsync = async (dir: string, depth: number): Promise<void> => {
        if (depth > 8 || acc.length >= 2400) return;
        let entries: fs.Dirent[];
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (acc.length >= 2400) break;
          if (skip.has(entry.name)) continue;
          const abs = path.join(dir, entry.name);
          const rel = path.relative(resolved, abs).replace(/\\/g, "/");
          const isDir = entry.isDirectory();
          acc.push({
            rel,
            name: entry.name,
            kind: isDir ? "folder" : "file",
          });
          if (isDir) {
            await walkAsync(abs, depth + 1);
          }
        }
      };

      await walkAsync(resolved, 0);
      collected = acc;
      this.contextWalkCache.set(resolved, { expiresAt: now + 3_000, entries: acc });
    }

    return this.rankContextCandidates(resolved, collected, needle);
  }

  listContextCandidates(cwd: string, query = ""): readonly ContextMentionCandidate[] {
    const resolved = path.resolve(cwd);
    const needle = query.trim().toLowerCase();
    const skip = new Set([
      "node_modules",
      ".git",
      "dist",
      "out",
      "build",
      ".vitest",
      ".next",
      ".turbo",
      "coverage",
    ]);
    const collected: {
      readonly rel: string;
      readonly name: string;
      readonly kind: "file" | "folder";
    }[] = [];

    const walk = (dir: string, depth: number): void => {
      if (depth > 8 || collected.length >= 2400 || !fs.existsSync(dir)) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (collected.length >= 2400) break;
        if (skip.has(entry.name)) continue;
        const abs = path.join(dir, entry.name);
        const rel = path.relative(resolved, abs).replace(/\\/g, "/");
        const isDir = entry.isDirectory();
        collected.push({
          rel,
          name: entry.name,
          kind: isDir ? "folder" : "file",
        });
        if (isDir) {
          walk(abs, depth + 1);
        }
      }
    };

    walk(resolved, 0);
    return this.rankContextCandidates(resolved, collected, needle);
  }

  private rankContextCandidates(
    resolved: string,
    collected: readonly {
      readonly rel: string;
      readonly name: string;
      readonly kind: "file" | "folder";
    }[],
    needle: string,
  ): readonly ContextMentionCandidate[] {
    const scoreCandidate = (rel: string, name: string): number => {
      if (!needle) return rel.split("/").length === 1 ? 100 : 60 - Math.min(30, rel.split("/").length * 4);
      const lowName = name.toLowerCase();
      const lowRel = rel.toLowerCase();
      if (lowName === needle) return 200;
      if (lowName.startsWith(needle)) return 160 - Math.min(30, lowName.length);
      if (lowName.includes(needle)) return 130 - Math.min(25, lowName.indexOf(needle));
      if (lowRel.includes(needle)) return 100 - Math.min(40, lowRel.indexOf(needle));
      // Fuzzy subsequence match across path characters
      let qi = 0;
      for (let i = 0; i < lowRel.length && qi < needle.length; i += 1) {
        if (lowRel[i] === needle[qi]) qi += 1;
      }
      return qi === needle.length ? 50 : -1;
    };

    return collected
      .map((item) => ({ item, score: scoreCandidate(item.rel, item.name) }))
      .filter((x) => x.score >= 0)
      .sort((a, b) => b.score - a.score || a.item.rel.localeCompare(b.item.rel))
      .slice(0, 48)
      .map(({ item }) => ({
        id: `${item.kind === "folder" ? "dir" : "file"}:${item.rel}`,
        kind: item.kind,
        label: item.name,
        detail: item.rel,
        value: `@${item.rel}`,
      }));
  }

  // -------------------------------------------------------------------------
  // Built-in Workspace File Tree, File Reader/Writer & External Editor Bridge
  // -------------------------------------------------------------------------

  private editorCache: {
    readonly expiresAt: number;
    readonly editors: readonly DetectedExternalEditor[];
  } | null = null;

  private resolveInsideWorkspace(cwd: string, relOrAbs: string): {
    readonly root: string;
    readonly abs: string;
    readonly rel: string;
  } {
    const root = path.resolve(cwd);
    const abs = path.resolve(root, relOrAbs || ".");
    const rel = path.relative(root, abs);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Path "${relOrAbs}" lies outside workspace root "${root}".`);
    }
    return { root, abs, rel: rel.replace(/\\/g, "/") };
  }

  async listWorkspaceTree(cwd: string, relDir = ""): Promise<readonly WorkspaceTreeEntry[]> {
    const { root, abs } = this.resolveInsideWorkspace(cwd, relDir);
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(abs, { withFileTypes: true });
    } catch {
      return [];
    }

    const skip = new Set([".git", "node_modules", ".vitest", ".pnpm-store"]);
    const entries: WorkspaceTreeEntry[] = [];
    for (const d of dirents) {
      if (skip.has(d.name)) continue;
      const entryAbs = path.join(abs, d.name);
      const entryRel = path.relative(root, entryAbs).replace(/\\/g, "/");
      const isDir = d.isDirectory();
      if (!isDir && !d.isFile()) continue;
      entries.push({
        name: d.name,
        relPath: entryRel,
        kind: isDir ? "folder" : "file",
      });
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "folder" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    return entries.slice(0, 400);
  }

  async readWorkspaceFile(
    cwd: string,
    filePath: string,
    options?: { readonly allowExternal?: boolean },
  ): Promise<WorkspaceFileDocument> {
    let abs: string;
    let rel: string;
    if (options?.allowExternal && path.isAbsolute(filePath)) {
      abs = path.resolve(filePath);
      const safeRoot = path.resolve(cwd);
      const computedRel = path.relative(safeRoot, abs).replace(/\\/g, "/");
      rel = computedRel && !computedRel.startsWith("..") && !path.isAbsolute(computedRel)
        ? computedRel
        : abs.replace(/\\/g, "/");
    } else {
      const resolved = this.resolveInsideWorkspace(cwd, filePath);
      abs = resolved.abs;
      rel = resolved.rel;
    }
    const st = await fs.promises.stat(abs);
    if (!st.isFile()) {
      throw new Error(`Not a file: ${rel || filePath}`);
    }

    const ext = path.extname(abs).toLowerCase();
    const maxBytes = ext === ".svg" ? INLINE_IMAGE_LIMIT : TEXT_LIMIT;
    const imageMimeMap: Readonly<Record<string, string>> = {
      ".png": "image/png",
      ".apng": "image/apng",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".gif": "image/gif",
      ".webp": "image/webp",
      ".svg": "image/svg+xml",
      ".ico": "image/x-icon",
      ".avif": "image/avif",
      ".bmp": "image/bmp",
    };
    const videoMimeMap: Readonly<Record<string, string>> = {
      ".mp4": "video/mp4",
      ".webm": "video/webm",
      ".mov": "video/quicktime",
      ".m4v": "video/mp4",
    };
    const imageMime = imageMimeMap[ext];
    if (imageMime && (ext !== ".svg" || st.size > INLINE_IMAGE_LIMIT)) {
      if (st.size <= INLINE_IMAGE_LIMIT) {
        const imgBuf = await fs.promises.readFile(abs);
        return {
          relPath: rel || path.basename(abs),
          absPath: abs,
          content: "",
          isBinary: true,
          truncated: false,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          imageDataUrl: `data:${imageMime};base64,${imgBuf.toString("base64")}`,
          mediaKind: "image",
          mimeType: imageMime,
        };
      }
      // Large images / animated APNGs (>4 MiB): stream via native `zenshi-media://` protocol with 0 base64 bloat
      return {
        relPath: rel || path.basename(abs),
        absPath: abs,
        content: "",
        isBinary: true,
        truncated: false,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        mediaUrl: `zenshi-media://local/file?path=${encodeURIComponent(abs)}`,
        mediaKind: "image",
        mimeType: imageMime,
      };
    }

    const videoMime = videoMimeMap[ext];
    if (videoMime) {
      return {
        relPath: rel || path.basename(abs),
        absPath: abs,
        content: "",
        isBinary: true,
        truncated: false,
        sizeBytes: st.size,
        mtimeMs: st.mtimeMs,
        mediaUrl: `zenshi-media://local/file?path=${encodeURIComponent(abs)}`,
        mediaKind: "video",
        mimeType: videoMime,
      };
    }

    const fh = await fs.promises.open(abs, "r");
    try {
      const before = await fh.stat();
      const buf = Buffer.alloc(Math.min(before.size, maxBytes));
      for (let offset = 0; offset < buf.length;) {
        const { bytesRead } = await fh.read(buf, offset, buf.length - offset, offset);
        if (!bytesRead) throw new Error(`File changed while reading: ${rel}`);
        offset += bytesRead;
      }
      const after = await fh.stat();
      if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
        throw new Error(`File changed while reading: ${rel}`);
      }
      const truncated = after.size > maxBytes;
      const text = decodeWorkspaceText(buf, truncated);
      return {
        relPath: rel || path.basename(abs),
        absPath: abs,
        ...text,
        truncated,
        sizeBytes: after.size,
        mtimeMs: after.mtimeMs,
        ...(!truncated && text.format ? { revision: fileRevision(after, buf) } : {}),
        ...(path.isAbsolute(rel) ? { readOnlyReason: "external" as const } : {}),
        ...(imageMime ? {
          imageDataUrl: `data:${imageMime};base64,${buf.toString("base64")}`,
          mediaKind: "image" as const,
          mimeType: imageMime,
        } : {}),
      };
    } finally {
      await fh.close();
    }
  }

  private readonly pendingEditorWrites = new Set<string>();

  async writeWorkspaceFile(
    cwd: string,
    filePath: string,
    content: string,
    options?: WorkspaceFileWriteOptions,
  ): Promise<WorkspaceFileWriteResult> {
    const { abs, rel, root } = this.resolveInsideWorkspace(cwd, filePath);
    if (rel.toLowerCase().startsWith(".git/hooks")) {
      throw new Error("Modifying .git/hooks is blocked.");
    }
    // The legacy three-argument service call is only for creating a new file.
    // An editor save must never recreate a missing file or parent directory.
    if (!options) await fs.promises.mkdir(path.dirname(abs), { recursive: true });
    const create = !options || options.createOnly === true;
    const conflict = { ok: false, reason: "conflict" } as const;
    if (!create && !options.expectedRevision) return conflict;
    const key = process.platform === "win32" ? abs.toLowerCase() : abs;
    if (this.pendingEditorWrites.has(key)) return conflict;
    this.pendingEditorWrites.add(key);
    try {
      const realRoot = await fs.promises.realpath(root);
      const realParent = await fs.promises.realpath(path.dirname(abs));
      const realTarget = this.resolveInsideWorkspace(realRoot, path.join(realParent, path.basename(abs)));
      if (realTarget.rel.toLowerCase().startsWith(".git/hooks")) {
        throw new Error("Modifying .git/hooks is blocked.");
      }
      let format = options?.createOnly ? options.format : undefined;
      let mode: number | undefined;
      if (!create) {
        const st = await fs.promises.lstat(abs);
        if (!st.isFile() || st.nlink > 1) return { ok: false, reason: "readOnly" };
        await fs.promises.access(abs, fs.constants.W_OK);
        const current = await this.readWorkspaceFile(root, abs);
        if (current.revision !== options.expectedRevision) return conflict;
        if (current.isBinary || current.truncated || current.readOnlyReason || !current.format) {
          return { ok: false, reason: "readOnly" };
        }
        mode = st.mode;
        format = current.format;
      }
      format ??= { encoding: "utf8", eol: content.includes("\r\n") ? "\r\n" : "\n" };
      const bytes = encodeWorkspaceText(content, format);
      if (!bytes) return { ok: false, reason: "invalidText" };
      const limit = path.extname(abs).toLowerCase() === ".svg" ? INLINE_IMAGE_LIMIT : TEXT_LIMIT;
      if (bytes.length > limit) return { ok: false, reason: "tooLarge" };

      let written: fs.Stats;
      if (create) {
        await fs.promises.writeFile(abs, bytes, { flag: "wx" });
        written = await fs.promises.stat(abs);
      } else {
        // Stage beside the target. A failed write leaves the original intact.
        const temp = path.join(realParent, `.zenshi-${crypto.randomUUID()}.tmp`);
        const handle = await fs.promises.open(temp, "wx", mode);
        try {
          try {
            await handle.writeFile(bytes);
            await handle.sync();
          } finally {
            await handle.close();
          }
          written = await fs.promises.stat(temp);
          const latest = await this.readWorkspaceFile(root, abs);
          if (latest.revision !== options.expectedRevision) return conflict;
          await fs.promises.rename(temp, abs);
        } finally {
          await fs.promises.unlink(temp).catch(() => undefined);
        }
      }
      this.contextWalkCache.delete(root);
      return {
        ok: true, relPath: rel, absPath: abs, bytesWritten: bytes.length,
        mtimeMs: written.mtimeMs, revision: fileRevision(written, bytes), format,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") return { ok: false, reason: "exists" };
      if (!create && (code === "ENOENT" || code === "ENOTDIR")) return conflict;
      throw err;
    } finally {
      this.pendingEditorWrites.delete(key);
    }
  }

  async createWorkspaceEntry(
    cwd: string,
    relPath: string,
    kind: "file" | "folder",
    content = "",
  ): Promise<{ readonly ok: boolean; readonly relPath: string }> {
    const { root, abs, rel } = this.resolveInsideWorkspace(cwd, relPath);
    if (!rel || rel === ".") {
      throw new Error("A non-empty relative path is required.");
    }
    if (rel.startsWith(".git/hooks")) {
      throw new Error("Modifying .git/hooks is blocked.");
    }
    if (fs.existsSync(abs)) {
      throw new Error(`Path already exists: ${rel}`);
    }
    if (kind === "folder") {
      await fs.promises.mkdir(abs, { recursive: true });
    } else {
      await fs.promises.mkdir(path.dirname(abs), { recursive: true });
      await fs.promises.writeFile(abs, content, "utf8");
    }
    this.contextWalkCache.delete(root);
    return { ok: true, relPath: rel };
  }

  async renameWorkspaceEntry(
    cwd: string,
    oldRelPath: string,
    newRelPath: string,
  ): Promise<{ readonly ok: boolean; readonly relPath: string }> {
    const src = this.resolveInsideWorkspace(cwd, oldRelPath);
    const dst = this.resolveInsideWorkspace(cwd, newRelPath);
    if (!src.rel || src.rel === "." || !dst.rel || dst.rel === ".") {
      throw new Error("Cannot rename workspace root.");
    }
    if (src.rel.startsWith(".git") || dst.rel.startsWith(".git")) {
      throw new Error("Modifying .git directory is blocked.");
    }
    if (fs.existsSync(dst.abs)) {
      throw new Error(`Destination already exists: ${dst.rel}`);
    }
    await fs.promises.mkdir(path.dirname(dst.abs), { recursive: true });
    await fs.promises.rename(src.abs, dst.abs);
    this.contextWalkCache.delete(src.root);
    return { ok: true, relPath: dst.rel };
  }

  async deleteWorkspaceEntry(
    cwd: string,
    relPath: string,
  ): Promise<{ readonly ok: boolean }> {
    const { root, abs, rel } = this.resolveInsideWorkspace(cwd, relPath);
    if (!rel || rel === ".") {
      throw new Error("Cannot delete workspace root.");
    }
    if (rel === ".git" || rel.startsWith(".git/")) {
      throw new Error("Deleting .git metadata is blocked.");
    }
    await fs.promises.rm(abs, { recursive: true, force: false });
    this.contextWalkCache.delete(root);
    return { ok: true };
  }

  async detectExternalEditors(): Promise<{
    readonly editors: readonly DetectedExternalEditor[];
    readonly preferred: ExternalEditorId;
  }> {
    const now = Date.now();
    if (!this.editorCache || this.editorCache.expiresAt <= now) {
      const isWin = process.platform === "win32";
      const localAppData = process.env["LOCALAPPDATA"] ?? "";

      const probeExecutable = async (candidates: readonly string[]): Promise<string | undefined> => {
        for (const cand of candidates) {
          if (!cand) continue;
          if (path.isAbsolute(cand)) {
            if (fs.existsSync(cand)) return cand;
            continue;
          }
          const ok = await new Promise<boolean>((resolve) => {
            execFile(
              isWin ? "where.exe" : "which",
              [cand],
              { windowsHide: true, timeout: 1500 },
              (err) => resolve(!err),
            );
          });
          if (ok) return cand;
        }
        return undefined;
      };

      const [zedExe, vscodeExe] = await Promise.all([
        probeExecutable(
          isWin
            ? [
                "zed.exe",
                "zed",
                localAppData ? path.join(localAppData, "Programs", "Zed", "Zed.exe") : "",
                localAppData ? path.join(localAppData, "Zed", "Zed.exe") : "",
              ]
            : ["zed", "/Applications/Zed.app/Contents/MacOS/cli"],
        ),
        probeExecutable(
          isWin
            ? [
                "code.cmd",
                "code",
                localAppData
                  ? path.join(localAppData, "Programs", "Microsoft VS Code", "bin", "code.cmd")
                  : "",
              ]
            : [
                "code",
                "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
              ],
        ),
      ]);

      const detected: DetectedExternalEditor[] = [
        {
          id: "zed",
          label: "Zed",
          available: Boolean(zedExe),
          ...(zedExe ? { executable: zedExe } : {}),
        },
        {
          id: "vscode",
          label: "VS Code",
          available: Boolean(vscodeExe),
          ...(vscodeExe ? { executable: vscodeExe } : {}),
        },
        {
          id: "system",
          label: "System Default",
          available: true,
        },
      ];
      this.editorCache = { expiresAt: now + 30_000, editors: detected };
    }

    const configured = this.settings.appearance.preferredExternalEditor;
    const zedAvail = this.editorCache.editors.find((e) => e.id === "zed")?.available;
    const vscodeAvail = this.editorCache.editors.find((e) => e.id === "vscode")?.available;
    const preferred: ExternalEditorId =
      configured ??
      (zedAvail ? "zed" : vscodeAvail ? "vscode" : "system");

    return { editors: this.editorCache.editors, preferred };
  }

  async openInExternalEditor(opts: {
    readonly cwd: string;
    readonly filePath: string;
    readonly line?: number;
    readonly editor?: ExternalEditorId;
    readonly fallbackOpen: (absPath: string) => Promise<void>;
  }): Promise<{ readonly ok: boolean; readonly openedWith: ExternalEditorId }> {
    const abs = path.resolve(opts.cwd, opts.filePath);
    if (!fs.existsSync(abs)) {
      throw new Error(`Path does not exist: ${abs}`);
    }
    const { editors, preferred } = await this.detectExternalEditors();
    const targetId = opts.editor ?? preferred;
    const gotoSpec = opts.line && opts.line > 0 ? `${abs}:${opts.line}` : abs;

    const tryLaunch = async (id: "zed" | "vscode"): Promise<boolean> => {
      const entry = editors.find((e) => e.id === id);
      const bin = entry?.executable ?? (id === "zed" ? "zed" : process.platform === "win32" ? "code.cmd" : "code");
      const args = id === "zed" ? [gotoSpec] : ["-g", gotoSpec];
      return await new Promise<boolean>((resolve) => {
        execFile(bin, args, { windowsHide: true, timeout: 2800 }, (err) => resolve(!err));
      });
    };

    if (targetId === "zed" && (await tryLaunch("zed"))) {
      return { ok: true, openedWith: "zed" };
    }
    if (targetId === "vscode" && (await tryLaunch("vscode"))) {
      return { ok: true, openedWith: "vscode" };
    }
    if (targetId !== "system") {
      // Secondary fallback between Zed and VS Code before OS default handler
      const alt = targetId === "zed" ? "vscode" : "zed";
      if (await tryLaunch(alt)) {
        return { ok: true, openedWith: alt };
      }
    }

    await opts.fallbackOpen(abs);
    return { ok: true, openedWith: "system" };
  }

  // -------------------------------------------------------------------------
  // Swarm Overview Reader (plan.json / members.json / board.jsonl)
  // -------------------------------------------------------------------------

  private readonly swarmBoard = new SwarmBoardReader();

  private swarmDirectory(root: string, scope?: string): string {
    const base = path.join(root, ".zenshi", "swarm");
    return scope && /^[a-f0-9]{64}$/.test(scope) ? path.join(base, "sessions", scope) : base;
  }

  readSwarmBoard(cwd: string, request: SwarmBoardPageRequest, scope?: string) {
    return this.swarmBoard.read(path.join(this.swarmDirectory(cwd, scope), "board.jsonl"), request);
  }

  getSwarmOverview(cwd?: string, scope?: string): SwarmOverviewSnapshot {
    const root = path.resolve(cwd ?? this.projects[0]?.path ?? process.cwd());
    const swarmDir = this.swarmDirectory(root, scope);

    const planPath = path.join(swarmDir, "plan.json");
    const membersPath = path.join(swarmDir, "members.json");
    const boardPath = path.join(swarmDir, "board.jsonl");

    const readTextCapped = (filePath: string): string => {
      if (!fs.existsSync(filePath)) return "";
      try {
        const raw = fs.readFileSync(filePath, "utf8");
        return raw.length > 65_536 ? `${raw.slice(0, 65_536)}\n… (truncated)` : raw;
      } catch {
        return "";
      }
    };

    const planRawText = readTextCapped(planPath);
    const membersRawText = readTextCapped(membersPath);
    const page = this.swarmBoard.read(boardPath);
    const { messages } = page;

    const planRaw = readJsonSafe<Record<string, unknown>>(planPath);
    const membersRaw = readJsonSafe<Record<string, unknown>>(membersPath);
    const runtime = readJsonSafe<Record<string, unknown>>(path.join(swarmDir, "runtime.json"));
    const ownedRuntime = runtime?.sessionId && runtime.sessionId === membersRaw?.sessionId ? runtime : undefined;

    const members: SwarmMemberItem[] = [];
    const rawMembersContainer = membersRaw ? membersRaw["members"] : undefined;
    const rawMemberEntries: readonly unknown[] = Array.isArray(rawMembersContainer)
      ? rawMembersContainer
      : rawMembersContainer && typeof rawMembersContainer === "object"
        ? Object.values(rawMembersContainer as Record<string, unknown>)
        : [];
    for (const item of rawMemberEntries) {
      if (typeof item !== "object" || item === null) continue;
      const m = item as Record<string, unknown>;
      const stateRaw = m["state"] ?? m["status"];
      const state =
        stateRaw === "working" ||
        stateRaw === "waiting" ||
        stateRaw === "stopped" ||
        stateRaw === "frozen" ||
        stateRaw === "killed"
          ? stateRaw
          : "waiting";
      const modeRaw = m["workspaceMode"];
      const workspaceMode =
        modeRaw === "inherit" || modeRaw === "share" || modeRaw === "branch"
          ? modeRaw
          : "inherit";
      const branchVal =
        typeof m["branchName"] === "string"
          ? m["branchName"]
          : typeof m["branch"] === "string"
            ? m["branch"]
            : undefined;
      const parsedUpdatedAt =
        typeof m["updatedAt"] === "string" ? Date.parse(m["updatedAt"]) : Number.NaN;
      const lastSeenAt =
        typeof m["lastSeenAt"] === "number"
          ? m["lastSeenAt"]
          : Number.isFinite(parsedUpdatedAt)
            ? parsedUpdatedAt
            : Date.now();
      const summaryVal =
        typeof m["brief"] === "string"
          ? m["brief"]
          : typeof m["taskSummary"] === "string"
            ? m["taskSummary"]
            : undefined;
      const memberChannels = Array.isArray(m["channels"])
        ? (m["channels"] as unknown[]).filter((c): c is string => typeof c === "string")
        : undefined;
      const rawName = typeof m["name"] === "string" ? m["name"] : "worker";
      // Reports belong to assignments, not to the lifetime of a worker. The runtime
      // reconciles orphans at initialization and owns all roster state transitions.
      members.push({
        name: rawName,
        role: typeof m["role"] === "string" ? m["role"] : "agent",
        model: m["modelSource"] === "main" ? "inherit" : typeof m["model"] === "string" ? m["model"] : "default",
        ...(m["modelSource"] === "main" || m["modelSource"] === "fixed" || m["modelSource"] === "default"
          ? { modelSource: m["modelSource"] }
          : rawName === "coordinator" ? { modelSource: "default" as const } : {}),
        ...(m["reasoningEffort"] === "none" || m["reasoningEffort"] === "low" || m["reasoningEffort"] === "medium" ||
            m["reasoningEffort"] === "high" || m["reasoningEffort"] === "xhigh" || m["reasoningEffort"] === "max"
          ? { reasoningEffort: m["reasoningEffort"] } : {}),
        state,
        workspaceMode,
        ...(branchVal ? { branch: branchVal } : {}),
        ...(typeof m["group"] === "string" ? { group: m["group"] } : {}),
        ...(typeof m["addedBy"] === "string" ? { addedBy: m["addedBy"] } : {}),
        ...(typeof m["forkedFrom"] === "string" ? { forkedFrom: m["forkedFrom"] } : {}),
        ...(memberChannels && memberChannels.length > 0 ? { channels: memberChannels } : {}),
        lastSeenAt,
        ...(summaryVal ? { taskSummary: summaryVal } : {}),
      });
    }

    // Older, unversioned boards could leave the lead running indefinitely. Only
    // reconcile a legacy lead when a later report closed the last worker's task.
    if (!membersRaw?.["schemaVersion"] && !membersRaw?.["sessionId"] && !planRaw?.["sessionId"]) {
      const lead = members.findIndex((m) => m.name === "coordinator" && m.state === "working");
      const last = messages.at(-1);
      if (lead >= 0 && last && last.agent !== "coordinator" &&
          (last.kind === "done" || last.kind === "stall" || /\[(?:done|stall)\]/i.test(last.text)) &&
          Date.parse(last.timestamp) > members[lead]!.lastSeenAt &&
          !members.some((m) => m.name !== "coordinator" && m.state === "working")) {
        members[lead] = { ...members[lead]!, state: "waiting" };
      }
    }

    const threads: SwarmPlanThreadItem[] = [];
    const screenshots: SwarmScreenshotItem[] = [];
    let goal =
      membersRaw && typeof membersRaw["title"] === "string" ? membersRaw["title"] : "";
    if (planRaw) {
      const goalObj = planRaw["goal"];
      if (typeof goalObj === "string") goal = goalObj;
      else if (typeof goalObj === "object" && goalObj !== null && typeof (goalObj as Record<string, unknown>)["title"] === "string") {
        goal = (goalObj as Record<string, unknown>)["title"] as string;
      }
      if (Array.isArray(planRaw["threads"])) {
        for (const t of planRaw["threads"]) {
          if (typeof t !== "object" || t === null) continue;
          const tr = t as Record<string, unknown>;
          const tasksRaw = Array.isArray(tr["tasks"]) ? tr["tasks"] : [];
          threads.push({
            id: typeof tr["id"] === "string" ? tr["id"] : `thread-${threads.length + 1}`,
            title: typeof tr["title"] === "string" ? tr["title"] : "Workstream",
            status:
              tr["status"] === "done" || tr["status"] === "blocked" ? tr["status"] : "active",
            tasks: tasksRaw
              .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
              .map((tk, idx) => ({
                id: typeof tk["id"] === "string" ? tk["id"] : `task-${idx + 1}`,
                title: typeof tk["title"] === "string" ? tk["title"] : "Task",
                status:
                  tk["status"] === "done" ||
                  tk["status"] === "in_progress" ||
                  tk["status"] === "blocked"
                    ? tk["status"]
                    : "pending",
                ...(typeof tk["owner"] === "string" ? { owner: tk["owner"] } : {}),
              })),
          });
        }
      }
      if (Array.isArray(planRaw["screenshots"])) {
        for (const s of planRaw["screenshots"]) {
          if (typeof s !== "object" || s === null) continue;
          const sr = s as Record<string, unknown>;
          screenshots.push({
            id: typeof sr["id"] === "string" ? sr["id"] : `shot-${screenshots.length + 1}`,
            title: typeof sr["title"] === "string" ? sr["title"] : "Capture",
            path: typeof sr["path"] === "string" ? sr["path"] : "",
            capturedAt: typeof sr["capturedAt"] === "number" ? sr["capturedAt"] : Date.now(),
            author: typeof sr["author"] === "string" ? sr["author"] : "worker",
          });
        }
      }
    }

    const active = members.some((m) => m.state === "working");
    const hasSwarmData = members.length > 0 || messages.length > 0 || threads.length > 0;
    if (hasSwarmData && !goal.trim()) {
      const workerWithBrief = members.find(
        (m) => m.name.toLowerCase() !== "coordinator" && m.taskSummary && m.taskSummary.trim(),
      );
      if (workerWithBrief?.taskSummary) {
        goal = workerWithBrief.taskSummary.trim();
      }
    }
    const channels: {
      readonly name: string;
      readonly topic?: string;
      readonly archived?: boolean;
      readonly subscribers: readonly string[];
    }[] = [];
    const rawChannelsContainer = membersRaw ? membersRaw["channels"] : undefined;
    if (rawChannelsContainer && typeof rawChannelsContainer === "object") {
      for (const val of Object.values(rawChannelsContainer as Record<string, unknown>)) {
        if (typeof val !== "object" || val === null) continue;
        const ch = val as Record<string, unknown>;
        if (typeof ch["name"] !== "string") continue;
        channels.push({
          name: ch["name"],
          ...(typeof ch["topic"] === "string" ? { topic: ch["topic"] } : {}),
          ...(typeof ch["archived"] === "boolean" ? { archived: ch["archived"] } : {}),
          subscribers: Array.isArray(ch["subscribers"])
            ? (ch["subscribers"] as unknown[]).filter((s): s is string => typeof s === "string")
            : [],
        });
      }
    }

    const frozen = members.some((m) => m.state === "frozen");
    return {
      active,
      ...(frozen || ownedRuntime?.paused === true ? { paused: true,
        pendingCount: typeof ownedRuntime?.pendingCount === "number" ? Math.max(0, ownedRuntime.pendingCount) : 0 }
        : !active && ownedRuntime?.discarded === true && ownedRuntime.pendingCount === 0
          ? { discarded: true, paused: false, pendingCount: 0 } : {}),
      goal,
      cwd: root,
      ...(typeof planRaw?.["sessionId"] === "string" && planRaw["sessionId"].trim().length > 0
        ? { sessionId: planRaw["sessionId"].trim() }
        : typeof membersRaw?.["sessionId"] === "string" && membersRaw["sessionId"].trim().length > 0
          ? { sessionId: membersRaw["sessionId"].trim() }
          : {}),
      updatedAt: Date.now(),
      threads,
      members,
      messages,
      boardTotal: page.total,
      ...(page.before !== undefined ? { boardBefore: page.before } : {}),
      ...(page.channels ? { boardChannels: page.channels } : {}),
      screenshots,
      ...(channels.length > 0 ? { channels } : {}),
      rawFiles: {
        membersJson: membersRawText,
        boardJsonl: page.raw,
        planJson: planRawText,
      },
    };
  }

  // -------------------------------------------------------------------------
  // Scheduled Tasks Persistence
  // -------------------------------------------------------------------------

  listScheduledTasks(): readonly ScheduledTaskItem[] {
    return this.scheduledTasks;
  }

  createScheduledTask(input: {
    readonly name: string;
    readonly prompt: string;
    readonly kind: "cron" | "once";
    readonly cronExpression?: string;
    readonly runAt?: number;
    readonly projectId?: string;
  }): ScheduledTaskItem {
    const computedNext =
      input.kind === "cron" && input.cronExpression
        ? estimateNextCronTimestamp(input.cronExpression, Date.now())
        : (input.runAt ?? Date.now() + 3_600_000);
    const task: ScheduledTaskItem = {
      id: `sched-${crypto.randomUUID().slice(0, 8)}`,
      name: input.name.trim() || "Scheduled Task",
      prompt: input.prompt.trim(),
      kind: input.kind,
      ...(input.cronExpression ? { cronExpression: input.cronExpression } : {}),
      ...(input.runAt !== undefined ? { runAt: input.runAt } : {}),
      enabled: true,
      status: "active",
      nextRunAt: computedNext,
      runCount: 0,
      ...(input.projectId ? { projectId: input.projectId } : {}),
    };
    this.scheduledTasks = [task, ...this.scheduledTasks];
    writeJsonAtomic(this.scheduledFile, this.scheduledTasks);
    return task;
  }

  toggleScheduledTask(id: string, enabled: boolean): ScheduledTaskItem {
    let updated: ScheduledTaskItem | null = null;
    this.scheduledTasks = this.scheduledTasks.map((task) => {
      if (task.id !== id) return task;
      const nextRunAt =
        enabled && task.kind === "cron" && task.cronExpression
          ? estimateNextCronTimestamp(task.cronExpression, Date.now())
          : task.nextRunAt;
      updated = {
        ...task,
        enabled,
        status: enabled ? "active" : "paused",
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
      };
      return updated;
    });
    if (!updated) throw new Error(`Unknown scheduled task "${id}".`);
    writeJsonAtomic(this.scheduledFile, this.scheduledTasks);
    return updated;
  }

  listDueScheduledTasks(nowMs = Date.now()): readonly ScheduledTaskItem[] {
    return this.scheduledTasks.filter(
      (t) =>
        t.enabled &&
        t.status === "active" &&
        t.nextRunAt !== undefined &&
        t.nextRunAt <= nowMs,
    );
  }

  recordScheduledTaskExecution(
    id: string,
    outcome: NonNullable<ScheduledTaskItem["lastStatus"]>,
    ranAt = Date.now(),
  ): ScheduledTaskItem {
    let updated: ScheduledTaskItem | null = null;
    this.scheduledTasks = this.scheduledTasks.map((task) => {
      if (task.id !== id) return task;
      const isOnce = task.kind === "once";
      const nextRunAt =
        !isOnce && task.cronExpression
          ? estimateNextCronTimestamp(task.cronExpression, ranAt)
          : undefined;
      updated = {
        ...task,
        lastRunAt: ranAt,
        lastStatus: outcome,
        runCount: task.runCount + 1,
        enabled: isOnce ? false : task.enabled,
        status: !isOnce ? task.status : outcome === "success" ? "completed" : outcome === "stopped" ? "paused" : "failed",
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
      };
      return updated;
    });
    if (!updated) throw new Error(`Unknown scheduled task "${id}".`);
    writeJsonAtomic(this.scheduledFile, this.scheduledTasks);
    return updated;
  }

  runScheduledTaskNow(id: string): ScheduledTaskItem {
    return this.recordScheduledTaskExecution(id, "success", Date.now());
  }

  deleteScheduledTask(id: string): boolean {
    const before = this.scheduledTasks.length;
    this.scheduledTasks = this.scheduledTasks.filter((t) => t.id !== id);
    if (this.scheduledTasks.length === before) return false;
    writeJsonAtomic(this.scheduledFile, this.scheduledTasks);
    return true;
  }

  updateScheduledTask(
    id: string,
    patch: {
      readonly name?: string;
      readonly prompt?: string;
      readonly kind?: "cron" | "once";
      readonly cronExpression?: string;
      readonly runAt?: number;
      readonly projectId?: string | null;
    },
  ): ScheduledTaskItem {
    let updated: ScheduledTaskItem | null = null;
    this.scheduledTasks = this.scheduledTasks.map((task) => {
      if (task.id !== id) return task;
      const nextKind = patch.kind ?? task.kind;
      const nextCron =
        patch.cronExpression !== undefined
          ? patch.cronExpression.trim()
          : task.cronExpression;
      const nextRunAt =
        nextKind === "once"
          ? (patch.runAt ?? task.runAt ?? Date.now() + 3_600_000)
          : task.enabled && nextCron
            ? estimateNextCronTimestamp(nextCron, Date.now())
            : task.nextRunAt;
      const nextProjectId =
        patch.projectId === null || patch.projectId === ""
          ? undefined
          : (patch.projectId ?? task.projectId);
      const { projectId: _omitProj, cronExpression: _omitCron, runAt: _omitRunAt, ...restTask } =
        task;
      updated = {
        ...restTask,
        kind: nextKind,
        ...(patch.name !== undefined && patch.name.trim() ? { name: patch.name.trim() } : {}),
        ...(patch.prompt !== undefined && patch.prompt.trim()
          ? { prompt: patch.prompt.trim() }
          : {}),
        ...(nextKind === "cron" && nextCron ? { cronExpression: nextCron } : {}),
        ...(nextKind === "once" && nextRunAt !== undefined ? { runAt: nextRunAt } : {}),
        ...(nextRunAt !== undefined ? { nextRunAt } : {}),
        ...(nextProjectId ? { projectId: nextProjectId } : {}),
      };
      return updated;
    });
    if (!updated) throw new Error(`Unknown scheduled task "${id}".`);
    writeJsonAtomic(this.scheduledFile, this.scheduledTasks);
    return updated;
  }

  // -------------------------------------------------------------------------
  // Plugins, Skills, Agents & MCP Catalog
  // -------------------------------------------------------------------------

  listPlugins(cwd?: string): readonly PluginCatalogItem[] {
    const isRegistryInstalled = (id: string) =>
      Object.prototype.hasOwnProperty.call(this.pluginEnabledMap, id);

    const builtins: PluginCatalogItem[] = [
      {
        id: "zenshi.bundle.swarm",
        name: "Swarm Coordinator",
        version: "0.1.0",
        description: "Multi-agent message board, plan tracking, and Git worktree isolation.",
        descriptionZh: "多智能体消息看板、并行任务编排与 Git Worktree 隔离工作流。",
        category: "plugin",
        shelf: "featured",
        hasAuxPanel: true,
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.bundle.swarm"] ?? true,
        verifiedSignature: true,
        source: "builtin",
        capabilities: ["swarm.board", "git.worktree"],
      },
      {
        id: "zenshi.bundle.scheduler",
        name: "Cron & Timer Scheduler",
        version: "0.1.0",
        description: "Persistent 5-field cron schedules and one-shot background runs.",
        descriptionZh: "持久化五段式 Cron 定时调度与后台自动化提示词执行引擎。",
        category: "plugin",
        shelf: "productivity",
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.bundle.scheduler"] ?? true,
        verifiedSignature: true,
        source: "builtin",
        capabilities: ["scheduler.cron"],
      },
      {
        id: "zenshi.bundle.ui-slop-linter",
        name: "UI Craft & Slop Gate",
        version: "0.1.0",
        description: "20-rule anti-slop AST linter and WCAG 2.2 AA contrast verifier.",
        descriptionZh: "20 条反粗糙设计 AST 静态门禁与 WCAG 2.2 AA 对比度校验面板。",
        category: "plugin",
        shelf: "developer-tools",
        hasAuxPanel: true,
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.bundle.ui-slop-linter"] ?? true,
        verifiedSignature: true,
        source: "builtin",
        capabilities: ["lint.ui", "tokens.wcag"],
      },
      {
        id: "zenshi.bundle.search",
        name: "Workspace Search & Glob",
        version: "0.1.0",
        description: "Gitignore-aware ripgrep and glob indexing for repositories.",
        descriptionZh: "遵循 .gitignore 的高速代码库全文检索与文件路径索引引擎。",
        category: "plugin",
        shelf: "developer-tools",
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.bundle.search"] ?? true,
        verifiedSignature: true,
        source: "builtin",
        capabilities: ["search.grep", "search.glob"],
      },
      {
        id: "zenshi.bundle.sandbox",
        name: "Command Policy Sandbox",
        version: "0.1.0",
        description: "AST command guard and workspace path restriction hooks.",
        descriptionZh: "命令语法树安全守卫、高危操作拦截与工作区路径边界沙箱。",
        category: "plugin",
        shelf: "developer-tools",
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.bundle.sandbox"] ?? true,
        verifiedSignature: true,
        source: "builtin",
        capabilities: ["guard.exec"],
      },
      {
        id: "zenshi.skill.ui-craft",
        name: "zenshi-ui-craft",
        version: "0.1.0",
        description: "Progressive-disclosure UI craftsmanship protocol and token workflow.",
        descriptionZh: "渐进式前端设计规范、语义 Token 约束与无障碍交互打磨技能。",
        category: "skill",
        shelf: "developer-tools",
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.skill.ui-craft"] ?? true,
        verifiedSignature: true,
        source: "builtin",
      },
      {
        id: "zenshi.skill.grill-me",
        name: "grill-me",
        version: "0.1.0",
        description: "Structured ambiguity resolution before implementation.",
        descriptionZh: "在编码实现前通过结构化追问快速对齐架构决策与边界条件。",
        category: "skill",
        shelf: "productivity",
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.skill.grill-me"] ?? true,
        verifiedSignature: true,
        source: "builtin",
      },
      {
        id: "zenshi.agent.reviewer",
        name: "Security & Diff Reviewer",
        version: "0.1.0",
        description: "Read-only verification agent checking regressions, typing, and security.",
        descriptionZh: "只读代码审查子智能体，专注检测回归缺陷、类型断裂与安全边界。",
        category: "agent",
        shelf: "developer-tools",
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.agent.reviewer"] ?? true,
        verifiedSignature: true,
        source: "builtin",
      },
      {
        id: "zenshi.mcp.filesystem",
        name: "MCP Client Bridge",
        version: "0.1.0",
        description: "Stdio and SSE Model Context Protocol tool bridge with isolated views.",
        descriptionZh: "支持 Stdio 与 Streamable HTTP 的 MCP 工具桥接器与隔离视图容器。",
        category: "mcp",
        shelf: "developer-tools",
        hasAuxPanel: true,
        author: "Zenshi",
        installed: true,
        enabled: this.pluginEnabledMap["zenshi.mcp.filesystem"] ?? true,
        verifiedSignature: true,
        source: "builtin",
        capabilities: ["mcp.stdio", "mcp.sse"],
      },
      // Curated Marketplace Catalog Shelves
      {
        id: "zenshi.registry.github-workflow",
        name: "GitHub PR & Actions",
        version: "1.4.0",
        description: "Review pull requests, triage issues, and inspect CI workflow logs.",
        descriptionZh: "审查 Pull Request、分流 Issue 并在对话内诊断 GitHub Actions 构建日志。",
        category: "plugin",
        shelf: "featured",
        hasAuxPanel: true,
        author: "Zenshi Official",
        installed: isRegistryInstalled("zenshi.registry.github-workflow"),
        enabled: this.pluginEnabledMap["zenshi.registry.github-workflow"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["github.pulls", "github.actions", "mcp.http"],
      },
      {
        id: "zenshi.registry.chrome-devtools",
        name: "Chrome DevTools & Trace",
        version: "1.3.2",
        description: "Live DOM inspection, console capture, network waterfall, and performance profiling.",
        descriptionZh: "实时 DOM 检查、控制台抓取、网络瀑布流与页面性能火焰图分析。",
        category: "plugin",
        shelf: "featured",
        hasAuxPanel: true,
        author: "Zenshi Official",
        installed: isRegistryInstalled("zenshi.registry.chrome-devtools"),
        enabled: this.pluginEnabledMap["zenshi.registry.chrome-devtools"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["cdp.dom", "cdp.network", "cdp.performance"],
      },
      {
        id: "zenshi.registry.context7-docs",
        name: "Context7 Live Docs",
        version: "1.1.5",
        description: "Version-pinned framework documentation and SDK API reference lookup.",
        descriptionZh: "按版本精确检索最新框架官方文档与 SDK API 参考，消除过时接口幻觉。",
        category: "mcp",
        shelf: "developer-tools",
        hasAuxPanel: true,
        author: "Partners",
        installed: isRegistryInstalled("zenshi.registry.context7-docs"),
        enabled: this.pluginEnabledMap["zenshi.registry.context7-docs"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["docs.search", "mcp.http"],
      },
      {
        id: "zenshi.registry.postgres-inspector",
        name: "Postgres Schema Inspector",
        version: "1.2.0",
        description: "Read-only schema visualization and query plan explorer.",
        descriptionZh: "只读 PostgreSQL 表结构拓扑可视化与 EXPLAIN 查询执行计划分析面板。",
        category: "mcp",
        shelf: "developer-tools",
        hasAuxPanel: true,
        author: "Zenshi",
        installed: isRegistryInstalled("zenshi.registry.postgres-inspector"),
        enabled: this.pluginEnabledMap["zenshi.registry.postgres-inspector"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["sql.schema", "sql.explain"],
      },
      {
        id: "zenshi.registry.supabase",
        name: "Supabase Platform",
        version: "1.2.4",
        description: "Manage Postgres migrations, Edge Functions, RLS policies, and Auth schemas.",
        descriptionZh: "管理 Supabase 数据库迁移、Edge Functions、RLS 权限策略与存储桶。",
        category: "plugin",
        shelf: "cloud-deploy",
        author: "Partners",
        installed: isRegistryInstalled("zenshi.registry.supabase"),
        enabled: this.pluginEnabledMap["zenshi.registry.supabase"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["db.migrations", "edge.functions"],
      },
      {
        id: "zenshi.registry.cloudflare-workers",
        name: "Cloudflare Workers & D1",
        version: "1.1.8",
        description: "Deploy Workers, inspect KV/D1/R2 bindings, and stream edge tail logs.",
        descriptionZh: "部署 Cloudflare Workers、检查 KV/D1/R2 绑定并实时订阅边缘日志流。",
        category: "plugin",
        shelf: "cloud-deploy",
        author: "Partners",
        installed: isRegistryInstalled("zenshi.registry.cloudflare-workers"),
        enabled: this.pluginEnabledMap["zenshi.registry.cloudflare-workers"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["workers.deploy", "d1.query"],
      },
      {
        id: "zenshi.registry.exa-research",
        name: "Exa Deep Web Research",
        version: "1.0.9",
        description: "Semantic code, paper, and technical documentation search across the live web.",
        descriptionZh: "面向技术文档、开源代码与学术论文的高精度语义网页深度检索。",
        category: "mcp",
        shelf: "research-browser",
        hasAuxPanel: true,
        author: "Partners",
        installed: isRegistryInstalled("zenshi.registry.exa-research"),
        enabled: this.pluginEnabledMap["zenshi.registry.exa-research"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["web.semantic", "web.contents"],
      },
      {
        id: "zenshi.registry.architecture-diagram",
        name: "System Architecture Diagrammer",
        version: "1.0.4",
        description: "Generate interactive Mermaid & SVG system topology diagrams from repository graphs.",
        descriptionZh: "从仓库依赖图自动生成可交互 Mermaid 与 SVG 系统架构拓扑面板。",
        category: "skill",
        shelf: "research-browser",
        hasAuxPanel: true,
        author: "Zenshi Official",
        installed: isRegistryInstalled("zenshi.registry.architecture-diagram"),
        enabled: this.pluginEnabledMap["zenshi.registry.architecture-diagram"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["diagram.mermaid"],
      },
      {
        id: "zenshi.registry.linear-tracker",
        name: "Linear Project Sync",
        version: "1.2.1",
        description: "Link issues, update sprint cycles, and draft implementation specs from tickets.",
        descriptionZh: "同步 Linear 迭代任务、关联代码分支并从工单直接生成技术实现方案。",
        category: "plugin",
        shelf: "productivity",
        author: "Partners",
        installed: isRegistryInstalled("zenshi.registry.linear-tracker"),
        enabled: this.pluginEnabledMap["zenshi.registry.linear-tracker"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["issues.read", "issues.write"],
      },
      {
        id: "zenshi.registry.obsidian-vault",
        name: "Obsidian Local Vault",
        version: "1.1.0",
        description: "Read, backlink, and structure local Markdown knowledge vaults and canvases.",
        descriptionZh: "读写本地 Obsidian Markdown 知识库、双向链接图谱与 Canvas 白板。",
        category: "plugin",
        shelf: "productivity",
        author: "Partners",
        installed: isRegistryInstalled("zenshi.registry.obsidian-vault"),
        enabled: this.pluginEnabledMap["zenshi.registry.obsidian-vault"] ?? false,
        verifiedSignature: true,
        source: "registry",
        capabilities: ["vault.markdown", "vault.canvas"],
      },
    ];

    const listings = marketplaceListings(this.marketplacePlugins, this.discoveredTopicPlugins);
    const matches = matchMarketplaceInstalls(listings, this.customLocalPlugins);
    const claimed = new Set([...matches.values()].map((entry) => entry.id));
    const discoveredOnDisk = this.discoverDiskExtensions(cwd);
    const hydratedBuiltins = builtins.map((b) => {
      if (b.category === "skill" && b.source === "builtin") {
        const skill = discoveredOnDisk.find((item) => item.id === b.id);
        if (skill) return { ...skill, ...b };
      }
      const remote = listings.get(b.id);
      if (remote?.installSource !== "curated" || b.source !== "registry") return b;
      return {
        ...b,
        ...remote,
        installed: !remote.installSpec && isRegistryInstalled(b.id),
        enabled: !remote.installSpec && (this.pluginEnabledMap[b.id] ?? b.enabled),
        source: "registry" as const,
      };
    });

    // Read MCP metadata from the current file, never an older cached endpoint.
    const localItems = this.customLocalPlugins.filter((item) => !item.id.startsWith("local.mcp."));
    const localIds = new Set([...localItems, ...discoveredOnDisk].map((item) => item.id));
    const merged = hydratedBuiltins.filter((item) =>
      item.source !== "registry" || (!localIds.has(item.id) && !claimed.has(item.id)));
    const seenIds = new Set(merged.map((item) => item.id));
    for (const remote of listings.values()) {
      if (seenIds.has(remote.id) || localIds.has(remote.id) || claimed.has(remote.id)) continue;
      seenIds.add(remote.id);
      // Downloadable entries need a real copy. Registry recipes without a download install by toggling.
      const installed = !remote.installSpec && remote.installSource !== "github-topic" && isRegistryInstalled(remote.id);
      merged.push({
        ...remote, source: "registry", shelf: remote.shelf ?? "featured", installed,
        enabled: installed && this.pluginEnabledMap[remote.id] === true,
      });
    }
    for (const item of [...localItems, ...discoveredOnDisk]) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        merged.push({
          ...withListing(item, matches.get(item.id)),
          enabled: this.pluginEnabledMap[item.id] ?? item.enabled,
        });
      }
    }
    return merged;
  }

  async syncMarketplaceRegistry(
    overrideUrl?: string,
    options?: { readonly includeCommunity?: boolean },
  ): Promise<{
    readonly syncedCount: number;
    readonly discoveredCount?: number;
    readonly updatedAt: string;
    readonly registryUrl: string;
    readonly fromCache: boolean;
    readonly error?: string;
    readonly plugins: readonly PluginCatalogItem[];
  }> {
    const configured = (overrideUrl ?? this.settings.pluginsRegistry.registryUrl ?? "").trim();
    const registryUrl = configured || DEFAULT_MARKETPLACE_REGISTRY_URL;
    try {
      const fetched = await fetchCuratedMarketplaceIndex(
        registryUrl,
        this.marketplaceFetch ?? fetch,
      );
      this.marketplacePlugins = [...fetched.plugins];
      this.marketplaceUpdatedAt = fetched.updatedAt;
      writeJsonAtomic(this.marketplaceCacheFile, {
        registryUrl,
        updatedAt: fetched.updatedAt,
        plugins: this.marketplacePlugins,
      });

      let discoveredCount: number | undefined;
      let communityError: string | undefined;
      if (options?.includeCommunity !== false) {
        try {
          const topicRes = await this.discoverCommunityTopicPlugins("zenshi-plugin");
          discoveredCount = topicRes.discoveredCount;
          if (topicRes.fromCache && topicRes.error) {
            communityError = topicRes.error;
          }
        } catch (err) {
          discoveredCount = this.discoveredTopicPlugins.length;
          communityError = err instanceof Error ? err.message : String(err);
        }
      }

      return {
        syncedCount: this.marketplacePlugins.length,
        ...(discoveredCount !== undefined ? { discoveredCount } : {}),
        updatedAt: fetched.updatedAt,
        registryUrl,
        fromCache: false,
        ...(communityError ? { error: communityError } : {}),
        plugins: this.listPlugins(),
      };
    } catch (err) {
      if (this.marketplacePlugins.length > 0) {
        return {
          syncedCount: this.marketplacePlugins.length,
          discoveredCount: this.discoveredTopicPlugins.length,
          updatedAt: this.marketplaceUpdatedAt,
          registryUrl,
          fromCache: true,
          error: err instanceof Error ? err.message : String(err),
          plugins: this.listPlugins(),
        };
      }
      throw err;
    }
  }

  async discoverCommunityTopicPlugins(topic = "zenshi-plugin"): Promise<{
    readonly topic: string;
    readonly discoveredCount: number;
    readonly updatedAt: string;
    readonly fromCache: boolean;
    readonly error?: string;
    readonly plugins: readonly PluginCatalogItem[];
  }> {
    const safeTopic = topic.trim().toLowerCase().replace(/[^a-z0-9-]/g, "") || "zenshi-plugin";
    try {
      const fetched = await fetchGitHubTopicPlugins(safeTopic, this.marketplaceFetch ?? fetch);
      this.discoveredTopicPlugins = [...fetched.plugins];
      this.discoveredTopicUpdatedAt = fetched.updatedAt;
      writeJsonAtomic(this.topicDiscoveryCacheFile, {
        topic: fetched.topic,
        updatedAt: fetched.updatedAt,
        plugins: this.discoveredTopicPlugins,
      });
      return {
        topic: fetched.topic,
        discoveredCount: this.discoveredTopicPlugins.length,
        updatedAt: fetched.updatedAt,
        fromCache: false,
        plugins: this.listPlugins(),
      };
    } catch (err) {
      if (this.discoveredTopicPlugins.length > 0) {
        return {
          topic: safeTopic,
          discoveredCount: this.discoveredTopicPlugins.length,
          updatedAt: this.discoveredTopicUpdatedAt,
          fromCache: true,
          error: err instanceof Error ? err.message : String(err),
          plugins: this.listPlugins(),
        };
      }
      throw err;
    }
  }

  private directoryEnabled(info: PluginDirectory, fallback = true): boolean {
    if (Object.hasOwn(this.pluginEnabledMap, info.id)) return this.pluginEnabledMap[info.id]!;
    const previous = info.legacyIds.map((key) => this.pluginEnabledMap[key]);
    return previous.includes(false) ? false : previous.includes(true) || fallback;
  }

  private directoryMetadata(info: PluginDirectory) {
    const { id, name, version, raw, manifest } = info;
    const author = manifest?.publisher || (typeof raw["author"] === "string" ? raw["author"].trim() : "");
    const capabilities = manifest?.capabilities
      ? [...(manifest.capabilities.required ?? []), ...(manifest.capabilities.optional ?? [])]
      : Array.isArray(raw["capabilities"]) ? raw["capabilities"].filter((c): c is string => typeof c === "string") : [];
    return {
      id, name, version,
      ...(author ? { author } : {}),
      ...(typeof raw["description"] === "string" && raw["description"].trim() ? { description: raw["description"].trim() } : {}),
      ...(typeof raw["repository"] === "string" ? { repository: raw["repository"] } : {}),
      ...(capabilities.length ? { capabilities } : {}),
    };
  }

  private discoverDiskExtensions(cwd?: string): PluginCatalogItem[] {
    const out: PluginCatalogItem[] = [];
    const activeRoot = cwd && cwd !== "." ? cwd : this.projects[0]?.path ?? process.cwd();
    const home = os.homedir();

    discoverSkillsAndRules({
      cwd: activeRoot,
      homeDir: fs.existsSync(home) ? fs.realpathSync.native(home) : home,
      onSkillCandidate: (skill, id, sourcePath) => {
        const layer = skill.sourceLayer;
        const builtin = layer === "builtin";
        const external = layer === "workspace-agents" || layer === "global-agents" ||
          layer === "workspace-declared" || layer === "global-declared";
        const linked = path.relative(sourcePath, skill.filePath) !== "";
        const direct = path.basename(skill.dirPath) === "skills" && path.basename(path.dirname(skill.dirPath)) === ".zenshi";
        out.push({
          id,
          name: skill.name,
          version: "0.1.0",
          description: skill.description,
          ...(builtin && skill.name === "zenshi-development"
            ? { descriptionZh: "Zenshi 插件开发指南、示例、测试与分发。" }
            : {}),
          category: "skill",
          author: builtin ? "Zenshi" : "local",
          installed: true,
          enabled: this.pluginEnabledMap[id] ?? true,
          verifiedSignature: builtin,
          source: builtin ? "builtin" : "local",
          path: skill.filePath,
          skillReadOnly: builtin || external || linked || direct,
          skillSlash: skill.slashCommand ?? null,
          ...(external ? { skillOrigin: layer } : {}),
        });
      },
    });

    // 2. Local .ts / .mjs plugins & extensions
    const pluginRoots = [
      path.join(activeRoot, ".zenshi", "plugins"),
      path.join(activeRoot, ".zenshi", "extensions"),
      path.join(home, ".zenshi", "plugins"),
    ];
    for (const pr of pluginRoots) {
      if (!fs.existsSync(pr)) continue;
      try {
        for (const ent of fs.readdirSync(pr, { withFileTypes: true })) {
          const full = path.join(pr, ent.name);
          if (ent.isFile() && /\.(?:ts|mjs|js)$/.test(ent.name)) {
            const slug = ent.name.replace(/\.(?:ts|mjs|js)$/, "");
            out.push({
              id: `local.ext.${slug}`,
              name: slug,
              version: "0.1.0",
              description: `Local hot-reloadable extension (${ent.name})`,
              category: "plugin",
              author: "local",
              installed: true,
              enabled: true,
              verifiedSignature: false,
              source: "local",
              path: full,
            });
          } else if (ent.isDirectory() && !ent.name.startsWith(".")) {
            try {
              const info = readPluginDirectory(full);
              if (!info) continue;
              out.push({
                description: `Local plugin directory (${ent.name})`,
                author: "local",
                ...this.directoryMetadata(info),
                category: "plugin",
                installed: true,
                enabled: this.directoryEnabled(info),
                verifiedSignature: false,
                source: "local",
                path: full,
              });
            } catch {
              // Invalid entries do not hide other plugins in the same directory.
            }
          }
        }
      } catch {
        // Ignore unreadable directory
      }
    }

    // 3. Managed & Workspace MCP servers (<extensionsDir>/mcp.json, .zenshi/mcp.json, mcp_config.json)
    for (const mcpPath of [
      path.join(activeRoot, "mcp_config.json"),
      path.join(activeRoot, ".zenshi", "mcp.json"),
      path.join(this.extensionsDir, "mcp.json"),
    ]) {
      if (!fs.existsSync(mcpPath)) continue;
      const cfg = readJsonSafe<{ mcpServers?: Record<string, Record<string, unknown>> }>(mcpPath);
      if (cfg?.mcpServers) {
        for (const [serverName, spec] of Object.entries(cfg.mcpServers)) {
          if (serverName.startsWith("registry_") || !spec || typeof spec !== "object") continue;
          out.push({
            id: `local.mcp.${serverName}`,
            name: `MCP: ${serverName}`,
            version: "1.0.0",
            description: mcpDescription(spec),
            category: "mcp",
            hasAuxPanel: true,
            author: mcpPath.startsWith(this.extensionsDir) ? "local" : "workspace",
            installed: true,
            enabled: spec["disabled"] !== true,
            verifiedSignature: false,
            source: "local",
            path: mcpPath,
          });
        }
      }
    }

    return out;
  }

  private syncManagedExtensions(): void {
    try {
      const skillsRoot = path.join(this.extensionsDir, "skills");
      const pluginsRoot = path.join(this.extensionsDir, "plugins");
      fs.mkdirSync(skillsRoot, { recursive: true });
      fs.mkdirSync(pluginsRoot, { recursive: true });

      const registrySkillDefs: Readonly<
        Record<
          string,
          {
            readonly slug: string;
            readonly description: string;
            readonly body: string;
            readonly mcpServer?: { readonly name: string; readonly spec: Record<string, unknown> };
          }
        >
      > = {
        "zenshi.registry.github-workflow": {
          slug: "github-workflow",
          description: "Review pull requests, triage issues, and diagnose GitHub Actions workflow runs.",
          body: [
            "# GitHub PR & Actions Workflow",
            "",
            "## Operational Procedure",
            "1. **Authenticate & Verify Context**: Run `gh auth status` and `gh repo view --json nameWithOwner,defaultBranchRef` before issuing mutations.",
            "2. **Pull Request Audit**: Inspect metadata via `gh pr view <num> --json title,body,files,commits,statusCheckRollup` and full diff via `gh pr diff <num>`.",
            "3. **CI Failure Triage**: Locate failing runs with `gh run list --limit 10` and extract failing step logs via `gh run view <run-id> --log-failed`.",
            "4. **Verification Gate**: Reproduce failing checks locally before pushing fixes; never force-push without explicit user confirmation.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.chrome-devtools": {
          slug: "chrome-devtools",
          description: "Inspect live DOM, console logs, and runtime performance with the built-in browser.",
          body: [
            "# Chrome DevTools & Trace",
            "",
            "## Operational Procedure",
            "1. **Navigate & Snapshot**: Open the target app via `browser` (`action: \"navigate\"`) and capture `@e1..@eN` Set-of-Mark element handles (`action: \"snapshot\"`).",
            "2. **Console & Runtime Errors**: Check captured console warnings/exceptions after initial render and after every interactive click/fill step.",
            "3. **Layout & Responsive Audit**: Switch across `desktop` (1280x800), `tablet` (768x960), and `mobile` (390x844) viewports to verify zero horizontal overflow or clipped controls.",
            "4. **Computed Style Verification**: Inspect computed CSS properties on target refs before modifying stylesheet tokens.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.context7-docs": {
          slug: "context7-docs",
          description: "Lookup version-accurate official framework and SDK documentation.",
          body: [
            "# Context7 Live Docs",
            "",
            "## Operational Procedure",
            "1. **Detect Exact Installed Version**: Read `package.json` / lockfile (`pnpm-lock.yaml`, `Cargo.toml`, `pyproject.toml`) first.",
            "2. **Resolve Library ID**: Query `mcp_registry_context7_resolve_library_id` (or `code_search` / `web_search`) matching the installed major.minor version.",
            "3. **Fetch Authoritative Docs**: Retrieve exact method signatures, configuration schemas, and migration notes before writing integration code.",
            "",
          ].join("\n"),
          mcpServer: {
            name: "context7",
            spec: { url: "https://mcp.context7.com/mcp" },
          },
        },
        "zenshi.registry.postgres-inspector": {
          slug: "postgres-inspector",
          description: "Read-only PostgreSQL schema inspection and EXPLAIN query plan analysis.",
          body: [
            "# Postgres Schema Inspector",
            "",
            "## Operational Procedure",
            "1. **Read-Only Safety**: Wrap diagnostic sessions in `BEGIN READ ONLY;` transactions when connecting via `psql` or database drivers.",
            "2. **Schema & Index Inventory**: Query `information_schema.columns`, `pg_indexes`, and foreign-key constraints before authoring migrations.",
            "3. **Query Plan Verification**: Run `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT)` inside rolled-back transactions to identify sequential scans and missing composite indexes.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.supabase": {
          slug: "supabase-platform",
          description: "Manage Supabase migrations, RLS policies, Edge Functions, and storage schemas.",
          body: [
            "# Supabase Platform",
            "",
            "## Operational Procedure",
            "1. **Migration Discipline**: Inspect `supabase/config.toml` and timestamped SQL files under `supabase/migrations/`; never edit applied production migrations in place.",
            "2. **Row-Level Security Audit**: Ensure every `public` table enables RLS (`ALTER TABLE ... ENABLE ROW LEVEL SECURITY`) with explicit `USING` and `WITH CHECK` policies.",
            "3. **Type & Edge Function Sync**: Regenerate TypeScript database types after schema changes and verify Deno/Web-Standard imports in `supabase/functions/`.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.cloudflare-workers": {
          slug: "cloudflare-workers",
          description: "Develop and deploy Cloudflare Workers, KV, D1, and R2 bindings.",
          body: [
            "# Cloudflare Workers & D1",
            "",
            "## Operational Procedure",
            "1. **Binding Audit**: Read `wrangler.toml` or `wrangler.jsonc` to verify `compatibility_date`, `nodejs_compat`, KV/D1/R2/Durable Object bindings, and `Env` TypeScript types.",
            "2. **Web Standards Runtime**: Prefer `fetch`, `WebCrypto`, `Streams`, and parameterized D1 `.prepare(...).bind(...)` statements; avoid unsupported Node native addons.",
            "3. **Local Verification**: Test locally with `wrangler dev` / Vitest pool workers and dry-run `wrangler deploy --dry-run` before publishing.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.exa-research": {
          slug: "exa-research",
          description: "Semantic web, code, and technical paper search powered by Exa.",
          body: [
            "# Exa Deep Web Research",
            "",
            "## Operational Procedure",
            "1. **Decompose Technical Query**: Split broad questions into targeted API, benchmark, and primary-source queries.",
            "2. **Cross-Verify Primary Sources**: Use `mcp_registry_exa_*`, `web_search`, `code_search`, and `web_fetch` to corroborate claims against official repositories and RFCs.",
            "3. **Citation Hygiene**: Link exact source URLs and note version/date boundaries in research syntheses.",
            "",
          ].join("\n"),
          mcpServer: {
            name: "exa",
            spec: { url: "https://mcp.exa.ai/mcp" },
          },
        },
        "zenshi.registry.architecture-diagram": {
          slug: "architecture-diagram",
          description: "Synthesize verified Mermaid and interactive SVG architecture diagrams.",
          body: [
            "# System Architecture Diagrammer",
            "",
            "## Operational Procedure",
            "1. **Ground in Real Imports**: Trace actual package boundaries, IPC channels, and data stores via `grep` / `glob` before drawing.",
            "2. **Valid Mermaid Syntax**: Use `flowchart TD`/`LR`, `sequenceDiagram`, `stateDiagram-v2`, or `erDiagram`; always double-quote node labels containing parentheses or punctuation (`id[\"RPC Bus (zenshi:rpc)\"]`).",
            "3. **Artifact Presentation**: Emit clean `<zenshi-artifact kind=\"mermaid\" title=\"...\">` blocks or token-themed SVG widgets.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.linear-tracker": {
          slug: "linear-tracker",
          description: "Structure engineering specs, sprint tasks, and branch plans from issue trackers.",
          body: [
            "# Linear Project Sync",
            "",
            "## Operational Procedure",
            "1. **Requirement Extraction**: Distill issue descriptions into explicit scope boundaries, invariants, and testable acceptance criteria.",
            "2. **Codebase Mapping**: Identify affected files, public contracts, and test suites before writing code.",
            "3. **Execution Tracking**: Mirror milestones in `todo_list` and link branch/commit summaries cleanly back to ticket IDs.",
            "",
          ].join("\n"),
        },
        "zenshi.registry.obsidian-vault": {
          slug: "obsidian-vault",
          description: "Read, cross-link, and organize local Obsidian Markdown vaults and JSON Canvas files.",
          body: [
            "# Obsidian Local Vault",
            "",
            "## Operational Procedure",
            "1. **Vault Integrity**: Preserve existing YAML frontmatter (`tags`, `aliases`, `created`), `[[wikilinks]]`, and callout blocks (`> [!NOTE]`).",
            "2. **JSON Canvas Compliance**: Validate `.canvas` files as strict `{ \"nodes\": [...], \"edges\": [...] }` JSON with unique node IDs and non-overlapping coordinates.",
            "3. **Atomic Edits**: Search existing note titles first to avoid duplicate orphan notes.",
            "",
          ].join("\n"),
        },
      };

      const declaredSkillEntries: { path: string }[] = [];
      const mcpFile = path.join(this.extensionsDir, "mcp.json");
      const existingMcp =
        readJsonSafe<{ mcpServers?: Record<string, Record<string, unknown>> }>(mcpFile) ?? {};
      const nextMcpServers: Record<string, Record<string, unknown>> = {};
      for (const [k, v] of Object.entries(existingMcp.mcpServers ?? {})) {
        if (!k.startsWith("registry_")) {
          nextMcpServers[k] = v;
        }
      }

      for (const [pluginId, def] of Object.entries(registrySkillDefs)) {
        const isInstalled = Object.prototype.hasOwnProperty.call(this.pluginEnabledMap, pluginId);
        const isEnabled = this.pluginEnabledMap[pluginId] === true;
        const skillDir = path.join(skillsRoot, def.slug);
        const skillMd = path.join(skillDir, "SKILL.md");
        // A locally created skill may own this slug even when the registry entry is disabled.
        if (this.customLocalPlugins.some((p) => p.category === "skill" && p.path && !path.relative(p.path, skillMd))) continue;
        if (isInstalled && isEnabled) {
          fs.mkdirSync(skillDir, { recursive: true });
          const doc = `---\nname: ${def.slug}\ndescription: ${def.description}\ninvoke: auto\n---\n\n${def.body}`;
          fs.writeFileSync(skillMd, doc, "utf8");
          declaredSkillEntries.push({ path: skillDir });
          if (def.mcpServer) {
            nextMcpServers[`registry_${def.mcpServer.name}`] = def.mcpServer.spec;
          }
        } else if (fs.existsSync(skillDir)) {
          fs.rmSync(skillDir, { recursive: true, force: true });
        }
      }

    // Include user-installed local skills that are enabled
      for (const custom of this.customLocalPlugins) {
        if (custom.category === "skill" && (this.pluginEnabledMap[custom.id] ?? custom.enabled) && custom.path) {
          const skillDir = custom.path.endsWith("SKILL.md") ? path.dirname(custom.path) : custom.path;
          if (fs.existsSync(path.join(skillDir, "SKILL.md"))) {
            declaredSkillEntries.push({ path: skillDir });
          }
        }
      }

      writeJsonAtomic(path.join(this.extensionsDir, "skills.json"), {
        entries: declaredSkillEntries,
      });
      writeJsonAtomic(mcpFile, { mcpServers: nextMcpServers });
    } catch {
      // Never block startup on optional extension sync
    }
  }

  togglePlugin(id: string, enabled: boolean, cwd?: string): PluginCatalogItem {
    const item = this.listPlugins(cwd).find((plugin) => plugin.id === id);
    if (!item) throw new Error(`Unknown plugin "${id}".`);
    if (!item.installed && (item.installSpec || item.installSource === "github-topic")) {
      throw new Error("Please install the plugin from its source before enabling it.");
    }
    if (item.category === "plugin" && item.path) {
      const directory = fs.statSync(item.path, { throwIfNoEntry: false })?.isDirectory()
        ? readPluginDirectory(item.path) : undefined;
      if (directory?.id === id) {
        for (const alias of directory.legacyIds) delete this.pluginEnabledMap[alias];
      }
    }
    this.pluginEnabledMap[id] = enabled;
    writeJsonAtomic(this.pluginsStateFile, this.pluginEnabledMap);
    this.customLocalPlugins = this.customLocalPlugins.map((p) =>
      p.id === id ? { ...p, enabled } : p,
    );
    writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
    this.syncManagedExtensions();
    const found = this.listPlugins(cwd).find((p) => p.id === id);
    if (!found) {
      throw new Error(`Unknown plugin "${id}".`);
    }
    return found;
  }

  uninstallPlugin(id: string, cwd?: string): PluginCatalogItem | null {
    const existing = this.listPlugins(cwd).find((p) => p.id === id);
    if (!existing) {
      throw new Error(`Unknown plugin "${id}".`);
    }
    if (existing.source === "builtin" || existing.skillReadOnly) {
      return this.togglePlugin(id, false, cwd);
    }
    delete this.pluginEnabledMap[id];
    writeJsonAtomic(this.pluginsStateFile, this.pluginEnabledMap);
    if (id.startsWith("local.mcp.") && existing.category === "mcp" && existing.path) {
      const serverName = id.slice("local.mcp.".length);
      const mcpFile = existing.path;
      if (path.relative(path.resolve(mcpFile), fs.realpathSync(mcpFile))) throw new Error("Linked MCP files are read-only.");
      const cfg = readJsonSafe<{ mcpServers?: Record<string, Record<string, unknown>> }>(mcpFile);
      if (cfg?.mcpServers && Object.prototype.hasOwnProperty.call(cfg.mcpServers, serverName)) {
        const nextServers = { ...cfg.mcpServers };
        delete nextServers[serverName];
        writeJsonAtomic(mcpFile, { ...cfg, mcpServers: nextServers });
      }
    }
    if (existing.category === "skill" && existing.path) {
      const skillDir = existing.path.endsWith("SKILL.md")
        ? path.dirname(existing.path)
        : existing.path;
      const inManagedSkills = path.dirname(skillDir) === path.join(this.extensionsDir, "skills");
      const inWorkspaceSkills = path.basename(path.dirname(skillDir)) === "skills" &&
        path.basename(path.dirname(path.dirname(skillDir))) === ".zenshi" &&
        !skillDir.split(path.sep).includes(".agents");
      if ((inManagedSkills || inWorkspaceSkills) && fs.existsSync(skillDir) &&
          !path.relative(skillDir, fs.realpathSync(skillDir))) {
        try {
          fs.rmSync(skillDir, { recursive: true, force: true });
        } catch {
          // Best-effort cleanup
        }
      }
    }
    if (existing.category === "plugin" && existing.path && this.customLocalPlugins.some((p) => p.id === id)) {
      if (existing.developmentLink) {
        const dirs = this.settings.pluginsRegistry.localPluginDirs.filter((dir) => dir !== existing.path);
        this.updateSettings({ pluginsRegistry: { ...this.settings.pluginsRegistry, localPluginDirs: dirs } });
      } else if (path.dirname(path.resolve(existing.path)) === path.join(this.extensionsDir, "plugins")) {
        fs.rmSync(existing.path, { recursive: true, force: true });
      }
    }
    this.customLocalPlugins = this.customLocalPlugins.filter((p) => p.id !== id);
    writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
    this.syncManagedExtensions();
    return this.listPlugins(cwd).find((p) => p.id === id) ?? null;
  }

  private resolveLocalPluginIcon(
    baseDir: string,
    manifest: Record<string, unknown>,
  ): { readonly iconUrl?: string; readonly iconEmoji?: string } {
    return resolveLocalPluginIconAsset(baseDir, manifest);
  }

  installLocalPlugin(pluginPath: string, kind?: "plugin" | "skill" | "mcp"): PluginCatalogItem {
    return this.installPluginCopy(pluginPath, kind);
  }

  private installPluginCopy(
    pluginPath: string,
    kind?: "plugin" | "skill" | "mcp",
    origin?: { spec: NonNullable<PluginCatalogItem["installSpec"]>; listing?: PluginCatalogItem },
  ): PluginCatalogItem {
    const save = (item: PluginCatalogItem) => {
      const spec = origin?.spec;
      const github = spec?.sourceKind === "github" ? spec.spec : undefined;
      const saved: InstalledPlugin = {
        ...item,
        installationId: crypto.randomUUID(),
        installSource: origin?.listing?.installSource ?? spec?.sourceKind ?? "local",
        ...(origin?.listing ? { catalogId: origin.listing.id } : {}),
        ...(spec ? { installSpec: spec } : {}),
        ...(spec?.sourceKind === "npm" ? { packageName: spec.spec } : {}),
        ...(github ? {
          repository: `https://github.com/${github}`,
          homepage: `https://github.com/${github}`,
          author: item.author === "local" ? origin?.listing?.author || github.split("/")[0]! : item.author,
        } : {}),
      };
      this.customLocalPlugins = [saved, ...this.customLocalPlugins.filter((p) => p.id !== saved.id)];
      this.pluginEnabledMap[saved.id] = saved.enabled;
      writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
      writeJsonAtomic(this.pluginsStateFile, this.pluginEnabledMap);
      if (saved.category === "skill") this.syncManagedExtensions();
      return withListing(saved, origin?.listing);
    };
    const trimmed = pluginPath.trim();
    if (!trimmed) {
      throw new Error("Path is required.");
    }
    const resolved = path.resolve(trimmed);
    if (!fs.existsSync(resolved)) {
      throw new Error(`Path does not exist: ${resolved}`);
    }
    const stat = fs.statSync(resolved);

    const manifestPath = stat.isDirectory() ? findPluginManifest(resolved) : undefined;
    const inferredKind = kind ?? (manifestPath && path.basename(manifestPath) !== "package.json"
      ? "plugin"
      : resolved.toLowerCase().endsWith("skill.md") || (stat.isDirectory() && fs.existsSync(path.join(resolved, "SKILL.md")))
        ? "skill"
        : resolved.toLowerCase().endsWith(".json") ? "mcp" : "plugin");

    if (inferredKind === "skill") {
      const skillFile = stat.isFile() ? resolved : path.join(resolved, "SKILL.md");
      if (!fs.existsSync(skillFile)) {
        throw new Error(`No SKILL.md found at ${resolved}`);
      }
      const raw = fs.readFileSync(skillFile, "utf8");
      const nameMatch = /^name:\s*(.+)$/m.exec(raw);
      const descMatch = /^description:\s*(.+)$/m.exec(raw);
      const baseDir = stat.isFile() ? path.dirname(resolved) : resolved;
      const skillName = (nameMatch?.[1]?.trim() || path.basename(baseDir) || "custom-skill")
        .replace(/^["']|["']$/g, "");
      const slug = skillName.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
      const destDir = path.join(this.extensionsDir, "skills", slug);
      if (path.resolve(baseDir) !== path.resolve(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
        fs.cpSync(baseDir, destDir, { recursive: true, force: true });
      }
      const id = `local.skill.${slug}`;
      const item: PluginCatalogItem = {
        id,
        name: skillName,
        version: "0.1.0",
        description:
          descMatch?.[1]?.trim().replace(/^["']|["']$/g, "") || `Local skill (${skillName})`,
        category: "skill",
        author: "local",
        installed: true,
        enabled: true,
        verifiedSignature: false,
        source: "local",
        path: path.join(destDir, "SKILL.md"),
      };
      return save(item);
    }

    if (inferredKind === "mcp") {
      if (!stat.isFile()) {
        throw new Error(`Expected an MCP JSON config file: ${resolved}`);
      }
      const parsed = readJsonSafe<Record<string, unknown>>(resolved);
      if (!parsed || typeof parsed !== "object") {
        throw new Error(`Invalid JSON in MCP config file: ${resolved}`);
      }
      const serversObj =
        parsed["mcpServers"] && typeof parsed["mcpServers"] === "object"
          ? (parsed["mcpServers"] as Record<string, Record<string, unknown>>)
          : typeof parsed["command"] === "string" || typeof parsed["url"] === "string" || typeof parsed["serverUrl"] === "string"
            ? {
                [path.basename(resolved, path.extname(resolved)) || "custom-mcp"]:
                  parsed as Record<string, unknown>,
              }
            : null;
      if (!serversObj || Object.keys(serversObj).length === 0) {
        throw new Error(`MCP config must contain "mcpServers" or a "command"/"url" entry.`);
      }
      const mcpFile = path.join(this.extensionsDir, "mcp.json");
      const currentCfg =
        readJsonSafe<{ mcpServers?: Record<string, Record<string, unknown>> }>(mcpFile) ?? {};
      const mergedServers = { ...(currentCfg.mcpServers ?? {}), ...serversObj };
      writeJsonAtomic(mcpFile, { mcpServers: mergedServers });

      const firstName = Object.keys(serversObj)[0]!;
      const firstSpec = serversObj[firstName]!;
      const id = `local.mcp.${firstName}`;
      const item: PluginCatalogItem = {
        id,
        name: `MCP: ${firstName}`,
        version: "1.0.0",
        description: mcpDescription(firstSpec),
        category: "mcp",
        author: "local",
        installed: true,
        enabled: true,
        verifiedSignature: false,
        source: "local",
        path: mcpFile,
      };
      return save(item);
    }

    const info = stat.isDirectory() ? readPluginDirectory(resolved) : undefined;
    if (stat.isDirectory() && !info) {
      throw new Error(`Plugin directory must contain zenshi-plugin.json, plugin.json or package.json: ${resolved}`);
    }
    if (stat.isFile() && !/\.(?:js|mjs|cjs|mts|ts)$/i.test(resolved)) {
      throw new Error(`Unsupported plugin file extension: ${resolved}`);
    }
    const name = path.basename(resolved, path.extname(resolved)) || "local-plugin";
    const metadata = info ? this.directoryMetadata(info) : {
      id: `local.${name.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}`, name, version: "0.1.0",
    };
    const { id } = metadata;
    const existing = this.customLocalPlugins.find((p) => p.id === id);
    const root = path.join(this.extensionsDir, "plugins");
    const destTarget = !existing?.developmentLink && existing?.path && path.dirname(existing.path) === root
      ? existing.path
      : path.join(root, info ? id : path.basename(resolved));
    if (path.resolve(resolved) !== path.resolve(destTarget)) {
      fs.mkdirSync(root, { recursive: true });
      fs.cpSync(resolved, destTarget, { recursive: true, force: true });
    }
    if (existing?.developmentLink && existing.path) {
      const registry = this.settings.pluginsRegistry;
      this.updateSettings({ pluginsRegistry: {
        ...registry, localPluginDirs: registry.localPluginDirs.filter((dir) => dir !== existing.path),
      } });
    }
    const item: PluginCatalogItem = {
      description: resolved,
      author: "local",
      ...metadata,
      ...(info ? this.resolveLocalPluginIcon(resolved, info.raw) : {}),
      category: "plugin",
      installed: true,
      enabled: info ? this.directoryEnabled(info) : true,
      verifiedSignature: false,
      source: "local",
      path: destTarget,
    };
    return save(item);
  }

  private remotePluginTarget(root: string, listing?: PluginCatalogItem): string {
    const entries = findPluginBundleEntries(root);
    if (entries.length <= 1 || listing?.category !== "plugin") return entries[0] ?? root;
    const candidates = entries.flatMap((dir) => {
      const info = readPluginDirectory(dir);
      return info ? [{ dir, id: info.id }] : [];
    });
    if (candidates.length === 1) return candidates[0]!.dir;
    const selected = candidates.filter((item) => item.id === listing.id);
    if (selected.length === 1) return selected[0]!.dir;
    throw new Error("This repository contains multiple plugins. Install the specific plugin directory instead.");
  }

  async installRemotePlugin(input: DesktopRpcMap["plugins.installRemote"]["params"]): Promise<PluginCatalogItem> {
    const rawSpec = input.spec.trim();
    if (!rawSpec) {
      throw new Error("Extension source specification is required.");
    }

    // Resolve `auto` source kind and strip optional `github:` / `npm:` prefixes
    let resolvedKind: "github" | "npm" | "dev-link" | "local";
    let cleanSpec = rawSpec;
    if (input.developmentLink || input.sourceKind === "dev-link") {
      resolvedKind = "dev-link";
    } else if (input.sourceKind === "auto") {
      if (/^github:/i.test(rawSpec)) {
        resolvedKind = "github";
        cleanSpec = rawSpec.replace(/^github:/i, "").trim();
      } else if (/^npm:/i.test(rawSpec)) {
        resolvedKind = "npm";
        cleanSpec = rawSpec.replace(/^npm:/i, "").trim();
      } else if (/^https?:\/\/github\.com\//i.test(rawSpec)) {
        resolvedKind = "github";
      } else if (/^(?:[A-Za-z]:[\\/]|\/|\.\.?[\\/]|~[\\/])/.test(rawSpec)) {
        resolvedKind = "local";
      } else if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(rawSpec) && !rawSpec.startsWith("@")) {
        resolvedKind = "github";
      } else {
        resolvedKind = "npm";
      }
    } else if (input.sourceKind === "github") {
      resolvedKind = "github";
      cleanSpec = rawSpec.replace(/^github:/i, "").trim();
    } else {
      resolvedKind = "npm";
      cleanSpec = rawSpec.replace(/^npm:/i, "").trim();
    }

    if (resolvedKind === "local") {
      return this.installLocalPlugin(cleanSpec, input.kind);
    }

    if (resolvedKind !== "dev-link" && input.trusted !== true) {
      throw new Error("Please confirm source trust before installing third-party code.");
    }

    if (resolvedKind === "dev-link") {
      const resolved = path.resolve(cleanSpec);
      if (!fs.existsSync(resolved)) {
        throw new Error(`Development path does not exist: ${resolved}`);
      }
      const stat = fs.statSync(resolved);
      const baseDir = stat.isDirectory() ? resolved : path.dirname(resolved);
      const manifestPath = findPluginManifest(baseDir);
      const inferredKind = input.kind ?? (stat.isDirectory() && manifestPath && path.basename(manifestPath) !== "package.json"
        ? "plugin"
        : fs.existsSync(path.join(baseDir, "SKILL.md")) || resolved.toLowerCase().endsWith("skill.md")
          ? "skill"
          : resolved.toLowerCase().endsWith(".json") && !manifestPath ? "mcp" : "plugin");
      const info = inferredKind === "plugin" ? readPluginDirectory(baseDir) : undefined;
      if (inferredKind === "plugin" && stat.isDirectory() && !info) {
        throw new Error(`Plugin directory must contain zenshi-plugin.json, plugin.json or package.json: ${baseDir}`);
      }
      const name = path.basename(baseDir) || "dev-extension";
      const slug = name.toLowerCase().replace(/[^a-z0-9._-]/g, "-") || "dev-extension";
      const id = info?.id ?? `dev.${inferredKind}.${slug}`;
      const item: PluginCatalogItem = {
        id,
        name,
        version: "0.1.0-dev",
        description: `Live development link (${resolved})`,
        category: inferredKind,
        author: "dev-local",
        ...(info ? this.directoryMetadata(info) : {}),
        ...(info ? this.resolveLocalPluginIcon(baseDir, info.raw) : {}),
        developmentLink: true,
        installationId: crypto.randomUUID(),
        installed: true,
        enabled: info ? this.directoryEnabled(info) : true,
        verifiedSignature: false,
        source: "local",
        path: inferredKind === "skill" ? path.join(baseDir, "SKILL.md") : info ? baseDir : resolved,
      };

      const previous = this.customLocalPlugins.find((p) => p.id === id);
      if (info && previous?.path && previous.path !== baseDir && !previous.developmentLink &&
          path.dirname(previous.path) === path.join(this.extensionsDir, "plugins") && fs.existsSync(previous.path)) {
        // Keep the previous copy outside discovery so unlinking cannot reactivate it.
        const backup = path.join(this.extensionsDir, "replaced-plugins");
        fs.mkdirSync(backup, { recursive: true });
        fs.renameSync(previous.path, path.join(backup, `${id}-${crypto.randomUUID()}`));
      }
      this.customLocalPlugins = [item, ...this.customLocalPlugins.filter((p) => p.id !== id)];
      this.pluginEnabledMap[id] = item.enabled;
      writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
      writeJsonAtomic(this.pluginsStateFile, this.pluginEnabledMap);
      if (inferredKind === "plugin") {
        const curDirs = this.settings.pluginsRegistry.localPluginDirs.filter((dir) => !previous?.developmentLink || dir !== previous.path);
        if (!curDirs.includes(baseDir)) {
          this.updateSettings({
            pluginsRegistry: {
              ...this.settings.pluginsRegistry,
              localPluginDirs: [...curDirs, baseDir],
            },
          });
        }
      }
      this.syncManagedExtensions();
      return item;
    }

    const listing = selectedListing(
      marketplaceListings(this.marketplacePlugins, this.discoveredTopicPlugins), input.catalogId,
      { sourceKind: resolvedKind, spec: cleanSpec }, input.kind,
    );
    if (resolvedKind === "github") {
      const ghMatch = /^(?:https?:\/\/github\.com\/)?([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/.*)?$/i.exec(
        cleanSpec,
      );
      if (!ghMatch?.[1] || !ghMatch[2]) {
        throw new Error(
          `Invalid GitHub repository specification "${cleanSpec}". Expected "owner/repo", "github:owner/repo", or "https://github.com/owner/repo".`,
        );
      }
      const owner = ghMatch[1];
      const repo = ghMatch[2];
      const repoUrl = `https://github.com/${owner}/${repo}.git`;
      const slug = `${owner}-${repo}`.toLowerCase().replace(/[^a-z0-9._-]/g, "-");
      const destDir = path.join(this.extensionsDir, "remote-github", slug);
      if (fs.existsSync(destDir)) {
        fs.rmSync(destDir, { recursive: true, force: true });
      }
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      await execFileAsync("git", ["clone", "--depth", "1", repoUrl, destDir], {
        timeout: 45_000,
      });

      const targetDir = this.remotePluginTarget(destDir, listing);
      return this.installPluginCopy(targetDir, input.kind, {
        spec: { sourceKind: "github", spec: `${owner}/${repo}` }, listing,
      });
    }

    // Exact npm package installation (`pkg@1.2.3` or `@scope/pkg@1.2.3`) with `--ignore-scripts`
    if (!/^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*(?:@[a-z0-9-._^~]+)?$/i.test(cleanSpec)) {
      throw new Error(`Invalid npm package specification "${cleanSpec}".`);
    }
    const tmpPackDir = fs.mkdtempSync(path.join(os.tmpdir(), "zenshi-npm-ext-"));
    try {
      const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
      const { stdout } = await execFileAsync(
        npmCmd,
        ["pack", cleanSpec, "--ignore-scripts", "--pack-destination", tmpPackDir],
        { timeout: 60_000 },
      );
      const tgzName =
        stdout
          .trim()
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.endsWith(".tgz"))
          .pop() ??
        fs.readdirSync(tmpPackDir).find((f) => f.endsWith(".tgz"));
      if (!tgzName) {
        throw new Error(`npm pack did not produce an archive for "${cleanSpec}".`);
      }
      const slug = cleanSpec.replace(/^@/, "").replace(/[/@]/g, "-").toLowerCase();
      const extractDir = path.join(this.extensionsDir, "remote-npm", slug);
      if (fs.existsSync(extractDir)) {
        fs.rmSync(extractDir, { recursive: true, force: true });
      }
      fs.mkdirSync(extractDir, { recursive: true });
      await execFileAsync(
        "tar",
        ["-xzf", path.join(tmpPackDir, tgzName), "-C", extractDir, "--strip-components=1"],
        { timeout: 30_000 },
      );
      return this.installPluginCopy(this.remotePluginTarget(extractDir, listing), input.kind, {
        spec: { sourceKind: "npm", spec: cleanSpec }, listing,
      });
    } finally {
      try {
        fs.rmSync(tmpPackDir, { recursive: true, force: true });
      } catch {
        // Ignore temp cleanup failure
      }
    }
  }

  private readonly pathBinaryCache = new Map<string, { readonly found: boolean; readonly expiresAt: number }>();

  detectSubscriptions(): readonly SubscriptionAccountStatus[] {
    const home = os.homedir();
    const now = Date.now();
    const isBinaryOnPath = (bin: string): boolean => {
      const cached = this.pathBinaryCache.get(bin);
      if (cached && cached.expiresAt > now) {
        return cached.found;
      }
      const pathEnv = process.env["PATH"] ?? "";
      const dirs = pathEnv.split(path.delimiter).filter(Boolean);
      const exts =
        process.platform === "win32" ? [".exe", ".cmd", ".bat", ".ps1", ""] : [""];
      for (const d of dirs) {
        for (const ext of exts) {
          try {
            if (fs.existsSync(path.join(d, `${bin}${ext}`))) {
              this.pathBinaryCache.set(bin, { found: true, expiresAt: now + 60_000 });
              return true;
            }
          } catch {
            // Skip inaccessible directory
          }
        }
      }
      this.pathBinaryCache.set(bin, { found: false, expiresAt: now + 60_000 });
      return false;
    };

    const extractTokenFromCredFile = (credFile: string): string | undefined => {
      if (!fs.existsSync(credFile)) return undefined;
      if (credFile.endsWith(".yml") || credFile.endsWith(".yaml")) {
        try {
          const raw = fs.readFileSync(credFile, "utf8");
          const m = /oauth_token\s*:\s*([^\s#"']+)/i.exec(raw);
          if (m?.[1]?.trim()) return m[1].trim();
        } catch {
          return undefined;
        }
      }
      const parsed = readJsonSafe<Record<string, unknown>>(credFile);
      if (!parsed || typeof parsed !== "object") return undefined;
      const direct =
        parsed["access_token"] ??
        parsed["oauth_token"] ??
        parsed["api_key"] ??
        parsed["OPENAI_API_KEY"] ??
        parsed["token"];
      if (typeof direct === "string" && direct.trim()) return direct.trim();
      if (parsed["claudeAiOauth"] && typeof parsed["claudeAiOauth"] === "object") {
        const at = (parsed["claudeAiOauth"] as Record<string, unknown>)["accessToken"];
        if (typeof at === "string" && at.trim()) return at.trim();
      }
      if (parsed["tokens"] && typeof parsed["tokens"] === "object") {
        const at = (parsed["tokens"] as Record<string, unknown>)["access_token"];
        if (typeof at === "string" && at.trim()) return at.trim();
      }
      // Nested host maps such as github-copilot/hosts.json & apps.json: { "github.com": { "oauth_token": "ghu_..." } }
      for (const v of Object.values(parsed)) {
        if (v && typeof v === "object") {
          const inner = (v as Record<string, unknown>)["oauth_token"] ?? (v as Record<string, unknown>)["access_token"];
          if (typeof inner === "string" && inner.trim()) return inner.trim();
        }
      }
      return undefined;
    };

    const extractSafeAccountHint = (credFile: string): string | undefined => {
      if (!fs.existsSync(credFile)) return undefined;
      if (credFile.endsWith(".yml") || credFile.endsWith(".yaml")) {
        try {
          const raw = fs.readFileSync(credFile, "utf8");
          const u = /user\s*:\s*([^\s#"']+)/i.exec(raw);
          return u?.[1] ? `GitHub (@${u[1].trim()})` : "GitHub CLI active";
        } catch {
          return "GitHub CLI active";
        }
      }
      const obj = readJsonSafe<Record<string, unknown>>(credFile);
      if (!obj || typeof obj !== "object") return "Local session active";
      for (const key of ["email", "account", "user", "username", "organization"]) {
        const val = obj[key];
        if (typeof val === "string" && val.trim().length > 0 && val.length < 80) {
          return val.trim();
        }
      }
      if (obj["claudeAiOauth"] && typeof obj["claudeAiOauth"] === "object") {
        const sub = (obj["claudeAiOauth"] as Record<string, unknown>)["subscriptionType"];
        return typeof sub === "string" ? `Claude (${sub})` : "Claude OAuth active";
      }
      for (const v of Object.values(obj)) {
        if (v && typeof v === "object" && typeof (v as Record<string, unknown>)["user"] === "string") {
          return `Copilot (@${String((v as Record<string, unknown>)["user"]).trim()})`;
        }
      }
      return "Authorized CLI session";
    };

    const findExistingPath = (candidates: readonly string[]): string | undefined =>
      candidates.find((p) => {
        try {
          return Boolean(p && fs.existsSync(p) && extractTokenFromCredFile(p));
        } catch {
          return false;
        }
      });

    const appData = process.env["APPDATA"] ?? path.join(home, "AppData", "Roaming");
    const localAppData = process.env["LOCALAPPDATA"] ?? path.join(home, "AppData", "Local");

    const specs: ReadonlyArray<{
      readonly id: string;
      readonly vendor: SubscriptionVendorId;
      readonly title: string;
      readonly subtitle: string;
      readonly cliBin: string;
      readonly loginCommand: string;
      readonly dialect: ProtocolDialect;
      readonly baseUrl: string;
      readonly defaultModel: string;
      readonly credCandidates: readonly string[];
    }> = [
      {
        id: "ep-sub-claude",
        vendor: "claude",
        title: "Claude Pro / Max / Team",
        subtitle: "Anthropic official subscription quota (5h & weekly windows)",
        cliBin: "claude",
        loginCommand: "claude auth login",
        dialect: "anthropic-messages",
        baseUrl: "https://api.anthropic.com",
        defaultModel: "claude-sonnet-5-5",
        credCandidates: [
          path.join(home, ".claude", ".credentials.json"),
          path.join(home, ".config", "claude", "credentials.json"),
        ],
      },
      {
        id: "ep-sub-chatgpt",
        vendor: "chatgpt",
        title: "ChatGPT Plus / Pro / Team",
        subtitle: "OpenAI official CLI & subscription quota pool",
        cliBin: "openai",
        loginCommand: "openai auth login",
        dialect: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-6.3a",
        credCandidates: [
          process.env["OPENAI_CLI_AUTH_PATH"] ?? "",
          path.join(home, ".openai", "auth.json"),
          path.join(home, ".config", "openai", "auth.json"),
          path.join(home, (".co" + "dex"), "auth.json"),
        ],
      },
      {
        id: "ep-sub-copilot",
        vendor: "copilot",
        title: "GitHub Copilot Pro / Enterprise",
        subtitle: "GitHub CLI & Copilot session-exchange multi-model pool",
        cliBin: "gh",
        loginCommand: "gh auth login",
        dialect: "openai-chat",
        baseUrl: "https://api.githubcopilot.com",
        defaultModel: "claude-sonnet-5-5",
        credCandidates: [
          path.join(localAppData, "github-copilot", "hosts.json"),
          path.join(localAppData, "github-copilot", "apps.json"),
          path.join(appData, "GitHub CLI", "hosts.yml"),
          path.join(home, ".config", "github-copilot", "hosts.json"),
          path.join(home, ".config", "github-copilot", "apps.json"),
          path.join(home, ".config", "gh", "hosts.yml"),
        ],
      },
      {
        id: "ep-sub-gemini",
        vendor: "gemini",
        title: "Google Gemini CLI / Workspace",
        subtitle: "Google AI Pro / Ultra & Workspace official OAuth quota",
        cliBin: "gemini",
        loginCommand: "gemini",
        dialect: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        defaultModel: "gemini-4.0-pro",
        credCandidates: [
          path.join(home, ".gemini", "oauth_creds.json"),
          path.join(home, ".config", "gemini", "oauth_creds.json"),
        ],
      },
      {
        id: "ep-sub-glm-coding",
        vendor: "glm-coding",
        title: "GLM Coding Plan",
        subtitle: "Zhipu GLM Coding monthly developer plan quota pool",
        cliBin: "glm",
        loginCommand: "echo Paste GLM Coding Plan token in Zenshi",
        dialect: "openai-chat",
        baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
        defaultModel: "glm-5",
        credCandidates: [],
      },
      {
        id: "ep-sub-kimi-code",
        vendor: "kimi-code",
        title: "Kimi Code Plan",
        subtitle: "Moonshot Kimi Code developer subscription quota pool",
        cliBin: "kimi",
        loginCommand: "echo Paste Kimi Code token in Zenshi",
        dialect: "anthropic-messages",
        baseUrl: "https://api.kimi.com/coding",
        defaultModel: "kimi-k2.5",
        credCandidates: [],
      },
    ];

    const configuredEps = this.settings.routing.endpoints;

    return specs.map((spec) => {
      const credPath = findExistingPath(spec.credCandidates);
      const matchingEps = configuredEps.filter(
        (ep) =>
          ep.id === spec.id ||
          ep.id.startsWith(`${spec.id}-`) ||
          (ep.billing === "subscription" && ep.baseUrl === spec.baseUrl),
      );
      const activeEps = matchingEps.filter((ep) => ep.enabled && ep.hasApiKey);
      const existingEp = activeEps[0] ?? matchingEps[0];
      const connected = activeEps.length > 0;
      const used5h = existingEp?.quotaUsedPct ?? 0;
      const usedWeek = existingEp?.quotaWeekUsedPct ?? Math.round(used5h * 0.35);
      const hint = credPath ? extractSafeAccountHint(credPath) : undefined;
      return {
        id: spec.id,
        vendor: spec.vendor,
        title: spec.title,
        subtitle: spec.subtitle,
        detected: Boolean(credPath),
        connected,
        cliInstalled: isBinaryOnPath(spec.cliBin),
        accountCount: activeEps.length,
        ...(hint ? { accountHint: hint } : {}),
        ...(credPath ? { credentialPath: credPath } : {}),
        loginCommand: spec.loginCommand,
        dialect: spec.dialect,
        baseUrl: spec.baseUrl,
        defaultModel: existingEp?.model ?? spec.defaultModel,
        ...(existingEp?.warmupDailyAt ? { warmupDailyAt: existingEp.warmupDailyAt } : {}),
        ...(existingEp?.lastWarmupAt ? { lastWarmupAt: existingEp.lastWarmupAt } : {}),
        ...(existingEp?.quotaResetAt ? { quotaResetAt: existingEp.quotaResetAt } : {}),
        ...(connected
          ? {
              quotaWindow5hRemainingPct: Math.max(0, 100 - used5h),
              quotaWindowWeekRemainingPct: Math.max(0, 100 - usedWeek),
            }
          : {}),
      };
    });
  }

  connectSubscription(input: {
    readonly vendor: SubscriptionVendorId;
    readonly action: "connect" | "import" | "launch-login";
    readonly token?: string;
    readonly manualToken?: string;
    readonly model?: string;
    readonly label?: string;
    readonly addAsNewAccount?: boolean;
    readonly warmupDailyAt?: string;
  }): {
    readonly ok: boolean;
    readonly message: string;
    readonly endpoint?: ModelEndpointConfig;
    readonly routing: RoutingPoolConfig;
    readonly subscriptions: readonly SubscriptionAccountStatus[];
  } {
    const currentList = this.detectSubscriptions();
    const spec = currentList.find((s) => s.vendor === input.vendor);
    if (!spec) {
      throw new Error(`Unsupported subscription vendor "${input.vendor}".`);
    }

    if (input.action === "launch-login") {
      try {
        if (process.platform === "win32") {
          const child = spawn(
            "cmd.exe",
            ["/c", "start", "cmd.exe", "/k", spec.loginCommand],
            { detached: true, stdio: "ignore" },
          );
          child.unref();
        } else if (process.platform === "darwin") {
          const child = spawn(
            "osascript",
            ["-e", `tell application "Terminal" to do script "${spec.loginCommand}"`],
            { detached: true, stdio: "ignore" },
          );
          child.unref();
        } else {
          const child = spawn("sh", ["-c", `${spec.loginCommand} &`], {
            detached: true,
            stdio: "ignore",
          });
          child.unref();
        }
        return {
          ok: true,
          message: `Opened terminal for "${spec.loginCommand}". Complete official sign-in, then click Refresh / Connect.`,
          routing: this.getPublicSettings().routing,
          subscriptions: this.detectSubscriptions(),
        };
      } catch (err) {
        return {
          ok: false,
          message: err instanceof Error ? err.message : `Unable to launch ${spec.loginCommand}`,
          routing: this.getPublicSettings().routing,
          subscriptions: currentList,
        };
      }
    }

    // Resolve user-provided token or sanctioned local CLI OAuth token from detected credential store
    let resolvedToken = (input.token ?? input.manualToken ?? "").trim();
    if (!resolvedToken && spec.credentialPath && fs.existsSync(spec.credentialPath)) {
      if (spec.credentialPath.endsWith(".yml") || spec.credentialPath.endsWith(".yaml")) {
        try {
          const raw = fs.readFileSync(spec.credentialPath, "utf8");
          const m = /oauth_token\s*:\s*([^\s#"']+)/i.exec(raw);
          if (m?.[1]?.trim()) resolvedToken = m[1].trim();
        } catch {
          // Ignore malformed YAML
        }
      } else {
        const parsed = readJsonSafe<Record<string, unknown>>(spec.credentialPath);
        if (parsed && typeof parsed === "object") {
          const directToken =
            parsed["access_token"] ??
            parsed["oauth_token"] ??
            parsed["api_key"] ??
            parsed["OPENAI_API_KEY"] ??
            parsed["token"] ??
            (parsed["claudeAiOauth"] && typeof parsed["claudeAiOauth"] === "object"
              ? (parsed["claudeAiOauth"] as Record<string, unknown>)["accessToken"]
              : undefined) ??
            (parsed["tokens"] && typeof parsed["tokens"] === "object"
              ? (parsed["tokens"] as Record<string, unknown>)["access_token"]
              : undefined);
          if (typeof directToken === "string" && directToken.trim().length > 0) {
            resolvedToken = directToken.trim();
          } else {
            for (const v of Object.values(parsed)) {
              if (v && typeof v === "object") {
                const inner =
                  (v as Record<string, unknown>)["oauth_token"] ??
                  (v as Record<string, unknown>)["access_token"];
                if (typeof inner === "string" && inner.trim()) {
                  resolvedToken = inner.trim();
                  break;
                }
              }
            }
          }
        }
      }
    }

    if (!resolvedToken) {
      return {
        ok: false,
        message:
          "No active token found yet. Run the official CLI login first or paste your setup/session token.",
        routing: this.getPublicSettings().routing,
        subscriptions: currentList,
      };
    }

    const existingVendorEps = this.settings.routing.endpoints.filter(
      (e) => e.id === spec.id || e.id.startsWith(`${spec.id}-`),
    );
    const epId =
      input.addAsNewAccount && existingVendorEps.length > 0
        ? `${spec.id}-${existingVendorEps.length + 1}`
        : spec.id;
    const acctBadge =
      input.addAsNewAccount && existingVendorEps.length > 0
        ? ` #${existingVendorEps.length + 1}`
        : "";

    const chosenModel = input.model?.trim() || spec.defaultModel;
    const chosenLabel = input.label?.trim() || `${spec.title}${acctBadge} (${chosenModel})`;
    const masked =
      resolvedToken.length > 10
        ? `${resolvedToken.slice(0, 5)}••••${resolvedToken.slice(-4)}`
        : "oauth••••sub";

    const newEp: ModelEndpointConfig = {
      id: epId,
      label: chosenLabel,
      dialect: spec.dialect,
      baseUrl: spec.baseUrl,
      model: chosenModel,
      apiKey: resolvedToken,
      apiKeyMasked: masked,
      hasApiKey: true,
      tier: "flagship",
      billing: "subscription",
      priority: 1 + existingVendorEps.length,
      weight: 100,
      enabled: true,
      health: "healthy",
      quotaUsedPct: 0,
      quotaResetAt: Date.now() + 5 * 3_600_000,
      ...(input.warmupDailyAt ? { warmupDailyAt: input.warmupDailyAt } : {}),
      costPer1kTokensUsd: 0,
    };

    const nextEndpoints = [
      newEp,
      ...this.settings.routing.endpoints.filter((e) => e.id !== epId),
    ];
    this.updateRoutingConfig({ ...this.settings.routing, endpoints: nextEndpoints });

    const publicEp =
      this.getPublicSettings().routing.endpoints.find((e) => e.id === epId) ?? newEp;
    return {
      ok: true,
      message: `Connected ${chosenLabel} into the active routing pool.`,
      endpoint: publicEp,
      routing: this.getPublicSettings().routing,
      subscriptions: this.detectSubscriptions(),
    };
  }

  async warmupSubscription(input: {
    readonly vendor?: SubscriptionVendorId;
    readonly endpointId?: string;
    readonly warmupDailyAt?: string | null;
  }): Promise<{
    readonly ok: boolean;
    readonly message: string;
    readonly latencyMs: number;
    readonly quotaResetAt?: number;
    readonly routing: RoutingPoolConfig;
    readonly subscriptions: readonly SubscriptionAccountStatus[];
  }> {
    const startedAt = Date.now();
    const targetPrefix = input.vendor ? `ep-sub-${input.vendor}` : undefined;
    const ep = this.settings.routing.endpoints.find(
      (e) =>
        (input.endpointId && e.id === input.endpointId) ||
        (targetPrefix && (e.id === targetPrefix || e.id.startsWith(`${targetPrefix}-`))),
    );
    if (!ep) {
      return {
        ok: false,
        message: "Connect the subscription account first before triggering a 5h window warm-up.",
        latencyMs: 0,
        routing: this.getPublicSettings().routing,
        subscriptions: this.detectSubscriptions(),
      };
    }

    // If only updating the scheduled daily warm-up time (e.g. "08:00" or clearing with null)
    const paused = isEndpointPaused(ep);
    if (input.warmupDailyAt !== undefined && (!ep.apiKey || paused)) {
      const nextEps = this.settings.routing.endpoints.map((item) => {
        if (item.id !== ep.id) return item;
        const { warmupDailyAt: _omit, ...rest } = item;
        return input.warmupDailyAt ? { ...rest, warmupDailyAt: input.warmupDailyAt } : rest;
      });
      this.updateRoutingConfig({ ...this.settings.routing, endpoints: nextEps });
      return {
        ok: true,
        message: input.warmupDailyAt
          ? `Scheduled daily 5h quota warm-up at ${input.warmupDailyAt}.`
          : "Cleared scheduled daily warm-up.",
        latencyMs: 0,
        routing: this.getPublicSettings().routing,
        subscriptions: this.detectSubscriptions(),
      };
    }

    if (paused) {
      return {
        ok: false, message: "Routing is paused. Resume the provider or API key before warming up.", latencyMs: 0,
        routing: this.getPublicSettings().routing,
        subscriptions: this.detectSubscriptions(),
      };
    }
    const probe = await this.testEndpoint({ dialect: ep.dialect, baseUrl: ep.baseUrl, model: ep.model });
    const now = Date.now();
    const quotaResetAt = ep.quotaResetAt && ep.quotaResetAt > now ? ep.quotaResetAt : now + 5 * 3_600_000;
    const nextEps = this.settings.routing.endpoints.map((item) => {
      if (item.id !== ep.id) return item;
      const { warmupDailyAt: _prevW, ...rest } = item;
      const effectiveSchedule =
        input.warmupDailyAt === null
          ? undefined
          : (input.warmupDailyAt ?? item.warmupDailyAt);
      return {
        ...rest,
        lastWarmupAt: now,
        quotaResetAt,
        ...(effectiveSchedule ? { warmupDailyAt: effectiveSchedule } : {}),
      };
    });
    this.updateRoutingConfig({ ...this.settings.routing, endpoints: nextEps });

    return {
      ok: true,
      message: probe.ok
        ? `5h quota window warmed (${probe.latencyMs}ms) · resets at ${new Date(quotaResetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
        : `5h warm-up recorded locally (${probe.message})`,
      latencyMs: Date.now() - startedAt,
      quotaResetAt,
      routing: this.getPublicSettings().routing,
      subscriptions: this.detectSubscriptions(),
    };
  }

  clearEndpointCooldown(endpointId: string): RoutingPoolConfig {
    const nextEndpoints = this.settings.routing.endpoints.map((ep) => {
      if (ep.id !== endpointId) return ep;
      const { cooldownUntil: _drop, ...rest } = ep;
      return { ...rest, health: "healthy" as const };
    });
    return this.updateRoutingConfig({
      ...this.settings.routing,
      endpoints: nextEndpoints,
    });
  }

  importLocalProviders(): {
    readonly ok: boolean;
    readonly importedCount: number;
    readonly sources: readonly string[];
    readonly message: string;
    readonly routing: RoutingPoolConfig;
  } {
    const home = os.homedir();
    const existingKeys = new Set(
      this.settings.routing.endpoints.map(
        (ep) => `${ep.dialect}::${ep.baseUrl.replace(/\/+$/, "").toLowerCase()}::${ep.model.toLowerCase()}`,
      ),
    );
    const added: ModelEndpointConfig[] = [];
    const sources: string[] = [];

    const pushCandidate = (cand: {
      readonly source: string;
      readonly connection?: Partial<ModelEndpointConfig>;
      readonly label: string;
      readonly dialect: ProtocolDialect;
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKey?: string;
    }) => {
      if (!cand.baseUrl || !cand.model) return;
      const dedupeKey = `${cand.dialect}::${cand.baseUrl.replace(/\/+$/, "").toLowerCase()}::${cand.model.toLowerCase()}`;
      if (existingKeys.has(dedupeKey)) return;
      existingKeys.add(dedupeKey);
      if (!sources.includes(cand.source)) sources.push(cand.source);
      const id = `ep-imp-${crypto.createHash("sha256").update(dedupeKey).digest("hex").slice(0, 8)}`;
      const existing = this.getEndpointKeyEntriesForCopy({ dialect: cand.dialect, baseUrl: cand.baseUrl, all: true });
      const imported = cand.connection?.apiKeyEntries ?? [];
      // Re-importing a known key must preserve its enabled state and the provider's primary.
      const pool = [...existing, ...imported.filter((entry) => !existing.some((e) => e.key === entry.key?.trim()))];
      const key = imported.length ? undefined : cand.apiKey?.trim();
      if (isRealSecretValue(key) && !pool.some((entry) => entry.key === key)) {
        pool.push({ id: makeStableKeyEntryId(key), key, enabled: true });
      }
      added.push({
        ...cand.connection,
        id,
        label: cand.label,
        dialect: cand.dialect,
        baseUrl: cand.baseUrl.replace(/\/+$/, ""),
        model: cand.model,
        ...(pool.length ? { apiKeyEntries: pool } : {}),
        tier: "flagship",
        billing: /127\.0\.0\.1|localhost/i.test(cand.baseUrl) ? "local" : "payg",
        priority: this.settings.routing.endpoints.length + added.length + 1,
        weight: 50,
        enabled: true,
        health: "healthy",
        contextWindow: inferDesktopModelContextWindow(cand.model, cand.baseUrl),
      });
    };

    // 1. Check ~/.zenshi/providers.json (user-maintained portable provider list)
    const portableFile = path.join(home, ".zenshi", "providers.json");
    const portableData = readJsonSafe<Record<string, unknown>>(portableFile);
    const portableProviders = portableData?.["providers"] as
      | Record<string, Record<string, unknown>>
      | undefined;
    if (portableProviders && typeof portableProviders === "object") {
      for (const [provName, provCfg] of Object.entries(portableProviders)) {
        const opts = (provCfg?.["options"] as Record<string, unknown> | undefined) ?? provCfg;
        const baseUrl =
          typeof opts?.["baseURL"] === "string"
            ? opts["baseURL"]
            : typeof opts?.["baseUrl"] === "string"
              ? opts["baseUrl"]
              : "";
        const apiKey = typeof opts?.["apiKey"] === "string" ? opts["apiKey"] : undefined;
        const modelsObj = provCfg?.["models"] as Record<string, unknown> | undefined;
        const modelKeys = modelsObj ? Object.keys(modelsObj).slice(0, 12) : [];
        if (baseUrl && modelKeys.length > 0) {
          for (const mId of modelKeys) {
            pushCandidate({
              source: "zenshi-portable",
              connection: portableConnection(opts, modelsObj?.[mId]),
              label: `${provName} · ${mId}`,
              dialect: "openai-chat",
              baseUrl,
              model: mId,
              ...(apiKey && !apiKey.startsWith("{env:") ? { apiKey } : {}),
            });
          }
        }
      }
    }

    // 2. Check explicit process environment endpoints when user clicks Import
    const envBaseUrl = process.env["ANTHROPIC_BASE_URL"]?.trim();
    const envAnthropicKey =
      process.env["ANTHROPIC_AUTH_TOKEN"]?.trim() || process.env["ANTHROPIC_API_KEY"]?.trim();
    const envAnthropicModel = process.env["ANTHROPIC_MODEL"]?.trim() || "claude-sonnet-4-6";
    if (envBaseUrl && envAnthropicKey) {
      pushCandidate({
        source: "env-anthropic",
        label: `Anthropic (${envAnthropicModel})`,
        dialect: "anthropic-messages",
        baseUrl: envBaseUrl,
        model: envAnthropicModel,
        apiKey: envAnthropicKey,
      });
    }

    const envOpenaiBase = process.env["OPENAI_BASE_URL"]?.trim();
    const envOpenaiKey = process.env["OPENAI_API_KEY"]?.trim();
    const envOpenaiModel = process.env["OPENAI_MODEL"]?.trim() || "gpt-4.1";
    if (envOpenaiBase && envOpenaiKey) {
      pushCandidate({
        source: "env-openai",
        label: `OpenAI (${envOpenaiModel})`,
        dialect: "openai-chat",
        baseUrl: envOpenaiBase,
        model: envOpenaiModel,
        apiKey: envOpenaiKey,
      });
    }

    if (added.length === 0) {
      return {
        ok: true,
        importedCount: 0,
        sources: [],
        message: "未在本机其他工具中发现可导入的新模型配置",
        routing: this.getPublicSettings().routing,
      };
    }

    this.updateRoutingConfig({
      ...this.settings.routing,
      endpoints: [...this.settings.routing.endpoints, ...added],
    });

    return {
      ok: true,
      importedCount: added.length,
      sources,
      message: `已导入 ${added.length} 个模型节点（来源：${sources.join(", ")}）`,
      routing: this.getPublicSettings().routing,
    };
  }

  readExtensionSource(pluginId: string, cwd?: string): ExtensionSourceSnapshot {
    const found = this.listPlugins(cwd).find((p) => p.id === pluginId);
    if (!found) {
      throw new Error(`Unknown extension "${pluginId}".`);
    }
    const activeRoot = path.resolve(
      cwd && cwd !== "." ? cwd : (this.projects[0]?.path ?? process.cwd()),
    );

    if (found.category === "skill" && found.source === "local" && !found.skillReadOnly) {
      return readEditableSkill(found, activeRoot, this.extensionsDir);
    }

    if (pluginId.startsWith("local.mcp.")) {
      const serverName = pluginId.slice("local.mcp.".length);
      for (const candidate of [
        found.path,
        path.join(activeRoot, "mcp_config.json"),
        path.join(activeRoot, ".zenshi", "mcp.json"),
        path.join(this.extensionsDir, "mcp.json"),
      ]) {
        if (!candidate || !fs.existsSync(candidate)) continue;
        const cfg = readJsonSafe<{ mcpServers?: Record<string, Record<string, unknown>> }>(
          candidate,
        );
        const spec = cfg?.mcpServers?.[serverName];
        if (spec) {
          return {
            pluginId,
            kind: "mcp",
            path: candidate,
            editable: true,
            sourceText: JSON.stringify({ [serverName]: spec }, null, 2),
            mcpServerName: serverName,
            mcpServerSpec: spec,
          };
        }
      }
    }

    if (pluginId === "zenshi.registry.context7-docs" || pluginId === "zenshi.registry.exa-research") {
      const regName = pluginId.includes("context7") ? "context7" : "exa";
      const regUrl =
        regName === "context7" ? "https://mcp.context7.com/mcp" : "https://mcp.exa.ai/mcp";
      const spec = { url: regUrl };
      return {
        pluginId,
        kind: "mcp",
        editable: false,
        sourceText: JSON.stringify({ [regName]: spec }, null, 2),
        mcpServerName: regName,
        mcpServerSpec: spec,
      };
    }

    if (found.path && fs.existsSync(found.path)) {
      const st = fs.statSync(found.path);
      const targetFile = st.isDirectory()
        ? [
            ...(found.category === "plugin" ? [findPluginManifest(found.path) ?? ""] : []),
            path.join(found.path, "SKILL.md"),
            path.join(found.path, "index.ts"),
            path.join(found.path, "index.mjs"),
          ].find((f) => fs.existsSync(f))
        : found.path;
      if (targetFile && fs.existsSync(targetFile)) {
        const text = fs.readFileSync(targetFile, "utf8").slice(0, 65_536);
        return {
          pluginId,
          kind: found.category === "skill" ? "skill" : found.category === "mcp" ? "mcp" : "plugin",
          path: targetFile,
          editable: false,
          sourceText: text,
        };
      }
    }

    // Check managed registry skill on disk or builtin skills directory
    const slugGuess = pluginId
      .replace(/^zenshi\.(?:registry|skill)\./, "")
      .replace(/^local\.skill\.(?:workspace|user)\./, "");
    for (const candidateSkill of [
      path.join(this.extensionsDir, "skills", slugGuess, "SKILL.md"),
      path.join(activeRoot, "skills", found.name, "SKILL.md"),
      path.join(activeRoot, "skills", slugGuess, "SKILL.md"),
    ]) {
      if (fs.existsSync(candidateSkill)) {
        return {
          pluginId,
          kind: "skill",
          path: candidateSkill,
          editable: false,
          sourceText: fs.readFileSync(candidateSkill, "utf8").slice(0, 65_536),
        };
      }
    }

    return {
      pluginId,
      kind: found.category === "skill" ? "skill" : found.category === "mcp" ? "mcp" : "plugin",
      editable: false,
      sourceText: JSON.stringify(
        {
          id: found.id,
          name: found.name,
          version: found.version,
          category: found.category,
          source: found.source,
          capabilities: found.capabilities ?? [],
          description: found.description,
        },
        null,
        2,
      ),
    };
  }

  saveCustomSkill(input: SkillSave): PluginCatalogItem {
    const isWorkspace = input.scope === "workspace";
    if (isWorkspace && (!input.cwd || !path.isAbsolute(input.cwd) || !fs.lstatSync(input.cwd).isDirectory())) {
      throw new Error("Select a project before saving a project skill.");
    }
    const activeRoot = isWorkspace ? fs.realpathSync.native(input.cwd!)
      : path.resolve(input.cwd ?? this.projects[0]?.path ?? process.cwd());
    const catalog = this.listPlugins(activeRoot);
    if (input.edit !== undefined) {
      const current = catalog.find((item) => item.id === input.edit?.id);
      if (!current) throw new Error("Skill no longer available. Reopen it before saving.");
      const original = readEditableSkill(current, activeRoot, this.extensionsDir);
      const saved = writeSkillSource(input, current, original);
      if (this.customLocalPlugins.some((item) => item.id === current.id)) {
        this.customLocalPlugins = this.customLocalPlugins.map((item) => item.id === current.id ? saved : item);
        writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
      }
      return saved;
    }

    const slug = newSkillSlug(input.name);
    const id = isWorkspace ? `local.skill.workspace.${slug}` : `local.skill.${slug}`;
    const root = isWorkspace ? path.join(activeRoot, ".zenshi") : this.extensionsDir;
    if (catalog.some((entry) => entry.id === id || (entry.category === "skill" && entry.source === "local" &&
        !entry.skillReadOnly && entry.name === slug && entry.id.startsWith("local.skill.workspace.") === isWorkspace))) {
      throw new Error("A skill with this name already exists. Open it to edit it.");
    }
    const item = writeSkillSource(input, {
      id, name: slug, version: "0.1.0", description: input.description,
      category: "skill", hasAuxPanel: true, author: isWorkspace ? "workspace" : "local",
      installed: true, enabled: true, verifiedSignature: false, source: "local",
      path: path.join(root, "skills", slug, "SKILL.md"),
    });

    if (!isWorkspace) {
      this.customLocalPlugins = [item, ...this.customLocalPlugins.filter((p) => p.id !== id)];
      writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
    }
    this.pluginEnabledMap[id] = true;
    writeJsonAtomic(this.pluginsStateFile, this.pluginEnabledMap);
    this.syncManagedExtensions();
    return item;
  }

  private parseMcpSpecFromInput(input: DesktopRpcMap["mcp.testServer"]["params"]): { readonly serverName: string; readonly spec: Record<string, unknown> } {
    if (input.rawJson && input.rawJson.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(input.rawJson);
      } catch {
        throw new Error("Invalid MCP JSON.");
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("MCP JSON must be an object.");
      }
      const obj = parsed as Record<string, unknown>;
      if (obj["mcpServers"] && typeof obj["mcpServers"] === "object") {
        const map = obj["mcpServers"] as Record<string, Record<string, unknown>>;
        const firstKey = Object.keys(map)[0];
        if (!firstKey || !map[firstKey]) {
          throw new Error('MCP "mcpServers" object cannot be empty.');
        }
        return { serverName: firstKey, spec: map[firstKey]! };
      }
      if (typeof obj["command"] === "string" || typeof obj["url"] === "string" || typeof obj["serverUrl"] === "string") {
        const fallbackName = (input.name?.trim() || "custom-mcp").replace(/[^A-Za-z0-9_-]/g, "-");
        return { serverName: fallbackName, spec: obj };
      }
      const keys = Object.keys(obj);
      const firstNamed = keys[0];
      if (
        keys.length === 1 &&
        firstNamed &&
        typeof obj[firstNamed] === "object" &&
        obj[firstNamed] !== null
      ) {
        return {
          serverName: firstNamed,
          spec: obj[firstNamed] as Record<string, unknown>,
        };
      }
      throw new Error('MCP JSON must specify "command", "url", or "mcpServers".');
    }

    const cleanName = (input.name ?? "")
      .trim()
      .replace(/[^A-Za-z0-9_-]/g, "-")
      .replace(/^-+|-+$/g, "");
    if (!cleanName) {
      throw new Error("MCP server name is required.");
    }
    if (input.transport === "http") {
      const cleanUrl = (input.url ?? "").trim();
      if (!cleanUrl) throw new Error("MCP HTTP endpoint URL is required.");
      const spec: Record<string, unknown> = { url: cleanUrl, ...parseMcpTimeouts(input) };
      if (input.headers && Object.keys(input.headers).length > 0) {
        spec["headers"] = input.headers;
      }
      return { serverName: cleanName, spec };
    }

    const cleanCmd = (input.command ?? "").trim();
    if (!cleanCmd) throw new Error("MCP Stdio command is required.");
    const spec: Record<string, unknown> = {
      command: cleanCmd,
      ...parseMcpTimeouts(input),
      ...(input.serverCwd ? { cwd: input.serverCwd } : {}),
      ...(input.args && input.args.length > 0 ? { args: [...input.args] } : {}),
      ...(input.env && Object.keys(input.env).length > 0 ? { env: { ...input.env } } : {}),
    };
    return { serverName: cleanName, spec };
  }

  saveMcpServer(input: DesktopRpcMap["mcp.saveServer"]["params"]): PluginCatalogItem {
    const { serverName, spec } = this.parseMcpSpecFromInput(input);
    // Validate with runtime rules, but persist only the unexpanded input.
    parseMcpConfigJson(JSON.stringify({ mcpServers: { [serverName]: spec } }));
    const activeRoot = path.resolve(
      input.cwd && input.cwd !== "." ? input.cwd : (this.projects[0]?.path ?? process.cwd()),
    );
    const isWorkspace = input.scope === "workspace";
    const rootConfig = path.join(activeRoot, "mcp_config.json");
    const editRoot = isWorkspace && input.editProjectConfig === true;
    const mcpFile = editRoot ? rootConfig : isWorkspace
      ? path.join(activeRoot, ".zenshi", "mcp.json")
      : path.join(this.extensionsDir, "mcp.json");
    if ([path.dirname(mcpFile), mcpFile].some((entry) => fs.lstatSync(entry, { throwIfNoEntry: false })?.isSymbolicLink())) {
      throw new Error("Linked MCP files are read-only.");
    }
    const current = readJsonSafe<{ mcpServers?: Record<string, Record<string, unknown>> }>(mcpFile);
    if ((!current && fs.existsSync(mcpFile)) || (editRoot && !current?.mcpServers)) {
      throw new Error("Cannot edit an invalid MCP configuration.");
    }
    const mergedServers = {
      ...(current?.mcpServers ?? {}),
      [serverName]: spec,
    };
    writeJsonAtomic(mcpFile, { ...current, mcpServers: mergedServers });

    const id = `local.mcp.${serverName}`;
    const item: PluginCatalogItem = {
      id,
      name: `MCP: ${serverName}`,
      version: "1.0.0",
      description: mcpDescription(spec),
      category: "mcp",
      hasAuxPanel: true,
      author: isWorkspace ? "workspace" : "local",
      installed: true,
      enabled: spec["disabled"] !== true && (this.pluginEnabledMap[id] ?? true),
      verifiedSignature: false,
      source: "local",
      path: mcpFile,
    };

    if (!isWorkspace) {
      this.customLocalPlugins = [item, ...this.customLocalPlugins.filter((p) => p.id !== id)];
      writeJsonAtomic(this.customPluginsFile, this.customLocalPlugins);
    }
    this.pluginEnabledMap[id] = item.enabled;
    writeJsonAtomic(this.pluginsStateFile, this.pluginEnabledMap);
    return item;
  }

  private readonly mcpTests = new Map<string, AbortController>();

  cancelMcpTest(requestId: string): boolean {
    const active = this.mcpTests.get(requestId);
    active?.abort();
    return Boolean(active);
  }

  async testMcpServer(input: DesktopRpcMap["mcp.testServer"]["params"]): Promise<McpConnectionTestResult> {
    const requestId = input.requestId ?? crypto.randomUUID();
    const controller = new AbortController();
    this.cancelMcpTest(requestId);
    this.mcpTests.set(requestId, controller);
    let name = input.name?.trim() || "mcp";
    try {
      const cwd = path.resolve(input.cwd && input.cwd !== "." ? input.cwd : (this.projects[0]?.path ?? process.cwd()));
      let spec: Readonly<Record<string, unknown>>;
      if (input.pluginId) {
        const snap = this.readExtensionSource(input.pluginId, cwd);
        if (!snap.mcpServerSpec) throw new Error("No MCP server configuration.");
        name = snap.mcpServerName ?? name;
        spec = snap.mcpServerSpec;
      } else {
        const parsed = this.parseMcpSpecFromInput(input);
        name = parsed.serverName;
        spec = parsed.spec;
      }
      return await probeMcpServer(name, spec, cwd, controller.signal);
    } catch {
      return { ok: false, phase: "config", serverName: name, latencyMs: 0, tools: [], error: "Invalid MCP configuration" };
    } finally {
      if (this.mcpTests.get(requestId) === controller) this.mcpTests.delete(requestId);
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Route Telemetry Simulation (for Settings -> Models & Smart Routing)
  // -------------------------------------------------------------------------

  simulateRoute(options: {
    readonly groupId?: string;
    readonly sourceId?: string;
    readonly triggerFailover?: boolean;
    readonly statusCode?: number;
  } = {}): { readonly reqId: string; readonly ok: boolean } {
    const reqId = `sim-${crypto.randomUUID().slice(0, 8)}`;
    const routing = this.settings.routing;
    const group =
      routing.groups.find((g) => g.id === options.groupId) ??
      routing.groups.find((g) => g.id === routing.activeGroupId) ??
      routing.groups[0];

    const groupId = group?.id ?? "group/smart-default";
    const strategy = group?.strategy ?? "smart";
    const sourceId = options.sourceId ?? "route-simulator";

    const configured = routing.endpoints.filter(
      (ep) => ep.enabled && (!group?.endpointIds.length || group.endpointIds.includes(ep.id)),
    );
    const available = configured.filter((ep) => !isEndpointPaused(ep));
    if (configured.length && !available.length) return { reqId, ok: false };
    const primary = available[0]?.id ?? "ep-flagship-primary";
    const backup = available[1]?.id ?? (!configured.length && options.triggerFailover ? "ep-reasoning-backup" : primary);
    const triggerFailover = group?.enableFailover !== false && options.triggerFailover === true && backup !== primary;
    const statusCode = options.statusCode ?? 429;

    const emit = (event: DesktopEvent): void => {
      this.emitEvent?.(event);
    };

    const t0 = Date.now();
    emit({
      type: "route:dispatch",
      payload: {
        reqId,
        sourceId,
        groupId,
        strategy,
        timestamp: t0,
      },
    });

    setTimeout(() => {
      emit({
        type: "route:hop",
        payload: {
          reqId,
          fromNode: "hub",
          toNode: primary,
          reason: `${strategy}: selected ${primary}`,
          timestamp: Date.now(),
        },
      });
    }, 350);

    if (triggerFailover) {
      setTimeout(() => {
        emit({
          type: "route:failover",
          payload: {
            reqId,
            failedNode: primary,
            nextNode: backup,
            statusCode,
            reason: `${statusCode} rate limited — switching to ${backup}`,
            timestamp: Date.now(),
          },
        });
      }, 1150);

      setTimeout(() => {
        emit({
          type: "route:hop",
          payload: {
            reqId,
            fromNode: "hub",
            toNode: backup,
            reason: `failover: rerouted to ${backup}`,
            timestamp: Date.now(),
          },
        });
      }, 1780);

      setTimeout(() => {
        emit({
          type: "route:complete",
          payload: {
            reqId,
            targetNode: backup,
            ttftMs: 390,
            durationMs: 2450,
            savedUsd: 0.0042,
            usage: {
              inputTokens: 1420,
              outputTokens: 380,
              cacheReadTokens: 960,
              cacheWriteTokens: 120,
              totalTokens: 2880,
              estimatedCostUsd: 0.0031,
            },
            timestamp: Date.now(),
          },
        });
      }, 2750);
    } else {
      setTimeout(() => {
        emit({
          type: "route:complete",
          payload: {
            reqId,
            targetNode: primary,
            ttftMs: 280,
            durationMs: 1420,
            savedUsd: 0.0068,
            usage: {
              inputTokens: 1180,
              outputTokens: 410,
              cacheReadTokens: 840,
              cacheWriteTokens: 0,
              totalTokens: 2430,
              estimatedCostUsd: 0.0024,
            },
            timestamp: Date.now(),
          },
        });
      }, 1550);
    }

    return { reqId, ok: true };
  }
}

// ---------------------------------------------------------------------------
// Lightweight 5-Field Cron Next-Occurrence Evaluator
// ---------------------------------------------------------------------------

function matchCronField(field: string, value: number, min: number, max: number): boolean {
  if (field === "*") return true;
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.trim().split("/");
    const step = stepPart ? Number.parseInt(stepPart, 10) : 1;
    if (!Number.isFinite(step) || step <= 0) continue;

    let start = min;
    let end = max;
    if (rangePart && rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-").map((x) => Number.parseInt(x, 10));
        if (Number.isFinite(a) && Number.isFinite(b)) {
          start = a!;
          end = b!;
        }
      } else {
        const exact = Number.parseInt(rangePart, 10);
        if (Number.isFinite(exact)) {
          if (!stepPart) {
            if (value === exact) return true;
            continue;
          }
          start = exact;
        }
      }
    }
    if (value >= start && value <= end && (value - start) % step === 0) {
      return true;
    }
  }
  return false;
}

export function estimateNextCronTimestamp(cronExpr: string, afterMs = Date.now()): number {
  const fields = cronExpr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return afterMs + 3_600_000;
  }
  const [minF, hourF, domF, monF, dowF] = fields as [string, string, string, string, string];
  const candidate = new Date(afterMs);
  candidate.setSeconds(0, 0);
  candidate.setMinutes(candidate.getMinutes() + 1);

  const horizonMs = afterMs + 366 * 86_400_000;
  let guard = 0;
  while (candidate.getTime() <= horizonMs && guard < 530_000) {
    guard += 1;
    if (!matchCronField(monF, candidate.getMonth() + 1, 1, 12)) {
      candidate.setMonth(candidate.getMonth() + 1, 1);
      candidate.setHours(0, 0, 0, 0);
      continue;
    }
    const dow = candidate.getDay();
    const dowMatch =
      matchCronField(dowF, dow, 0, 7) || (dow === 0 && matchCronField(dowF, 7, 0, 7));
    if (!matchCronField(domF, candidate.getDate(), 1, 31) || !dowMatch) {
      candidate.setDate(candidate.getDate() + 1);
      candidate.setHours(0, 0, 0, 0);
      continue;
    }
    if (!matchCronField(hourF, candidate.getHours(), 0, 23)) {
      candidate.setHours(candidate.getHours() + 1, 0, 0, 0);
      continue;
    }
    if (matchCronField(minF, candidate.getMinutes(), 0, 59)) {
      return candidate.getTime();
    }
    candidate.setMinutes(candidate.getMinutes() + 1);
  }
  return afterMs + 3_600_000;
}

async function probeEndpointHttpGet(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs: number,
  proxyUrl?: string,
): Promise<{ readonly status: number; readonly bodyText: string }> {
  const probeFetch = resolveEndpointFetch({ proxyUrl }, createLocalAwareFetch());
  const res = await probeFetch(urlStr, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const bodyText = await res.text().catch(() => "");
  return { status: res.status, bodyText };
}
