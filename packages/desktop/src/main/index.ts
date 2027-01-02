import { spawn } from "node:child_process";
import { DesktopWorktreeStorage } from "./worktree-storage.js";
import { openPluginDirectory } from "./plugin-directory-action.js";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  MenuItem,
  nativeImage,
  nativeTheme,
  net,
  Notification,
  powerSaveBlocker,
  protocol,
  safeStorage,
  screen,
  session as electronSession,
  shell,
  Tray,
  WebContentsView,
} from "electron";
import {
  DESKTOP_IPC_CHANNELS,
  MIN_WINDOW_HEIGHT,
  MIN_WINDOW_WIDTH,
  PLUGIN_VIEW_PROTOCOL,
  appendSegmentTextDelta,
  appendSegmentThinkingDelta,
  appendSegmentToolCall,
  freezeTrailingThinkingSegment,
  resolveRoutingGroupContextWindow,
  resolveSessionRouting,
  SURFACE_HEX,
  type AppIconId,
  type ApprovalDecisionType,
  type ArtifactKind,
  type ArtifactSummary,
  type BackgroundTaskItem,
  type BrowserActionInput,
  type ChatMessageItem,
  type ContextBreakdownSnapshot,
  type ContextMentionCandidate,
  type ConversationAttachment,
  type DesktopBootstrapPayload,
  type DesktopCheckpointItem,
  type RevertFilePreviewItem,
  type DesktopEvent,
  type DesktopGoalSnapshot,
  type DesktopTodoItem,
  type DesktopTodoSnapshot,
  type DesktopTokenUsage,
  type ExecutionPolicyMode,
  type PendingQuestionRequest,
  type PendingToolApprovalItem,
  type PromptQuestionItem,
  type QueuedTurnItem,
  type ReasoningEffort,
  type ResolvedTheme,
  type RouteCompletePayload,
  type RouteDispatchPayload,
  type RouteErrorPayload,
  type RouteFailoverPayload,
  type RouteHopPayload,
  type RouteTraceRecord,
  type RoutingPoolConfig,
  type ScheduledTaskItem,
  type SessionDetail,
  type SessionSearchHit,
  type SessionSummary,
  type SlashCommandItem,
  type SubagentItem,
  type ThemeMode,
  type ToolCallBlock,
  type UsageLedgerRollup,
  type UsageLedgerSnapshot,
  type VisualArtifactAuditReport,
  type VisualViewportAuditSummary,
  type VisualViewportDefect,
  type WebSearchSettings,
  type WindowControlRequest,
  type WindowControlResponse,
  type WindowInfo,
} from "../shared/contracts.js";
import { DesktopSessionIndex, settleMessages } from "./session-index.js";
import { formatSessionAsMarkdown } from "../shared/session-markdown.js";
import { duplicateSessionTranscript } from "./session-transcript.js";
import { copyConversationSwarm, locateSwarm, swarmScope } from "./swarm-snapshot.js";
import { forkOffline, forkTarget, legacyForkSelection, type ForkResult } from "./session-fork.js";
import { engineKeyPool, engineWorkerBudget } from "./routing-connection.js";
import { isRoutingPaused } from "../shared/provider-defaults.js";
import { classifyTurnError } from "../shared/turn-error.js";
import { canDeleteConfirmed, deleteArchived, manageConversations } from "../shared/archive-deletion.js";
import { enabledPluginUi, pluginDisabled } from "../shared/plugin-lifecycle.js";
import { goalBusyMessage, goalCommandKind } from "../shared/goal-command.js";
import { findWorkspaceBlank, isPristineBlank } from "../shared/blank-session.js";
import { duplicateDirectory, isCurrentTarget, quickEntryTarget, sessionDirectory } from "../shared/session-directory.js";
import { readRouteKeyActivity } from "./route-key-activity.js";

const CANCELLED_TOOL_OUTPUT_RE =
  /^(?:Tool execution cancelled by abort signal\.|\[aborted after \d+ms\]|Aborted\.|Interrupted before tool completion\.|\[Request interrupted by user[^\]]*\]|Skipped due to (?:abort|cancel|steering))/i;

function isCancelledToolOutput(output: string): boolean {
  return CANCELLED_TOOL_OUTPUT_RE.test(output.trim());
}
import {
  ATTACHMENT_IMAGE_MIME_BY_EXT,
  extractMultimodalAttachments,
  MAX_MENTION_FILE_INLINE_CHARS,
} from "./attachment-hydration.js";
import {
  captureDesktopScreenPreviews,
  IsolatedBrowserController,
} from "./browser-controller.js";
import { ComputerController } from "./computer-controller.js";
import { DevServerManager } from "./dev-server-detector.js";
import { DesktopIpcBus, type RpcHandlerRegistry } from "./ipc-bus.js";
import { PeerMailbox, type PeerSession } from "./peer-mailbox.js";
import { localRouteDispatch, RouteActivity } from "../shared/route-activity.js";
import type { PeerMessage } from "../shared/peer-messages.js";
import { attachStartupLoadingOverlay } from "./loading-overlay.js";
import {
  MEDIA_VIEW_PROTOCOL,
  serveLocalMediaRequest,
} from "./media-protocol.js";
import {
  PluginViewHostManager,
  type PluginViewAdapterHandle,
} from "./plugin-views.js";
import { dispatchComputerRequest, resolveDefaultCliBinPath, SidecarSupervisor } from "./sidecar.js";
import { TerminalManager } from "./terminal-manager.js";
import {
  AppUpdaterService,
  createProxySafeUpdaterFetch,
  HotSidecarRuntimeManager,
} from "./updater.js";
import {
  clampWindowBoundsToDisplays,
  clampZoomLevel,
  loadWindowState,
  saveWindowState,
  stepZoomLevel,
  type DisplayWorkArea,
  type PersistedWindowState,
} from "./window-state.js";
import {
  DEFAULT_SLASH_COMMANDS,
  WorkspaceService,
} from "./workspace-service.js";

const currentDir = path.dirname(fileURLToPath(import.meta.url));

protocol.registerSchemesAsPrivileged([
  {
    scheme: PLUGIN_VIEW_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: false,
    },
  },
  {
    scheme: MEDIA_VIEW_PROTOCOL,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
      corsEnabled: true,
      bypassCSP: true,
    },
  },
]);

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === "light" || mode === "dark") return mode;
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

function getDisplayWorkAreas(): readonly DisplayWorkArea[] {
  return screen.getAllDisplays().map((d) => ({
    x: d.workArea.x,
    y: d.workArea.y,
    width: d.workArea.width,
    height: d.workArea.height,
  }));
}

function summarizeToolArgs(args: Readonly<Record<string, unknown>>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(args)) {
    const raw = typeof v === "string" ? v : JSON.stringify(v);
    const short = raw.length > 48 ? `${raw.slice(0, 45)}...` : raw;
    parts.push(`${k}=${short}`);
  }
  return parts.join(" ");
}

function mapExecutionPolicyToApproval(
  policy: ExecutionPolicyMode,
): "always-proceed" | "ask" | "read-only" {
  if (
    policy === "plan" ||
    policy === "request-review" ||
    policy === "accept-edits" ||
    policy === "strict"
  ) {
    return "ask";
  }
  return "always-proceed";
}

function buildEngineWebOptions(
  ws: WebSearchSettings | undefined,
): Readonly<Record<string, string>> {
  if (!ws) return { preferredBackend: "auto" };
  const cleanKey = (v: string | undefined) =>
    v && v.trim().length > 0 && !v.includes("••••") ? v.trim() : undefined;
  return {
    preferredBackend: ws.preferredBackend ?? "auto",
    ...(cleanKey(ws.exaApiKey) ? { exaApiKey: cleanKey(ws.exaApiKey)! } : {}),
    ...(cleanKey(ws.tavilyApiKey) ? { tavilyApiKey: cleanKey(ws.tavilyApiKey)! } : {}),
    ...(cleanKey(ws.firecrawlApiKey) ? { firecrawlApiKey: cleanKey(ws.firecrawlApiKey)! } : {}),
    ...(cleanKey(ws.braveApiKey) ? { braveApiKey: cleanKey(ws.braveApiKey)! } : {}),
    ...(cleanKey(ws.perplexityApiKey) ? { perplexityApiKey: cleanKey(ws.perplexityApiKey)! } : {}),
    ...(ws.searxngUrl?.trim() ? { searxngUrl: ws.searxngUrl.trim() } : {}),
  };
}

function resolveEndpointApiKey(
  dialect: string,
  explicitApiKey: string | undefined,
): string | undefined {
  if (explicitApiKey && explicitApiKey.trim().length > 0 && !explicitApiKey.includes("••••")) {
    return explicitApiKey.trim();
  }
  if (process.env["ZENSHI_API_KEY"]) return process.env["ZENSHI_API_KEY"];
  if (dialect === "anthropic-messages") return process.env["ANTHROPIC_API_KEY"];
  if (dialect === "gemini") return process.env["GEMINI_API_KEY"];
  return process.env["OPENAI_API_KEY"];
}

function buildEngineRouterPayload(routing: RoutingPoolConfig): {
  readonly endpoints: Record<string, unknown>[];
  readonly groups: Record<string, unknown>[];
  readonly activeGroupId: string;
  readonly hasConfiguredEndpoint: boolean;
  readonly hasLiveEndpoint: boolean;
} {
  const now = Date.now();
  let hasConfiguredEndpoint = false;
  let hasLiveEndpoint = false;
  const endpoints = routing.endpoints.map((ep) => {
    const { apiKeyEntries, apiKeys: cleanPoolKeys } = engineKeyPool(ep);
    const apiKey = ep.apiKeyEntries?.length
      ? apiKeyEntries[0]?.key
      : resolveEndpointApiKey(ep.dialect, ep.apiKey);
    const maxConcurrency = ep.modelMaxConcurrency ?? ep.providerMaxConcurrency ?? ep.maxConcurrency;
    const isLocal = ep.billing === "local" || ep.baseUrl.includes("127.0.0.1") || ep.baseUrl.includes("localhost");
    // Keep configured pools in the engine for automatic expiry and precise access diagnostics.
    if (ep.enabled && (apiKey || cleanPoolKeys.length > 0 || isLocal || ep.apiKeyEntries?.some((e) => e.enabled !== false && e.key))) {
      hasConfiguredEndpoint = true;
      if (!isRoutingPaused(ep.pausedUntil, now) &&
          (!ep.apiKeyEntries?.length || apiKeyEntries.some((e) => !isRoutingPaused(e.pausedUntil, now)))) {
        hasLiveEndpoint = true;
      }
    }
    return {
      id: ep.id,
      label: ep.label,
      ...(ep.providerLabel?.trim() ? { providerLabel: ep.providerLabel.trim() } : {}),
      dialect: ep.dialect,
      baseUrl: ep.baseUrl,
      model: ep.model,
      ...(ep.reasoningEfforts ? { reasoningEfforts: ep.reasoningEfforts } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(cleanPoolKeys.length > 0 ? { apiKeys: cleanPoolKeys } : {}),
      ...(ep.apiKeyEntries?.length ? { apiKeyEntries } : {}),
      ...(ep.keySelectionMode ? { keySelectionMode: ep.keySelectionMode } : {}),
      ...(ep.authMode ? { authMode: ep.authMode } : {}),
      ...(maxConcurrency !== undefined ? { maxConcurrency } : {}),
      ...(ep.requestsPerMinute !== undefined ? { requestsPerMinute: ep.requestsPerMinute } : {}),
      ...(ep.minIntervalMs !== undefined ? { minIntervalMs: ep.minIntervalMs } : {}),
      ...(ep.wireModel ? { wireModel: ep.wireModel } : {}),
      ...(ep.proxyUrl ? { proxyUrl: ep.proxyUrl } : {}),
      ...(ep.headers ? { headers: ep.headers } : {}),
      ...(ep.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: ep.dailyBudgetUsd } : {}),
      ...(ep.monthlyBudgetUsd !== undefined ? { monthlyBudgetUsd: ep.monthlyBudgetUsd } : {}),
      tier:
        ep.tier === "reasoning"
          ? "flagship"
          : ep.tier === "standard"
            ? "balanced"
            : ep.tier,
      billing: ep.billing,
      priority: ep.priority,
      weight: ep.weight,
      enabled: ep.enabled,
      ...(ep.pausedUntil !== undefined ? { pausedUntil: ep.pausedUntil } : {}),
      ...(ep.contextWindow !== undefined ? { contextWindow: ep.contextWindow } : {}),
      ...(ep.maxOutputTokens !== undefined ? { maxOutputTokens: ep.maxOutputTokens } : {}),
    };
  });

  const groups = [
    ...routing.groups.map((g) => ({
      id: g.id,
      strategy: g.strategy,
      enableFailover: g.enableFailover !== false,
      ...(g.allowedRoles ? { allowedRoles: g.allowedRoles } : {}),
      ...(g.memberRoles ? { memberRoles: g.memberRoles } : {}),
      endpointIds:
        g.endpointIds.length > 0
          ? g.endpointIds
          : routing.endpoints.filter((e) => e.enabled).map((e) => e.id),
      ...(g.pinnedEndpointId ? { pinnedEndpointId: g.pinnedEndpointId } : {}),
      ...(g.orchestratorEndpointId ? { orchestratorEndpointId: g.orchestratorEndpointId } : {}),
      ...(g.executorEndpointId ? { executorEndpointId: g.executorEndpointId } : {}),
      ...(g.description !== undefined ? { description: g.description } : {}),
      ...(routing.rules && routing.rules.length > 0 ? { rules: routing.rules } : {}),
      cacheAffinityEnabled: routing.cacheAffinityEnabled !== false,
      cacheAffinityTtlMs: (routing.cacheAffinityTtlSec ?? 300) * 1000,
    })),
    ...routing.endpoints
      .filter((e) => e.enabled)
      .map((ep) => ({
        id: `model/${ep.id}`,
        strategy: "sequential",
        endpointIds: [ep.id],
        description: `Direct pin to ${ep.label || ep.model}`,
      })),
  ];

  return {
    endpoints,
    groups,
    activeGroupId: routing.activeGroupId,
    hasConfiguredEndpoint,
    hasLiveEndpoint,
  };
}

const ARTIFACT_NOISE_DIRS = new Set([
  "node_modules",
  ".git",
  ".jj",
  "scratch",
  ".system_generated",
  ".tempmediastorage",
  "browser_sandbox",
  "computer_sandbox",
  "dist",
  "out",
  ".next",
  "build",
  "target",
  "__pycache__",
]);

const ARTIFACT_CODE_EXTS = new Set([
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".scss",
  ".py",
  ".rs",
  ".go",
  ".java",
  ".cpp",
  ".c",
  ".h",
  ".json",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".svg",
  ".csv",
  ".tsv",
  ".sql",
  ".sh",
  ".ps1",
  ".txt",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
]);

const ARTIFACT_BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".pdf",
  ".docx",
  ".xlsx",
  ".pptx",
]);

const ARTIFACT_WRITE_TOOLS = new Set([
  "write",
  "edit",
  "file_write",
  "write_file",
  "edit_file",
  "apply_patch",
]);

const MAX_ARTIFACTS_PER_SESSION = 60;
const MAX_ARTIFACTS_TOTAL = 400;

function retainArtifactsBySession(
  items: readonly ArtifactSummary[],
): ArtifactSummary[] {
  const counts = new Map<string, number>();
  const kept: ArtifactSummary[] = [];
  for (const art of items) {
    const key = art.sessionId ?? "__global__";
    const cur = counts.get(key) ?? 0;
    if (cur >= MAX_ARTIFACTS_PER_SESSION) continue;
    counts.set(key, cur + 1);
    kept.push(art);
    if (kept.length >= MAX_ARTIFACTS_TOTAL) break;
  }
  return kept;
}

export function inferArtifactKindFromPath(filePath: string): ArtifactKind | null {
  const normalized = filePath.replace(/\\/g, "/");
  const segments = normalized.split("/").filter(Boolean);
  // Check directory segments (all except basename) for noise directories
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (ARTIFACT_NOISE_DIRS.has(segments[i]!.toLowerCase())) {
      return null;
    }
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".html" || ext === ".htm") return "html";
  if (ext === ".md" || ext === ".markdown") return "markdown";
  if (ext === ".mmd" || ext === ".mermaid") return "mermaid";
  if (ext === ".diff" || ext === ".patch") return "diff";
  if (ARTIFACT_CODE_EXTS.has(ext)) return "code";
  return null;
}

const OFFSCREEN_VISUAL_PROBE_JS = `(() => {
  const defects = [];
  const docEl = document.documentElement;
  const vw = window.innerWidth || 320;
  if (docEl && docEl.scrollWidth > vw + 2) {
    defects.push({
      ruleId: "DOM-OVERFLOW-X",
      message: "Document overflows horizontal viewport (" + docEl.scrollWidth + "px > " + vw + "px)."
    });
  }
  const buttons = Array.from(document.querySelectorAll("button, [role='button']"));
  for (const btn of buttons) {
    const label = (btn.textContent || "").trim() || btn.getAttribute("aria-label") || btn.getAttribute("title") || "";
    if (!label) {
      defects.push({
        ruleId: "A11Y-UNLABELED-BTN",
        message: "Interactive button is missing accessible text or aria-label.",
        selector: btn.tagName.toLowerCase()
      });
    }
    const rect = btn.getBoundingClientRect();
    if (rect.width > 0 && rect.right > vw + 2) {
      defects.push({
        ruleId: "DOM-CLIPPED-CTRL",
        message: "Interactive control extends past right viewport edge (" + Math.round(rect.right) + "px > " + vw + "px).",
        selector: btn.tagName.toLowerCase()
      });
    }
  }
  return defects.slice(0, 25);
})()`;

function reconcileRunningCompactionSegments(
  msg: ChatMessageItem,
  targetStatus: "cancelled" | "error",
): ChatMessageItem | null {
  if (!msg.segments?.some((s) => s.kind === "compaction" && s.status === "running")) {
    return null;
  }
  const nextSegments = msg.segments.map((s) =>
    s.kind === "compaction" && s.status === "running"
      ? { ...s, status: targetStatus }
      : s,
  );
  return { ...msg, segments: nextSegments };
}

type PromptContract = import("../shared/contracts.js").DesktopRpcMap["session.prompt"];
// Only the mailbox can supply the second argument. The IPC bus forwards one JSON parameter.
type DesktopHandlers = Omit<RpcHandlerRegistry, "session.prompt"> & {
  "session.prompt": (params: PromptContract["params"], peer?: PeerMessage) => Promise<PromptContract["result"]>;
};

function agentModelChanges(previous: SessionSummary, next: SessionSummary): Record<string, string> | undefined {
  const patch: Record<string, string> = {};
  for (const key of ["swarmModel", "subagentModel", "subagentReasoningEffort"] as const) {
    // Omitted fields keep their current value. An empty string resets an override.
    if (previous[key] !== next[key]) patch[key] = next[key] ?? "";
  }
  return Object.keys(patch).length ? patch : undefined;
}

interface MainSessionRecord {
  summary: SessionSummary;
  messages: ChatMessageItem[];
  queuedTurns: QueuedTurnItem[];
  localQueueIds?: Set<string>;
  queuedRun?: { readonly turnId: string; readonly token: string };
  branches: {
    readonly branchId: string;
    readonly leafId: string;
    readonly label?: string;
    readonly messageCount: number;
    readonly updatedAt: number;
  }[];
  remoteSessionId?: string;
  pendingModelUpdate?: Promise<void>;
  lastEnsureSessionError?: string;
  swarmResume?: { readonly remoteId: string; token?: string };
  stoppingTurn?: Promise<unknown>;
  swarmDispatch?: {
    readonly remoteId: string;
    readonly paused: boolean;
    readonly pendingCount: number;
    readonly scope?: string;
  };
  peerMessaging?: boolean;
  hasPeerHistory?: boolean;
  activeGoal?: boolean;
  compacting?: boolean;
  activeAssistantMsgId?: string;
  activeRunToken?: string;
  activeAttemptToolIds?: Set<string>;
  abortedAssistantMsgIds?: Set<string>;
  needsParagraphBreak?: boolean;
  remoteLeafByMsgId?: Map<string, string | null>;
  remoteLeafMap?: Readonly<Record<string, string | null>>;
}

const EMPTY_LEDGER_ROLLUP: UsageLedgerRollup = Object.freeze({
  requests: 0,
  errors: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
  savedUsd: 0,
});

function addLedgerRollup(
  prev: UsageLedgerRollup | undefined,
  delta: Partial<UsageLedgerRollup>,
): UsageLedgerRollup {
  const base = prev ?? EMPTY_LEDGER_ROLLUP;
  return {
    requests: base.requests + (delta.requests ?? 0),
    errors: base.errors + (delta.errors ?? 0),
    inputTokens: base.inputTokens + (delta.inputTokens ?? 0),
    outputTokens: base.outputTokens + (delta.outputTokens ?? 0),
    cacheReadTokens: base.cacheReadTokens + (delta.cacheReadTokens ?? 0),
    cacheWriteTokens: base.cacheWriteTokens + (delta.cacheWriteTokens ?? 0),
    totalTokens: base.totalTokens + (delta.totalTokens ?? 0),
    estimatedCostUsd: Number(
      (base.estimatedCostUsd + (delta.estimatedCostUsd ?? 0)).toFixed(8),
    ),
    savedUsd: Number((base.savedUsd + (delta.savedUsd ?? 0)).toFixed(8)),
  };
}

interface PendingApprovalEntry {
  readonly item: PendingToolApprovalItem;
  readonly stillValid?: () => boolean;
  readonly resolve: (decision: ApprovalDecisionType) => void;
}

interface PendingQuestionEntry {
  readonly item: PendingQuestionRequest;
  readonly remoteSessionId: string;
  readonly expiresAt?: number;
  readonly resolve: (answers: Readonly<Record<string, readonly string[]>>) => void;
}

export class DesktopMainRuntime {
  private mainWindow: BrowserWindow | null = null;
  private tray: Tray | null = null;
  private windowState: PersistedWindowState;
  private readonly windowStatePath: string;
  private readonly sessionsDir: string;
  private readonly sessionIndex: DesktopSessionIndex;
  private readonly tracesFile: string;
  private readonly devServers = new DevServerManager();
  private readonly usageLedgerFile: string;
  private readonly artifactsFile: string;
  private readonly scheduledRunsFile: string;
  private readonly workspace: WorkspaceService;
  private readonly worktreeStorage: DesktopWorktreeStorage;
  private readonly terminals: TerminalManager;
  private readonly runtimeManager: HotSidecarRuntimeManager;
  private readonly sidecar: SidecarSupervisor;
  private readonly updater: AppUpdaterService;
  private readonly pluginViews: PluginViewHostManager;
  private readonly browserController: IsolatedBrowserController;
  private readonly computerController: ComputerController;
  private readonly ipcBus: DesktopIpcBus;

  private readonly sessions = new Map<string, MainSessionRecord>();
  private readonly peers: PeerMailbox;
  private readonly pendingRemoteSessions = new Map<string, Promise<string | undefined>>();
  private activeSessionId: string | null = null;
  private readonly sessionBrowserTabs = new Map<string, string>();
  private readonly subagents: SubagentItem[] = [];
  private readonly swarmOwnerByCwd = new Map<string, string>();
  private readonly backgroundTasks: BackgroundTaskItem[] = [];
  private readonly artifacts: ArtifactSummary[] = [];
  private readonly routeTraces: RouteTraceRecord[] = [];
  private readonly routeActivity = new RouteActivity();
  private usageLedger: UsageLedgerSnapshot = {
    updatedAt: Date.now(),
    totals: EMPTY_LEDGER_ROLLUP,
    byDay: {},
    byModel: {},
  };
  private readonly pendingApprovals = new Map<string, PendingApprovalEntry>();
  private readonly pendingQuestions = new Map<string, PendingQuestionEntry>();
  private readonly registeredPartitions = new Set<string>();
  private readonly runningScheduledIds = new Set<string>();
  private readonly scheduledStops = new Map<string, () => Promise<boolean>>();
  private scheduleSupervisorTimer: ReturnType<typeof setInterval> | null = null;
  private persistSessionsTimer: ReturnType<typeof setTimeout> | null = null;
  private persistTracesTimer: ReturnType<typeof setTimeout> | null = null;
  private persistUsageTimer: ReturnType<typeof setTimeout> | null = null;
  private persistArtifactsTimer: ReturnType<typeof setTimeout> | null = null;
  private routerConfigured = false;
  private periodicUpdateTimer: ReturnType<typeof setInterval> | null = null;
  private powerSaveBlockerId: number | null = null;

  constructor() {
    const dataDir = path.join(app.getPath("userData"), "zenshi-state");
    this.windowStatePath = path.join(dataDir, "window-state.json");
    this.sessionsDir = path.join(dataDir, "sessions");
    this.sessionIndex = new DesktopSessionIndex(path.join(dataDir, "sessions-index.json"));
    this.tracesFile = path.join(dataDir, "route-traces.json");
    this.usageLedgerFile = path.join(dataDir, "usage-ledger.json");
    this.artifactsFile = path.join(dataDir, "artifacts.json");
    this.scheduledRunsFile = path.join(dataDir, "scheduled-runs.json");
    fs.mkdirSync(this.sessionsDir, { recursive: true });
    this.windowState = loadWindowState(this.windowStatePath);

    try {
      if (fs.existsSync(this.scheduledRunsFile)) {
        const persistedRuns = JSON.parse(
          fs.readFileSync(this.scheduledRunsFile, "utf8"),
        ) as BackgroundTaskItem[];
        if (Array.isArray(persistedRuns)) {
          for (const item of persistedRuns.slice(0, 100)) {
            if (item && typeof item.id === "string") {
              this.backgroundTasks.push(
                item.status === "running"
                  ? { ...item, status: "stopped", finishedAt: Date.now() }
                  : item,
              );
            }
          }
        }
      }
    } catch {
      // Ignore corrupt scheduled-runs history cleanly
    }

    this.workspace = new WorkspaceService({
      dataDir,
      ...(app.isPackaged ? {} : { defaultWorkspacePath: process.cwd() }),
      emitEvent: (event) => this.emitEvent(event),
      marketplaceFetch: ((input: RequestInfo | URL, init?: RequestInit) =>
        net.fetch(
          input instanceof URL ? input.toString() : (input as string | Request),
          init,
        )) as typeof fetch,
      secretVault: {
        encrypt: (plain) => {
          if (safeStorage.isEncryptionAvailable()) {
            return `enc:safe:${safeStorage.encryptString(plain).toString("base64")}`;
          }
          throw new Error("safeStorage unavailable");
        },
        decrypt: (cipher) => {
          if (cipher.startsWith("enc:safe:") && safeStorage.isEncryptionAvailable()) {
            const buf = Buffer.from(cipher.slice("enc:safe:".length), "base64");
            return safeStorage.decryptString(buf);
          }
          return cipher;
        },
      },
    });

    this.terminals = new TerminalManager({
      defaultCwd: this.workspace.listProjects()[0]?.path ?? process.cwd(),
      onData: (chunk) => this.emitEvent({ type: "terminal:data", payload: chunk }),
      onExit: (exitInfo) => this.emitEvent({ type: "terminal:exit", payload: exitInfo }),
    });

    const bundledCliPath = resolveDefaultCliBinPath(currentDir);
    let resolvedPkgVersion: string | undefined;
    for (const pkgCand of [
      path.resolve(currentDir, "../../package.json"),
      path.resolve(currentDir, "../../../package.json"),
    ]) {
      try {
        if (fs.existsSync(pkgCand)) {
          const pkgJson = JSON.parse(fs.readFileSync(pkgCand, "utf8")) as {
            name?: string;
            version?: string;
          };
          if (
            typeof pkgJson.version === "string" &&
            pkgJson.version.trim().length > 0 &&
            (!pkgJson.name || pkgJson.name.includes("zenshi"))
          ) {
            resolvedPkgVersion = pkgJson.version.trim();
            break;
          }
        }
      } catch {
        // Ignore package.json read failure
      }
    }
    const appVersion =
      (app.isPackaged ? app.getVersion() : resolvedPkgVersion) ||
      resolvedPkgVersion ||
      app.getVersion() ||
      "0.1.0";

    this.runtimeManager = new HotSidecarRuntimeManager({
      userDataDir: dataDir,
      bundledVersion: appVersion,
      bundledCliPath,
    });

    const activeCliEntry = this.runtimeManager.getActiveEntryPath() ?? bundledCliPath ?? undefined;
    const isCustomHotRuntime =
      activeCliEntry !== undefined &&
      bundledCliPath !== null &&
      path.resolve(activeCliEntry) !== path.resolve(bundledCliPath);

    this.sidecar = new SidecarSupervisor({
      cliBinPath: activeCliEntry,
      cwd: this.workspace.listProjects()[0]?.path ?? process.cwd(),
      preferEmbedded: !isCustomHotRuntime,
      onNotification: (method, params) => this.handleSidecarNotification(method, params),
      onServerRequest: (method, params) => this.handleServerRequest(method, params),
      onStatusChange: (status) => {
        if (status.state !== "ready") {
          this.routerConfigured = false;
          for (const rec of this.sessions.values()) {
            if (rec.swarmResume?.token && rec.remoteSessionId === rec.swarmResume.remoteId) {
              this.handleSidecarNotification("swarm.coordinator", {
                sessionId: rec.remoteSessionId, turnId: rec.swarmResume.token,
                phase: "end", stopReason: "error", error: status.lastError || "Swarm runtime disconnected.",
              });
            }
            delete rec.swarmResume;
            delete rec.remoteSessionId;
            delete rec.peerMessaging;
          }
          this.peers?.disconnect();
          this.computerController?.endTurn();
          this.dismissEngineRequests();
        }
        if (status.lastError) {
          this.updater?.recordError("sidecar", status.lastError);
        }
        this.emitEvent({ type: "sidecar:status", payload: status });
      },
    });

    const customFeedUrl = process.env["ZENSHI_UPDATE_FEED_URL"]?.trim();
    this.updater = new AppUpdaterService({
      currentVersion: appVersion,
      userDataDir: dataDir,
      isPackaged: app.isPackaged,
      ...(customFeedUrl ? { feedBaseUrl: customFeedUrl } : {}),
      runtimeManager: this.runtimeManager,
      fetchImpl: createProxySafeUpdaterFetch((url) =>
        net.fetch(url, { cache: "no-store" }),
      ),
      getSidecarStatus: () => this.sidecar.getStatus(),
      onApplyInstall: (downloadedPath) => {
        if (process.platform === "win32" && downloadedPath.toLowerCase().endsWith(".exe")) {
          const child = spawn(downloadedPath, ["--updated"], {
            detached: true,
            stdio: "ignore",
          });
          child.unref();
          app.exit(0);
          return;
        }
        if (
          downloadedPath.toLowerCase().endsWith(".dmg") ||
          downloadedPath.toLowerCase().endsWith(".appimage") ||
          downloadedPath.toLowerCase().endsWith(".deb")
        ) {
          void shell.openPath(downloadedPath);
          app.exit(0);
          return;
        }
        app.relaunch();
        app.exit(0);
      },
      onStateChange: (state) => this.emitEvent({ type: "updater:state", payload: state }),
    });

    this.pluginViews = new PluginViewHostManager({
      adapterFactory: {
        createView: (opts) => this.createElectronPluginView(opts),
      },
      onMessage: (event) => this.emitEvent({ type: "pluginView:message", payload: event }),
    });

    const initialAppearance = this.workspace.getSettings().appearance;
    this.browserController = new IsolatedBrowserController({
      userDataDir: dataDir,
      onUpdate: (state) => this.emitEvent({ type: "browser:updated", payload: state }),
      ...(initialAppearance.browserDefaultViewport
        ? { initialViewport: initialAppearance.browserDefaultViewport }
        : {}),
      ...(initialAppearance.browserDefaultWireframes !== undefined
        ? { initialShowWireframes: initialAppearance.browserDefaultWireframes }
        : {}),
    });

    this.computerController = new ComputerController({
      getAppearance: () => this.workspace.getSettings().appearance,
      getAppDisplayId: () => this.mainWindow && !this.mainWindow.isDestroyed()
        ? screen.getDisplayMatching(this.mainWindow.getBounds()).id : undefined,
      onOverlayChange: (overlay) => this.emitEvent({ type: "computer:overlay", payload: overlay }),
      onApprovalRequest: (event) =>
        this.emitEvent({ type: "computer:approval-request", payload: event }),
      onCancelApprovals: (sessionId) => {
        for (const [requestId, { item, resolve }] of this.pendingApprovals) {
          if (sessionId && item.sessionId !== sessionId) continue;
          if (item.toolName !== "computer" && !item.externalDesktopInput) continue;
          this.pendingApprovals.delete(requestId);
          resolve("decline");
          this.emitEvent({
            type: "approval:resolved",
            payload: { requestId, sessionId: item.sessionId, decision: "decline" },
          });
        }
      },
      onStateChange: (snapshot) =>
        this.emitEvent({ type: "computer:state-changed", payload: snapshot }),
    });

    const handlers = this.buildRpcHandlers();
    this.ipcBus = new DesktopIpcBus({
      handlers,
      windowHandler: (req) => this.handleWindowControl(req),
      allowedOrigins: process.env["ELECTRON_RENDERER_URL"]
        ? [new URL(process.env["ELECTRON_RENDERER_URL"]).origin]
        : [],
    });

    this.loadPersistedTraces();
    this.loadPersistedUsageLedger();
    this.loadPersistedArtifacts();
    if (!this.loadPersistedSessions()) {
      this.seedInitialSession();
      this.schedulePersistSessions();
    }
    this.worktreeStorage = new DesktopWorktreeStorage(() => this.workspace.listProjects(), () => [
      ...[...this.sessions.values()].map((record) => record.summary.cwd),
      ...this.terminals.list().filter((item) => item.status === "running").map((item) => item.cwd),
      ...this.backgroundTasks.filter((item) => item.status === "running").map((item) => item.cwd),
      ...this.workspace.listScheduledTasks().flatMap((task) => {
        const project = task.projectId && this.workspace.listProjects().find((item) => item.id === task.projectId);
        return project ? [project.path] : [];
      }),
    ]);
    void this.worktreeStorage.maintain();
    this.peers = new PeerMailbox({
      file: path.join(dataDir, "session-inbox.json"),
      sessions: () => this.peerSessions(),
      changed: (sessionIds) => {
        let retain = false;
        for (const id of sessionIds) {
          const rec = this.sessions.get(id);
          if (rec && !rec.hasPeerHistory) {
            rec.hasPeerHistory = true;
            this.markSessionActivity(id);
            retain = true;
          }
        }
        // An empty scratch conversation may have pending mail before it has a chat row.
        if (retain) this.flushSessionsIndexSync();
        this.dropInvalidPeerApprovals();
        this.emitEvent({ type: "peer:changed", payload: { sessionIds } });
      },
      prepare: async (id) => {
        const rec = this.getSessionOrThrow(id);
        if (!buildEngineRouterPayload(this.workspace.getSettings().routing).hasLiveEndpoint) return false;
        const remote = await this.ensureRemoteSession(rec);
        return Boolean(remote && rec.peerMessaging && rec.remoteSessionId === remote);
      },
      dispatch: async (message) => {
        await handlers["session.prompt"]({ sessionId: message.to, prompt: message.text }, message);
      },
    });
  }

  private peerSessions(): PeerSession[] {
    const projects = new Map(this.workspace.listProjects().map((p) => [p.id, p.name]));
    const { projectOverrides } = this.workspace.getSettings();
    const ready = this.sidecar.getStatus().state === "ready";
    return [...this.sessions.values()].filter((r) => !r.summary.archived).map((rec) => {
      const { id, title, projectId, cwd, status } = rec.summary;
      return {
        id, title, projectId, cwd, status,
        project: projects.get(projectId) ?? path.basename(cwd),
        projectTrusted: projects.has(projectId) && projectOverrides[projectId]?.trusted === true,
        permission: this.workspace.getEffectiveProjectSettings(projectId).execution.policy,
        online: Boolean(ready && rec.remoteSessionId && rec.peerMessaging),
        busy: Boolean(rec.activeAssistantMsgId || rec.activeGoal || rec.compacting || status === "working" || status === "waiting" || rec.queuedTurns.length),
      };
    });
  }

  private markSessionActivity(sessionId: string): void {
    const rec = this.sessions.get(sessionId);
    if (!rec || rec.summary.hasSessionActivity || rec.summary.lastPromptAt != null) return;
    rec.summary = { ...rec.summary, hasSessionActivity: true };
    this.schedulePersistSessions();
    this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
  }

  private emitEvent(event: DesktopEvent): void {
    if (event.type === "session:message") {
      const owner = this.sessions.get(event.payload.sessionId);
      if (owner) this.sessionIndex?.changed(owner);
    }
    if (event.type === "goal:updated") {
      const rec = this.sessions.get(event.payload.sessionId);
      if (rec) rec.activeGoal = event.payload.status === "active";
    }
    if ((event.type === "session:queue" && event.payload.queuedTurns.length > 0) ||
        (event.type === "goal:updated" && event.payload.status !== "idle")) {
      this.markSessionActivity(event.payload.sessionId);
    }
    this.routeActivity.accept(event);
    this.captureRouteTrace(event);
    this.ipcBus.broadcast(event);
    if (event.type === "session:done" && !event.payload.newerTurnRunning) {
      const record = this.sessions.get(event.payload.sessionId);
      if (record?.summary.status === "done" && record.summary.cwd) {
        void this.worktreeStorage.checkpointOnTurn(record.summary.cwd, event.payload.messageId).catch(() => undefined);
      }
    }
    if (event.type === "session:done" || (event.type === "session:queue" && !event.payload.queuedTurns.length) ||
        (event.type === "goal:updated" && event.payload.status !== "active")) {
      this.peers?.wake(event.payload.sessionId);
    }
    if (event.type === "session:updated" && event.payload.session.archived) this.peers?.detach(event.payload.session.id);
  }

  private async refreshSessionRouting(): Promise<void> {
    const settings = this.workspace.getSettings();
    for (const rec of this.sessions.values()) {
      const current = rec.summary;
      const next = resolveSessionRouting(
        settings,
        current.projectId,
        current.groupSource === "inherited" ? undefined : current.groupId,
      );
      if (
        next.groupId === current.groupId && next.model === current.model &&
        next.contextWindowTokens === current.contextWindowTokens
      ) continue;
      if (next.groupId !== current.groupId && rec.remoteSessionId && this.sidecar.getStatus().state === "ready") {
        const sessionId = rec.remoteSessionId;
        try {
          await this.sidecar.request("router.setGroup", { sessionId, groupId: next.groupId });
        } catch {
          // Re-open from the desktop selection instead of sending on a stale binding.
          if (rec.remoteSessionId === sessionId) delete rec.remoteSessionId;
        }
        if (rec.summary.groupSource !== "inherited" || rec.summary.projectId !== current.projectId) continue;
      }
      rec.summary = { ...rec.summary, ...next };
      this.schedulePersistSessions();
      this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
    }
  }

  private async syncRouterToEngine(): Promise<boolean> {
    if (this.sidecar.getStatus().state !== "ready") {
      await this.refreshSessionRouting();
      return false;
    }
    const routingCfg = this.workspace.getSettings().routing;
    const payload = buildEngineRouterPayload(routingCfg);
    try {
      await this.sidecar.request("router.configure", {
        endpoints: payload.endpoints,
        groups: payload.groups,
        activeGroupId: payload.activeGroupId,
        auxiliaryEndpointId: routingCfg.auxiliaryEndpointId ?? "",
        delegationEndpointId: routingCfg.delegationEndpointId ?? "",
        defaultSubagentModel: routingCfg.defaultSubagentModel ?? "",
        defaultSwarmModel: routingCfg.defaultSwarmModel ?? "",
        ...engineWorkerBudget(routingCfg),
        retryPolicy: routingCfg.retryPolicy ?? null,
        secretMaskingEnabled: Boolean(routingCfg.secretMaskingEnabled),
      });
      this.routerConfigured = true;
      await this.refreshSessionRouting();
      return payload.hasLiveEndpoint;
    } catch {
      this.routerConfigured = false;
      return false;
    }
  }

  private async resolvePluginSession(sessionId?: string) {
    const localId = sessionId ?? this.activeSessionId;
    if (!localId) return undefined;
    const rec = this.sessions.get(localId);
    if (!rec) return undefined;
    const remoteId = await this.ensureRemoteSession(rec);
    if (!remoteId || rec.remoteSessionId !== remoteId || this.sessions.get(localId) !== rec) {
      return undefined;
    }
    return { localId, remoteId };
  }

  private async ensureRemoteSession(rec: MainSessionRecord): Promise<string | undefined> {
    this.sessionIndex?.open(rec);
    if (this.sidecar.getStatus().state !== "ready") return undefined;
    if (rec.remoteSessionId && this.routerConfigured) return rec.remoteSessionId;
    const inflight = this.pendingRemoteSessions.get(rec.summary.id);
    if (inflight) return inflight;

    delete rec.lastEnsureSessionError;
    const promise = this.ensureRemoteSessionInternal(rec).finally(() => {
      this.pendingRemoteSessions.delete(rec.summary.id);
    });
    this.pendingRemoteSessions.set(rec.summary.id, promise);
    return promise;
  }

  private async updateSessionModels(rec: MainSessionRecord, apply: () => Promise<void>): Promise<SessionSummary> {
    // Keep rapid, sparse edits ordered. A new turn waits for the full chain, and
    // a rejected edit cannot prevent the user from making another selection.
    const pending = rec.pendingModelUpdate ? rec.pendingModelUpdate.then(apply, apply) : apply();
    rec.pendingModelUpdate = pending;
    try {
      await pending;
      return rec.summary;
    } finally {
      if (rec.pendingModelUpdate === pending) delete rec.pendingModelUpdate;
    }
  }

  private async setRemoteAgentModels(sessionId: string, patch: Record<string, string>): Promise<void> {
    const ack = await this.sidecar.request<{ ok: boolean; sessionId?: string }>(
      "session.setAgentModels", { sessionId, ...patch },
    );
    if (ack?.ok !== true || (ack.sessionId !== undefined && ack.sessionId !== sessionId)) {
      throw new Error("The engine did not confirm the agent model settings.");
    }
  }

  private async setRemoteReasoning(sessionId: string, reasoningEffort: ReasoningEffort, persistentReasoning: boolean): Promise<void> {
    const ack = await this.sidecar.request<{
      ok: boolean; sessionId?: string; reasoningEffort?: ReasoningEffort; persistentReasoning?: boolean;
    }>("session.setReasoningEffort", { sessionId, reasoningEffort, persistentReasoning });
    if (ack?.ok !== true || (ack.sessionId !== undefined && ack.sessionId !== sessionId) ||
        (ack.reasoningEffort !== undefined && ack.reasoningEffort !== reasoningEffort) ||
        (ack.persistentReasoning !== undefined && ack.persistentReasoning !== persistentReasoning)) {
      throw new Error("The engine did not confirm the reasoning settings.");
    }
  }

  private async ensureRemoteSessionInternal(rec: MainSessionRecord): Promise<string | undefined> {
    if (!this.routerConfigured) {
      await this.syncRouterToEngine();
      if (!this.routerConfigured) return undefined;
    }
    if (rec.remoteSessionId) return rec.remoteSessionId;

    const sessionFile = path.join(this.sessionsDir, `${rec.summary.id}.jsonl`);
    try {
      const savedFork = await legacyForkSelection(sessionFile, rec);
      const fullSettings = this.workspace.getSettings();
      const effective = this.workspace.getEffectiveProjectSettings(rec.summary.projectId);
      let agentModels = rec.summary;
      let reasoningEffort = rec.summary.reasoningEffort;
      let persistentReasoning = Boolean(rec.summary.persistentReasoning);
      const created = await this.sidecar.request<{
        readonly sessionId: string;
        readonly model: string;
        readonly peerMessaging?: boolean;
        readonly mcpStatus?: {
          readonly connectedServers?: readonly string[];
          readonly toolCount?: number;
          readonly errors?: Readonly<Record<string, string>>;
        };
      }>(
        "session.create",
        {
          cwd: rec.summary.cwd,
          group: rec.summary.groupId,
          swarmOwnerId: rec.summary.id,
          sessionFile,
          reasoningEffort,
          persistentReasoning,
          ...(rec.summary.subagentModel ? { subagentModel: rec.summary.subagentModel } : {}),
          ...(rec.summary.swarmModel ? { swarmModel: rec.summary.swarmModel } : {}),
          defaultSubagentModel: fullSettings.routing.defaultSubagentModel ?? "",
          defaultSwarmModel: fullSettings.routing.defaultSwarmModel ?? "",
          ...(fullSettings.routing.delegationEndpointId
            ? { delegationEndpointId: fullSettings.routing.delegationEndpointId }
            : {}),
          ...(rec.summary.subagentReasoningEffort
            ? { subagentReasoningEffort: rec.summary.subagentReasoningEffort }
            : {}),
          ...(fullSettings.routing.maxParallelWorkers !== undefined
            ? { maxParallelWorkers: fullSettings.routing.maxParallelWorkers }
            : {}),
          approvalPolicy: mapExecutionPolicyToApproval(effective.execution.policy),
          executionPolicy: effective.execution,
          disabledCapabilities: this.workspace.getDisabledPluginIds(),
          extensionsDir: this.workspace.getExtensionsDir(),
          localPluginDirs: fullSettings.pluginsRegistry.localPluginDirs,
          webOptions: buildEngineWebOptions(fullSettings.webSearch),
          secretMaskingEnabled: Boolean(fullSettings.routing.secretMaskingEnabled),
          ...(fullSettings.routing.auxiliaryEndpointId
            ? { auxiliaryEndpointId: fullSettings.routing.auxiliaryEndpointId }
            : {}),
          ...(fullSettings.routing.retryPolicy
            ? { retryPolicy: fullSettings.routing.retryPolicy }
            : {}),
          autoMemory: fullSettings.appearance.autoMemory !== false,
          autoCompact: fullSettings.appearance.autoCompact !== false,
          enableSearchTools: true,
          enableWebTools: true,
          enableKnowledgeTools: true,
          enableOrchestrationTools: true,
          enableBrowserTool: true,
          enablePeerMessaging: true,
          // Advertise host support. The controller checks live enablement and OS permissions on every request.
          enableComputerTool: true,
        },
      );
      // A legacy byte-for-byte duplicate can share its source's store ID.
      // Never direct a model change or approval to another desktop session.
      if ([...this.sessions.values()].some((other) => other !== rec && other.remoteSessionId === created.sessionId)) {
        throw new Error("This transcript has the same ID as another open session. Duplicate it to create an independent copy.");
      }
      if (savedFork) {
        const { leafId } = await this.sidecar.request<ForkResult>("session.fork", {
          sessionId: created.sessionId, entryId: savedFork.entryId,
        });
        if (leafId !== savedFork.entryId) throw new Error("Could not restore the saved fork.");
        if (savedFork.id && leafId) {
          (rec.remoteLeafByMsgId ??= new Map()).set(savedFork.id, leafId);
          this.schedulePersistSessions();
        }
      }
      // A pick can arrive during any warm-up RPC. Recheck after each await before
      // publishing the remote ID, so neither the first prompt nor queue replay races it.
      let groupId = created.model;
      try {
        for (;;) {
          while (rec.pendingModelUpdate) await rec.pendingModelUpdate;
          if (groupId !== rec.summary.groupId) {
            groupId = rec.summary.groupId;
            await this.sidecar.request("router.setGroup", { sessionId: created.sessionId, groupId });
            continue;
          }
          const changes = agentModelChanges(agentModels, rec.summary);
          if (changes) {
            agentModels = rec.summary;
            await this.setRemoteAgentModels(created.sessionId, changes);
            continue;
          }
          if (reasoningEffort === rec.summary.reasoningEffort &&
              persistentReasoning === Boolean(rec.summary.persistentReasoning)) break;
          reasoningEffort = rec.summary.reasoningEffort;
          persistentReasoning = Boolean(rec.summary.persistentReasoning);
          await this.setRemoteReasoning(created.sessionId, reasoningEffort, persistentReasoning);
        }
      } catch (err) {
        // The engine has registered this handle, but no desktop turn has used it yet.
        await this.sidecar.request("session.dispose", { sessionId: created.sessionId }).catch(() => undefined);
        throw err;
      }
      rec.remoteSessionId = created.sessionId;
      rec.peerMessaging = created.peerMessaging === true;
      if (rec.peerMessaging) this.emitEvent({ type: "peer:changed", payload: { sessionIds: [rec.summary.id] } });
      // Snapshot once. Submissions arriving during replay already have a remote session.
      const pending = [...new Map(rec.queuedTurns.map((turn) => [turn.id, turn])).values()];
      if (pending.length !== rec.queuedTurns.length) {
        rec.queuedTurns = pending;
        this.publishQueue(rec);
      }
      await Promise.all(pending.map((turn) => this.deliverQueuedTurn(rec, turn)));
      const mcpErrors = created.mcpStatus?.errors ?? {};
      const mcpErrorKeys = Object.keys(mcpErrors);
      if (mcpErrorKeys.length > 0) {
        const errDetail = mcpErrorKeys
          .map((k) => `${k}: ${mcpErrors[k]}`)
          .join("; ")
          .slice(0, 320);
        this.updater.recordError("mcp.mount", errDetail);
        this.emitEvent({
          type: "sidecar:status",
          payload: {
            ...this.sidecar.getStatus(),
            lastError: `MCP server mount error (${errDetail})`,
          },
        });
      }
      return created.sessionId;
    } catch (err) {
      rec.lastEnsureSessionError = err instanceof Error ? err.message : String(err);
      return undefined;
    }
  }

  private async hydrateSessionRuntimeState(rec: MainSessionRecord): Promise<void> {
    if (this.sidecar.getStatus().state !== "ready") return;
    const sessionFile = path.join(this.sessionsDir, `${rec.summary.id}.jsonl`);
    const remoteSid =
      rec.remoteSessionId ??
      (fs.existsSync(sessionFile) ? await this.ensureRemoteSession(rec) : undefined);
    if (!remoteSid) return;

    try {
      const state = await this.sidecar.request<{
        readonly goal?: Record<string, unknown>;
        readonly todo?: Record<string, unknown>;
        readonly checkpoints?: readonly Record<string, unknown>[];
      }>("session.getState", { sessionId: remoteSid });

      if (state.todo && typeof state.todo === "object") {
        this.handleSidecarNotification("todo.updated", {
          ...state.todo,
          sessionId: remoteSid,
        });
      }
      if (state.goal && typeof state.goal === "object") {
        this.handleSidecarNotification("goal.updated", {
          ...state.goal,
          sessionId: remoteSid,
        });
      }
      if (Array.isArray(state.checkpoints)) {
        this.handleSidecarNotification("checkpoint.updated", {
          sessionId: remoteSid,
          checkpoints: state.checkpoints,
        });
      }
    } catch {
      // Ignore transient state hydration errors cleanly
    }
  }

  private async getMergedSlashCommands(cwd?: string): Promise<readonly SlashCommandItem[]> {
    if (this.sidecar.getStatus().state !== "ready") {
      return DEFAULT_SLASH_COMMANDS;
    }
    try {
      const res = await this.sidecar.request<{
        readonly skills?: readonly {
          readonly name: string;
          readonly description: string;
          readonly slashCommand?: string;
        }[];
      }>("skills.list", {
        ...(cwd ? { cwd } : {}),
        extensionsDir: this.workspace.getExtensionsDir(),
        disabledCapabilities: this.workspace.getDisabledPluginIds(),
      });
      const seen = new Set(DEFAULT_SLASH_COMMANDS.map((c) => c.name.toLowerCase()));
      const extras: SlashCommandItem[] = [];
      for (const sk of res.skills ?? []) {
        const cmd = sk.slashCommand?.trim();
        if (!cmd) continue;
        const normalized = cmd.startsWith("/") ? cmd : `/${cmd}`;
        if (seen.has(normalized.toLowerCase())) continue;
        seen.add(normalized.toLowerCase());
        extras.push({
          name: normalized,
          description: sk.description,
          category: "skill",
        });
      }
      return extras.length > 0 ? [...DEFAULT_SLASH_COMMANDS, ...extras] : DEFAULT_SLASH_COMMANDS;
    } catch {
      return DEFAULT_SLASH_COMMANDS;
    }
  }

  private markSessionWaitingForHuman(localSessionId: string, waiting: boolean): void {
    const rec = this.sessions.get(localSessionId);
    if (!rec) return;
    if (waiting) {
      rec.summary = {
        ...rec.summary,
        status: "waiting",
        unreadCount:
          this.activeSessionId === localSessionId ? 0 : rec.summary.unreadCount + 1,
        updatedAt: Date.now(),
      };
      this.schedulePersistSessions();
      this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
      return;
    }
    const stillBlocked =
      [...this.pendingApprovals.values()].some((a) => a.item.sessionId === localSessionId) ||
      [...this.pendingQuestions.values()].some((q) => q.item.sessionId === localSessionId);
    if (!stillBlocked && rec.summary.status === "waiting") {
      rec.summary = {
        ...rec.summary,
        status: rec.activeAssistantMsgId ? "working" : "idle",
        updatedAt: Date.now(),
      };
      this.schedulePersistSessions();
      this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
    }
  }

  /** A restarted engine cannot inherit decisions or request IDs from the previous one. */
  private dismissEngineRequests(owner?: string): void {
    for (const [requestId, entry] of this.pendingApprovals) {
      const { sessionId } = entry.item;
      if (owner && sessionId !== owner) continue;
      this.pendingApprovals.delete(requestId);
      entry.resolve("decline");
      this.emitEvent({ type: "approval:resolved", payload: { requestId, sessionId, decision: "decline" } });
    }
    for (const [requestId, entry] of this.pendingQuestions) {
      const { sessionId } = entry.item;
      if (owner && sessionId !== owner) continue;
      this.pendingQuestions.delete(requestId);
      entry.resolve({});
      this.emitEvent({ type: "question:resolved", payload: { requestId, sessionId } });
    }
  }

  private finishQuestion(requestId: string, answers: Readonly<Record<string, readonly string[]>>): boolean {
    const pending = this.pendingQuestions.get(requestId);
    if (!pending) return false;
    const expired = pending.expiresAt !== undefined && Date.now() >= pending.expiresAt;
    this.pendingQuestions.delete(requestId);
    pending.resolve(expired ? {} : answers);
    this.emitEvent({ type: "question:resolved", payload: { requestId, sessionId: pending.item.sessionId } });
    return !expired;
  }

  private dropInvalidPeerApprovals(): void {
    for (const [requestId, entry] of this.pendingApprovals) {
      if (!entry.stillValid || entry.stillValid()) continue;
      this.pendingApprovals.delete(requestId);
      entry.resolve("decline");
      this.emitEvent({ type: "approval:resolved", payload: { requestId, sessionId: entry.item.sessionId, decision: "decline" } });
    }
  }

  private async pushExecutionPolicyToActiveSessions(): Promise<void> {
    this.dropInvalidPeerApprovals();
    for (const [requestId, entry] of [...this.pendingApprovals.entries()]) {
      const rec = this.sessions.get(entry.item.sessionId);
      const effective = this.workspace.getEffectiveProjectSettings(rec?.summary.projectId ?? "");
      if (!entry.item.oneTimeOnly && effective.execution.policy === "always-proceed") {
        this.pendingApprovals.delete(requestId);
        entry.resolve("accept");
        this.markSessionWaitingForHuman(entry.item.sessionId, false);
        this.emitEvent({
          type: "approval:resolved",
          payload: {
            requestId,
            sessionId: entry.item.sessionId,
            decision: "accept",
          },
        });
      }
    }
    if (this.sidecar.getStatus().state !== "ready") return;
    for (const rec of this.sessions.values()) {
      if (!rec.remoteSessionId) continue;
      const effective = this.workspace.getEffectiveProjectSettings(rec.summary.projectId);
      await this.sidecar
        .request("session.setExecutionPolicy", {
          sessionId: rec.remoteSessionId,
          executionPolicy: effective.execution,
        })
        .catch(() => undefined);
    }
  }

  private async handleServerRequest(
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    if (method === "peer.request") {
      const id = params["sessionId"];
      const source = typeof id === "string" && id ? [...this.sessions.values()].find((s) => s.remoteSessionId === id) : undefined;
      if (!source?.peerMessaging || !source.activeRunToken || source.summary.archived) {
        return { ok: false, error: "No live sender for this turn." };
      }
      return this.peers.request(source.summary.id, params);
    }
    if (method === "approval.request") {
      const requestId =
        typeof params["requestId"] === "string"
          ? params["requestId"]
          : `apr-${crypto.randomUUID().slice(0, 8)}`;
      const remoteSid = typeof params["sessionId"] === "string" ? params["sessionId"] : "";
      const targetRec = [...this.sessions.values()].find((s) => s.remoteSessionId === remoteSid);
      // Unattended scheduled automation session (not bound to an interactive thread): auto-decline safely instead of deadlocking
      if (remoteSid && !targetRec) {
        return { decision: "decline" as ApprovalDecisionType };
      }
      const toolName = typeof params["toolName"] === "string" ? params["toolName"] : "tool";
      const effective = this.workspace.getEffectiveProjectSettings(
        targetRec?.summary.projectId ?? "",
      );
      const peer = targetRec && this.peers.active(targetRec.summary.id);
      if (params["peerMessageId"] !== undefined && (!peer || params["peerMessageId"] !== peer.id)) {
        return { decision: "decline" as ApprovalDecisionType };
      }
      if (this.pendingApprovals.has(requestId)) return { decision: "decline" };
      const task = peer?.kind === "task" ? this.peers.taskContext(peer.to, peer.id) : undefined;
      if (peer && (!task || params["peerMessageId"] !== peer.id)) return { decision: "decline" };
      const token = targetRec?.activeRunToken;
      const policy = task && JSON.stringify(effective.execution);
      const stillValid = task && peer && targetRec ? () => {
        const current = this.peers.taskContext(peer.to, peer.id);
        return !!current && current.confirmed === task.confirmed && current.senderId === task.senderId &&
          targetRec.remoteSessionId === remoteSid && !!token && targetRec.activeRunToken === token &&
          JSON.stringify(this.workspace.getEffectiveProjectSettings(targetRec.summary.projectId).execution) === policy;
      } : undefined;
      if (stillValid && !stillValid()) return { decision: "decline" };
      const externalInput = params["externalDesktopInput"] === true;
      const canReviewInput = () => Boolean(
        !peer && targetRec?.activeRunToken && targetRec.activeRunToken === params["computerTurnId"] &&
        this.computerController.canReviewExternalInput(targetRec.summary.id, targetRec.activeRunToken),
      );
      if (externalInput && !canReviewInput()) return { decision: "decline" };
      if (!externalInput && !peer && effective.execution.policy === "always-proceed" && toolName !== "exit_plan_mode") {
        return { decision: "accept" as ApprovalDecisionType };
      }
      const localSessionId = targetRec?.summary.id ?? this.activeSessionId ?? "sess-main";
      const argsObj =
        typeof params["args"] === "object" && params["args"] !== null
          ? (params["args"] as Record<string, unknown>)
          : {};
      const item: PendingToolApprovalItem = {
        requestId,
        sessionId: localSessionId,
        toolCallId: typeof params["toolCallId"] === "string" ? params["toolCallId"] : requestId,
        ...(peer || externalInput ? { oneTimeOnly: true } : {}),
        ...(task?.confirmed && peer ? { peerTask: {
          messageId: peer.id, senderId: task.senderId, recipientTitle: task.recipientTitle,
        } } : {}),
        ...(externalInput ? { externalDesktopInput: true } : {}),
        toolName,
        argsSummary: summarizeToolArgs(argsObj),
        argsJson: JSON.stringify(argsObj, null, 2),
        cwd: typeof params["cwd"] === "string" ? params["cwd"] : process.cwd(),
        reason:
          typeof params["reason"] === "string"
            ? params["reason"]
            : `Approve ${toolName} execution`,
        ...(typeof params["previewDiff"] === "string"
          ? { previewDiff: params["previewDiff"] }
          : {}),
        ...(typeof params["approvalScopeLabel"] === "string"
          ? { approvalScopeLabel: params["approvalScopeLabel"] }
          : {}),
        createdAt: Date.now(),
      };

      this.markSessionWaitingForHuman(localSessionId, true);
      const decision = await new Promise<ApprovalDecisionType>((resolve) => {
        const timer = task ? setTimeout(() => this.dropInvalidPeerApprovals(), Math.max(1, task.expiresAt - Date.now())) : undefined;
        timer?.unref();
        this.pendingApprovals.set(requestId, { item, stillValid, resolve: (choice) => { clearTimeout(timer); resolve(choice); } });
        this.emitEvent({ type: "approval:requested", payload: item });
        this.maybeNotifyDesktop("Zenshi Approval Required", `${toolName}: ${item.argsSummary}`, localSessionId);
      });
      this.markSessionWaitingForHuman(localSessionId, false);

      if (stillValid && !stillValid()) return { decision: "decline" };
      if (externalInput && !canReviewInput()) return { decision: "decline" };
      return { decision: peer && decision === "acceptForSession" ? "accept" : decision };
    }

    if (method === "question.request") {
      const requestId =
        typeof params["requestId"] === "string"
          ? params["requestId"]
          : `qreq-${crypto.randomUUID().slice(0, 8)}`;
      const remoteSid = typeof params["sessionId"] === "string" ? params["sessionId"] : "";
      const targetRec = [...this.sessions.values()].find((s) => s.remoteSessionId === remoteSid);
      // Unattended scheduled automation session: return empty answers immediately instead of hanging forever
      if (remoteSid && !targetRec) {
        return { answers: {} };
      }
      const expiresAt = typeof params["expiresAt"] === "number" && Number.isFinite(params["expiresAt"]) ? params["expiresAt"] : undefined;
      if ((expiresAt !== undefined && expiresAt <= Date.now()) || this.pendingQuestions.has(requestId)) return { answers: {} };
      const localSessionId = targetRec?.summary.id ?? this.activeSessionId ?? "sess-main";
      const rawList = Array.isArray(params["questions"]) ? params["questions"] : [];
      const questions: PromptQuestionItem[] = rawList
        .filter((q): q is Record<string, unknown> => typeof q === "object" && q !== null)
        .map((q, idx) => ({
          id: typeof q["id"] === "string" ? q["id"] : `q_${idx + 1}`,
          question: typeof q["question"] === "string" ? q["question"] : "",
          options: Array.isArray(q["options"])
            ? q["options"].filter((o): o is string => typeof o === "string")
            : [],
          multiSelect: Boolean(q["multiSelect"]),
        }))
        .filter((q) => q.question.length > 0 && q.options.length > 0);

      const item: PendingQuestionRequest = {
        requestId,
        sessionId: localSessionId,
        questions,
        createdAt: Date.now(),
      };

      this.markSessionWaitingForHuman(localSessionId, true);
      const answers = await new Promise<Readonly<Record<string, readonly string[]>>>((resolve) => {
        this.pendingQuestions.set(requestId, { item, remoteSessionId: remoteSid, expiresAt, resolve });
        this.emitEvent({ type: "question:requested", payload: item });
        this.maybeNotifyDesktop("Zenshi Question", questions[0]?.question ?? "Clarification needed", localSessionId);
      });
      this.markSessionWaitingForHuman(localSessionId, false);

      return { answers };
    }

    if (method === "browser.request") {
      const rawReq = params as Record<string, unknown>;
      const reqSessionId =
        typeof rawReq["sessionId"] === "string" ? rawReq["sessionId"] : undefined;
      let actionInput = params as unknown as BrowserActionInput;

      // Isolate concurrent conversation browser tabs when multiple sessions use the browser tool
      if (reqSessionId && !actionInput.tabId && actionInput.action !== "newTab") {
        let leasedTab = this.sessionBrowserTabs.get(reqSessionId);
        const tabOccupiedByOther = [...this.sessionBrowserTabs.entries()].some(
          ([otherSid, tid]) =>
            otherSid !== reqSessionId &&
            tid === (leasedTab ?? this.browserController.getState().activeTabId),
        );
        if (!leasedTab && tabOccupiedByOther) {
          const freshSnap = await this.browserController.act(
            { action: "newTab", ...(actionInput.url ? { url: actionInput.url } : {}) },
            { fromAgent: true },
          );
          if (freshSnap.activeTabId) {
            leasedTab = freshSnap.activeTabId;
            this.sessionBrowserTabs.set(reqSessionId, leasedTab);
          }
        } else if (!leasedTab && this.browserController.getState().activeTabId) {
          leasedTab = this.browserController.getState().activeTabId;
          if (leasedTab) {
            this.sessionBrowserTabs.set(reqSessionId, leasedTab);
          }
        }
        if (leasedTab) {
          actionInput = { ...actionInput, tabId: leasedTab };
        }
      }

      const snap = await this.browserController.act(actionInput, { fromAgent: true });
      if (reqSessionId && snap.activeTabId && !this.sessionBrowserTabs.has(reqSessionId)) {
        this.sessionBrowserTabs.set(reqSessionId, snap.activeTabId);
      }
      return {
        ...(snap.activeTabId ? { activeTabId: snap.activeTabId } : {}),
        ...(snap.snapshotId ? { snapshotId: snap.snapshotId } : {}),
        url: snap.url,
        title: snap.title,
        elements: snap.elements,
        consoleEntries: snap.consoleEntries,
      };
    }

    if (method === "computer.request") {
      return dispatchComputerRequest(this.sessions.values(), params, this.computerController);
    }

    throw new Error(`Unsupported server request "${method}".`);
  }

  private readonly activeNotifications = new Set<Notification>();
  private activeContextMenu: { readonly menu: Menu; readonly window: BrowserWindow } | null = null;

  private maybeNotifyDesktop(title: string, body: string, sessionId?: string): void {
    try {
      if (!this.workspace.getSettings().appearance.desktopNotifications) return;
      if (this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.isFocused()) {
        return;
      }
      if (Notification.isSupported()) {
        const notif = new Notification({ title, body: body.slice(0, 140) });
        this.activeNotifications.add(notif);
        const cleanup = () => {
          this.activeNotifications.delete(notif);
        };
        notif.once("close", cleanup);
        notif.once("failed", cleanup);
        notif.once("click", () => {
          cleanup();
          this.focusMainWindow();
          if (sessionId) {
            const win = this.mainWindow;
            if (win && !win.isDestroyed() && win.webContents.isLoading()) {
              win.webContents.once("did-finish-load", () => {
                this.emitEvent({ type: "app:focusSession", payload: { sessionId } });
              });
            } else {
              this.emitEvent({ type: "app:focusSession", payload: { sessionId } });
            }
          }
        });
        notif.show();
      }
    } catch {
      // Ignore OS notification errors
    }
  }

  private recordUsageLedgerEvent(params: {
    readonly targetNode?: string;
    readonly isError?: boolean;
    readonly usage?: DesktopTokenUsage;
    readonly savedUsd?: number;
    readonly timestamp?: number;
  }): void {
    const ts = params.timestamp ?? Date.now();
    const dayKey = new Date(ts).toISOString().slice(0, 10);
    const rawNode = params.targetNode?.trim() || "unknown";
    const matchedEndpoint = this.workspace
      .getSettings()
      .routing.endpoints.find((ep) => ep.id === rawNode);
    const modelKey =
      matchedEndpoint?.model?.trim() || matchedEndpoint?.label?.trim() || rawNode;
    const u = params.usage;
    const delta: Partial<UsageLedgerRollup> = {
      requests: 1,
      errors: params.isError ? 1 : 0,
      inputTokens: u?.inputTokens ?? 0,
      outputTokens: u?.outputTokens ?? 0,
      cacheReadTokens: u?.cacheReadTokens ?? 0,
      cacheWriteTokens: u?.cacheWriteTokens ?? 0,
      totalTokens: u?.totalTokens ?? ((u?.inputTokens ?? 0) + (u?.outputTokens ?? 0)),
      estimatedCostUsd: u?.estimatedCostUsd ?? 0,
      savedUsd: params.savedUsd ?? 0,
    };
    this.usageLedger = {
      updatedAt: ts,
      totals: addLedgerRollup(this.usageLedger.totals, delta),
      byDay: {
        ...this.usageLedger.byDay,
        [dayKey]: addLedgerRollup(this.usageLedger.byDay[dayKey], delta),
      },
      byModel: {
        ...this.usageLedger.byModel,
        [modelKey]: addLedgerRollup(this.usageLedger.byModel[modelKey], delta),
      },
    };
    this.schedulePersistUsageLedger();
    this.ipcBus.broadcast({ type: "usage:ledger", payload: this.usageLedger });
  }

  private captureRouteTrace(event: DesktopEvent): void {
    if (event.type === "route:dispatch") {
      const p = event.payload;
      if (p.reqId.startsWith("sim-") || p.sourceId === "route-simulator") {
        return;
      }
      this.routeTraces.unshift({
        reqId: p.reqId,
        sourceId: p.sourceId ?? p.sessionId ?? "session-main",
        groupId: p.groupId,
        strategy: p.strategy,
        status: "inflight",
        failovers: 0,
        timestamp: p.timestamp,
      });
      if (this.routeTraces.length > 500) this.routeTraces.length = 500;
      this.schedulePersistTraces();
      return;
    }

    if (
      event.type === "route:hop" ||
      event.type === "route:failover" ||
      event.type === "route:complete" ||
      event.type === "route:error"
    ) {
      if (event.payload.reqId.startsWith("sim-")) return;
      const idx = this.routeTraces.findIndex((r) => r.reqId === event.payload.reqId);
      if (idx === -1) return;
      const prev = this.routeTraces[idx]!;
      if (event.type === "route:hop") {
        this.routeTraces[idx] = {
          ...prev,
          targetNode: event.payload.toNode,
          reason: prev.failovers > 0 ? prev.reason : event.payload.reason,
        };
      } else if (event.type === "route:failover") {
        this.routeTraces[idx] = {
          ...prev,
          targetNode: event.payload.nextNode,
          failovers: prev.failovers + 1,
          reason: event.payload.reason,
        };
      } else if (event.type === "route:complete") {
        this.routeTraces[idx] = {
          ...prev,
          targetNode: event.payload.targetNode,
          status: "complete",
          ttftMs: event.payload.ttftMs,
          durationMs: event.payload.durationMs,
          savedUsd: event.payload.savedUsd,
          usage: event.payload.usage,
        };
        this.recordUsageLedgerEvent({
          targetNode: event.payload.targetNode,
          usage: event.payload.usage,
          savedUsd: event.payload.savedUsd,
          timestamp: event.payload.timestamp,
        });
      } else if (event.type === "route:error") {
        // A user pause settles the trace without an upstream request or failure.
        if (event.payload.code === "ROUTING_PAUSED") {
          this.routeTraces[idx] = { ...prev, status: "paused", reason: event.payload.error };
        } else {
          this.routeTraces[idx] = { ...prev, status: "error", error: event.payload.error };
          this.recordUsageLedgerEvent({
            targetNode: prev.targetNode ?? prev.groupId,
            isError: true,
            timestamp: event.payload.timestamp,
          });
        }
      }
      this.schedulePersistTraces();
    }
  }

  private maybePromoteArtifact(
    sessionId: string,
    msg: ChatMessageItem,
    toolName: string,
    args: Record<string, unknown>,
  ): ArtifactSummary | null {
    if (!ARTIFACT_WRITE_TOOLS.has(toolName.toLowerCase())) return null;
    const rawPathCandidate =
      args["path"] ?? args["file_path"] ?? args["filePath"] ?? args["Path"];
    const rawPath = typeof rawPathCandidate === "string" ? rawPathCandidate.trim() : "";
    if (!rawPath) return null;

    const rec = this.sessions.get(sessionId);
    const resolved = path.resolve(rec?.summary.cwd ?? process.cwd(), rawPath);
    const kind = inferArtifactKindFromPath(resolved);
    if (!kind) return null;

    const ext = path.extname(resolved).toLowerCase();
    let content = typeof args["content"] === "string" ? args["content"] : "";
    if (!content && fs.existsSync(resolved)) {
      try {
        const stat = fs.statSync(resolved);
        if (stat.isFile()) {
          if (ARTIFACT_BINARY_EXTS.has(ext)) {
            if (stat.size > 0) {
              content = `[Binary deliverable: ${path.basename(resolved)} (${stat.size} bytes)]`;
            }
          } else if (stat.size <= 2 * 1024 * 1024) {
            content = fs.readFileSync(resolved, "utf8");
          }
        }
      } catch {
        return null;
      }
    }
    if (!content) return null;

    const artifact: ArtifactSummary = {
      id: `art-${crypto.createHash("sha256").update(`${sessionId}::${resolved}`).digest("hex").slice(0, 10)}`,
      title: path.basename(resolved),
      kind,
      path: resolved,
      content,
      updatedAt: Date.now(),
      sessionId,
    };

    const existingIdx = this.artifacts.findIndex((a) => a.id === artifact.id);
    if (existingIdx >= 0) {
      this.artifacts.splice(existingIdx, 1);
    }
    this.artifacts.unshift(artifact);
    const retained = retainArtifactsBySession(this.artifacts);
    this.artifacts.length = 0;
    this.artifacts.push(...retained);
    this.schedulePersistArtifacts();
    this.schedulePersistSessions();

    const msgIdx = rec?.messages.findIndex((m) => m.id === msg.id) ?? -1;
    if (rec && msgIdx >= 0) {
      const curMsg = rec.messages[msgIdx]!;
      const prevArts = curMsg.artifacts ?? [];
      const nextArts = prevArts.some((a) => a.id === artifact.id)
        ? prevArts.map((a) => (a.id === artifact.id ? artifact : a))
        : [...prevArts, artifact];
      const updatedMsg: ChatMessageItem = { ...curMsg, artifacts: nextArts };
      rec.messages[msgIdx] = updatedMsg;
      this.emitEvent({
        type: "session:message",
        payload: { sessionId, message: updatedMsg },
      });
    }

    return artifact;
  }

  private handleSidecarNotification(method: string, params: unknown): void {
    if (typeof params !== "object" || params === null) return;
    if (method === "route:key-activity") {
      const payload = readRouteKeyActivity(params, this.workspace.getSettings().routing.endpoints);
      if (payload) this.emitEvent({ type: "route:key-activity", payload });
      return;
    }
    const rawObj = params as Record<string, unknown>;
    const mappedSession = [...this.sessions.values()].find(
      (s) => s.remoteSessionId === rawObj["sessionId"],
    );
    const localSid = mappedSession?.summary.id;

    if (method === "swarm.coordinator") {
      const pending = mappedSession?.swarmResume;
      const token = rawObj["turnId"];
      if (!mappedSession || !localSid || !pending || pending.remoteId !== rawObj["sessionId"] ||
          typeof token !== "string" || !token) return;
      if (rawObj["phase"] === "start" && !pending.token && !mappedSession.activeRunToken) {
        const now = Date.now();
        // A resume continues the same transcript. No synthetic user message or replay of attachments.
        const message: ChatMessageItem = {
          id: token, parentId: mappedSession.messages.at(-1)?.id ?? null, role: "assistant",
          model: mappedSession.summary.model, content: "", createdAt: now,
        };
        pending.token = token;
        mappedSession.activeRunToken = mappedSession.activeAssistantMsgId = token;
        mappedSession.needsParagraphBreak = false;
        mappedSession.messages.push(message);
        mappedSession.summary = { ...mappedSession.summary, status: "working", updatedAt: now,
          messageCount: mappedSession.messages.length, leafId: token };
        this.computerController.beginTurn(localSid, token);
        this.emitEvent({ type: "session:message", payload: { sessionId: localSid, message } });
      } else if (rawObj["phase"] === "end" && pending.token === token && mappedSession.activeRunToken === token) {
        this.computerController.endTurn(localSid);
        const messageId = mappedSession.activeAssistantMsgId ?? token;
        const index = mappedSession.messages.findIndex((msg) => msg.id === messageId);
        const current = mappedSession.messages[index];
        const reason = rawObj["stopReason"];
        const failed = reason === "error" || reason === "content_filter";
        if (current) {
          const message: ChatMessageItem = {
            ...current,
            content: current.content || (typeof rawObj["finalText"] === "string" ? rawObj["finalText"] : ""),
            segments: freezeTrailingThinkingSegment(current.segments),
            ...(failed && !current.turnError && typeof rawObj["error"] === "string"
              ? { turnError: classifyTurnError({ message: rawObj["error"] }) } : {}),
          };
          mappedSession.messages[index] = message;
          this.emitEvent({ type: "session:message", payload: { sessionId: localSid, message } });
        }
        if (typeof rawObj["leafId"] === "string") {
          (mappedSession.remoteLeafByMsgId ??= new Map()).set(messageId, rawObj["leafId"]);
        }
        delete mappedSession.swarmResume;
        delete mappedSession.activeRunToken;
        delete mappedSession.activeAssistantMsgId;
        mappedSession.activeAttemptToolIds?.clear();
        mappedSession.summary = { ...mappedSession.summary, leafId: messageId, updatedAt: Date.now(),
          status: failed ? "error" : reason === "cancelled" ? "idle" : "done" };
        this.emitEvent({ type: "session:done", payload: { sessionId: localSid, messageId } });
      } else return;
      this.schedulePersistSessions();
      this.emitEvent({ type: "session:updated", payload: { session: mappedSession.summary } });
      return;
    }

    if (method === "question.expired") {
      const requestId = rawObj["requestId"];
      if (typeof requestId !== "string" || typeof rawObj["sessionId"] !== "string") return;
      const pending = this.pendingQuestions.get(requestId);
      if (pending && pending.remoteSessionId === rawObj["sessionId"] && pending.expiresAt === rawObj["expiresAt"]) {
        this.finishQuestion(requestId, {});
      }
      return;
    }
    if (method === "peer.started") {
      if (localSid && typeof rawObj["id"] === "string") this.peers.started(localSid, rawObj["id"]);
      return;
    }

    if (method === "computer.cancel") {
      if (localSid && mappedSession?.activeRunToken && mappedSession.activeRunToken === rawObj["turnId"]) {
        this.computerController.stop(localSid);
      }
      return;
    }

    if (method === "route:dispatch") {
      const p = params as RouteDispatchPayload;
      const owner = p.sessionId ? localSid ?? p.sessionId : p.sourceId &&
        [...this.sessions.values()].find((rec) => rec.remoteSessionId === p.sourceId)?.summary.id;
      const agent = p.agentId && this.subagents.find((item) => item.id === p.agentId && item.parentSessionId === owner);
      this.emitEvent({
        type: "route:dispatch",
        payload: localRouteDispatch(p, owner, agent ? agent.name : undefined),
      });
      return;
    }
    if (method === "route:hop") {
      const hp = params as RouteHopPayload;
      this.emitEvent({
        type: "route:hop",
        payload: localSid ? { ...hp, sessionId: localSid } : hp,
      });
      return;
    }
    if (method === "route:failover") {
      this.emitEvent({ type: "route:failover", payload: params as RouteFailoverPayload });
      return;
    }
    if (method === "route:complete") {
      const p = rawObj;
      const u = (p["usage"] as Record<string, unknown> | undefined) ?? {};
      const desktopUsage: DesktopTokenUsage = {
        inputTokens: typeof u["input"] === "number" ? u["input"] : (typeof u["inputTokens"] === "number" ? u["inputTokens"] : 0),
        outputTokens: typeof u["output"] === "number" ? u["output"] : (typeof u["outputTokens"] === "number" ? u["outputTokens"] : 0),
        cacheReadTokens: typeof u["cacheRead"] === "number" ? u["cacheRead"] : (typeof u["cacheReadTokens"] === "number" ? u["cacheReadTokens"] : 0),
        cacheWriteTokens: typeof u["cacheWrite"] === "number" ? u["cacheWrite"] : (typeof u["cacheWriteTokens"] === "number" ? u["cacheWriteTokens"] : 0),
        totalTokens:
          typeof u["totalTokens"] === "number"
            ? u["totalTokens"]
            : ((typeof u["input"] === "number" ? u["input"] : 0) +
                (typeof u["output"] === "number" ? u["output"] : 0)),
        ...(typeof u["estimatedCostUsd"] === "number"
          ? { estimatedCostUsd: u["estimatedCostUsd"] }
          : {}),
      };
      const completedTrace = this.routeTraces.find((trace) => trace.reqId === p["reqId"]);
      this.emitEvent({
        type: "route:complete",
        payload: {
          reqId: typeof p["reqId"] === "string" ? p["reqId"] : "",
          ...(completedTrace?.targetModel ? { targetModel: completedTrace.targetModel } : {}),
          targetNode: typeof p["targetNode"] === "string" ? p["targetNode"] : "",
          ttftMs: typeof p["ttftMs"] === "number" ? p["ttftMs"] : 0,
          durationMs: typeof p["durationMs"] === "number" ? p["durationMs"] : 0,
          usage: desktopUsage,
          timestamp: typeof p["timestamp"] === "number" ? p["timestamp"] : Date.now(),
        },
      });
      return;
    }
    if (method === "route:error") {
      this.emitEvent({ type: "route:error", payload: params as RouteErrorPayload });
      return;
    }

    if (method === "subagent.updated") {
      const snap = rawObj as unknown as SubagentItem;
      const parentMapped = [...this.sessions.values()].find(
        (s) =>
          s.remoteSessionId === snap.parentSessionId ||
          s.summary.id === snap.parentSessionId,
      );
      const normalized: SubagentItem = {
        ...snap,
        parentSessionId: parentMapped?.summary.id ?? snap.parentSessionId,
      };
      const idx = this.subagents.findIndex((s) => s.id === normalized.id);
      if (idx >= 0) this.subagents[idx] = normalized;
      else this.subagents.unshift(normalized);
      this.emitEvent({ type: "subagent:updated", payload: normalized });
      return;
    }

    if (method === "task.updated") {
      const task = rawObj as unknown as BackgroundTaskItem;
      const idx = this.backgroundTasks.findIndex((t) => t.id === task.id);
      if (idx >= 0) this.backgroundTasks[idx] = task;
      else this.backgroundTasks.unshift(task);
      this.emitEvent({ type: "task:updated", payload: task });
      return;
    }

    if (method === "swarm.updated") {
      const targetCwd =
        typeof rawObj["cwd"] === "string"
          ? rawObj["cwd"]
          : (mappedSession?.summary.cwd ?? this.workspace.listProjects()[0]?.path);
      const rawSwarmSid =
        typeof rawObj["sessionId"] === "string" ? rawObj["sessionId"] : undefined;
      const ownerRec =
        mappedSession ??
        (rawSwarmSid
          ? [...this.sessions.values()].find(
              (s) => s.remoteSessionId === rawSwarmSid || s.summary.id === rawSwarmSid,
            )
          : undefined);
      if (ownerRec && rawSwarmSid && ownerRec.remoteSessionId === rawSwarmSid &&
          typeof rawObj["paused"] === "boolean") {
        const scope = rawObj["scope"];
        ownerRec.swarmDispatch = {
          remoteId: rawSwarmSid,
          paused: rawObj["paused"],
          pendingCount: typeof rawObj["pendingCount"] === "number" ? rawObj["pendingCount"] : 0,
          ...(typeof scope === "string" && /^[a-f0-9]{64}$/.test(scope) ? { scope } : {}),
        };
        const snapshot = this.resolveSwarmOverviewForCwd(targetCwd, ownerRec.summary.id);
        this.emitEvent({ type: "swarm:updated", payload: snapshot });
        return;
      }
      const rawSnap = this.workspace.getSwarmOverview(targetCwd);
      const hasSnapData =
        rawSnap.active ||
        rawSnap.members.length > 0 ||
        rawSnap.messages.length > 0 ||
        rawSnap.threads.length > 0 ||
        rawSnap.screenshots.length > 0 ||
        rawSnap.updatedAt > 0;
      const persistedOwner = rawSnap.sessionId
        ? ([...this.sessions.values()].find(
            (s) =>
              s.remoteSessionId === rawSnap.sessionId || s.summary.id === rawSnap.sessionId,
          )?.summary.id ?? rawSnap.sessionId)
        : undefined;
      const resolvedOwner =
        persistedOwner ??
        ownerRec?.summary.id ??
        (targetCwd ? this.swarmOwnerByCwd.get(targetCwd.toLowerCase()) : undefined) ??
        (rawSnap.active ? (this.activeSessionId ?? undefined) : undefined);
      if (targetCwd && resolvedOwner && (hasSnapData || persistedOwner || ownerRec)) {
        this.swarmOwnerByCwd.set(targetCwd.toLowerCase(), resolvedOwner);
      }
      const snapshot = resolvedOwner
        ? { ...rawSnap, sessionId: resolvedOwner }
        : rawSnap;
      this.emitEvent({ type: "swarm:updated", payload: snapshot });
      return;
    }

    if (method === "plugin:session_create") {
      const remoteSid = typeof rawObj["sessionId"] === "string" ? rawObj["sessionId"].trim() : "";
      if (!remoteSid) return;
      const existing = [...this.sessions.values()].find((s) => s.remoteSessionId === remoteSid);
      if (existing) {
        this.emitEvent({ type: "session:updated", payload: { session: existing.summary } });
        return;
      }
      const parentRawSid =
        typeof rawObj["parentSessionId"] === "string" ? rawObj["parentSessionId"].trim() : "";
      const parentRec = parentRawSid
        ? [...this.sessions.values()].find(
            (s) => s.remoteSessionId === parentRawSid || s.summary.id === parentRawSid,
          )
        : undefined;
      const directory = sessionDirectory(
        typeof rawObj["cwd"] === "string" && rawObj["cwd"].trim().length > 0
          ? rawObj["cwd"].trim()
          : parentRec?.summary.cwd,
        this.createScratch,
      );
      const targetCwd = directory.cwd;
      const matchedProject = this.workspace
        .listProjects()
        .find((p) => p.path.toLowerCase() === targetCwd.toLowerCase());
      const fullSettings = this.workspace.getSettings();
      const routing = fullSettings.routing;
      const groupId =
        typeof rawObj["groupId"] === "string" && rawObj["groupId"].trim().length > 0
          ? rawObj["groupId"].trim()
          : (parentRec?.summary.groupId ?? routing.activeGroupId);
      const modelLabel =
        typeof rawObj["model"] === "string" && rawObj["model"].trim().length > 0
          ? rawObj["model"].trim()
          : (parentRec?.summary.model ?? groupId);
      const initialPrompt =
        typeof rawObj["initialPrompt"] === "string" ? rawObj["initialPrompt"].trim() : "";
      const started = rawObj["started"] === true;
      const meta =
        typeof rawObj["metadata"] === "object" && rawObj["metadata"] !== null
          ? (rawObj["metadata"] as Record<string, unknown>)
          : undefined;
      const customTitle =
        typeof meta?.["title"] === "string" && meta["title"].trim().length > 0
          ? meta["title"].trim()
          : initialPrompt
            ? initialPrompt.slice(0, 48)
            : "Handoff Session";

      const now = Date.now();
      const localId = `sess-${crypto.randomUUID().slice(0, 8)}`;
      const messages: ChatMessageItem[] = [];
      let activeAssistantMsgId: string | undefined;
      if (initialPrompt) {
        const userMsg: ChatMessageItem = {
          id: `msg-${crypto.randomUUID().slice(0, 8)}`,
          parentId: null,
          role: "user",
          content: initialPrompt,
          createdAt: now,
        };
        messages.push(userMsg);
        if (started) {
          const asstId = `msg-${crypto.randomUUID().slice(0, 8)}`;
          const asstMsg: ChatMessageItem = {
            id: asstId,
            parentId: userMsg.id,
            role: "assistant",
            content: "",
            model: modelLabel,
            createdAt: now + 1,
          };
          messages.push(asstMsg);
          activeAssistantMsgId = asstId;
        }
      }

      const summary: SessionSummary = {
        id: localId,
        projectId: matchedProject?.id ?? parentRec?.summary.projectId ?? "",
        title: customTitle,
        ...directory,
        model: modelLabel,
        groupId,
        reasoningEffort:
          parentRec?.summary.reasoningEffort ??
          fullSettings.appearance.defaultReasoningEffort ??
          "medium",
        status: started ? "working" : "idle",
        unreadCount: started ? 1 : 0,
        messageCount: messages.length,
        leafId: messages[messages.length - 1]?.id ?? null,
        branchCount: 1,
        updatedAt: now,
        ...(started ? { lastPromptAt: now } : {}),
        contextUsedTokens: 0,
        contextWindowTokens: resolveRoutingGroupContextWindow(routing, groupId),
        cacheHitRatePct: 0,
        estimatedCostUsd: 0,
      };
      const newRec: MainSessionRecord = {
        summary,
        messages,
        queuedTurns: [],
        branches: [
          {
            branchId: "main",
            leafId: summary.leafId ?? "root",
            label: "main",
            messageCount: messages.length,
            updatedAt: now,
          },
        ],
        remoteSessionId: remoteSid,
        ...(activeAssistantMsgId
          ? { activeAssistantMsgId, activeRunToken: activeAssistantMsgId }
          : {}),
      };
      this.sessions.set(localId, newRec);
      this.schedulePersistSessions();
      this.emitEvent({ type: "session:updated", payload: { session: summary } });
      for (const msg of messages) {
        this.emitEvent({ type: "session:message", payload: { sessionId: localId, message: msg } });
      }
      return;
    }

    if (method === "execution.policy_changed") {
      const localSid = mappedSession?.summary.id ?? this.activeSessionId ?? "sess-main";
      const rawPolicy = typeof rawObj["policy"] === "string" ? rawObj["policy"] : "accept-edits";
      const nextPolicy =
        rawPolicy === "plan" ||
        rawPolicy === "request-review" ||
        rawPolicy === "accept-edits" ||
        rawPolicy === "proceed-in-sandbox" ||
        rawPolicy === "always-proceed" ||
        rawPolicy === "strict"
          ? rawPolicy
          : "accept-edits";
      const nextSettings = this.workspace.updateSettings({
        execution: {
          ...this.workspace.getSettings().execution,
          policy: nextPolicy,
        },
      });
      this.emitEvent({ type: "settings:updated", payload: nextSettings });
      this.emitEvent({
        type: "execution:policyChanged",
        payload: {
          sessionId: localSid,
          policy: nextPolicy,
          ...(typeof rawObj["planFilePath"] === "string" ? { planFilePath: rawObj["planFilePath"] } : {}),
        },
      });
      return;
    }

    if (method === "todo.updated") {
      const localSid = mappedSession?.summary.id ?? this.activeSessionId ?? "sess-main";
      const rawItems = Array.isArray(rawObj["items"]) ? rawObj["items"] : [];
      const items: DesktopTodoItem[] = rawItems
        .filter((x): x is Record<string, unknown> => typeof x === "object" && x !== null)
        .map((x, idx): DesktopTodoItem => {
          const stRaw = x["status"];
          const status: DesktopTodoItem["status"] =
            stRaw === "in_progress" ||
            stRaw === "completed" ||
            stRaw === "done" ||
            stRaw === "skipped" ||
            stRaw === "failed" ||
            stRaw === "cancelled"
              ? stRaw
              : "pending";
          return {
            id: typeof x["id"] === "string" ? x["id"] : String(idx + 1),
            content: typeof x["content"] === "string" ? x["content"] : "",
            status,
            ...(typeof x["parent"] === "string" ? { parent: x["parent"] } : {}),
          };
        })
        .filter((x) => x.content.length > 0);

      const snap: DesktopTodoSnapshot = {
        sessionId: localSid,
        revision: typeof rawObj["revision"] === "number" ? rawObj["revision"] : 1,
        ...(typeof rawObj["focus"] === "string" ? { focus: rawObj["focus"] } : {}),
        items,
        updatedAt: typeof rawObj["updatedAt"] === "number" ? rawObj["updatedAt"] : Date.now(),
      };
      this.emitEvent({ type: "todo:updated", payload: snap });
      return;
    }

    if (method === "goal.updated") {
      const localSid = mappedSession?.summary.id ?? this.activeSessionId ?? "sess-main";
      const rawStatus = rawObj["status"];
      const status: DesktopGoalSnapshot["status"] =
        rawStatus === "active" ||
        rawStatus === "paused" ||
        rawStatus === "done" ||
        rawStatus === "blocked"
          ? rawStatus
          : "idle";
      const lastVerdict = rawObj["lastVerdict"] as Record<string, unknown> | undefined;
      const goalSnap: DesktopGoalSnapshot = {
        sessionId: localSid,
        status,
        goalText: typeof rawObj["goalText"] === "string" ? rawObj["goalText"] : "",
        subgoals: Array.isArray(rawObj["subgoals"])
          ? rawObj["subgoals"].filter((s): s is string => typeof s === "string")
          : [],
        qualityGateCount: Array.isArray(rawObj["qualityGates"])
          ? rawObj["qualityGates"].length
          : 0,
        iterationsUsed:
          typeof rawObj["iterationsUsed"] === "number" ? rawObj["iterationsUsed"] : 0,
        maxIterations:
          typeof rawObj["maxIterations"] === "number" ? rawObj["maxIterations"] : 12,
        ...(typeof lastVerdict?.["reason"] === "string"
          ? { lastReason: lastVerdict["reason"] }
          : {}),
        updatedAt: typeof rawObj["updatedAt"] === "number" ? rawObj["updatedAt"] : Date.now(),
      };
      this.emitEvent({ type: "goal:updated", payload: goalSnap });
      return;
    }

    if (method === "checkpoint.updated") {
      const localSid = mappedSession?.summary.id ?? this.activeSessionId ?? "sess-main";
      const rawList = Array.isArray(rawObj["checkpoints"]) ? rawObj["checkpoints"] : [];
      const checkpoints: DesktopCheckpointItem[] = rawList
        .filter((c): c is Record<string, unknown> => typeof c === "object" && c !== null)
        .map((c, idx) => ({
          id: typeof c["id"] === "string" ? c["id"] : `cp-${idx + 1}`,
          index: typeof c["index"] === "number" ? c["index"] : idx + 1,
          label: typeof c["label"] === "string" ? c["label"] : "Edit",
          createdAt: typeof c["createdAt"] === "number" ? c["createdAt"] : Date.now(),
          files: Array.isArray(c["files"])
            ? (c["files"] as Array<Record<string, unknown>>)
                .map((f) => (typeof f?.["relativePath"] === "string" ? f["relativePath"] : ""))
                .filter(Boolean)
            : [],
        }));
      this.emitEvent({
        type: "checkpoint:updated",
        payload: { sessionId: localSid, checkpoints },
      });
      return;
    }

    if (method === "session.event") {
      const ev = rawObj["event"] as Record<string, unknown> | undefined;
      if (!mappedSession || !ev) return;

      const sessionId = mappedSession.summary.id;
      // An idle promotion starts its own run and has no session.prompt RPC to settle the UI.
      if (Array.isArray(ev["queuedTurnIds"])) {
        const ids = ev["queuedTurnIds"].filter((id): id is string => typeof id === "string");
        if (ev["type"] === "agent_start") {
          this.beginQueuedRun(mappedSession, ids);
          const userId = mappedSession.messages.find((m) => m.id === mappedSession.queuedRun?.token)?.parentId;
          if (userId && mappedSession.queuedRun?.turnId === ids[0] && typeof ev["userEntryId"] === "string") {
            (mappedSession.remoteLeafByMsgId ??= new Map()).set(userId, ev["userEntryId"]);
          }
          return;
        }
        const run = mappedSession.queuedRun;
        if (ev["type"] === "agent_end" && run && run.turnId === ids[0] && run.token === mappedSession.activeRunToken) {
          const messageId = mappedSession.activeAssistantMsgId ?? run.token;
          const summary = ev["summary"] as { stopReason?: string; leafId?: string } | undefined;
          const reason = summary?.stopReason;
          if (typeof summary?.leafId === "string") {
            (mappedSession.remoteLeafByMsgId ??= new Map()).set(messageId, summary.leafId);
          }
          delete mappedSession.activeRunToken;
          delete mappedSession.activeAssistantMsgId;
          delete mappedSession.queuedRun;
          mappedSession.summary = {
            ...mappedSession.summary, leafId: messageId, updatedAt: Date.now(),
            status: reason === "error" ? "error" : reason === "cancelled" ? "idle" : "done",
          };
          this.schedulePersistSessions();
          this.emitEvent({ type: "session:done", payload: { sessionId, messageId } });
          this.emitEvent({ type: "session:updated", payload: { session: mappedSession.summary } });
          return;
        }
      }
      const msgIdx = mappedSession.activeAssistantMsgId
        ? mappedSession.messages.findIndex((m) => m.id === mappedSession.activeAssistantMsgId)
        : mappedSession.messages.length - 1;
      const activeMsg = msgIdx >= 0 ? mappedSession.messages[msgIdx] : undefined;
      if (!activeMsg) return;

      const evType = ev["type"];

      if (evType === "agent_start" && typeof ev["userEntryId"] === "string" && ev["userEntryId"] &&
          activeMsg.role === "assistant" && activeMsg.id === mappedSession.activeRunToken && activeMsg.parentId) {
        (mappedSession.remoteLeafByMsgId ??= new Map()).set(activeMsg.parentId, ev["userEntryId"]);
        this.schedulePersistSessions();
      }

      if (evType === "turn_retry_reset") {
        // Preserve already-completed tool/compaction steps from earlier turns in the same
        // assistant message, discarding only unexecuted streaming tool calls and trailing
        // partial text/thinking from the failed stream attempt.
        const unexecutedToolIds = mappedSession.activeAttemptToolIds
          ? new Set(mappedSession.activeAttemptToolIds)
          : new Set<string>();
        mappedSession.activeAttemptToolIds?.clear();

        const cleanedToolCalls =
          unexecutedToolIds.size > 0 && activeMsg.toolCalls
            ? activeMsg.toolCalls.filter((tc) => !unexecutedToolIds.has(tc.id))
            : activeMsg.toolCalls;

        const cleanedSegs = (activeMsg.segments ?? []).flatMap((seg) => {
          if (seg.kind !== "tools" || unexecutedToolIds.size === 0) return [seg];
          const remainingIds = seg.toolCallIds.filter((id) => !unexecutedToolIds.has(id));
          return remainingIds.length > 0 ? [{ ...seg, toolCallIds: remainingIds }] : [];
        });

        let lastDurableIdx = -1;
        for (let i = cleanedSegs.length - 1; i >= 0; i -= 1) {
          const s = cleanedSegs[i];
          if (s && (s.kind === "tools" || s.kind === "compaction")) {
            lastDurableIdx = i;
            break;
          }
        }
        const keptSegs = lastDurableIdx >= 0 ? cleanedSegs.slice(0, lastDurableIdx + 1) : [];
        const keptText = keptSegs
          .filter((s): s is Extract<typeof s, { readonly kind: "text" }> => s.kind === "text")
          .map((s) => s.content)
          .join("\n\n");
        const keptThinking = keptSegs
          .filter((s): s is Extract<typeof s, { readonly kind: "thinking" }> => s.kind === "thinking")
          .map((s) => s.thinking)
          .join("\n\n");
        const resetMsg: ChatMessageItem = {
          ...activeMsg,
          content: keptText,
          thinking: keptThinking,
          ...(cleanedToolCalls !== undefined ? { toolCalls: cleanedToolCalls } : {}),
          segments: keptSegs,
        };
        mappedSession.messages[msgIdx] = resetMsg;
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: resetMsg },
        });
        return;
      }

      // Core `AgentEvent` emits `text` on `text_delta` (also accept `delta` for backwards compatibility)
      if (evType === "text_delta") {
        let textChunk =
          typeof ev["text"] === "string"
            ? ev["text"]
            : typeof ev["delta"] === "string"
              ? ev["delta"]
              : "";
        if (textChunk.length > 0) {
          if (mappedSession.needsParagraphBreak) {
            mappedSession.needsParagraphBreak = false;
            if (
              activeMsg.content.length > 0 &&
              !activeMsg.content.endsWith("\n\n") &&
              !textChunk.startsWith("\n\n")
            ) {
              const sep = activeMsg.content.endsWith("\n") ? "\n" : "\n\n";
              textChunk = `${sep}${textChunk}`;
            }
          }
          const frozenThinkMs =
            activeMsg.thinking && activeMsg.thinkingDurationMs === undefined
              ? Math.max(1000, Date.now() - activeMsg.createdAt)
              : activeMsg.thinkingDurationMs;
          mappedSession.messages[msgIdx] = {
            ...activeMsg,
            content: `${activeMsg.content}${textChunk}`,
            segments: appendSegmentTextDelta(activeMsg.segments, activeMsg.id, textChunk),
            ...(frozenThinkMs !== undefined ? { thinkingDurationMs: frozenThinkMs } : {}),
          };
          this.emitEvent({
            type: "session:delta",
            payload: {
              sessionId,
              messageId: activeMsg.id,
              delta: textChunk,
            },
          });
        }
        return;
      }

      if (evType === "turn_end") {
        if (activeMsg.content.trim().length > 0) {
          mappedSession.needsParagraphBreak = true;
        }
        return;
      }

      if (evType === "compaction_start") {
        const reason =
          ev["reason"] === "manual" || ev["reason"] === "overflow" ? ev["reason"] : "auto";
        const customInstructions =
          typeof ev["customInstructions"] === "string" ? ev["customInstructions"] : undefined;
        const prevSegs = freezeTrailingThinkingSegment(activeMsg.segments);
        const nextSegs = [
          ...prevSegs,
          {
            id: `${activeMsg.id}-compact-${Date.now().toString(36)}`,
            kind: "compaction" as const,
            status: "running" as const,
            reason: reason as "manual" | "auto" | "overflow",
            ...(customInstructions ? { customInstructions } : {}),
          },
        ];
        const updatedMsg: ChatMessageItem = {
          ...activeMsg,
          segments: nextSegs,
        };
        mappedSession.messages[msgIdx] = updatedMsg;
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: updatedMsg },
        });
        return;
      }

      if (evType === "compaction") {
        const entryObj =
          typeof ev["entry"] === "object" && ev["entry"] !== null
            ? (ev["entry"] as Record<string, unknown>)
            : {};
        const beforeTok =
          typeof ev["tokensBefore"] === "number"
            ? ev["tokensBefore"]
            : typeof entryObj["tokensBefore"] === "number"
              ? entryObj["tokensBefore"]
              : undefined;
        const afterTok =
          typeof ev["tokensAfter"] === "number"
            ? ev["tokensAfter"]
            : typeof entryObj["tokensAfter"] === "number"
              ? entryObj["tokensAfter"]
              : mappedSession.summary.contextUsedTokens;
        const summaryText =
          typeof entryObj["summary"] === "string" ? entryObj["summary"] : undefined;
        const summaryVersion =
          typeof entryObj["summaryVersion"] === "number" ? entryObj["summaryVersion"] : undefined;
        const reason =
          ev["reason"] === "manual" || ev["reason"] === "overflow" ? ev["reason"] : "auto";

        const prevSegs = [...freezeTrailingThinkingSegment(activeMsg.segments)];
        let replacedRunning = false;
        for (let si = prevSegs.length - 1; si >= 0; si -= 1) {
          const s = prevSegs[si]!;
          if (s.kind === "compaction" && s.status === "running") {
            prevSegs[si] = {
              ...s,
              status: "done",
              ...(summaryText ? { summary: summaryText } : {}),
              ...(beforeTok !== undefined ? { tokensBefore: beforeTok } : {}),
              tokensAfter: afterTok,
              ...(summaryVersion !== undefined ? { summaryVersion } : {}),
            };
            replacedRunning = true;
            break;
          }
        }
        if (!replacedRunning) {
          prevSegs.push({
            id: `${activeMsg.id}-compact-${Date.now().toString(36)}`,
            kind: "compaction",
            status: "done",
            reason: reason as "manual" | "auto" | "overflow",
            ...(summaryText ? { summary: summaryText } : {}),
            ...(beforeTok !== undefined ? { tokensBefore: beforeTok } : {}),
            tokensAfter: afterTok,
            ...(summaryVersion !== undefined ? { summaryVersion } : {}),
          });
        }
        const updatedMsg: ChatMessageItem = {
          ...activeMsg,
          segments: prevSegs,
        };
        mappedSession.messages[msgIdx] = updatedMsg;
        mappedSession.summary = {
          ...mappedSession.summary,
          contextUsedTokens: afterTok,
          updatedAt: Date.now(),
        };
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: updatedMsg },
        });
        this.emitEvent({ type: "session:updated", payload: { session: mappedSession.summary } });
        return;
      }

      if (evType === "usage") {
        const u = (ev["usage"] as Record<string, unknown> | undefined) ?? {};
        const inTok = typeof u["input"] === "number" ? u["input"] : 0;
        const outTok = typeof u["output"] === "number" ? u["output"] : 0;
        const cacheRead =
          typeof u["cacheRead"] === "number"
            ? u["cacheRead"]
            : typeof u["cacheReadTokens"] === "number"
              ? u["cacheReadTokens"]
              : 0;
        const estCost =
          typeof u["estimatedCostUsd"] === "number"
            ? u["estimatedCostUsd"]
            : typeof u["cost"] === "number"
              ? u["cost"]
              : undefined;
        if (inTok + outTok > 0) {
          const nextCachePct =
            inTok > 0 && cacheRead > 0
              ? Math.min(100, Math.round((cacheRead / inTok) * 100))
              : mappedSession.summary.cacheHitRatePct;
          mappedSession.summary = {
            ...mappedSession.summary,
            contextUsedTokens: inTok + outTok,
            cacheHitRatePct: nextCachePct,
            ...(estCost !== undefined
              ? {
                  estimatedCostUsd: Number(
                    ((mappedSession.summary.estimatedCostUsd ?? 0) + estCost).toFixed(6),
                  ),
                }
              : {}),
            updatedAt: Date.now(),
          };
          this.emitEvent({ type: "session:updated", payload: { session: mappedSession.summary } });
        }
        return;
      }

      const commitMidTurnUserAndStartNextAssistant = (
        userText: string,
        prefix: "steer" | "followup",
        attachments?: readonly ConversationAttachment[],
      ): void => {
        const now = Date.now();
        // 1. Freeze the previous assistant message cleanly so its turn settles above the user bubble
        const prevFrozen: ChatMessageItem = {
          ...activeMsg,
          ...(activeMsg.thinking && activeMsg.thinkingDurationMs === undefined
            ? { thinkingDurationMs: Math.max(1000, now - activeMsg.createdAt) }
            : {}),
          ...(activeMsg.segments
            ? { segments: freezeTrailingThinkingSegment(activeMsg.segments, now) }
            : {}),
        };
        mappedSession.messages[msgIdx] = prevFrozen;
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: prevFrozen },
        });

        // 2. Append the user's queued/steering message bubble so it is never swallowed
        const userMsg: ChatMessageItem = {
          id: `msg-${prefix}-${crypto.randomUUID().slice(0, 8)}`,
          parentId: prevFrozen.id,
          role: "user",
          content: userText,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          createdAt: now,
        };
        mappedSession.messages.push(userMsg);
        if (typeof ev["userEntryId"] === "string") {
          const leaves = mappedSession.remoteLeafByMsgId ??= new Map();
          leaves.set(userMsg.id, ev["userEntryId"]);
          // A single prompt RPC can settle several assistants. Each rewind needs
          // the actual parent of its queued message, including the first one.
          if (typeof ev["leafIdBefore"] === "string") leaves.set(prevFrozen.id, ev["leafIdBefore"]);
        }
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: userMsg },
        });

        // 3. Open a fresh assistant message slot for the upcoming reply so new steps land BELOW the user bubble
        const nextAssistant: ChatMessageItem = {
          id: `msg-asst-${crypto.randomUUID().slice(0, 8)}`,
          parentId: userMsg.id,
          role: "assistant",
          content: "",
          segments: [],
          toolCalls: [],
          createdAt: now + 1,
        };
        mappedSession.messages.push(nextAssistant);
        mappedSession.activeAssistantMsgId = nextAssistant.id;
        mappedSession.needsParagraphBreak = false;
        mappedSession.summary = {
          ...mappedSession.summary,
          leafId: nextAssistant.id,
          messageCount: mappedSession.messages.length,
          updatedAt: now + 1,
          lastPromptAt: now,
        };
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: nextAssistant },
        });
        this.emitEvent({
          type: "session:updated",
          payload: { session: mappedSession.summary },
        });
        this.schedulePersistSessions();
      };

      if (evType === "steering_injected" || evType === "followup_started") {
        if (ev["internal"] === true) return;
        const steering = evType === "steering_injected";
        const ids = Array.isArray(ev["turnIds"]) ? ev["turnIds"]
          : typeof ev["turnId"] === "string" ? [ev["turnId"]] : undefined;
        const texts = Array.isArray(ev["texts"]) ? ev["texts"] : [ev["text"] ?? ev["prompt"]];
        const consumed: QueuedTurnItem[] = [];
        for (const key of ids ?? texts) {
          if (typeof key !== "string" || !key.trim()) continue;
          // Legacy events may match one exact entry only. Never guess the first row.
          const idx = mappedSession.queuedTurns.findIndex((q) => {
            if (ids) return q.id === key;
            if (q.mode !== (steering ? "steer" : "followUp")) return false;
            if (q.text.trim() === key.trim()) return true;
            try { return this.queuedPayload(sessionId, q).instruction === key.trim(); }
            catch { return false; }
          });
          if (idx >= 0) consumed.push(mappedSession.queuedTurns.splice(idx, 1)[0]!);
        }
        if (consumed.length) {
          this.publishQueue(mappedSession);
          commitMidTurnUserAndStartNextAssistant(
            consumed.map((turn) => turn.text).filter(Boolean).join("\n\n"),
            steering ? "steer" : "followup",
            consumed.flatMap((turn) => turn.attachments ?? []),
          );
        }
        return;
      }

      if (evType === "tool_call_start") {
        const tcId = typeof ev["id"] === "string" ? ev["id"] : "";
        const name = typeof ev["name"] === "string" ? ev["name"] : "tool";
        if (tcId && !(activeMsg.toolCalls ?? []).some((c) => c.id === tcId)) {
          if (!mappedSession.activeAttemptToolIds) {
            mappedSession.activeAttemptToolIds = new Set();
          }
          mappedSession.activeAttemptToolIds.add(tcId);
          const earlyBlock: ToolCallBlock = {
            id: tcId,
            name,
            argsSummary: "",
            argsJson: "{}",
            status: "running",
            startedAt: Date.now(),
          };
          const frozenThinkMs =
            activeMsg.thinking && activeMsg.thinkingDurationMs === undefined
              ? Math.max(1000, Date.now() - activeMsg.createdAt)
              : activeMsg.thinkingDurationMs;
          mappedSession.messages[msgIdx] = {
            ...activeMsg,
            toolCalls: [...(activeMsg.toolCalls ?? []), earlyBlock],
            segments: appendSegmentToolCall(activeMsg.segments, activeMsg.id, tcId),
            ...(frozenThinkMs !== undefined ? { thinkingDurationMs: frozenThinkMs } : {}),
          };
          this.emitEvent({
            type: "session:tool",
            payload: { sessionId, messageId: activeMsg.id, toolCall: earlyBlock },
          });
        }
        return;
      }

      if (evType === "thinking_delta" && typeof ev["thinking"] === "string") {
        const thinkChunk = ev["thinking"];
        if (thinkChunk.length > 0) {
          mappedSession.messages[msgIdx] = {
            ...activeMsg,
            thinking: `${activeMsg.thinking ?? ""}${thinkChunk}`,
            segments: appendSegmentThinkingDelta(activeMsg.segments, activeMsg.id, thinkChunk),
          };
          this.emitEvent({
            type: "session:delta",
            payload: {
              sessionId,
              messageId: activeMsg.id,
              delta: "",
              thinkingDelta: thinkChunk,
            },
          });
        }
        return;
      }

      if (evType === "route_selected") {
        const route = ev["route"] as Record<string, unknown> | undefined;
        if (route && typeof route["model"] === "string") {
          const routeIndex = this.routeTraces.findIndex((trace) =>
            trace.reqId === route["reqId"] && trace.sourceId === sessionId,
          );
          const endpoint = this.workspace.getSettings().routing.endpoints.find((ep) => ep.id === route["nodeId"]);
          if (routeIndex >= 0 && endpoint && endpoint.model === route["model"]) {
            this.routeTraces[routeIndex] = { ...this.routeTraces[routeIndex]!, targetModel: endpoint.model };
          }
          const updatedMsg = { ...activeMsg, model: route["model"] };
          mappedSession.messages[msgIdx] = updatedMsg;
          this.emitEvent({
            type: "session:message",
            payload: { sessionId, message: updatedMsg },
          });
        }
        return;
      }

      if (evType === "tool_execution_start") {
        const tcId = typeof ev["id"] === "string" ? ev["id"] : `tc-${Date.now()}`;
        mappedSession.activeAttemptToolIds?.delete(tcId);
        const name = typeof ev["name"] === "string" ? ev["name"] : "tool";
        const args =
          typeof ev["args"] === "object" && ev["args"] !== null
            ? (ev["args"] as Record<string, unknown>)
            : {};
        const block: ToolCallBlock = {
          id: tcId,
          name,
          argsSummary: summarizeToolArgs(args),
          argsJson: JSON.stringify(args, null, 2),
          status: "running",
          startedAt: Date.now(),
        };
        const prevCalls = activeMsg.toolCalls ?? [];
        mappedSession.messages[msgIdx] = {
          ...activeMsg,
          toolCalls: [...prevCalls.filter((c) => c.id !== tcId), block],
          segments: appendSegmentToolCall(activeMsg.segments, activeMsg.id, tcId),
        };
        this.emitEvent({
          type: "session:tool",
          payload: { sessionId, messageId: activeMsg.id, toolCall: block },
        });
        return;
      }

      if (evType === "tool_output_delta") {
        const tcId = typeof ev["id"] === "string" ? ev["id"] : "";
        const chunk = typeof ev["chunk"] === "string" ? ev["chunk"] : "";
        const existing = (activeMsg.toolCalls ?? []).find((c) => c.id === tcId);
        if (existing && chunk) {
          const updatedBlock: ToolCallBlock = {
            ...existing,
            output: `${existing.output ?? ""}${chunk}`.slice(-16_000),
          };
          mappedSession.messages[msgIdx] = {
            ...activeMsg,
            toolCalls: (activeMsg.toolCalls ?? []).map((c) =>
              c.id === tcId ? updatedBlock : c,
            ),
          };
          this.emitEvent({
            type: "session:tool",
            payload: { sessionId, messageId: activeMsg.id, toolCall: updatedBlock },
          });
        }
        return;
      }

      if (evType === "tool_execution_end" || evType === "tool_skipped") {
        const tcId = typeof ev["id"] === "string" ? ev["id"] : "";
        mappedSession.activeAttemptToolIds?.delete(tcId);
        const name = typeof ev["name"] === "string" ? ev["name"] : "tool";
        const existing = (activeMsg.toolCalls ?? []).find((c) => c.id === tcId);
        const resObj = (ev["result"] as Record<string, unknown> | undefined) ?? {};
        const output =
          evType === "tool_skipped"
            ? (typeof ev["reason"] === "string" ? ev["reason"] : "Skipped")
            : (typeof resObj["content"] === "string" ? resObj["content"] : "");
        const isCancelled = isCancelledToolOutput(output);
        const isError = !isCancelled && (evType === "tool_skipped" || resObj["isError"] === true);
        const meta = (resObj["metadata"] as Record<string, unknown> | undefined) ?? {};
        const diff =
          typeof meta["diff"] === "string"
            ? meta["diff"]
            : name === "edit" && output.includes("@@ -")
              ? output.slice(output.indexOf("--- a/"))
              : undefined;

        const updatedBlock: ToolCallBlock = {
          id: tcId,
          name,
          argsSummary: existing?.argsSummary ?? "",
          argsJson: existing?.argsJson ?? "{}",
          status: isCancelled ? "cancelled" : isError ? "error" : "done",
          output,
          ...(diff ? { diff } : {}),
          ...(typeof ev["durationMs"] === "number" ? { durationMs: ev["durationMs"] } : {}),
          startedAt: existing?.startedAt ?? Date.now(),
        };

        const prevCalls = activeMsg.toolCalls ?? [];
        const hasPrev = prevCalls.some((c) => c.id === tcId);
        if (activeMsg.content.trim().length > 0) {
          mappedSession.needsParagraphBreak = true;
        }
        mappedSession.messages[msgIdx] = {
          ...activeMsg,
          toolCalls: hasPrev
            ? prevCalls.map((c) => (c.id === tcId ? updatedBlock : c))
            : [...prevCalls, updatedBlock],
          segments: appendSegmentToolCall(activeMsg.segments, activeMsg.id, tcId),
        };
        this.emitEvent({
          type: "session:tool",
          payload: { sessionId, messageId: activeMsg.id, toolCall: updatedBlock },
        });

        if (!isError && existing?.argsJson) {
          try {
            const parsedArgs = JSON.parse(existing.argsJson) as Record<string, unknown>;
            this.maybePromoteArtifact(
              sessionId,
              mappedSession.messages[msgIdx]!,
              name,
              parsedArgs,
            );
          } catch {
            // Ignore malformed args JSON
          }
        }
        return;
      }

      if (evType === "error") {
        const errObj = (ev["error"] as Record<string, unknown> | undefined) ?? {};
        const errMsg =
          typeof errObj["message"] === "string" ? errObj["message"] : "Upstream model error";
        const errCode = typeof errObj["code"] === "string" ? errObj["code"] : undefined;
        const errRetryable =
          typeof errObj["retryable"] === "boolean" ? errObj["retryable"] : undefined;
        const turnError = classifyTurnError({
          message: errMsg,
          ...(errCode ? { code: errCode } : {}),
          ...(errRetryable !== undefined ? { retryable: errRetryable } : {}),
        });
        const updatedMsg: ChatMessageItem = {
          ...activeMsg,
          turnError,
        };
        mappedSession.messages[msgIdx] = updatedMsg;
        this.emitEvent({
          type: "session:message",
          payload: { sessionId, message: updatedMsg },
        });
      }
    }
  }

  private loadPersistedTraces(): void {
    try {
      if (!fs.existsSync(this.tracesFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.tracesFile, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed.slice(0, 500)) {
          if (
            typeof item === "object" &&
            item !== null &&
            typeof (item as Record<string, unknown>)["reqId"] === "string" &&
            !String((item as Record<string, unknown>)["reqId"]).startsWith("sim-")
          ) {
            this.routeTraces.push(item as RouteTraceRecord);
          }
        }
      }
    } catch {
      // Ignore corrupt trace cache cleanly
    }
  }

  private flushTracesSync(): void {
    if (this.persistTracesTimer) {
      clearTimeout(this.persistTracesTimer);
      this.persistTracesTimer = null;
    }
    try {
      const tmp = `${this.tracesFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(this.routeTraces.slice(0, 500), null, 2)}\n`, "utf8");
      fs.renameSync(tmp, this.tracesFile);
    } catch {
      // Ignore transient fs race
    }
  }

  private schedulePersistTraces(): void {
    if (this.persistTracesTimer) return;
    this.persistTracesTimer = setTimeout(() => {
      this.persistTracesTimer = null;
      this.flushTracesSync();
    }, 400);
    this.persistTracesTimer.unref();
  }

  private loadPersistedUsageLedger(): void {
    try {
      if (!fs.existsSync(this.usageLedgerFile)) return;
      const parsed = JSON.parse(
        fs.readFileSync(this.usageLedgerFile, "utf8"),
      ) as Partial<UsageLedgerSnapshot>;
      if (parsed && typeof parsed === "object" && parsed.totals) {
        this.usageLedger = {
          updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
          totals: { ...EMPTY_LEDGER_ROLLUP, ...parsed.totals },
          byDay: parsed.byDay && typeof parsed.byDay === "object" ? parsed.byDay : {},
          byModel: parsed.byModel && typeof parsed.byModel === "object" ? parsed.byModel : {},
        };
      }
    } catch {
      // Ignore corrupt ledger file cleanly
    }
  }

  private flushUsageLedgerSync(): void {
    if (this.persistUsageTimer) {
      clearTimeout(this.persistUsageTimer);
      this.persistUsageTimer = null;
    }
    try {
      const tmp = `${this.usageLedgerFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(this.usageLedger, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, this.usageLedgerFile);
    } catch {
      // Ignore transient fs race
    }
  }

  private schedulePersistUsageLedger(): void {
    if (this.persistUsageTimer) return;
    this.persistUsageTimer = setTimeout(() => {
      this.persistUsageTimer = null;
      this.flushUsageLedgerSync();
    }, 450);
    this.persistUsageTimer.unref();
  }

  private loadPersistedArtifacts(): void {
    try {
      if (!fs.existsSync(this.artifactsFile)) return;
      const parsed = JSON.parse(fs.readFileSync(this.artifactsFile, "utf8")) as unknown;
      if (Array.isArray(parsed)) {
        const loaded: ArtifactSummary[] = [];
        for (const item of parsed) {
          if (
            typeof item === "object" &&
            item !== null &&
            typeof (item as Record<string, unknown>)["id"] === "string"
          ) {
            const art = item as ArtifactSummary;
            if (!loaded.some((a) => a.id === art.id) && !this.artifacts.some((a) => a.id === art.id)) {
              loaded.push(art);
            }
          }
        }
        const retained = retainArtifactsBySession([...this.artifacts, ...loaded]);
        this.artifacts.length = 0;
        this.artifacts.push(...retained);
      }
    } catch {
      // Ignore corrupt artifacts cache cleanly
    }
  }

  private flushArtifactsSync(): void {
    if (this.persistArtifactsTimer) {
      clearTimeout(this.persistArtifactsTimer);
      this.persistArtifactsTimer = null;
    }
    try {
      const tmp = `${this.artifactsFile}.${process.pid}.tmp`;
      const retained = retainArtifactsBySession(this.artifacts);
      fs.writeFileSync(tmp, `${JSON.stringify(retained, null, 2)}\n`, "utf8");
      fs.renameSync(tmp, this.artifactsFile);
    } catch {
      // Ignore transient fs race
    }
  }

  private schedulePersistArtifacts(): void {
    if (this.persistArtifactsTimer) return;
    this.persistArtifactsTimer = setTimeout(() => {
      this.persistArtifactsTimer = null;
      this.flushArtifactsSync();
    }, 400);
    this.persistArtifactsTimer.unref();
  }

  private loadPersistedSessions(): boolean {
    try {
      const settings = this.workspace.getSettings();
      const raw = this.sessionIndex.read(settings, this.workspace.listProjects());
      this.sessions.clear();
      for (const item of raw.sessions) {
        const messages = Array.isArray(item.messages) ? item.messages : [];
        // Scratch placeholders are transient. Keep zero-message records with user state.
        if (!item.snapshot && messages.length === 0 && !item.hasPeerHistory && !item.queuedTurns?.length &&
            !item.summary.projectId && !item.summary.scratch && item.summary.id !== raw.activeSessionId &&
            isPristineBlank(item.summary) && !item.summary.groupId?.startsWith("model/")) {
          continue;
        }
        const restoredRouting = resolveSessionRouting(
          settings, item.summary.projectId,
          item.summary.groupSource === "inherited" ? undefined : item.summary.groupId,
        );
        const wasActiveAtShutdown =
          item.summary.status === "working" || item.summary.status === "waiting";
        const normalizedMessages = wasActiveAtShutdown ? settleMessages(messages, item.summary.updatedAt) : messages;
        const normalizedSummary: SessionSummary = {
          ...item.summary,
          ...restoredRouting,
          ...(item.hasPeerHistory || item.queuedTurns?.length || wasActiveAtShutdown ||
            (!item.snapshot && item.summary.messageCount > 0 && !normalizedMessages.length) ? { hasSessionActivity: true } : {}),
          messageCount: item.snapshot ? item.summary.messageCount : normalizedMessages.length,
          status: wasActiveAtShutdown ? "idle" : item.summary.status,
        };
        for (const msg of normalizedMessages) {
          if (msg.artifacts) {
            for (const art of msg.artifacts) {
              const stamped: ArtifactSummary = {
                ...art,
                sessionId: art.sessionId || normalizedSummary.id,
              };
              const existingIdx = this.artifacts.findIndex((a) => a.id === stamped.id);
              if (existingIdx >= 0) {
                const existing = this.artifacts[existingIdx]!;
                if (!existing.sessionId) {
                  this.artifacts[existingIdx] = { ...existing, sessionId: normalizedSummary.id };
                }
              } else {
                this.artifacts.push(stamped);
              }
            }
          }
        }
        const restoredLeafMap = new Map<string, string | null>();
        if (item.remoteLeafMap && typeof item.remoteLeafMap === "object") {
          for (const [k, v] of Object.entries(item.remoteLeafMap)) {
            if (typeof v === "string" || v === null) {
              restoredLeafMap.set(k, v);
            }
          }
        }
        const restored: MainSessionRecord = {
          summary: normalizedSummary,
          ...(item.hasPeerHistory ? { hasPeerHistory: true } : {}),
          messages: normalizedMessages,
          queuedTurns: Array.isArray(item.queuedTurns) ? item.queuedTurns : [],
          // A fresh process has no live queue until replay submits these IDs to its engine.
          ...(Array.isArray(item.queuedTurns) && item.queuedTurns.length
            ? { localQueueIds: new Set(item.queuedTurns.map((turn) => turn.id)) } : {}),
          branches:
            Array.isArray(item.branches) && item.branches.length > 0
              ? item.branches
              : [
                  {
                    branchId: "main",
                    leafId: normalizedSummary.leafId ?? "root",
                    label: "main",
                    messageCount: normalizedSummary.messageCount,
                    updatedAt: normalizedSummary.updatedAt,
                  },
                ],
          ...(restoredLeafMap.size > 0 ? { remoteLeafByMsgId: restoredLeafMap } : {}),
        };
        this.sessionIndex.bind(restored, item, wasActiveAtShutdown);
        this.sessions.set(normalizedSummary.id, restored);
      }

      if (this.sessions.size === 0) return false;
      const preferred = raw.activeSessionId ? this.sessions.get(raw.activeSessionId) : undefined;
      // A single unreadable snapshot must not block bootstrap or be replaced by a new conversation.
      for (const rec of preferred ? [preferred, ...this.sessions.values()] : this.sessions.values()) {
        try { this.sessionIndex.open(rec); } catch { continue; }
        this.activeSessionId = rec.summary.id;
        return true;
      }
      this.seedInitialSession(`sess-${crypto.randomUUID().slice(0, 8)}`);
      return true;
    } catch {
      return false;
    }
  }

  private flushSessionsIndexSync(): boolean {
    if (this.persistSessionsTimer) {
      clearTimeout(this.persistSessionsTimer);
      this.persistSessionsTimer = null;
    }
    try {
      this.sessionIndex.save(this.sessions.values(), this.activeSessionId);
      return true;
    } catch {
      return false;
    }
  }

  private schedulePersistSessions(): void {
    if (this.persistSessionsTimer) return;
    this.persistSessionsTimer = setTimeout(() => {
      this.persistSessionsTimer = null;
      this.flushSessionsIndexSync();
    }, 220);
    this.persistSessionsTimer.unref();
  }

  private async hydrateDesktopMentions(rawPrompt: string, sessionCwd?: string) {
    const handledPaths: string[] = [];
    if (!rawPrompt.includes("@")) {
      return { prompt: rawPrompt, handledPaths };
    }
    const blocks: string[] = [];
    for (const m of rawPrompt.matchAll(/@terminal:([A-Za-z0-9_-]+)/g)) {
      const tid = m[1];
      if (!tid) continue;
      const term = this.terminals
        .list()
        .find((t) => t.id === tid || t.title.replace(/\s+/g, "-") === tid);
      if (term) {
        const buf = this.terminals.getScrollback(term.id, 8000);
        if (buf.trim()) {
          blocks.push(`[Referenced Terminal ${term.title} (${term.cwd})]\n\`\`\`\n${buf}\n\`\`\``);
        }
      }
    }
    for (const m of rawPrompt.matchAll(/@conversation:([A-Za-z0-9_-]+)/g)) {
      const sid = m[1];
      if (!sid) continue;
      const found = this.sessions.get(sid);
      if (found) this.sessionIndex.open(found);
      if (found && found.messages.length > 0) {
        const transcript = found.messages
          .slice(-6)
          .map((msg) => `${msg.role.toUpperCase()}: ${msg.content.slice(0, 1200)}`)
          .join("\n\n");
        blocks.push(`[Referenced Conversation "${found.summary.title}"]\n${transcript}`);
      }
    }
    for (const m of rawPrompt.matchAll(/@rule:(user-memory|workspace-memory|workspace-agents)/g)) {
      const ruleId = m[1] as "user-memory" | "workspace-memory" | "workspace-agents";
      const files = this.workspace.getMemoryFiles(sessionCwd);
      const hit = files.find((f) => f.id === ruleId);
      if (hit && hit.content.trim()) {
        blocks.push(`[Referenced Rule ${hit.label} (${hit.path})]\n${hit.content.slice(0, 6000)}`);
      }
    }
    if (sessionCwd) {
      const seenPaths = new Set<string>();
      const readTargets = new Set<string>();
      let realRoot: string | undefined;
      const reservedPrefixRe = /^(?:terminal|conversation|thread|rule|mcp):/i;
      const unambiguousTrailingPunctRe = /[,;!?，。；：！？、》」』】）”’"'`]+$/u;
      const stripTrailingPunct = (raw: string): string => {
        let token = raw.trim();
        while (token.length > 0) {
          const prev = token;
          token = token.replace(unambiguousTrailingPunctRe, "");
          if (token.endsWith(")")) {
            const opens = (token.match(/\(/g) ?? []).length;
            const closes = (token.match(/\)/g) ?? []).length;
            if (closes > opens) token = token.slice(0, -1);
          } else if (token.endsWith("]")) {
            const opens = (token.match(/\[/g) ?? []).length;
            const closes = (token.match(/\]/g) ?? []).length;
            if (closes > opens) token = token.slice(0, -1);
          }
          if (token === prev) break;
        }
        return token;
      };
      for (const m of rawPrompt.matchAll(/(?<=^|[\s(\[{"'`,;!?，。；：！？、》」』】）”’\u4e00-\u9fff])@([^\s@，。；：！？、》」』】）”’]+)/gu)) {
        const rawMatched = m[1];
        if (!rawMatched || seenPaths.size >= 5) continue;
        const cleaned = stripTrailingPunct(rawMatched);
        if (!cleaned || cleaned.includes("://") || reservedPrefixRe.test(cleaned)) continue;
        const rangeMatch = /:(\d+)(?:-(\d+))?$/.exec(cleaned);
        const rel = rangeMatch ? cleaned.slice(0, rangeMatch.index) : cleaned;
        const abs = path.resolve(sessionCwd, rel);
        const local = path.relative(sessionCwd, abs);
        if (!local || local.startsWith("..") || path.isAbsolute(local) || seenPaths.has(local)) continue;
        seenPaths.add(local);
        try {
          // Check the link target as well as the workspace-relative spelling before reading.
          realRoot ??= await fs.promises.realpath(sessionCwd);
          const target = path.relative(realRoot, await fs.promises.realpath(abs));
          if (target.startsWith("..") || path.isAbsolute(target)) continue;
          // Read one excerpt per target, but account for every spelling in the authored text.
          const doc = readTargets.has(target) ? undefined : await this.workspace.readWorkspaceFile(sessionCwd, rel);
          readTargets.add(target);
          handledPaths.push(local);
          if (doc && !doc.isBinary && doc.content.trim()) {
            const startLn = rangeMatch?.[1] ? Math.max(1, Number.parseInt(rangeMatch[1], 10)) : null;
            const endLn = rangeMatch?.[2] ? Math.max(startLn ?? 1, Number.parseInt(rangeMatch[2], 10)) : startLn;
            let body = doc.content;
            if (startLn !== null) {
              const allLines = doc.content.split(/\r?\n/);
              body = allLines.slice(startLn - 1, endLn ?? startLn + 80).join("\n");
            }
            if (body.length > MAX_MENTION_FILE_INLINE_CHARS) {
              const totalLines = body.split(/\r?\n/).length;
              const truncatedNotice = `[Truncated at ${MAX_MENTION_FILE_INLINE_CHARS.toLocaleString()} of ${body.length.toLocaleString()} chars (${totalLines} lines). Use read tool on ${doc.absPath} to inspect remaining lines.]`;
              blocks.push(
                `[Referenced File ${doc.relPath}]\n${truncatedNotice}\n\`\`\`\n${body.slice(0, MAX_MENTION_FILE_INLINE_CHARS)}\n\`\`\``,
              );
            } else {
              blocks.push(
                `[Referenced File ${doc.relPath}]\n\`\`\`\n${body}\n\`\`\``,
              );
            }
          }
        } catch {
          // Ignore unresolved @file tokens (e.g. @types/react package name)
        }
      }
    }
    return { prompt: blocks.length > 0 ? `${rawPrompt}\n\n${blocks.join("\n\n")}` : rawPrompt, handledPaths };
  }

  private publishQueue(rec: MainSessionRecord): void {
    this.schedulePersistSessions();
    this.emitEvent({
      type: "session:queue",
      payload: { sessionId: rec.summary.id, queuedTurns: [...rec.queuedTurns] },
    });
  }

  private queueMessage(zh: string, en: string): string {
    const locale = this.workspace.getSettings().appearance.locale;
    return (!locale || locale === "system" ? app.getLocale() : locale).startsWith("zh") ? zh : en;
  }

  private queuedPayload(sessionId: string, item: QueuedTurnItem) {
    const parts = [item.text.trim()];
    const images: { mimeType: string; base64: string }[] = [];
    for (const attachment of item.attachments ?? []) {
      const hydrated = extractMultimodalAttachments([attachment], { sessionsDir: this.sessionsDir, sessionId });
      if (hydrated.images.length) {
        images.push(...hydrated.images);
      } else if (attachment.kind === "image" || attachment.chipKind === "image") {
        throw new Error(this.queueMessage("无法读取图片，请重新添加。", "Could not read the image. Please attach it again."));
      } else {
        parts.push(hydrated.textContextSuffix || `[Attachment: ${attachment.name}]`);
      }
    }
    return { turnId: item.id, instruction: parts.filter(Boolean).join("\n\n"), ...(images.length ? { images } : {}) };
  }

  private async deliverQueuedTurn(
    rec: MainSessionRecord, item: QueuedTurnItem, interrupt?: boolean,
    payload?: ReturnType<DesktopMainRuntime["queuedPayload"]>,
  ): Promise<boolean> {
    const remote = rec.remoteSessionId;
    if (!remote || this.sidecar.getStatus().state !== "ready") return false;
    try {
      const input = payload ?? this.queuedPayload(rec.summary.id, item);
      rec.localQueueIds?.delete(item.id);
      const ack = await this.sidecar.request<{ ok?: boolean; turnId?: string; state?: string }>(
        item.mode === "steer" ? "session.steer" : "session.followUp",
        { sessionId: remote, ...input, ...(interrupt !== undefined ? { interrupt } : {}) },
      );
      if (rec.remoteSessionId !== remote || ack?.ok !== true || (ack.turnId && ack.turnId !== item.id)) return false;
      if (ack.state === "consumed" && ack.turnId === item.id && rec.queuedTurns.some((turn) => turn.id === item.id)) {
        rec.queuedTurns = rec.queuedTurns.filter((turn) => turn.id !== item.id);
        this.publishQueue(rec);
      }
      return true;
    } catch {
      // An uncertain delivery stays visible. A reconnect retries the same ID.
      return false;
    }
  }

  private beginQueuedRun(rec: MainSessionRecord, ids: readonly string[]): void {
    const turns = ids.flatMap((id) => rec.queuedTurns.filter((turn) => turn.id === id));
    if (!turns.length) return;
    const now = Date.now();
    const sessionId = rec.summary.id;
    const attachments = turns.flatMap((turn) => turn.attachments ?? []);
    const user: ChatMessageItem = {
      id: `msg-promoted-${crypto.randomUUID()}`, parentId: rec.messages.at(-1)?.id ?? null,
      role: "user", content: turns.map((turn) => turn.text).filter(Boolean).join("\n\n"),
      ...(attachments.length ? { attachments } : {}), createdAt: now,
    };
    const assistant: ChatMessageItem = {
      id: `msg-${crypto.randomUUID()}`, parentId: user.id, role: "assistant", content: "",
      model: rec.summary.model, createdAt: now + 1,
    };
    rec.queuedTurns = rec.queuedTurns.filter((turn) => !ids.includes(turn.id));
    rec.messages.push(user, assistant);
    rec.activeAssistantMsgId = rec.activeRunToken = assistant.id;
    rec.queuedRun = { turnId: ids[0]!, token: assistant.id };
    rec.summary = {
      ...rec.summary, status: "working", messageCount: rec.messages.length, leafId: assistant.id,
      updatedAt: now + 1, lastPromptAt: now,
    };
    this.publishQueue(rec);
    this.emitEvent({ type: "session:message", payload: { sessionId, message: user } });
    this.emitEvent({ type: "session:message", payload: { sessionId, message: assistant } });
    this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
  }

  private storedSwarm(rec: MainSessionRecord, strict = false) {
    try {
      return locateSwarm(rec.summary, path.join(this.sessionsDir, `${rec.summary.id}.jsonl`), rec.remoteSessionId);
    } catch (error) {
      // A broken or linked state folder must not prevent opening the rest of the project.
      if (strict) throw error;
      return undefined;
    }
  }

  private resolveSwarmOverviewForCwd(cwd?: string, sessionId?: string): import("../shared/contracts.js").SwarmOverviewSnapshot {
    const rec = sessionId ? this.sessions.get(sessionId) : undefined;
    const live = rec?.swarmDispatch;
    if (rec && live && rec.remoteSessionId === live.remoteId) {
      const overview = this.workspace.getSwarmOverview(rec.summary.cwd, live.scope);
      return { ...overview, sessionId: rec.summary.id, paused: live.paused, pendingCount: live.pendingCount };
    }
    if (rec) {
      const saved = this.storedSwarm(rec);
      if (saved) {
        const snapshot = this.workspace.getSwarmOverview(rec.summary.cwd, saved.scope);
        if (snapshot.sessionId === saved.owner) return { ...snapshot, sessionId: rec.summary.id };
      }
      // Do not attribute a sibling's project board to a session that never owned it.
      if (!this.workspace.getSettings().appearance.shareAgentsAcrossSessions) {
        return { sessionId: rec.summary.id, cwd: rec.summary.cwd, active: false, goal: "", updatedAt: 0,
          members: [], messages: [], threads: [], screenshots: [] };
      }
    }
    const rawSnap = this.workspace.getSwarmOverview(cwd);
    const hasSnapData =
      rawSnap.active ||
      rawSnap.members.length > 0 ||
      rawSnap.messages.length > 0 ||
      rawSnap.threads.length > 0 ||
      rawSnap.screenshots.length > 0 ||
      rawSnap.updatedAt > 0;
    const normCwd = (cwd ?? rawSnap.cwd ?? "").toLowerCase();
    const mappedFromSnap = rawSnap.sessionId
      ? ([...this.sessions.values()].find(
          (s) =>
            s.remoteSessionId === rawSnap.sessionId || s.summary.id === rawSnap.sessionId,
        )?.summary.id ?? rawSnap.sessionId)
      : undefined;
    const ownerId =
      mappedFromSnap ??
      (normCwd ? this.swarmOwnerByCwd.get(normCwd) : undefined) ??
      (rawSnap.active ? (this.activeSessionId ?? undefined) : undefined);
    if (normCwd && ownerId && (hasSnapData || mappedFromSnap)) {
      this.swarmOwnerByCwd.set(normCwd, ownerId);
    }
    const owner = ownerId ? this.sessions.get(ownerId) : undefined;
    const dispatch = owner?.swarmDispatch;
    if (dispatch && dispatch.remoteId === owner?.remoteSessionId && !dispatch.scope) {
      return { ...rawSnap, sessionId: owner.summary.id, paused: dispatch.paused, pendingCount: dispatch.pendingCount };
    }
    return ownerId ? { ...rawSnap, sessionId: ownerId } : rawSnap;
  }

  private scratchRoot(): string {
    const customDir = this.workspace.getSettings().appearance.defaultScratchDir?.trim();
    return customDir && path.isAbsolute(customDir)
      ? path.resolve(customDir)
      : path.join(app.getPath("documents"), "Zenshi", "Scratch");
  }

  private resolveScratchDir(): string {
    const root = this.scratchRoot();
    try {
      fs.mkdirSync(root, { recursive: true });
      return root;
    } catch {
      return os.homedir();
    }
  }

  private readonly createScratch = () => {
    const root = this.scratchRoot();
    // Reserve a fresh child atomically, even when the startup session ID is reused.
    const create = (base: string) => {
      fs.mkdirSync(base, { recursive: true });
      return fs.mkdtempSync(path.join(base, "chat-"));
    };
    try {
      return { root, cwd: create(root) };
    } catch {
      return { root, cwd: create(path.join(app.getPath("userData"), "zenshi-state", "Scratch")) };
    }
  };

  private requireSkillProject(cwd?: string): void {
    if (!cwd || !path.isAbsolute(cwd) || !this.workspace.listProjects().some((project) => !path.relative(project.path, cwd))) {
      throw new Error("Select an open project before editing project skills.");
    }
  }

  private workspaceCwd(cwd: string): string {
    if (cwd && cwd !== ".") return cwd;
    return this.getSessionOrThrow(this.activeSessionId ?? "").summary.cwd;
  }

  private seedInitialSession(id = "sess-main"): void {
    const fullSettings = this.workspace.getSettings();
    const summary: SessionSummary = {
      id,
      projectId: "",
      title: "New Conversation",
      ...sessionDirectory(undefined, this.createScratch),
      ...resolveSessionRouting(fullSettings, ""),
      reasoningEffort: fullSettings.appearance.defaultReasoningEffort ?? "medium",
      ...(fullSettings.appearance.defaultPersistentReasoning
        ? { persistentReasoning: true }
        : {}),
      status: "idle",
      unreadCount: 0,
      messageCount: 0,
      leafId: null,
      branchCount: 1,
      updatedAt: Date.now(),
      contextUsedTokens: 0,
      cacheHitRatePct: 0,
      estimatedCostUsd: 0,
    };

    this.sessions.set(id, {
      summary,
      messages: [],
      queuedTurns: [],
      branches: [
        {
          branchId: "main",
          leafId: "root",
          label: "main",
          messageCount: 0,
          updatedAt: summary.updatedAt,
        },
      ],
    });
    this.activeSessionId = id;
  }

  private getWindowInfo(): WindowInfo {
    const resolvedTheme = resolveTheme(this.windowState.theme);
    return {
      platform: process.platform,
      isMaximized: this.mainWindow?.isMaximized() ?? this.windowState.isMaximized,
      isFullScreen: this.mainWindow?.isFullScreen() ?? this.windowState.isFullScreen,
      zoomLevel: this.windowState.zoomLevel,
      resolvedTheme,
    };
  }

  private applyThemeToWindow(resolvedTheme: ResolvedTheme): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    const bgHex = resolvedTheme === "dark" ? SURFACE_HEX.dark : SURFACE_HEX.light;
    const fgHex = resolvedTheme === "dark" ? SURFACE_HEX.darkFg : SURFACE_HEX.lightFg;
    this.mainWindow.setBackgroundColor(bgHex);
    if (process.platform === "win32" && typeof this.mainWindow.setTitleBarOverlay === "function") {
      try {
        this.mainWindow.setTitleBarOverlay({
          color: bgHex,
          symbolColor: fgHex,
          height: 40,
        });
      } catch {
        // Ignore when custom controls are active instead of native overlay.
      }
    }
    this.emitEvent({ type: "window:state", payload: this.getWindowInfo() });
  }

  private async runOffscreenVisualAudit(html: string): Promise<VisualArtifactAuditReport> {
    const startedAt = Date.now();
    const specs: readonly { readonly name: string; readonly width: number; readonly height: number }[] = [
      { name: "mobile", width: 320, height: 720 },
      { name: "tablet", width: 768, height: 1024 },
      { name: "desktop", width: 1440, height: 900 },
    ];

    const viewSession = electronSession.fromPartition("zenshi-visual-audit");
    const view = new WebContentsView({
      webPreferences: {
        session: viewSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });

    const viewports: VisualViewportAuditSummary[] = [];
    let totalDefects = 0;

    try {
      const encoded = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
      await view.webContents.loadURL(encoded);

      for (const vp of specs) {
        view.setBounds({ x: 0, y: 0, width: vp.width, height: vp.height });
        await new Promise((r) => setTimeout(r, 40));
        const rawDefects = (await view.webContents
          .executeJavaScript(OFFSCREEN_VISUAL_PROBE_JS, true)
          .catch(() => [])) as readonly VisualViewportDefect[];
        const defects = Array.isArray(rawDefects) ? rawDefects : [];
        totalDefects += defects.length;
        viewports.push({
          viewport: vp.name,
          width: vp.width,
          height: vp.height,
          defectCount: defects.length,
          defects,
        });
      }
    } finally {
      if (!view.webContents.isDestroyed()) {
        view.webContents.close();
      }
    }

    return {
      passed: totalDefects === 0,
      totalDefects,
      durationMs: Date.now() - startedAt,
      viewports,
    };
  }

  private createElectronPluginView(opts: {
    readonly viewId: string;
    readonly pluginId: string;
    readonly partition: string;
    readonly documentUrl: string;
    readonly bridgeUrl: string;
    readonly onGuestMessage: (payload: unknown) => void;
  }): PluginViewAdapterHandle {
    const viewSession = electronSession.fromPartition(opts.partition);
    if (!this.registeredPartitions.has(opts.partition)) {
      this.registeredPartitions.add(opts.partition);
      viewSession.protocol.handle(PLUGIN_VIEW_PROTOCOL, (request) => {
        const res = this.pluginViews.resolveProtocolDocument(request.url);
        return new Response(res.body, {
          status: res.status,
          headers: {
            "Content-Type": res.contentType,
            ...res.headers,
          },
        });
      });
    }

    const preloadPath = path.resolve(currentDir, "../preload/plugin-view-preload.cjs");
    const view = new WebContentsView({
      webPreferences: {
        session: viewSession,
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: false,
        webSecurity: true,
      },
    });

    const onIpcMessage = (event: Electron.IpcMainEvent, payload: unknown): void => {
      if (event.sender.id === view.webContents.id) {
        opts.onGuestMessage(payload);
      }
    };
    ipcMain.on(DESKTOP_IPC_CHANNELS.PLUGIN_VIEW_MESSAGE, onIpcMessage);

    void view.webContents.loadURL(opts.bridgeUrl);

    return {
      viewId: opts.viewId,
      partition: opts.partition,
      attach: (bounds) => {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
        if (!this.mainWindow.contentView.children.includes(view)) {
          this.mainWindow.contentView.addChildView(view);
        }
        view.setBounds({
          x: Math.round(bounds.x),
          y: Math.round(bounds.y),
          width: Math.max(0, Math.round(bounds.width)),
          height: Math.max(0, Math.round(bounds.height)),
        });
      },
      detach: () => {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          try {
            this.mainWindow.contentView.removeChildView(view);
          } catch {
            // Already detached.
          }
        }
      },
      postMessage: (payload) => {
        if (!view.webContents.isDestroyed()) {
          view.webContents.send(DESKTOP_IPC_CHANNELS.PLUGIN_VIEW_MESSAGE, payload);
        }
      },
      destroy: () => {
        ipcMain.removeListener(DESKTOP_IPC_CHANNELS.PLUGIN_VIEW_MESSAGE, onIpcMessage);
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          try {
            this.mainWindow.contentView.removeChildView(view);
          } catch {
            // Already detached.
          }
        }
        if (!view.webContents.isDestroyed()) {
          view.webContents.close();
        }
      },
    };
  }

  private handleWindowControl(request: WindowControlRequest): WindowControlResponse {
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) {
      return { ok: false };
    }

    switch (request.action) {
      case "minimize":
        win.minimize();
        return { ok: true };
      case "maximize":
        win.maximize();
        return { ok: true, isMaximized: win.isMaximized() };
      case "unmaximize":
        win.unmaximize();
        return { ok: true, isMaximized: win.isMaximized() };
      case "close":
        win.close();
        return { ok: true };
      case "isMaximized":
        return { ok: true, isMaximized: win.isMaximized() };
      case "setTheme":
        this.windowState = { ...this.windowState, theme: request.theme };
        saveWindowState(this.windowStatePath, this.windowState);
        this.applyThemeToWindow(request.theme);
        return { ok: true, info: this.getWindowInfo() };
      case "zoomIn":
      case "zoomOut":
      case "resetZoom": {
        const dir =
          request.action === "zoomIn" ? "in" : request.action === "zoomOut" ? "out" : "reset";
        const nextZoom = stepZoomLevel(this.windowState.zoomLevel, dir);
        this.windowState = { ...this.windowState, zoomLevel: nextZoom };
        win.webContents.setZoomLevel(nextZoom);
        saveWindowState(this.windowStatePath, this.windowState);
        this.emitEvent({ type: "window:state", payload: this.getWindowInfo() });
        return { ok: true, zoomLevel: nextZoom };
      }
      case "getInfo":
        return { ok: true, info: this.getWindowInfo() };
    }
  }

  private getSessionOrThrow(sessionId: string): MainSessionRecord {
    const rec = this.sessions.get(sessionId);
    if (!rec) throw new Error(`Unknown session "${sessionId}".`);
    this.sessionIndex?.open(rec);
    return rec;
  }

  private toSessionDetail(rec: MainSessionRecord): SessionDetail {
    this.sessionIndex?.open(rec);
    return {
      summary: rec.summary,
      messages: [...rec.messages],
      queuedTurns: [...rec.queuedTurns],
      branches: [...rec.branches],
    };
  }

  private syncPowerSaveBlocker(): void {
    const wantKeepAwake = Boolean(this.workspace.getSettings().appearance.keepAwake);
    if (wantKeepAwake && this.powerSaveBlockerId === null) {
      try {
        this.powerSaveBlockerId = powerSaveBlocker.start("prevent-app-suspension");
      } catch {
        this.powerSaveBlockerId = null;
      }
    } else if (!wantKeepAwake && this.powerSaveBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
          powerSaveBlocker.stop(this.powerSaveBlockerId);
        }
      } catch {
        // Ignore
      }
      this.powerSaveBlockerId = null;
    }
  }

  private isExplicitlyQuitting = false;

  markExplicitQuit(): void {
    this.isExplicitlyQuitting = true;
  }

  hasActiveBackgroundWork(): boolean {
    if (this.runningScheduledIds.size > 0) return true;
    for (const rec of this.sessions.values()) {
      if (rec.summary.status === "working" || rec.summary.status === "waiting") {
        return true;
      }
    }
    for (const bg of this.backgroundTasks) {
      if (bg.status === "running") return true;
    }
    return false;
  }

  isBackgroundRunEnabled(): boolean {
    return Boolean(this.workspace.getSettings().appearance.backgroundRun) || this.hasActiveBackgroundWork();
  }

  private persistScheduledRunsHistory(): void {
    try {
      const schedItems = this.backgroundTasks
        .filter((t) => t.source === "scheduler")
        .slice(0, 100);
      fs.writeFileSync(this.scheduledRunsFile, `${JSON.stringify(schedItems, null, 2)}\n`, "utf8");
    } catch {
      // Ignore write failures
    }
  }

  private pluginRevision = 0;
  private pluginReloads = 0;

  private async reloadExtensionsAndBroadcast(cwd?: string, preserveMounted = false, refreshMcp = false): Promise<void> {
    const revision = ++this.pluginRevision;
    this.pluginReloads++;
    try {
      if (this.sidecar.getStatus().state === "ready") {
        await this.sidecar.request("plugins.reload", {
          disabledCapabilities: this.workspace.getDisabledPluginIds(),
          localPluginDirs: this.workspace.getSettings().pluginsRegistry.localPluginDirs,
          preserveMounted, refreshMcp,
        });
      }
    } finally {
      if (--this.pluginReloads === 0) {
        this.emitEvent({ type: "plugins:updated", payload: this.workspace.listPlugins(cwd) });
      }
    }
    if (revision !== this.pluginRevision) return;
    const activeRec = this.activeSessionId
      ? (this.sessions.get(this.activeSessionId) ?? null)
      : null;
    const effectiveCwd =
      cwd ?? activeRec?.summary.cwd ?? this.workspace.listProjects()[0]?.path ?? process.cwd();
    const slashCommands = await this.getMergedSlashCommands(effectiveCwd);
    this.emitEvent({ type: "slashCommands:updated", payload: slashCommands });
  }

  private removeSession(sessionId: string, batch: boolean): boolean {
    const existing = this.sessions.get(sessionId);
    if (!existing) return false;
    try {
      const jsonlPath = path.join(this.sessionsDir, `${sessionId}.jsonl`);
      fs.rmSync(jsonlPath, { force: true });
    } catch {
      // Keep a failed batch item available for retry. Single deletion is best effort.
      if (batch) return false;
    }
    this.computerController.endTurn(sessionId);
    if (existing.remoteSessionId && this.sidecar.getStatus().state === "ready") {
      void this.sidecar
        .request("session.dispose", { sessionId: existing.remoteSessionId })
        .catch(() => undefined);
    }
    this.dismissEngineRequests(sessionId);
    this.peers.detach(sessionId, true);
    this.emitEvent({ type: "route:cancel", payload: { sessionId } });
    this.sessionIndex?.forget(existing);
    this.sessions.delete(sessionId);
    this.sessionBrowserTabs.delete(sessionId);
    if (this.sessions.size === 0) {
      this.seedInitialSession(`sess-${crypto.randomUUID().slice(0, 8)}`);
    } else if (this.activeSessionId === sessionId) {
      this.activeSessionId = [...this.sessions.keys()][0] ?? null;
    }
    return true;
  }

  private buildRpcHandlers(): DesktopHandlers {
    const requireInteractiveTurn = (sessionId: string) => {
      if (!this.peers.active(sessionId)) return;
      const locale = this.workspace.getSettings().appearance.locale;
      const language = !locale || locale === "system" ? app.getLocale() : locale;
      throw new Error(language.startsWith("zh")
        ? "正在处理会话消息。请等它结束或先停止，草稿已保留。"
        : "Wait for the incoming message to finish or stop it first. Your draft was kept.");
    };
    const unavailableCheckpoint = () => this.isZhUi()
      ? "此消息的文件检查点不可用。若只想撤销对话，请取消勾选“还原文件更改”。"
      : "The file checkpoint for this message is unavailable. Uncheck Revert file changes to undo only the conversation.";
    const queueBlocked = (rec: MainSessionRecord) => rec.summary.status === "waiting" ||
      [...this.pendingApprovals.values(), ...this.pendingQuestions.values()].some(({ item }) => item.sessionId === rec.summary.id);
    const enqueue = async (
      mode: QueuedTurnItem["mode"],
      { sessionId, instruction, attachments, interrupt }: import("../shared/contracts.js").DesktopRpcMap["session.steer"]["params"],
    ) => {
      requireInteractiveTurn(sessionId);
      const rec = this.getSessionOrThrow(sessionId);
      while (rec.pendingModelUpdate) await rec.pendingModelUpdate;
      if (mode === "steer" && queueBlocked(rec)) {
        throw new Error(this.queueMessage("请先处理等待中的请求。", "Resolve the pending request first."));
      }
      const item: QueuedTurnItem = {
        id: `q-${crypto.randomUUID()}`, text: instruction, mode, createdAt: Date.now(),
        ...(attachments?.length ? { attachments } : {}),
      };
      // Validate before publishing a row so an unreadable image leaves the draft intact.
      const payload = this.queuedPayload(sessionId, item);
      if (!payload.instruction && !payload.images?.length) {
        throw new Error(this.queueMessage("消息不能为空。", "The message is empty."));
      }
      rec.queuedTurns.push(item);
      (rec.localQueueIds ??= new Set()).add(item.id);
      this.publishQueue(rec);
      const ok = !rec.remoteSessionId || await this.deliverQueuedTurn(rec, item, interrupt, payload);
      return { ok, queuedTurns: [...rec.queuedTurns] };
    };
    const protectedConversations = (includeOpen: boolean) => {
      const ids = new Set(this.pendingRemoteSessions.keys());
      if (includeOpen && this.activeSessionId) ids.add(this.activeSessionId);
      for (const approval of this.computerController.getSnapshot().pendingApprovals) {
        if (approval.sessionId) ids.add(approval.sessionId);
      }
      for (const { item } of this.pendingApprovals.values()) ids.add(item.sessionId);
      for (const { item } of this.pendingQuestions.values()) ids.add(item.sessionId);
      for (const agent of this.subagents) {
        if (agent.status === "running" || agent.status === "waiting") ids.add(agent.parentSessionId);
      }
      return ids;
    };
    const handlers: DesktopHandlers = {
      "peer.manage": (command) => this.peers.manage(command),
      "system.getBootstrap": async (): Promise<DesktopBootstrapPayload> => {
        const projects = this.workspace.listProjects();
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const defaultCwd = activeRec?.summary.cwd ?? projects[0]?.path ?? process.cwd();
        const [, gitStatus, slashCommands] = await Promise.all([
          this.syncRouterToEngine(),
          this.workspace.getGitStatus(defaultCwd),
          this.getMergedSlashCommands(defaultCwd),
        ]);
        if (activeRec) this.sessionIndex.open(activeRec);
        if (activeRec && activeRec.messages.length > 0) {
          void this.hydrateSessionRuntimeState(activeRec);
        }

        const settings = this.workspace.getPublicSettings();
        const auth = this.workspace.getAuthStatus();
        const configuredName = (
          auth.currentUser?.displayName ??
          settings.appearance.displayName ??
          ""
        ).trim();
        let osUserName = "";
        let osHostName = "";
        try {
          osUserName = os.userInfo().username || path.basename(os.homedir());
        } catch {
          osUserName = path.basename(os.homedir());
        }
        try {
          osHostName = os.hostname() || "";
        } catch {
          osHostName = "";
        }

        return {
          auth,
          ...(configuredName ? { userName: configuredName } : {}),
          ...(osUserName ? { osUserName } : {}),
          ...(osHostName ? { osHostName } : {}),
          projects,
          sessions: [...this.sessions.values()].map((s) => s.summary),
          activeSession: activeRec ? this.toSessionDetail(activeRec) : null,
          settings,
          plugins: this.workspace.listPlugins(defaultCwd),
          slashCommands,
          scheduledTasks: this.workspace.listScheduledTasks(),
          swarm: this.resolveSwarmOverviewForCwd(defaultCwd, activeRec?.summary.id),
          subagents: [...this.subagents],
          backgroundTasks: [...this.backgroundTasks],
          terminals: this.terminals.list(),
          artifacts: [...this.artifacts],
          gitStatus,
          routeTraces: [...this.routeTraces],
          routeActivity: this.routeActivity.getSnapshot(),
          usageLedger: this.usageLedger,
          browser: this.browserController.getState(),
          sidecar: this.sidecar.getStatus(),
          windowInfo: this.getWindowInfo(),
        };
      },

      "auth.getStatus": () => this.workspace.getAuthStatus(),
      "auth.register": (params) => {
        const res = this.workspace.registerLocalAccount(params);
        if (params.theme) {
          const resolved = resolveTheme(params.theme);
          this.windowState = { ...this.windowState, theme: resolved };
          saveWindowState(this.windowStatePath, this.windowState);
          this.applyThemeToWindow(resolved);
        }
        return res;
      },
      "auth.login": (params) => this.workspace.loginLocalAccount(params),
      "auth.logout": () => this.workspace.logoutLocalAccount(),
      "auth.updateProfile": (params) => this.workspace.updateLocalAccountProfile(params),
      "memory.getFiles": ({ cwd }) => {
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const activeProjectPath = activeRec?.summary.projectId
          ? this.workspace.listProjects().find((p) => p.id === activeRec.summary.projectId)?.path
          : undefined;
        const effectiveCwd = cwd ?? activeProjectPath;
        return this.workspace.getMemoryFiles(effectiveCwd);
      },
      "memory.saveFile": ({ id, content, cwd }) => {
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const activeProjectPath = activeRec?.summary.projectId
          ? this.workspace.listProjects().find((p) => p.id === activeRec.summary.projectId)?.path
          : undefined;
        const effectiveCwd = cwd ?? activeProjectPath;
        const saved = this.workspace.saveMemoryFile({
          id,
          content,
          ...(effectiveCwd ? { cwd: effectiveCwd } : {}),
        });
        // Reset idle remote sessions so newly edited USER.md / MEMORY.md / AGENTS.md is loaded on next turn
        for (const rec of this.sessions.values()) {
          if (rec.summary.status !== "working") {
            delete rec.remoteSessionId;
          }
        }
        return saved;
      },
      "voice.transcribe": (params) => this.workspace.transcribeVoice(params),

      "sidecar.status": () => this.sidecar.getStatus(),
      "sidecar.restart": async () => {
        this.routerConfigured = false;
        const status = await this.sidecar.restart();
        await this.syncRouterToEngine();
        return status;
      },

      "projects.list": () => this.workspace.listProjects(),
      "projects.open": ({ path: targetPath }) => this.workspace.openProject(targetPath),
      "projects.remove": ({ projectId }) => ({
        projects: this.workspace.removeProject(projectId),
      }),
      "projects.archiveAllSessions": async ({ projectId }) => {
        const archivedIds: string[] = [];
        const now = Date.now();
        for (const rec of this.sessions.values()) {
          if (rec.summary.projectId !== projectId || rec.summary.archived) continue;
          rec.summary = { ...rec.summary, archived: true, updatedAt: now };
          archivedIds.push(rec.summary.id);
          this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        }
        if (archivedIds.length) this.schedulePersistSessions();
        const active = this.activeSessionId && this.sessions.get(this.activeSessionId);
        if (!active || !active.summary.archived || active.summary.projectId !== projectId) {
          return { archivedCount: archivedIds.length, archivedIds };
        }
        // Keep the main-process selection, persisted index and visible conversation in sync.
        // A new blank must never be included in the archive batch just completed.
        const other = [...this.sessions.values()].find((item) => !item.summary.archived);
        this.activeSessionId = other?.summary.id ?? null;
        const nextSessionId = other?.summary.id ?? (await handlers["session.create"]!({ projectId })).summary.id;
        this.schedulePersistSessions();
        return { archivedCount: archivedIds.length, archivedIds, nextSessionId };
      },
      "projects.worktreeStorage": ({ cwd }) => this.worktreeStorage.list(cwd),
      "projects.saveWorktreePolicy": ({ cwd, policy }) => this.worktreeStorage.save(cwd, policy),
      "projects.worktreeCheckpoints": ({ cwd, id, create }) => this.worktreeStorage.checkpoints(cwd, id, create),
      "projects.forkWorktreeCheckpoint": ({ cwd, id, checkpointId }) => this.worktreeStorage.fork(cwd, id, checkpointId),
      "projects.cleanWorktrees": async ({ cwd, ids }) => {
        const { paths, removed, skipped, interrupted } = await this.worktreeStorage.clean(cwd, ids);
        const projects = this.workspace.forgetWorktrees(paths);
        return { projects, removed, skipped, interrupted };
      },
      "projects.createWorktree": async ({ cwd, branchName }) => {
        const { worktreePath, branch } = await this.worktreeStorage.create(cwd, branchName);
        const project = await this.workspace.openProject(worktreePath);
        return { ok: true, worktreePath, branch, project };
      },
      "projects.pickDirectory": async () => {
        const result = this.mainWindow
          ? await dialog.showOpenDialog(this.mainWindow, {
              properties: ["openDirectory"],
            })
          : await dialog.showOpenDialog({
              properties: ["openDirectory"],
            });
        if (result.canceled || result.filePaths.length === 0) {
          return { path: null };
        }
        return { path: result.filePaths[0] ?? null };
      },
      "projects.gitStatus": ({ cwd }) => this.workspace.getGitStatus(cwd),
      "git.stage": async ({ cwd, paths, stage }) => {
        const next = await this.workspace.gitStage(cwd, paths, stage);
        this.emitEvent({ type: "git:updated", payload: next });
        return next;
      },
      "git.discard": async ({ cwd, paths, patch, reverse }) => {
        const next = await this.workspace.gitDiscard(cwd, {
          ...(paths ? { paths } : {}),
          ...(patch ? { patch } : {}),
          ...(reverse !== undefined ? { reverse } : {}),
        });
        this.emitEvent({ type: "git:updated", payload: next });
        return next;
      },
      "git.commit": async ({ cwd, message }) => {
        const res = await this.workspace.gitCommit(cwd, message);
        this.emitEvent({ type: "git:updated", payload: res.status });
        return res;
      },
      "shell.openPath": async ({ cwd, filePath, line, editor }) => {
        const base = cwd ?? this.workspace.listProjects()[0]?.path ?? process.cwd();
        return await this.workspace.openInExternalEditor({
          cwd: base,
          filePath,
          ...(line !== undefined ? { line } : {}),
          ...(editor ? { editor } : {}),
          fallbackOpen: async (absPath) => {
            await shell.openPath(absPath);
          },
        });
      },
      "shell.revealPath": async ({ path: rawPath, openDir }) => {
        const resolved = path.resolve(rawPath);
        if (!fs.existsSync(resolved)) {
          return { ok: false };
        }
        const st = fs.statSync(resolved);
        if (openDir || st.isDirectory()) {
          const errMsg = await shell.openPath(st.isDirectory() ? resolved : path.dirname(resolved));
          return { ok: !errMsg };
        }
        shell.showItemInFolder(resolved);
        return { ok: true };
      },
      "editors.detect": () => this.workspace.detectExternalEditors(),
      "workspace.listTree": ({ cwd, relDir }) => {
        const safeCwd = this.workspaceCwd(cwd);
        return this.workspace.listWorkspaceTree(safeCwd, relDir);
      },
      "workspace.readFile": ({ cwd, filePath, allowExternal }) => {
        const safeCwd = this.workspaceCwd(cwd);
        return this.workspace.readWorkspaceFile(safeCwd, filePath, {
          ...(allowExternal ? { allowExternal: true } : {}),
        });
      },
      "workspace.writeFile": ({ cwd, filePath, content, ...options }) => {
        const safeCwd = this.workspaceCwd(cwd);
        return this.workspace.writeWorkspaceFile(safeCwd, filePath, content, options);
      },
      "workspace.createEntry": ({ cwd, relPath, kind, content }) => {
        const safeCwd = this.workspaceCwd(cwd);
        return this.workspace.createWorkspaceEntry(safeCwd, relPath, kind, content);
      },
      "workspace.renameEntry": ({ cwd, oldRelPath, newRelPath }) => {
        const safeCwd = this.workspaceCwd(cwd);
        return this.workspace.renameWorkspaceEntry(safeCwd, oldRelPath, newRelPath);
      },
      "workspace.deleteEntry": ({ cwd, relPath }) => {
        const safeCwd = this.workspaceCwd(cwd);
        return this.workspace.deleteWorkspaceEntry(safeCwd, relPath);
      },
      "projects.listContextCandidates": async ({ cwd, query }) => {
        const safeCwd = this.workspaceCwd(cwd);
        const fileHits = await this.workspace.listContextCandidatesAsync(safeCwd, query);
        const q = (query ?? "").trim().toLowerCase();
        const extras: ContextMentionCandidate[] = [];
        for (const ruleFile of this.workspace.getMemoryFiles(safeCwd)) {
          if (
            ruleFile.exists &&
            (!q || `${ruleFile.label} ${ruleFile.id} rule memory`.toLowerCase().includes(q))
          ) {
            extras.push({
              id: `rule:${ruleFile.id}`,
              kind: "rule",
              label: ruleFile.label,
              detail: ruleFile.path,
              value: `@rule:${ruleFile.id}`,
            });
          }
        }
        const seenDirs = new Set<string>();
        for (const fh of fileHits) {
          const slashIdx = fh.label.lastIndexOf("/");
          if (slashIdx > 0 && seenDirs.size < 16) {
            const dirRel = `${fh.label.slice(0, slashIdx + 1)}`;
            if (!seenDirs.has(dirRel) && (!q || dirRel.toLowerCase().includes(q))) {
              seenDirs.add(dirRel);
              extras.push({
                id: `folder:${dirRel}`,
                kind: "folder",
                label: dirRel,
                detail: "Folder",
                value: `@${dirRel}`,
              });
            }
          }
        }
        for (const t of this.terminals.list()) {
          const slug = t.id;
          if (!q || `${t.title} ${t.cwd} terminal`.toLowerCase().includes(q)) {
            extras.push({
              id: `terminal:${t.id}`,
              kind: "terminal",
              label: t.title,
              detail: `${t.shell} · ${t.cwd}`,
              value: `@terminal:${slug}`,
            });
          }
        }
        for (const s of this.sessions.values()) {
          if (s.summary.id === this.activeSessionId || s.summary.messageCount === 0) continue;
          if (!q || `${s.summary.title} conversation`.toLowerCase().includes(q)) {
            extras.push({
              id: `conv:${s.summary.id}`,
              kind: "conversation",
              label: s.summary.title,
              detail: `${s.summary.messageCount} turns`,
              value: `@conversation:${s.summary.id}`,
            });
          }
        }
        const cap = q ? 200 : 120;
        return [...extras.slice(0, 12), ...fileHits].slice(0, cap);
      },

      "session.list": ({ projectId }) =>
        [...this.sessions.values()]
          .filter((s) => !projectId || s.summary.projectId === projectId)
          .map((s) => s.summary),

      "session.get": ({ sessionId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        this.activeSessionId = sessionId;
        if (rec.summary.unreadCount > 0) {
          rec.summary = { ...rec.summary, unreadCount: 0 };
          this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        }
        this.schedulePersistSessions();
        if (rec.messages.length > 0) {
          void this.hydrateSessionRuntimeState(rec);
        }
        return this.toSessionDetail(rec);
      },

      "session.delete": ({ sessionId, expected }) => {
        if (expected && (expected.id !== sessionId || protectedConversations(false).has(sessionId) ||
            this.peers.hasPendingExchange(sessionId) || !canDeleteConfirmed(this.sessions.get(sessionId), expected))) return { ok: false };
        const ok = this.removeSession(sessionId, false);
        if (ok) this.flushSessionsIndexSync();
        return { ok };
      },

      "session.manage": (request) => {
        const protectedIds = protectedConversations(true);
        if (request.emptyOnly) {
          for (const { id } of request.selected) {
            const rec = this.sessions.get(id);
            if (!rec) continue;
            try {
              this.sessionIndex.open(rec);
              if (rec.remoteLeafByMsgId?.size || rec.swarmDispatch || this.storedSwarm(rec, true)) protectedIds.add(id);
            } catch { protectedIds.add(id); }
          }
        }
        const result = manageConversations(request, this.sessions, protectedIds,
          (id) => !this.peers.hasPendingExchange(id) && this.removeSession(id, true),
          (id) => {
            if (this.peers.hasPendingExchange(id)) return false;
            const rec = this.getSessionOrThrow(id);
            rec.summary = { ...rec.summary, archived: true, pinned: false };
            this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
            return true;
          }, resolveSessionRouting(this.workspace.getSettings(), request.projectId).groupId);
        if ((result.deleted.length || result.archived?.length) && !this.flushSessionsIndexSync()) {
          this.schedulePersistSessions();
          return { ...result, persistenceFailed: true };
        }
        return result;
      },

      "session.deleteArchived": (request) => {
        const result = deleteArchived(request, this.sessions, protectedConversations(true),
          (id) => !this.peers.hasPendingExchange(id) && this.removeSession(id, true));
        if (result.deleted.length && !this.flushSessionsIndexSync()) {
          this.schedulePersistSessions();
          return { ...result, persistenceFailed: true };
        }
        return result;
      },

      "session.togglePin": ({ sessionId, pinned }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const nextPinned = pinned ?? !Boolean(rec.summary.pinned);
        rec.summary = {
          ...rec.summary,
          pinned: nextPinned,
        };
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return rec.summary;
      },

      "session.toggleArchive": ({ sessionId, archived }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const nextArchived = archived ?? !Boolean(rec.summary.archived);
        rec.summary = {
          ...rec.summary,
          archived: nextArchived,
          ...(nextArchived ? { pinned: false } : {}),
        };
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return rec.summary;
      },

      "session.toggleUnread": ({ sessionId, unread }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const nextUnread = unread ?? rec.summary.unreadCount === 0;
        rec.summary = {
          ...rec.summary,
          unreadCount: nextUnread ? Math.max(1, rec.summary.unreadCount || 1) : 0,
        };
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return rec.summary;
      },

      "session.rename": ({ sessionId, title }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const cleanTitle = title.trim();
        if (!cleanTitle) return rec.summary;
        rec.summary = {
          ...rec.summary,
          title: cleanTitle,
          updatedAt: Date.now(),
        };
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return rec.summary;
      },

      "session.search": async ({ query, projectId }) => {
        const q = query.trim().toLowerCase();
        if (!q) return [];
        const hits: SessionSearchHit[] = [];
        const remaining: MainSessionRecord[] = [];
        // Title matches from the complete index precede any disk reads.
        for (const rec of this.sessions.values()) {
          const s = rec.summary;
          if (projectId && s.projectId !== projectId) continue;
          if (s.title.toLowerCase().includes(q)) hits.push({ sessionId: s.id, snippet: s.title });
          else if (s.messageCount || s.hasSessionActivity) remaining.push(rec);
        }
        remaining.sort((a, b) => b.summary.updatedAt - a.summary.updatedAt);
        const searchBody = async (rec: MainSessionRecord): Promise<SessionSearchHit | undefined> => {
          const messages = await this.sessionIndex.forSearch(rec);
          if (this.sessions.get(rec.summary.id) !== rec || (projectId && rec.summary.projectId !== projectId)) return;
          for (let i = messages.length - 1; i >= 0; i--) {
            const msg = messages[i]!;
            const body = [msg.content, ...(msg.attachments ?? []).filter((a) => a.chipKind === "paste").map((a) => a.textContent)].join("\n");
            const idx = body.toLowerCase().indexOf(q);
            if (idx < 0) continue;
            const snippet = body.slice(Math.max(0, idx - 24), idx + q.length + 48).replace(/\s+/g, " ").trim();
            return { sessionId: rec.summary.id, snippet };
          }
        };
        // Bound concurrent reads without changing recency order or keeping every body in memory.
        for (let start = 0; start < remaining.length && hits.length < 40; start += 6) {
          const batch = await Promise.allSettled(remaining.slice(start, start + 6).map(searchBody));
          for (const hit of batch) if (hit.status === "fulfilled" && hit.value) hits.push(hit.value);
        }
        return hits.filter((hit) => this.sessions.has(hit.sessionId)).slice(0, 40);
      },

      "session.duplicate": async ({ sessionId }) => {
        const src = this.getSessionOrThrow(sessionId);
        const remote = src.remoteSessionId;
        if (remote && this.sidecar.getStatus().state === "ready" && (src.swarmDispatch || this.storedSwarm(src))) {
          const ack = await this.sidecar.request<{ ok: boolean; scope?: string }>("swarm.captureSnapshot", {
            sessionId: remote, sourceOwnerId: sessionId,
          });
          if (!ack?.ok || (ack.scope && ack.scope !== swarmScope(sessionId)) || src.remoteSessionId !== remote ||
              this.sessions.get(sessionId) !== src) throw new Error("The swarm changed while preparing the copy.");
        }
        const source = this.storedSwarm(src, true);
        if (src.swarmDispatch && !source) throw new Error("Could not verify the source swarm for this conversation.");
        const now = Date.now();
        const newId = `sess-${crypto.randomUUID()}`;
        const clonedMessages = settleMessages(structuredClone(src.messages), now);
        const clonedSummary: SessionSummary = {
          ...src.summary,
          ...duplicateDirectory(src.summary, this.createScratch),
          id: newId,
          title: `${src.summary.title} (Fork)`,
          status: "idle",
          pinned: false,
          unreadCount: 0,
          updatedAt: now,
        };
        const srcJsonl = path.join(this.sessionsDir, `${src.summary.id}.jsonl`);
        const dstJsonl = path.join(this.sessionsDir, `${newId}.jsonl`);
        const hasJournal = fs.existsSync(srcJsonl);
        if (hasJournal) duplicateSessionTranscript(srcJsonl, dstJsonl, clonedSummary.cwd);
        const rec: MainSessionRecord = {
          summary: clonedSummary,
          messages: clonedMessages,
          queuedTurns: [],
          branches: src.branches.map((b) => ({ ...b })),
          ...(src.remoteLeafByMsgId
            ? { remoteLeafByMsgId: new Map(src.remoteLeafByMsgId.entries()) }
            : {}),
        };
        if (source) {
          try { await copyConversationSwarm(source, clonedSummary); }
          catch (error) {
            if (hasJournal) fs.rmSync(dstJsonl, { force: true });
            throw error;
          }
        }
        this.sessions.set(newId, rec);
        this.activeSessionId = newId;
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: clonedSummary } });
        if (source) this.emitEvent({ type: "swarm:updated", payload: this.resolveSwarmOverviewForCwd(clonedSummary.cwd, newId) });
        return this.toSessionDetail(rec);
      },

      "session.exportMarkdown": async ({ sessionId, targetPath }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const markdown = formatSessionAsMarkdown(rec, this.workspace.getSettings().appearance.streamerMode);
        let chosenPath = targetPath?.trim();
        if (!chosenPath) {
          const safeSlug =
            rec.summary.title
              .replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]+/g, "-")
              .replace(/^-+|-+$/g, "")
              .slice(0, 48) || rec.summary.id;
          const defaultFile = path.join(
            app.getPath("documents"),
            `${safeSlug}.md`,
          );
          const saveRes = this.mainWindow
            ? await dialog.showSaveDialog(this.mainWindow, {
                defaultPath: defaultFile,
                filters: [{ name: "Markdown", extensions: ["md"] }],
              })
            : await dialog.showSaveDialog({
                defaultPath: defaultFile,
                filters: [{ name: "Markdown", extensions: ["md"] }],
              });
          if (saveRes.canceled || !saveRes.filePath) {
            return { ok: false, canceled: true, markdown };
          }
          chosenPath = saveRes.filePath;
        }
        fs.mkdirSync(path.dirname(chosenPath), { recursive: true });
        fs.writeFileSync(chosenPath, markdown, "utf8");
        return { ok: true, filePath: chosenPath, markdown };
      },

      "session.getContextBreakdown": async ({ sessionId }): Promise<ContextBreakdownSnapshot> => {
        const rec = this.getSessionOrThrow(sessionId);
        if (this.sidecar.getStatus().state === "ready") {
          const remoteSid = rec.remoteSessionId ?? (await this.ensureRemoteSession(rec));
          if (remoteSid) {
            try {
              return await this.sidecar.request<ContextBreakdownSnapshot>(
                "session.getContextBreakdown",
                { sessionId: remoteSid },
              );
            } catch {
              // Fall back to measured local file/message calculation
            }
          }
        }
        const msgChars = rec.messages.reduce(
          (acc, m) => acc + m.content.length + (m.thinking?.length ?? 0),
          0,
        );
        const msgTokens = Math.ceil(msgChars / 3.8);
        let ruleAndMemoryBytes = 0;
        for (const candidate of [
          path.join(rec.summary.cwd, "AGENTS.md"),
          path.join(rec.summary.cwd, "ZENSHI.md"),
          path.join(rec.summary.cwd, "CLAUDE.md"),
          path.join(rec.summary.cwd, ".zenshi", "MEMORY.md"),
          path.join(os.homedir(), ".zenshi", "USER.md"),
        ]) {
          try {
            if (fs.existsSync(candidate)) {
              ruleAndMemoryBytes += Math.min(24_000, fs.statSync(candidate).size);
            }
          } catch {
            // Ignore unreadable rule file
          }
        }
        const memoryTokens = Math.ceil(ruleAndMemoryBytes / 3.8);
        const enabledPlugins = this.workspace
          .listPlugins()
          .filter((p) => p.installed && p.enabled && p.category !== "skill").length;
        const toolCount = 4 + enabledPlugins * 2;
        const systemTokens = rec.messages.length > 0 ? 128 : 0;
        const toolTokens = rec.messages.length > 0 ? 595 + enabledPlugins * 140 : 0;
        return {
          sessionId,
          systemTokens,
          toolTokens,
          memoryTokens,
          messageTokens: msgTokens,
          totalTokens:
            rec.messages.length === 0
              ? rec.summary.contextUsedTokens
              : Math.max(rec.summary.contextUsedTokens, systemTokens + memoryTokens + msgTokens),
          windowTokens: rec.summary.contextWindowTokens,
          toolCount,
          messageCount: rec.messages.length,
          prefixHash: "local-measured",
        };
      },

      "session.openBlank": ({ projectId, protectedIds, preferredId, ...defaults }) => {
        const project = projectId ? this.workspace.listProjects().find((p) => p.id === projectId) : undefined;
        if (projectId && !project) throw new Error("Workspace not found.");
        const root = project?.path ?? this.scratchRoot();
        const excluded = new Set(protectedIds);
        for (const { item } of this.pendingApprovals.values()) excluded.add(item.sessionId);
        for (const { item } of this.pendingQuestions.values()) excluded.add(item.sessionId);
        for (const rec of this.sessions.values()) {
          if (rec.activeAssistantMsgId || rec.activeRunToken || rec.compacting || rec.hasPeerHistory ||
              this.peers.active(rec.summary.id)) excluded.add(rec.summary.id);
        }
        // Lookup and insertion both happen before any await, including during sidecar warmup.
        const existing = findWorkspaceBlank(this.sessions.values(), project?.id ?? "", root,
          preferredId ?? this.activeSessionId, excluded);
        return existing ? handlers["session.get"]!({ sessionId: existing.id })
          : handlers["session.create"]!({ projectId, ...defaults });
      },

      "session.create": async (params) => {
        const project = params.projectId
          ? this.workspace.listProjects().find((p) => p.id === params.projectId)
          : undefined;
        const fullSettings = this.workspace.getSettings();
        const reasoningEffort: ReasoningEffort =
          params.reasoningEffort ?? fullSettings.appearance.defaultReasoningEffort ?? "medium";
        const persistentReasoning =
          params.persistentReasoning ?? fullSettings.appearance.defaultPersistentReasoning ?? false;
        const id = `sess-${crypto.randomUUID().slice(0, 8)}`;

        const summary: SessionSummary = {
          id,
          projectId: project?.id ?? "",
          title: params.title?.trim() || "New Conversation",
          ...sessionDirectory(params.cwd ?? project?.path, this.createScratch),
          ...resolveSessionRouting(fullSettings, project?.id ?? "", params.groupId),
          reasoningEffort,
          ...(persistentReasoning ? { persistentReasoning: true } : {}),
          status: "idle",
          unreadCount: 0,
          messageCount: 0,
          leafId: null,
          branchCount: 1,
          updatedAt: Date.now(),
          contextUsedTokens: 0,
          cacheHitRatePct: 0,
          estimatedCostUsd: 0,
        };

        const rec: MainSessionRecord = {
          summary,
          messages: [],
          queuedTurns: [],
          branches: [
            {
              branchId: "main",
              leafId: "root",
              label: "main",
              messageCount: 0,
              updatedAt: summary.updatedAt,
            },
          ],
        };
        this.sessions.set(id, rec);
        this.activeSessionId = id;
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: summary } });
        // Warm up the remote sidecar session asynchronously so New Conversation switches instantaneously (< 5ms).
        void this.ensureRemoteSession(rec).catch(() => undefined);
        return this.toSessionDetail(rec);
      },

      "session.prompt": async ({ sessionId, prompt, attachments }, peer) => {
        const rec = this.getSessionOrThrow(sessionId);
        while (rec.pendingModelUpdate) await rec.pendingModelUpdate;
        if (rec.swarmResume && !rec.swarmResume.token) throw new Error("Swarm is resuming.");
        const routerState = buildEngineRouterPayload(this.workspace.getSettings().routing);
        if (peer && (!rec.remoteSessionId || !rec.peerMessaging || !routerState.hasLiveEndpoint ||
            this.sidecar.getStatus().state !== "ready" || this.peers.active(sessionId)?.id !== peer.id)) {
          throw new Error("The recipient is no longer available.");
        }
        if (!peer) requireInteractiveTurn(sessionId);
        const goalKind = peer ? undefined : goalCommandKind(prompt);
        const runsGoal = goalKind === "prompt";
        if (goalKind && (rec.activeAssistantMsgId || rec.compacting || rec.summary.status === "working" || rec.summary.status === "waiting")) {
          throw new Error(goalBusyMessage(this.isZhUi()));
        }
        const now = Date.now();
        const prevUiLeafId =
          rec.messages.length > 0 ? rec.messages[rec.messages.length - 1]!.id : null;
        const userMsg: ChatMessageItem = {
          id: `msg-${crypto.randomUUID().slice(0, 8)}`,
          parentId: prevUiLeafId,
          role: peer ? "system" : "user",
          ...(peer ? { peer: { id: peer.id, from: peer.from, title: peer.fromTitle } } : {}),
          content: prompt,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
          createdAt: now,
        };
        rec.messages.push(userMsg);
        const title =
          !peer && rec.messages.length === 1
            ? prompt.trim().slice(0, 48) || rec.summary.title
            : rec.summary.title;
        rec.summary = {
          ...rec.summary,
          title,
          status: "working",
          messageCount: rec.messages.length,
          leafId: userMsg.id,
          updatedAt: now,
          lastPromptAt: now,
        };
        this.emitEvent({ type: "session:message", payload: { sessionId, message: userMsg } });
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });

        const assistantId = `msg-${crypto.randomUUID().slice(0, 8)}`;
        const assistantMsg: ChatMessageItem = {
          id: assistantId,
          parentId: userMsg.id,
          role: "assistant",
          content: "",
          model: rec.summary.model,
          createdAt: Date.now(),
        };
        rec.messages.push(assistantMsg);
        rec.activeAssistantMsgId = assistantId;
        rec.activeRunToken = assistantId;
        this.emitEvent({ type: "session:message", payload: { sessionId, message: assistantMsg } });

        const failTurnStartup = (message: string) => {
          if (rec.activeRunToken !== assistantId) return { ok: false, messageId: userMsg.id };
          delete rec.activeAssistantMsgId;
          delete rec.activeRunToken;
          const idx = rec.messages.findIndex((item) => item.id === assistantId);
          const failed = { ...(rec.messages[idx] ?? assistantMsg), turnError: classifyTurnError({ message }) };
          if (idx !== -1) rec.messages[idx] = failed;
          rec.summary = {
            ...rec.summary, status: "error", leafId: assistantId,
            messageCount: rec.messages.length, updatedAt: Date.now(),
          };
          this.schedulePersistSessions();
          this.emitEvent({ type: "session:message", payload: { sessionId, message: failed } });
          this.emitEvent({ type: "session:done", payload: { sessionId, messageId: assistantId } });
          this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
          return { ok: false, messageId: userMsg.id };
        };
        const canRun = routerState.hasConfiguredEndpoint || goalKind === "control";
        let remoteSid: string | undefined;
        let effectivePrompt = prompt;
        let handledPaths: string[] = [];
        let images: ReturnType<typeof extractMultimodalAttachments>["images"] = [];
        try {
          remoteSid = peer ? rec.remoteSessionId : canRun ? await this.ensureRemoteSession(rec) : undefined;
          if (goalKind !== "control") {
            const hydrated = extractMultimodalAttachments(attachments, { sessionsDir: this.sessionsDir, sessionId });
            images = hydrated.images;
            if (!peer) {
              const mentions = await this.hydrateDesktopMentions(prompt, rec.summary.cwd);
              effectivePrompt = mentions.prompt;
              handledPaths = mentions.handledPaths;
            }
            if (hydrated.textContextSuffix) effectivePrompt += `\n\n${hydrated.textContextSuffix}`;
          }
        } catch (err) {
          if (!goalKind) throw err;
          return failTurnStartup(err instanceof Error ? err.message : String(err));
        }

        if (goalKind && rec.activeRunToken !== assistantId) {
          // Stop can arrive while a new session is warming up or resolving mentions.
          rec.abortedAssistantMsgIds?.delete(assistantId);
          this.emitEvent({ type: "session:done", payload: { sessionId, messageId: assistantId } });
          return { ok: true, messageId: userMsg.id };
        }
        if (this.sidecar.getStatus().state === "ready" && remoteSid && canRun) {
          if (!peer && rec.activeRunToken === assistantId) this.computerController.beginTurn(sessionId, assistantId);
          rec.needsParagraphBreak = false;
          void this.sidecar
            .request<{
              readonly leafId?: string | null;
              readonly userEntryId?: string;
              readonly finalText?: string;
              readonly peerResult?: string;
              readonly stopReason?: string;
              readonly cacheHitRatio?: number;
              readonly estimatedContextTokens?: number;
              readonly usage?: Record<string, unknown>;
            }>("session.prompt", {
              sessionId: remoteSid,
              ...(peer ? {
                peer: {
                  id: peer.id, from: peer.from, title: peer.fromTitle, kind: peer.kind,
                  ...(peer.replyTo ? { replyTo: peer.replyTo } : {}),
                  ...(peer.kind === "task" ? {
                    taskConfirmed: true,
                    ...(this.peers.taskContext(sessionId, peer.id)?.confirmed ? { taskReviewed: true } : {}),
                  } : {}),
                },
              } : { computerTurnId: assistantId }),
              // Parse the original command before attaching context, especially for /goal resume.
              ...(runsGoal ? { prompt, goalContext: effectivePrompt.slice(prompt.length) } : { prompt: effectivePrompt }),
              // Only the authored prefix can request additional files. Keep the full prompt for older sidecars.
              ...(!peer && !goalKind && (handledPaths.length || effectivePrompt !== prompt)
                ? { fileMentions: { sourceLength: prompt.length, handledPaths } } : {}),
              ...(images.length > 0 ? { images } : {}),
            })
            .then((runSummary) => {
              const isCurrentRun = rec.activeRunToken === assistantId;
              if (isCurrentRun && !peer) this.computerController.endTurn(sessionId);
              const finalAssistantId =
                isCurrentRun && rec.activeAssistantMsgId ? rec.activeAssistantMsgId : assistantId;
              const wasAborted =
                Boolean(
                  rec.abortedAssistantMsgIds?.has(assistantId) ||
                    rec.abortedAssistantMsgIds?.has(finalAssistantId),
                ) || runSummary?.stopReason === "cancelled";
              rec.abortedAssistantMsgIds?.delete(assistantId);
              rec.abortedAssistantMsgIds?.delete(finalAssistantId);
              rec.activeAttemptToolIds?.clear();
              if (isCurrentRun || rec.activeAssistantMsgId === assistantId) {
                delete rec.activeAssistantMsgId;
                if (isCurrentRun) delete rec.activeRunToken;
              }
              rec.needsParagraphBreak = false;
              const u = runSummary?.usage ?? {};
              const inputTok = typeof u["input"] === "number" ? u["input"] : 0;
              const outputTok = typeof u["output"] === "number" ? u["output"] : 0;
              const cacheReadTok = typeof u["cacheRead"] === "number" ? u["cacheRead"] : 0;
              const cacheWriteTok = typeof u["cacheWrite"] === "number" ? u["cacheWrite"] : 0;
              const costUsd = typeof u["estimatedCostUsd"] === "number" ? u["estimatedCostUsd"] : 0;
              const usagePayload: DesktopTokenUsage = {
                inputTokens: inputTok,
                outputTokens: outputTok,
                cacheReadTokens: cacheReadTok,
                cacheWriteTokens: cacheWriteTok,
                totalTokens: inputTok + outputTok,
                estimatedCostUsd: costUsd,
              };

              const mIdx = rec.messages.findIndex((m) => m.id === finalAssistantId);
              if (mIdx !== -1) {
                const curAssistant = rec.messages[mIdx]!;
                const fallbackText =
                  !wasAborted &&
                  curAssistant.turnError?.code !== "MCP_REPEATED_FAILURE" &&
                  curAssistant.content.trim().length === 0 &&
                  typeof runSummary?.finalText === "string" &&
                  runSummary.finalText.trim().length > 0
                    ? runSummary.finalText
                    : null;
                const nextSegs =
                  fallbackText !== null
                    ? appendSegmentTextDelta(curAssistant.segments, finalAssistantId, fallbackText)
                    : freezeTrailingThinkingSegment(curAssistant.segments);
                rec.messages[mIdx] = {
                  ...curAssistant,
                  ...(fallbackText !== null ? { content: fallbackText } : {}),
                  ...(nextSegs.length > 0 ? { segments: nextSegs } : {}),
                  usage: usagePayload,
                };
                if (fallbackText !== null) {
                  this.emitEvent({
                    type: "session:delta",
                    payload: {
                      sessionId,
                      messageId: finalAssistantId,
                      delta: fallbackText,
                    },
                  });
                }
              }

              const hitPct =
                typeof runSummary?.cacheHitRatio === "number"
                  ? Math.round(runSummary.cacheHitRatio * 100)
                  : rec.summary.cacheHitRatePct;

              const trueContextTokens =
                typeof runSummary?.estimatedContextTokens === "number" &&
                runSummary.estimatedContextTokens > 0
                  ? runSummary.estimatedContextTokens
                  : rec.summary.contextUsedTokens + Math.ceil((prompt.length + (rec.messages[mIdx]?.content.length ?? 0)) / 4);

              if (!rec.remoteLeafByMsgId) {
                rec.remoteLeafByMsgId = new Map();
              }
              if (typeof runSummary?.userEntryId === "string" && runSummary.userEntryId) {
                rec.remoteLeafByMsgId.set(userMsg.id, runSummary.userEntryId);
              }
              if (typeof runSummary?.leafId === "string" && runSummary.leafId) {
                rec.remoteLeafByMsgId.set(finalAssistantId, runSummary.leafId);
              }
              const isBackgroundSession = this.activeSessionId !== sessionId;
              const newerTurnRunning =
                Boolean(rec.activeAssistantMsgId) && !isCurrentRun;
              const endStopReason =
                typeof runSummary?.stopReason === "string" ? runSummary.stopReason : "end_turn";
              const endedWithFailure =
                !wasAborted &&
                (endStopReason === "error" || endStopReason === "content_filter");
              const endedTruncated = !wasAborted && endStopReason === "max_tokens";
              if (peer) this.peers.settle(sessionId, peer.id,
                wasAborted ? "cancelled" : !isCurrentRun || !["end_turn", "stop_sequence"].includes(endStopReason) ? "failed" : "success",
                peer.kind === "task" && typeof runSummary?.peerResult === "string" ? runSummary.peerResult : undefined,
              );
              // Reconcile any orphaned running tool call spinners and compaction segments when the turn settles.
              if (!newerTurnRunning) {
                for (let mi = 0; mi < rec.messages.length; mi++) {
                  const msg = rec.messages[mi]!;
                  let updatedMsg = msg;
                  if (msg.toolCalls?.some((tc) => tc.status === "running")) {
                    const nextTcs = msg.toolCalls.map((tc) => {
                      if (tc.status !== "running") return tc;
                      const fixed: ToolCallBlock = {
                        ...tc,
                        status: wasAborted ? "cancelled" : endedWithFailure ? "error" : "done",
                        output: tc.output || (wasAborted ? "Aborted." : "Interrupted before tool completion."),
                        durationMs:
                          tc.durationMs ??
                          (tc.startedAt ? Math.max(0, Date.now() - tc.startedAt) : 0),
                      };
                      this.emitEvent({
                        type: "session:tool",
                        payload: { sessionId, messageId: msg.id, toolCall: fixed },
                      });
                      return fixed;
                    });
                    updatedMsg = { ...updatedMsg, toolCalls: nextTcs };
                  }
                  const reconciledCompact = reconcileRunningCompactionSegments(
                    updatedMsg,
                    "cancelled",
                  );
                  if (reconciledCompact) {
                    updatedMsg = reconciledCompact;
                    this.emitEvent({
                      type: "session:message",
                      payload: { sessionId, message: updatedMsg },
                    });
                  }
                  if (updatedMsg !== msg) {
                    rec.messages[mi] = updatedMsg;
                  }
                }
              }
              if (endedTruncated && mIdx !== -1) {
                const curA = rec.messages[mIdx]!;
                const updatedTrunc: ChatMessageItem = {
                  ...curA,
                  turnError: classifyTurnError({
                    code: "MAX_TOKENS_TRUNCATED",
                    message: "Output reached max_tokens limit and was truncated.",
                    retryable: false,
                  }),
                };
                rec.messages[mIdx] = updatedTrunc;
                this.emitEvent({
                  type: "session:message",
                  payload: { sessionId, message: updatedTrunc },
                });
              }
              rec.summary = {
                ...rec.summary,
                status: newerTurnRunning
                  ? rec.summary.status
                  : wasAborted
                    ? "idle"
                    : endedWithFailure
                      ? "error"
                      : "done",
                leafId: assistantId,
                unreadCount:
                  !wasAborted && isBackgroundSession ? rec.summary.unreadCount + 1 : 0,
                messageCount: rec.messages.length,
                contextUsedTokens: trueContextTokens,
                cacheHitRatePct: hitPct,
                estimatedCostUsd: Number((rec.summary.estimatedCostUsd + costUsd).toFixed(6)),
                updatedAt: Date.now(),
              };
              // A settled prompt is not an acknowledgement for still-pending or failed submissions.
              this.schedulePersistSessions();
              this.emitEvent({
                type: "session:done",
                payload: { sessionId, messageId: assistantId, usage: usagePayload, newerTurnRunning },
              });
              this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
              if (!wasAborted) {
                const donePreview =
                  (mIdx !== -1 ? rec.messages[mIdx]?.content : "")?.replace(/\s+/g, " ").trim() ||
                  "Turn completed";
                this.maybeNotifyDesktop(rec.summary.title, donePreview, sessionId);
              }
              void this.workspace
                .getGitStatus(rec.summary.cwd)
                .then((nextGit) => {
                  this.emitEvent({ type: "git:updated", payload: nextGit });
                })
                .catch(() => undefined);
            })
            .catch((err) => {
              const isCurrentRunErr = rec.activeRunToken === assistantId;
              if (isCurrentRunErr && !peer) this.computerController.endTurn(sessionId);
              if (peer) this.peers.settle(sessionId, peer.id, "unconfirmed");
              const errAssistantId =
                isCurrentRunErr && rec.activeAssistantMsgId ? rec.activeAssistantMsgId : assistantId;
              const wasAborted = Boolean(
                rec.abortedAssistantMsgIds?.has(assistantId) ||
                  rec.abortedAssistantMsgIds?.has(errAssistantId),
              );
              rec.abortedAssistantMsgIds?.delete(assistantId);
              rec.abortedAssistantMsgIds?.delete(errAssistantId);
              rec.activeAttemptToolIds?.clear();
              if (isCurrentRunErr || rec.activeAssistantMsgId === assistantId) {
                delete rec.activeAssistantMsgId;
                if (isCurrentRunErr) delete rec.activeRunToken;
              }
              rec.needsParagraphBreak = false;
              if (wasAborted) {
                const newerTurnRunning =
                  Boolean(rec.activeAssistantMsgId) && !isCurrentRunErr;
                if (!newerTurnRunning) {
                  for (let mi = 0; mi < rec.messages.length; mi++) {
                    const msg = rec.messages[mi]!;
                    let updatedMsg = msg;
                    if (msg.toolCalls?.some((tc) => tc.status === "running")) {
                      const nextTcs = msg.toolCalls.map((tc) => {
                        if (tc.status !== "running") return tc;
                        const fixed: ToolCallBlock = {
                          ...tc,
                          status: "cancelled",
                          output: tc.output || "Aborted.",
                          durationMs:
                            tc.durationMs ??
                            (tc.startedAt ? Math.max(0, Date.now() - tc.startedAt) : 0),
                        };
                        this.emitEvent({
                          type: "session:tool",
                          payload: { sessionId, messageId: msg.id, toolCall: fixed },
                        });
                        return fixed;
                      });
                      updatedMsg = { ...updatedMsg, toolCalls: nextTcs };
                    }
                    const reconciledCompact = reconcileRunningCompactionSegments(
                      updatedMsg,
                      "cancelled",
                    );
                    if (reconciledCompact) {
                      updatedMsg = reconciledCompact;
                      this.emitEvent({
                        type: "session:message",
                        payload: { sessionId, message: updatedMsg },
                      });
                    }
                    if (updatedMsg !== msg) {
                      rec.messages[mi] = updatedMsg;
                    }
                  }
                  rec.summary = { ...rec.summary, status: "idle", updatedAt: Date.now() };
                }
                this.schedulePersistSessions();
                this.emitEvent({ type: "session:done", payload: { sessionId, messageId: assistantId, newerTurnRunning } });
                this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
                return;
              }
              const errText = err instanceof Error ? err.message : String(err);
              if (/already running/i.test(errText) && rec.remoteSessionId === remoteSid) {
                delete rec.remoteSessionId;
              }
              const compactionTargetStatus: "cancelled" | "error" =
                /abort|cancell?ed/i.test(errText) ? "cancelled" : "error";
              const errObj =
                err && typeof err === "object" ? (err as Record<string, unknown>) : undefined;
              const errData =
                errObj?.["data"] && typeof errObj["data"] === "object"
                  ? (errObj["data"] as Record<string, unknown>)
                  : undefined;
              const errCode =
                typeof errObj?.["code"] === "string"
                  ? errObj["code"]
                  : typeof errData?.["code"] === "string"
                    ? errData["code"]
                    : typeof errObj?.["code"] === "number"
                      ? String(errObj["code"])
                      : undefined;
              const errHttpStatus =
                typeof errObj?.["httpStatus"] === "number" && Number.isFinite(errObj["httpStatus"])
                  ? errObj["httpStatus"]
                  : typeof errObj?.["statusCode"] === "number" && Number.isFinite(errObj["statusCode"])
                    ? errObj["statusCode"]
                    : typeof errData?.["httpStatus"] === "number" && Number.isFinite(errData["httpStatus"])
                      ? errData["httpStatus"]
                      : typeof errData?.["statusCode"] === "number" && Number.isFinite(errData["statusCode"])
                        ? errData["statusCode"]
                        : undefined;
              const errIdx = rec.messages.findIndex((m) => m.id === assistantId);
              if (errIdx !== -1) {
                const cur = rec.messages[errIdx]!;
                let updatedErrMsg: ChatMessageItem = {
                  ...cur,
                  turnError:
                    cur.turnError ??
                    classifyTurnError({
                      message: errText,
                      ...(errCode ? { code: errCode } : {}),
                      ...(errHttpStatus !== undefined ? { httpStatus: errHttpStatus } : {}),
                    }),
                  toolCalls: cur.toolCalls?.map((tc) =>
                    tc.status === "running"
                      ? {
                          ...tc,
                          status: "error" as const,
                          output: tc.output || errText,
                          durationMs:
                            tc.durationMs ??
                            (tc.startedAt ? Math.max(0, Date.now() - tc.startedAt) : 0),
                        }
                      : tc,
                  ),
                };
                updatedErrMsg =
                  reconcileRunningCompactionSegments(updatedErrMsg, compactionTargetStatus) ??
                  updatedErrMsg;
                rec.messages[errIdx] = updatedErrMsg;
                this.emitEvent({
                  type: "session:message",
                  payload: { sessionId, message: updatedErrMsg },
                });
              }
              for (let mi = 0; mi < rec.messages.length; mi++) {
                if (mi === errIdx) continue;
                const reconciledCompact = reconcileRunningCompactionSegments(
                  rec.messages[mi]!,
                  compactionTargetStatus,
                );
                if (reconciledCompact) {
                  rec.messages[mi] = reconciledCompact;
                  this.emitEvent({
                    type: "session:message",
                    payload: { sessionId, message: reconciledCompact },
                  });
                }
              }
              rec.summary = {
                ...rec.summary,
                status: "error",
                unreadCount:
                  this.activeSessionId !== sessionId ? rec.summary.unreadCount + 1 : 0,
                updatedAt: Date.now(),
              };
              this.schedulePersistSessions();
              this.emitEvent({ type: "session:done", payload: { sessionId, messageId: assistantId } });
              this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
              this.maybeNotifyDesktop(rec.summary.title, `Error: ${errText}`, sessionId);
            });
        } else {
          // Local slash commands (/context, /mcp, /hooks, /doctor, /tree, /reload, /verify, /loop, /rollback, /undo) can run via sidecar even without an upstream API key!
          const localOnlySlash = /^\/(?:context|mcp|hooks|doctor|tree|reload|verify|loop|rollback|undo|swarm\s+status)\b/i.test(
            prompt.trim(),
          );
          const localRemoteSid =
            localOnlySlash && this.sidecar.getStatus().state === "ready"
              ? await this.ensureRemoteSession(rec)
              : undefined;
          if (localRemoteSid) {
            void this.sidecar
              .request<{ readonly finalText?: string }>("session.prompt", {
                sessionId: localRemoteSid,
                prompt: effectivePrompt,
              })
              .then((runSummary) => {
                delete rec.activeAssistantMsgId;
                const mIdx = rec.messages.findIndex((m) => m.id === assistantId);
                if (
                  mIdx !== -1 &&
                  rec.messages[mIdx]!.content.trim().length === 0 &&
                  typeof runSummary?.finalText === "string" &&
                  runSummary.finalText.trim().length > 0
                ) {
                  rec.messages[mIdx] = { ...rec.messages[mIdx]!, content: runSummary.finalText };
                  this.emitEvent({
                    type: "session:delta",
                    payload: { sessionId, messageId: assistantId, delta: runSummary.finalText },
                  });
                }
                rec.summary = {
                  ...rec.summary,
                  status: "done",
                  leafId: assistantId,
                  messageCount: rec.messages.length,
                  updatedAt: Date.now(),
                };
                this.schedulePersistSessions();
                this.emitEvent({ type: "session:done", payload: { sessionId, messageId: assistantId } });
                this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
              })
              .catch(() => undefined);
            return { ok: true, messageId: userMsg.id };
          }

          // Distinguish genuine missing API key vs sidecar engine failure honestly!
          const uiLocale = this.workspace.getSettings().appearance.locale;
          const preferZh =
            uiLocale === "zh-CN" ||
            uiLocale === "zh-TW" ||
            ((!uiLocale || uiLocale === "system") &&
              app.getLocale().toLowerCase().startsWith("zh"));
          const sidecarStatus = this.sidecar.getStatus();
          let reply: string;
          if (!routerState.hasConfiguredEndpoint) {
            reply = preferZh
              ? "尚未配置可用的模型 API 密钥。请点击输入框左下角「配置模型」或前往「设置 -> 模型」添加您的供应商接口与密钥以开启真实流式对话。"
              : "No active upstream API key configured yet. Click Configure Model in the composer or open Settings -> Models to connect an API key or local model server.";
          } else if (sidecarStatus.state !== "ready") {
            const detail = sidecarStatus.lastError ? `（${sidecarStatus.lastError}）` : "";
            reply = preferZh
              ? `本地对话引擎未就绪 [${sidecarStatus.state}]${detail}。请前往「设置 -> 运行环境」点击重启引擎，或更新到最新版本。`
              : `Local agent engine is not ready [${sidecarStatus.state}]${sidecarStatus.lastError ? `: ${sidecarStatus.lastError}` : ""}. Open Settings -> Runtime to restart the engine.`;
          } else {
            const errDetail = rec.lastEnsureSessionError ? `：${rec.lastEnsureSessionError}` : "";
            reply = preferZh
              ? `创建对话会话引擎失败${errDetail}。请检查「设置 -> 运行环境」状态并重试。`
              : `Failed to initialize session engine${rec.lastEnsureSessionError ? `: ${rec.lastEnsureSessionError}` : ""}. Check Settings -> Runtime and retry.`;
          }
          if (goalKind || (canRun && sidecarStatus.state === "ready" && rec.lastEnsureSessionError)) {
            return failTurnStartup(reply);
          }
          setTimeout(() => {
            delete rec.activeAssistantMsgId;
            const idx = rec.messages.findIndex((m) => m.id === assistantId);
            if (idx !== -1) {
              rec.messages[idx] = { ...rec.messages[idx]!, content: reply };
            }
            this.emitEvent({
              type: "session:delta",
              payload: { sessionId, messageId: assistantId, delta: reply },
            });
            rec.summary = {
              ...rec.summary,
              status: "done",
              leafId: assistantId,
              messageCount: rec.messages.length,
              updatedAt: Date.now(),
            };
            this.schedulePersistSessions();
            this.emitEvent({
              type: "session:done",
              payload: { sessionId, messageId: assistantId },
            });
            this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
          }, 180);
        }

        return { ok: true, messageId: userMsg.id };
      },

      "session.steer": (params) => enqueue("steer", params),
      "session.followUp": (params) => enqueue("followUp", params),

      "session.cancelQueued": async ({ sessionId, turnId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const target = rec.queuedTurns.find((t) => t.id === turnId);
        const failed = () => ({ ok: false, queuedTurns: [...rec.queuedTurns] });
        if (!target) return failed();
        // Only a row that never left this process can be removed without an engine ACK.
        if (!rec.localQueueIds?.has(turnId)) {
          const remote = rec.remoteSessionId;
          if (!remote || this.sidecar.getStatus().state !== "ready") return failed();
          const ack = await this.sidecar.request<{ ok?: boolean; removed?: boolean; turnId?: string }>(
            "session.cancelQueued", { sessionId: remote, turnId, mode: target.mode === "steer" ? "steer" : "queue" },
          ).catch(() => undefined);
          if (remote !== rec.remoteSessionId || ack?.ok !== true || ack.removed !== true ||
              (ack.turnId !== undefined && ack.turnId !== turnId)) return failed();
        }
        rec.localQueueIds?.delete(turnId);
        rec.queuedTurns = rec.queuedTurns.filter((turn) => turn.id !== turnId);
        this.publishQueue(rec);
        return { ok: true, queuedTurns: [...rec.queuedTurns] };
      },

      "session.reorderQueued": async ({ sessionId, orderedIds }) => {
        requireInteractiveTurn(sessionId);
        const rec = this.getSessionOrThrow(sessionId);
        const failed = () => ({ ok: false, queuedTurns: [...rec.queuedTurns] });
        if (!Array.isArray(orderedIds) || new Set(orderedIds).size !== orderedIds.length ||
            orderedIds.some((id) => !rec.queuedTurns.some((turn) => turn.id === id))) return failed();
        const ids = [...orderedIds, ...rec.queuedTurns.map((turn) => turn.id).filter((id) => !orderedIds.includes(id))];
        const remote = rec.remoteSessionId;
        if (remote) {
          if (this.sidecar.getStatus().state !== "ready") return failed();
          const ack = await this.sidecar.request<{ ok?: boolean; reordered?: boolean }>(
            "session.reorderQueued", { sessionId: remote, orderedIds: ids },
          ).catch(() => undefined);
          if (remote !== rec.remoteSessionId || ack?.ok !== true || ack.reordered !== true) return failed();
        }
        // Reconcile against live rows. Dequeue and enqueue events can arrive before this response.
        const rank = new Map(ids.map((id, index) => [id, index]));
        rec.queuedTurns.sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length));
        this.publishQueue(rec);
        return { ok: true, queuedTurns: [...rec.queuedTurns] };
      },

      "session.promoteQueued": async ({ sessionId, turnId }) => {
        requireInteractiveTurn(sessionId);
        const rec = this.getSessionOrThrow(sessionId);
        while (rec.pendingModelUpdate) await rec.pendingModelUpdate;
        const target = rec.queuedTurns.find((turn) => turn.id === turnId);
        const remote = rec.remoteSessionId;
        const failed = () => ({
          ok: false, queuedTurns: [...rec.queuedTurns],
          error: this.queueMessage("暂时无法立即发送这条消息。", "Could not send this queued message now."),
        });
        if (!target || queueBlocked(rec) || !remote || this.sidecar.getStatus().state !== "ready") return failed();
        if (target.mode === "steer") return { ok: true, mode: "steered", queuedTurns: [...rec.queuedTurns] };
        const ack = await this.sidecar.request<{
          ok?: boolean; turnId?: string; mode?: "steered" | "prompted";
        }>("session.promoteQueued", { sessionId: remote, turnId, interrupt: true }).catch(() => undefined);
        if (remote !== rec.remoteSessionId || ack?.ok !== true || (ack.turnId !== undefined && ack.turnId !== turnId) ||
            (ack.mode !== "prompted" && ack.mode !== "steered")) return failed();
        if (ack.mode === "prompted") {
          this.beginQueuedRun(rec, [turnId]);
        } else if (rec.queuedTurns.includes(target)) {
          rec.queuedTurns = [{ ...target, mode: "steer" }, ...rec.queuedTurns.filter((turn) => turn.id !== turnId)];
          this.publishQueue(rec);
        }
        return { ok: true, mode: ack.mode, queuedTurns: [...rec.queuedTurns] };
      },

      "session.abort": async ({ sessionId, discardSwarm }) => {
        const rec = this.getSessionOrThrow(sessionId);
        this.emitEvent({ type: "route:cancel", payload: { sessionId } });
        this.peers.stop(sessionId);
        const interruptedResume = rec.swarmResume?.token;
        delete rec.swarmResume;
        delete rec.queuedRun;
        rec.localQueueIds?.clear();
        this.computerController.endTurn(sessionId);
        rec.activeAttemptToolIds?.clear();
        delete rec.activeRunToken;
        if (rec.activeAssistantMsgId) {
          if (!rec.abortedAssistantMsgIds) {
            rec.abortedAssistantMsgIds = new Set();
          }
          if (!interruptedResume) rec.abortedAssistantMsgIds.add(rec.activeAssistantMsgId);
          delete rec.activeAssistantMsgId;
        }
        if (rec.queuedTurns.length > 0) {
          rec.queuedTurns = [];
          this.emitEvent({
            type: "session:queue",
            payload: { sessionId, queuedTurns: [] },
          });
        }
        // Resolve pending decisions before waiting for the engine to stop.
        this.dismissEngineRequests(sessionId);
        if (this.sidecar.getStatus().state === "ready" && rec.remoteSessionId) {
          const targetRemoteId = rec.remoteSessionId;
          let abortTimer: ReturnType<typeof setTimeout> | undefined;
          let abortTimedOut = false;
          const stopping = Promise.race([
            this.sidecar
              .request<{ readonly ok?: boolean; readonly idle?: boolean }>("session.abort", {
                sessionId: targetRemoteId,
                swarm: discardSwarm ? "discard" : "pause",
              })
              .catch(() => undefined),
            new Promise<undefined>((resolve) => {
              abortTimer = setTimeout(() => {
                abortTimedOut = true;
                resolve(undefined);
              }, 1800);
              if (typeof abortTimer.unref === "function") abortTimer.unref();
            }),
          ]);
          rec.stoppingTurn = stopping;
          const abortResult = await stopping;
          if (rec.stoppingTurn === stopping) delete rec.stoppingTurn;
          if (abortTimer !== undefined) clearTimeout(abortTimer);
          if (
            (abortTimedOut || abortResult?.idle === false) &&
            rec.remoteSessionId === targetRemoteId
          ) {
            delete rec.remoteSessionId;
          }
        }
        for (let mi = 0; mi < rec.messages.length; mi++) {
          const msg = rec.messages[mi]!;
          let updatedMsg = msg;
          if (msg.toolCalls?.some((tc) => tc.status === "running")) {
            const nextTcs = msg.toolCalls.map((tc) => {
              if (tc.status !== "running") return tc;
              const fixed: ToolCallBlock = {
                ...tc,
                status: "cancelled",
                output: tc.output || "Aborted.",
                durationMs:
                  tc.durationMs ?? (tc.startedAt ? Math.max(0, Date.now() - tc.startedAt) : 0),
              };
              this.emitEvent({
                type: "session:tool",
                payload: { sessionId, messageId: msg.id, toolCall: fixed },
              });
              return fixed;
            });
            updatedMsg = { ...updatedMsg, toolCalls: nextTcs };
          }
          const reconciledCompact = reconcileRunningCompactionSegments(updatedMsg, "cancelled");
          if (reconciledCompact) {
            updatedMsg = reconciledCompact;
            this.emitEvent({
              type: "session:message",
              payload: { sessionId, message: updatedMsg },
            });
          }
          if (updatedMsg !== msg) {
            rec.messages[mi] = updatedMsg;
          }
        }
        rec.summary = { ...rec.summary, status: "idle", updatedAt: Date.now() };
        this.schedulePersistSessions();
        if (interruptedResume) this.emitEvent({ type: "session:done", payload: { sessionId, messageId: interruptedResume } });
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return { ok: true };
      },

      "session.goalCommand": async ({ sessionId, command, attachments }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const cleanCommand = command.trim();
        if (!cleanCommand) {
          return { ok: false, handled: false, message: "Empty goal command." };
        }
        const prompt = cleanCommand.startsWith("/") ? cleanCommand : `/goal ${cleanCommand}`;
        if (goalCommandKind(prompt) === "prompt") {
          const result = await handlers["session.prompt"]({ sessionId, prompt, attachments });
          return { ok: result.ok, handled: true };
        }
        if (this.sidecar.getStatus().state !== "ready") {
          return { ok: false, handled: false, message: "Engine sidecar is not ready." };
        }
        const remoteSid = rec.remoteSessionId ?? (await this.ensureRemoteSession(rec));
        if (!remoteSid) {
          return { ok: false, handled: false, message: "No active engine session." };
        }
        const res = await this.sidecar.request<{
          readonly ok: boolean;
          readonly handled: boolean;
          readonly message?: string;
          readonly goal?: Record<string, unknown> | null;
        }>("session.goalCommand", {
          sessionId: remoteSid,
          command: cleanCommand,
        });
        let mappedGoal: DesktopGoalSnapshot | null | undefined;
        if (res.goal && typeof res.goal === "object") {
          const g = res.goal;
          const rawStatus = g["status"];
          const status: DesktopGoalSnapshot["status"] =
            rawStatus === "active" ||
            rawStatus === "paused" ||
            rawStatus === "done" ||
            rawStatus === "blocked"
              ? rawStatus
              : "idle";
          const lastVerdict = g["lastVerdict"] as Record<string, unknown> | undefined;
          mappedGoal = {
            sessionId,
            status,
            goalText: typeof g["goalText"] === "string" ? g["goalText"] : "",
            subgoals: Array.isArray(g["subgoals"])
              ? g["subgoals"].filter((s): s is string => typeof s === "string")
              : [],
            qualityGateCount: Array.isArray(g["qualityGates"]) ? g["qualityGates"].length : 0,
            iterationsUsed: typeof g["iterationsUsed"] === "number" ? g["iterationsUsed"] : 0,
            maxIterations: typeof g["maxIterations"] === "number" ? g["maxIterations"] : 12,
            ...(typeof lastVerdict?.["reason"] === "string"
              ? { lastReason: lastVerdict["reason"] }
              : {}),
            updatedAt: typeof g["updatedAt"] === "number" ? g["updatedAt"] : Date.now(),
          };
          this.emitEvent({ type: "goal:updated", payload: mappedGoal });
        }
        return {
          ok: Boolean(res.ok),
          handled: Boolean(res.handled),
          ...(res.message !== undefined ? { message: res.message } : {}),
          ...(mappedGoal !== undefined ? { goal: mappedGoal } : {}),
        };
      },

      "session.fork": async ({ sessionId, entryId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        if (rec.activeRunToken || rec.activeAssistantMsgId || rec.compacting) {
          throw new Error("Cannot fork a running session.");
        }
        const { target, projected } = forkTarget(rec.messages, rec.remoteLeafByMsgId, entryId);
        const sessionFile = path.join(this.sessionsDir, `${sessionId}.jsonl`);
        const ready = this.sidecar.getStatus().state === "ready";
        let forked: ForkResult | undefined;
        if (ready && (rec.remoteSessionId || fs.existsSync(sessionFile) || this.pendingRemoteSessions.has(sessionId))) {
          // A restored tab may not yet have opened its journal in the new sidecar.
          const remote = rec.remoteSessionId ?? await this.ensureRemoteSession(rec);
          if (!remote) throw new Error(rec.lastEnsureSessionError || "Could not open the conversation.");
          forked = await this.sidecar.request<ForkResult>("session.fork", { sessionId: remote, ...target });
          if (!forked || !Array.isArray(forked.branches)) throw new Error("The engine did not confirm the fork.");
        } else if (fs.existsSync(sessionFile)) {
          forked = await forkOffline(sessionFile, target, () =>
            this.sidecar.getStatus().state !== "ready" && !this.pendingRemoteSessions.has(sessionId));
        } else if (entryId !== null) {
          throw new Error("Could not open the conversation journal.");
        }
        if (forked) {
          if (("entryId" in target && forked.leafId !== target.entryId) || (entryId !== null && !forked.leafId)) {
            throw new Error("The engine did not select the requested message.");
          }
          if (entryId && forked.leafId) (rec.remoteLeafByMsgId ??= new Map()).set(entryId, forked.leafId);
          // Interior selections are desktop snapshots, absent from the engine's list of tips.
          const selections = rec.branches.filter((b) => b.label?.startsWith("fork-") &&
            (b.leafId === "root" || rec.remoteLeafByMsgId?.has(b.leafId)));
          rec.branches = forked.branches.map((b) => ({
            branchId: `entry-${b.leafId}`,
            leafId: b.leafId,
            ...(b.label ? { label: b.label } : {}),
            messageCount: b.messageCount,
            updatedAt: b.updatedAt,
          }));
          rec.branches.push(...selections);
        }

        const newBranchNum = rec.branches.length + 1;
        const nextUiLeaf = projected[projected.length - 1]?.id ?? null;
        if (!rec.branches.some((b) => b.leafId === (nextUiLeaf ?? "root"))) {
          rec.branches.push({
            branchId: `fork-${nextUiLeaf ?? "root"}`,
            leafId: nextUiLeaf ?? "root",
            label: `fork-${newBranchNum}`,
            messageCount: projected.length,
            updatedAt: Date.now(),
          });
        }
        rec.messages = projected;
        rec.summary = {
          ...rec.summary,
          ...(projected.length === 0 ? { title: "New Conversation", contextUsedTokens: 0 } : {}),
          leafId: nextUiLeaf,
          messageCount: projected.length,
          branchCount: rec.branches.length,
          updatedAt: Date.now(),
        };
        if (!this.flushSessionsIndexSync()) this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return this.toSessionDetail(rec);
      },

      "session.btw": async ({ sessionId, question }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const cleanQuestion = question.trim();
        if (!cleanQuestion) {
          return { sessionId, answer: "" };
        }
        const routerState = buildEngineRouterPayload(this.workspace.getSettings().routing);
        const remoteSid = routerState.hasConfiguredEndpoint
          ? await this.ensureRemoteSession(rec)
          : undefined;

        if (this.sidecar.getStatus().state === "ready" && remoteSid && routerState.hasConfiguredEndpoint) {
          const res = await this.sidecar.request<{
            readonly sessionId: string;
            readonly answer: string;
          }>("session.btw", {
            sessionId: remoteSid,
            question: cleanQuestion,
          });
          return { sessionId, answer: res.answer };
        }

        const uiLocale = this.workspace.getSettings().appearance.locale;
        const preferZh =
          uiLocale === "zh-CN" ||
          uiLocale === "zh-TW" ||
          ((!uiLocale || uiLocale === "system") &&
            app.getLocale().toLowerCase().startsWith("zh"));
        return {
          sessionId,
          answer: preferZh
            ? "尚未配置可用的模型 API 密钥。前往「设置 -> 模型」添加密钥后即可在不改动当前对话上下文的情况下获取支线解答。"
            : "No active upstream API key configured yet. Add an API key in Settings -> Models to run ephemeral /btw side questions.",
        };
      },

      "session.compact": async ({ sessionId, customInstructions }) => {
        const rec = this.getSessionOrThrow(sessionId);
        if (rec.compacting || this.peers.active(sessionId)) return { ok: false, compacted: false, summary: "Conversation is busy." };
        rec.compacting = true;
        try {
          if (this.sidecar.getStatus().state === "ready") {
            const remoteSid = rec.remoteSessionId ?? (await this.ensureRemoteSession(rec));
            if (remoteSid) {
              try {
                const res = await this.sidecar.request<{
                  readonly compacted: boolean;
                  readonly estimatedContextTokens?: number;
                  readonly entry?: {
                    readonly summary?: string;
                    readonly tokensBefore?: number;
                    readonly tokensAfter?: number;
                    readonly summaryVersion?: number;
                  } | null;
                }>("session.compact", {
                  sessionId: remoteSid,
                  ...(customInstructions?.trim()
                    ? { customInstructions: customInstructions.trim() }
                    : {}),
                });
                if (res.compacted && res.entry) {
                  const afterTokens =
                    res.estimatedContextTokens ??
                    res.entry.tokensAfter ??
                    rec.summary.contextUsedTokens;
                  const dividerMsg: ChatMessageItem = {
                    id: `msg-compact-${crypto.randomUUID().slice(0, 8)}`,
                    parentId: rec.summary.leafId,
                    role: "system",
                    content: res.entry.summary ?? "",
                    compaction: {
                      status: "done",
                      reason: "manual",
                      ...(res.entry.summary ? { summary: res.entry.summary } : {}),
                      ...(res.entry.tokensBefore !== undefined
                        ? { tokensBefore: res.entry.tokensBefore }
                        : {}),
                      tokensAfter: afterTokens,
                      ...(res.entry.summaryVersion !== undefined
                        ? { summaryVersion: res.entry.summaryVersion }
                        : {}),
                      ...(customInstructions?.trim()
                        ? { customInstructions: customInstructions.trim() }
                        : {}),
                    },
                    createdAt: Date.now(),
                  };
                  rec.messages.push(dividerMsg);
                  rec.summary = {
                    ...rec.summary,
                    leafId: dividerMsg.id,
                    messageCount: rec.messages.length,
                    contextUsedTokens: afterTokens,
                    updatedAt: Date.now(),
                  };
                  this.schedulePersistSessions();
                  this.emitEvent({
                    type: "session:message",
                    payload: { sessionId, message: dividerMsg },
                  });
                  this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
                  return {
                    ok: true,
                    compacted: true,
                    summary: `Compacted ${res.entry.tokensBefore ?? 0} -> ${afterTokens} tokens.`,
                    ...(res.entry.tokensBefore !== undefined
                      ? { tokensBefore: res.entry.tokensBefore }
                      : {}),
                    tokensAfter: afterTokens,
                  };
                }
              } catch {
                // Fall through cleanly if session has zero messages yet
              }
            }
          }

          return { ok: true, compacted: false, summary: "No older turns needed compaction." };
        } finally {
          rec.compacting = false;
          this.peers.wake(sessionId);
        }
      },

      "quickEntry.target": () => quickEntryTarget(this.workspace.listProjects(),
        this.activeSessionId ? this.sessions.get(this.activeSessionId)?.summary : undefined),

      "quickEntry.submit": async ({ prompt, expected }) => {
        const cleanPrompt = prompt.trim();
        const rec = this.activeSessionId ? this.sessions.get(this.activeSessionId) : undefined;
        const current = quickEntryTarget(this.workspace.listProjects(), rec?.summary);
        if (!cleanPrompt || !rec || !current || !isCurrentTarget(current, expected)) return { ok: false };
        const busy = rec.summary.status === "working" || rec.summary.status === "waiting" || rec.summary.archived ||
          rec.activeRunToken || rec.activeAssistantMsgId || rec.compacting || rec.activeGoal || rec.queuedTurns.length ||
          this.peers.active(current.sessionId);
        let targetId = current.sessionId;
        if (busy) {
          // An occupied project stays in the same directory. A new Scratch chat gets its own child.
          const args = current.projectId ? { projectId: current.projectId, cwd: current.cwd }
            : rec.summary.scratch?.cwd === current.cwd ? {} : { cwd: current.cwd };
          const created = await handlers["session.create"]!(args);
          targetId = created.summary.id;
        }
        const target = quickEntryTarget(this.workspace.listProjects(), this.sessions.get(targetId)?.summary);
        if (!target?.available || target.projectId !== current.projectId ||
            (current.projectId && target.cwd !== current.cwd) || this.activeSessionId !== targetId) return { ok: false };
        if (this.quickEntryWindow && !this.quickEntryWindow.isDestroyed()) {
          this.quickEntryWindow.hide();
        }
        if (!this.mainWindow || this.mainWindow.isDestroyed()) {
          this.createMainWindow();
        } else {
          if (this.mainWindow.isMinimized()) this.mainWindow.restore();
          this.mainWindow.show();
          this.mainWindow.focus();
        }

        if (busy) this.emitEvent({ type: "app:focusSession", payload: { sessionId: targetId } });
        const result = await handlers["session.prompt"]({ sessionId: targetId, prompt: cleanPrompt });
        return { ok: result.ok, sessionId: targetId };
      },

      "session.rollback": async ({ sessionId, count, checkpointId, forceAll }) => {
        const rec = this.getSessionOrThrow(sessionId);
        if (this.sidecar.getStatus().state === "ready" && rec.remoteSessionId) {
          try {
            const res = await this.sidecar.request<{
              readonly ok: boolean;
              readonly restoredFiles: readonly string[];
              readonly deletedNewFiles: readonly string[];
              readonly skippedHandEditedFiles: readonly string[];
              readonly checkpoints: readonly Record<string, unknown>[];
            }>("session.rollback", {
              sessionId: rec.remoteSessionId,
              ...(count !== undefined ? { count } : {}),
              ...(checkpointId !== undefined ? { checkpointId } : {}),
              ...(forceAll !== undefined ? { forceAll } : {}),
            });
            const mappedCps: DesktopCheckpointItem[] = (res.checkpoints ?? []).map((c, idx) => ({
              id: typeof c["id"] === "string" ? c["id"] : `cp-${idx + 1}`,
              index: typeof c["index"] === "number" ? c["index"] : idx + 1,
              label: typeof c["label"] === "string" ? c["label"] : "Edit",
              createdAt: typeof c["createdAt"] === "number" ? c["createdAt"] : Date.now(),
              files: Array.isArray(c["files"])
                ? (c["files"] as Array<Record<string, unknown>>)
                    .map((f) => (typeof f?.["relativePath"] === "string" ? f["relativePath"] : ""))
                    .filter(Boolean)
                : [],
            }));
            this.emitEvent({
              type: "checkpoint:updated",
              payload: { sessionId, checkpoints: mappedCps },
            });
            void this.workspace
              .getGitStatus(rec.summary.cwd)
              .then((nextGit) => {
                this.emitEvent({ type: "git:updated", payload: nextGit });
              })
              .catch(() => undefined);
            return {
              ok: res.ok,
              restoredFiles: res.restoredFiles ?? [],
              deletedNewFiles: res.deletedNewFiles ?? [],
              skippedHandEditedFiles: res.skippedHandEditedFiles ?? [],
              checkpoints: mappedCps,
            };
          } catch {
            // Fall through when sidecar has no checkpoints
          }
        }
        return {
          ok: false,
          restoredFiles: [],
          deletedNewFiles: [],
          skippedHandEditedFiles: [],
          checkpoints: [],
        };
      },

      "session.revertPreview": async ({ sessionId, messageId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const idx = rec.messages.findIndex((m) => m.id === messageId);
        if (idx === -1) {
          return {
            ok: false,
            checkpointId: null,
            files: [],
            fileRevertBlockedByFork: false,
            error: `Message "${messageId}" not found.`,
          };
        }
        const userEntryId = rec.remoteLeafByMsgId?.get(messageId);
        if (userEntryId && this.sidecar.getStatus().state === "ready" && rec.remoteSessionId) {
          try {
            const preview = await this.sidecar.request<{
              readonly unavailable?: boolean;
              readonly checkpointId: string | null;
              readonly files: readonly RevertFilePreviewItem[];
            }>("session.revertPreview", { sessionId: rec.remoteSessionId, userEntryId });
            if (preview.unavailable) throw new Error(unavailableCheckpoint());
            return {
              ok: true,
              checkpointId: preview.checkpointId ?? null,
              files: Array.isArray(preview.files) ? preview.files : [],
              fileRevertBlockedByFork: false,
            };
          } catch (err) {
            return {
              ok: false,
              checkpointId: null,
              files: [],
              fileRevertBlockedByFork: false,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }

        return {
          ok: false,
          error: unavailableCheckpoint(),
          checkpointId: null,
          files: [],
          fileRevertBlockedByFork: false,
        };
      },

      "session.revert": async ({ sessionId, messageId, conversationOnly, checkpointId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const idx = rec.messages.findIndex((m) => m.id === messageId);
        if (idx === -1) {
          throw new Error(`Cannot revert session "${sessionId}": message "${messageId}" not found.`);
        }
        const targetMsg = rec.messages[idx]!;
        const restoredText = targetMsg.content;
        const restoredAttachments = targetMsg.attachments ?? [];

        if (rec.activeRunToken || rec.activeAssistantMsgId || rec.compacting) {
          throw new Error("Cannot undo a running session.");
        }
        // Validate the exact predecessor before touching files. A queued turn can
        // have the same outer run as its predecessor but a different parent.
        const entryId = rec.messages[idx - 1]?.id ?? null;
        forkTarget(rec.messages, rec.remoteLeafByMsgId, entryId);

        let restoredFiles: readonly string[] = [];
        let deletedNewFiles: readonly string[] = [];
        let skippedHandEditedFiles: readonly string[] = [];

        if (!conversationOnly) {
          const userEntryId = rec.remoteLeafByMsgId?.get(messageId);
          if (!userEntryId || this.sidecar.getStatus().state !== "ready" || !rec.remoteSessionId) {
            throw new Error(unavailableCheckpoint());
          }
          const rb = await this.sidecar.request<{
            readonly ok: boolean;
            readonly restoredFiles: readonly string[];
            readonly deletedNewFiles: readonly string[];
            readonly skippedHandEditedFiles: readonly string[];
            readonly checkpoints: readonly Record<string, unknown>[];
          }>("session.rollback", {
            sessionId: rec.remoteSessionId,
            userEntryId,
            ...(checkpointId ? { checkpointId } : {}),
            forceAll: true,
          });
          if (!rb.ok) throw new Error(unavailableCheckpoint());
          restoredFiles = rb.restoredFiles ?? [];
          deletedNewFiles = rb.deletedNewFiles ?? [];
          skippedHandEditedFiles = rb.skippedHandEditedFiles ?? [];
          this.handleSidecarNotification("checkpoint.updated", {
            sessionId: rec.remoteSessionId, checkpoints: rb.checkpoints,
          });
          void this.workspace
            .getGitStatus(rec.summary.cwd)
            .then((nextGit) => {
              this.emitEvent({ type: "git:updated", payload: nextGit });
            })
            .catch(() => undefined);
        }

        const session = await handlers["session.fork"]!({ sessionId, entryId });
        return {
          ok: true,
          session,
          restoredText,
          restoredAttachments,
          restoredFiles,
          deletedNewFiles,
          skippedHandEditedFiles,
        };
      },

      "session.setWorkspace": async ({ sessionId, projectId, cwd }) => {
        // A warmup started in the previous directory must be disposed before switching.
        const pending = this.pendingRemoteSessions.get(sessionId);
        if (pending) await pending;
        const rec = this.getSessionOrThrow(sessionId);
        if (this.peers.active(sessionId)) throw new Error("Stop the current task before moving this conversation.");
        this.peers.detach(sessionId);
        const project = projectId
          ? this.workspace.listProjects().find((p) => p.id === projectId)
          : undefined;
        const directory = sessionDirectory(cwd ?? project?.path, this.createScratch, rec.summary);
        if (rec.remoteSessionId) {
          const oldRemote = rec.remoteSessionId;
          delete rec.remoteSessionId;
          if (this.sidecar.getStatus().state === "ready") {
            await this.sidecar
              .request("session.dispose", { sessionId: oldRemote })
              .catch(() => undefined);
          }
        }
        rec.summary = {
          ...rec.summary,
          projectId: project?.id ?? "",
          ...directory,
          ...resolveSessionRouting(this.workspace.getSettings(), project?.id ?? "",
            rec.summary.groupSource === "inherited" ? undefined : rec.summary.groupId),
          updatedAt: Date.now(),
        };
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return rec.summary;
      },

      "session.setGroup": async ({ sessionId, groupId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const selection = groupId.trim();
        if (!selection) throw new Error("A model or routing group is required.");
        await this.pendingRemoteSessions.get(sessionId);
        if (this.sidecar.getStatus().state === "ready" && rec.remoteSessionId) {
          await this.sidecar.request("router.setGroup", { sessionId: rec.remoteSessionId, groupId: selection });
        }
        rec.summary = {
          ...rec.summary,
          ...resolveSessionRouting(this.workspace.getSettings(), rec.summary.projectId, selection),
          updatedAt: Date.now(),
        };
        this.schedulePersistSessions();
        this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        return rec.summary;
      },

      "session.setReasoningEffort": async ({
        sessionId,
        reasoningEffort,
        persistentReasoning,
      }) => {
        const rec = this.getSessionOrThrow(sessionId);
        return this.updateSessionModels(rec, async () => {
          const nextPersistent = persistentReasoning ?? Boolean(rec.summary.persistentReasoning);
          const remote = rec.remoteSessionId;
          if (remote && this.sidecar.getStatus().state === "ready") {
            await this.setRemoteReasoning(remote, reasoningEffort, nextPersistent);
            if (rec.remoteSessionId !== remote || this.sessions.get(sessionId) !== rec) {
              throw new Error("The session changed while updating reasoning settings.");
            }
          }
          rec.summary = { ...rec.summary, reasoningEffort, persistentReasoning: nextPersistent, updatedAt: Date.now() };
          this.workspace.updateSettings({
            appearance: {
              ...this.workspace.getSettings().appearance,
              defaultReasoningEffort: reasoningEffort,
              defaultPersistentReasoning: nextPersistent,
            },
          });
          this.schedulePersistSessions();
          this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        });
      },

      "session.setAgentModels": async ({
        sessionId,
        subagentModel,
        swarmModel,
        subagentReasoningEffort,
      }) => {
        const rec = this.getSessionOrThrow(sessionId);
        return this.updateSessionModels(rec, async () => {
          const patch = {
            ...(subagentModel !== undefined ? { subagentModel: subagentModel?.trim() || undefined } : {}),
            ...(swarmModel !== undefined ? { swarmModel: swarmModel?.trim() || undefined } : {}),
            ...(subagentReasoningEffort !== undefined ? { subagentReasoningEffort: subagentReasoningEffort ?? undefined } : {}),
          };
          const changes = agentModelChanges(rec.summary, { ...rec.summary, ...patch });
          if (!changes) return;
          const remote = rec.remoteSessionId;
          if (remote && this.sidecar.getStatus().state === "ready") {
            await this.setRemoteAgentModels(remote, changes);
            if (rec.remoteSessionId !== remote || this.sessions.get(sessionId) !== rec) {
              throw new Error("The session changed while updating agent models.");
            }
          }
          rec.summary = { ...rec.summary, ...patch, updatedAt: Date.now() };
          this.schedulePersistSessions();
          this.emitEvent({ type: "session:updated", payload: { session: rec.summary } });
        });
      },

      "session.respondApproval": ({ requestId, decision }) => {
        this.dropInvalidPeerApprovals();
        const pending = this.pendingApprovals.get(requestId);
        if (!pending) return { ok: false };
        if (pending.item.oneTimeOnly && decision === "acceptForSession") return { ok: false };
        this.pendingApprovals.delete(requestId);
        pending.resolve(decision);
        this.emitEvent({
          type: "approval:resolved",
          payload: {
            requestId,
            sessionId: pending.item.sessionId,
            decision,
          },
        });
        return { ok: true };
      },

      "session.respondQuestion": ({ requestId, answers }) => ({ ok: this.finishQuestion(requestId, answers) }),

      "browser.getState": () => this.browserController.getState(),
      "browser.act": (input) => this.browserController.act(input, { fromAgent: false }),
      "browser.clearSession": () => this.browserController.clearSessionData(),
      "browser.detectDevServers": ({ cwd }) => {
        const activeCwd = cwd ?? this.workspace.listProjects()[0]?.path;
        return this.devServers.detectServers(activeCwd);
      },
      "browser.toggleDevServer": ({ id, action, cwd }) => {
        const activeCwd = cwd ?? this.workspace.listProjects()[0]?.path;
        return this.devServers.toggleServer({ id, action, ...(activeCwd ? { cwd: activeCwd } : {}) });
      },
      "browser.pickElementAt": ({ x, y, tabId }) =>
        this.browserController.pickElementAt(x, y, tabId),
      "computer.getState": () => this.computerController.getSnapshot(),
      "computer.getSettings": () => this.computerController.getSettings(),
      "computer.updateSettings": (params) => this.computerController.updateSettings(params),
      "computer.listApps": () => this.computerController.listApps(),
      "computer.listWindows": () => this.computerController.listWindows(),
      "computer.getWindowState": (params) => this.computerController.getWindowState(params),
      "computer.executeAction": (params) => this.computerController.executeAction(params),
      "computer.requestPermissions": () => this.computerController.requestPermissions(),
      "computer.resolveApproval": ({ requestId, decision }) =>
        this.computerController.resolveApproval(requestId, decision),
      "computer.removeAppApproval": ({ appId }) =>
        this.computerController.removeAppApproval(appId),
      "computer.stop": ({ sessionId }) => this.computerController.stop(sessionId),
      "computer.setOverlayVisibility": ({ hidden }) =>
        this.computerController.setOverlayVisibility(hidden),
      "projects.pickFiles": async () => {
        const res = this.mainWindow
          ? await dialog.showOpenDialog(this.mainWindow, {
              properties: ["openFile", "multiSelections"],
            })
          : await dialog.showOpenDialog({ properties: ["openFile", "multiSelections"] });
        if (res.canceled || res.filePaths.length === 0) return [];
        const out: ConversationAttachment[] = [];
        for (const fp of res.filePaths) {
          const name = path.basename(fp);
          const ext = path.extname(fp).toLowerCase();
          const imgMime = ATTACHMENT_IMAGE_MIME_BY_EXT[ext];
          try {
            const st = fs.statSync(fp);
            out.push({
              id: `att-file-${crypto.randomUUID().slice(0, 8)}`,
              kind: imgMime ? "image" : "file",
              chipKind: imgMime ? "image" : "file",
              name,
              path: fp,
              sizeBytes: st.size,
              ...(imgMime ? { mimeType: imgMime } : {}),
            });
          } catch {
            // Skip unreadable file
          }
        }
        return out;
      },
      "projects.pickFolderAttachment": async () => {
        const res = this.mainWindow
          ? await dialog.showOpenDialog(this.mainWindow, { properties: ["openDirectory"] })
          : await dialog.showOpenDialog({ properties: ["openDirectory"] });
        const folderPath = res.canceled ? undefined : res.filePaths[0];
        if (!folderPath) return null;
        return {
          id: `att-dir-${crypto.randomUUID().slice(0, 8)}`,
          kind: "context",
          chipKind: "folder",
          name: path.basename(folderPath) || folderPath,
          path: folderPath,
        };
      },
      "mcp.listResources": async ({ sessionId }) => {
        const localRec = sessionId ? this.sessions.get(sessionId) : undefined;
        const remoteSid = localRec?.remoteSessionId;
        try {
          const res = await this.sidecar.request<{ resources?: readonly { server: string; uri: string; name?: string; description?: string; mimeType?: string }[] }>(
            "mcp.listResources",
            remoteSid ? { sessionId: remoteSid } : {},
          );
          return res.resources ?? [];
        } catch {
          return [];
        }
      },
      "mcp.readResource": async ({ sessionId, server, uri }) => {
        const localRec = sessionId ? this.sessions.get(sessionId) : undefined;
        const remoteSid = localRec?.remoteSessionId;
        return await this.sidecar.request<{
          server: string;
          uri: string;
          content: string;
          mimeType?: string;
        }>("mcp.readResource", {
          server,
          uri,
          ...(remoteSid ? { sessionId: remoteSid } : {}),
        });
      },
      "router.clearCooldown": async ({ endpointId }) => {
        this.workspace.clearEndpointCooldown(endpointId);
        if (this.sidecar.getStatus().state === "ready") {
          await this.sidecar
            .request("router.clearCooldown", { endpointId })
            .catch(() => undefined);
        }
        await this.syncRouterToEngine();
        return this.workspace.getPublicSettings().routing;
      },
      "router.importLocalProviders": async () => {
        const res = this.workspace.importLocalProviders();
        if (res.importedCount > 0) {
          await this.syncRouterToEngine();
        }
        return res;
      },
      "computer.capturePreview": async ({ maxSources }) => ({
        sources: await captureDesktopScreenPreviews(maxSources ?? 4),
      }),

      "ui.auditArtifact": ({ html }) => this.runOffscreenVisualAudit(html),

      "router.getConfig": () => this.workspace.getPublicSettings().routing,
      "router.updateConfig": async ({ routing }) => {
        this.workspace.updateRoutingConfig(routing);
        await this.syncRouterToEngine();
        return this.workspace.getPublicSettings().routing;
      },
      "router.simulateRoute": (params) => this.workspace.simulateRoute(params),
      "router.testEndpoint": (params) => this.workspace.testEndpoint(params),
      "router.copyKeys": (params) => {
        const entries = this.workspace.getEndpointKeyEntriesForCopy(params);
        if (entries.length === 0) return { ok: false, count: 0 };
        clipboard.writeText(params.format === "json"
          ? JSON.stringify({ apiKeyEntries: entries }, null, 2)
          : entries.map((entry) => entry.key).join("\n"));
        return { ok: true, count: entries.length };
      },
      "router.detectSubscriptions": () => this.workspace.detectSubscriptions(),
      "router.connectSubscription": async (params) => {
        const res = this.workspace.connectSubscription(params);
        if (res.ok && params.action !== "launch-login") {
          await this.syncRouterToEngine();
        }
        return res;
      },
      "router.warmupSubscription": async (params) => {
        const res = await this.workspace.warmupSubscription(params);
        if (res.ok) {
          await this.syncRouterToEngine();
        }
        return res;
      },
      "traces.exportOtlp": ({ targetPath }) => {
        const spans = this.routeTraces.map((tr) => {
          const startNano = String(BigInt(tr.timestamp) * 1_000_000n);
          const endNano = String(BigInt(tr.timestamp + (tr.durationMs ?? 50)) * 1_000_000n);
          const traceHex = crypto.createHash("md5").update(tr.reqId).digest("hex");
          const spanHex = traceHex.slice(0, 16);
          return {
            traceId: traceHex,
            spanId: spanHex,
            name: `zenshi.route.${tr.groupId}`,
            kind: 3,
            startTimeUnixNano: startNano,
            endTimeUnixNano: endNano,
            attributes: [
              { key: "gen_ai.system", value: { stringValue: "zenshi" } },
              { key: "zenshi.group_id", value: { stringValue: tr.groupId } },
              { key: "zenshi.strategy", value: { stringValue: tr.strategy } },
              { key: "zenshi.target_node", value: { stringValue: tr.targetNode ?? "pending" } },
              { key: "zenshi.failovers", value: { intValue: tr.failovers } },
              ...(tr.ttftMs !== undefined
                ? [{ key: "zenshi.ttft_ms", value: { intValue: tr.ttftMs } }]
                : []),
              ...(tr.usage
                ? [
                    { key: "gen_ai.usage.input_tokens", value: { intValue: tr.usage.inputTokens } },
                    { key: "gen_ai.usage.output_tokens", value: { intValue: tr.usage.outputTokens } },
                  ]
                : []),
            ],
            status: { code: tr.status === "error" ? 2 : 1, ...(tr.error ? { message: tr.error } : {}) },
          };
        });

        const otlpDoc = {
          resourceSpans: [
            {
              resource: {
                attributes: [
                  { key: "service.name", value: { stringValue: "zenshi-desktop" } },
                  { key: "service.version", value: { stringValue: app.getVersion() || "0.1.0" } },
                ],
              },
              scopeSpans: [
                {
                  scope: { name: "@zenshi/ai.telemetry", version: "0.1.0" },
                  spans,
                },
              ],
            },
          ],
        };
        const json = `${JSON.stringify(otlpDoc, null, 2)}\n`;
        const outFile =
          targetPath ??
          path.join(app.getPath("userData"), "zenshi-state", `otlp-traces-${Date.now()}.json`);
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, json, "utf8");
        return { ok: true, filePath: outFile, spanCount: spans.length, json };
      },

      "usage.getLedger": () => this.usageLedger,
      "usage.resetLedger": () => {
        this.usageLedger = {
          updatedAt: Date.now(),
          totals: EMPTY_LEDGER_ROLLUP,
          byDay: {},
          byModel: {},
        };
        this.routeTraces.length = 0;
        this.flushUsageLedgerSync();
        this.flushTracesSync();
        this.ipcBus.broadcast({ type: "usage:ledger", payload: this.usageLedger });
        return this.usageLedger;
      },

      "settings.get": () => this.workspace.getPublicSettings(),
      "settings.update": async ({ patch }) => {
        this.workspace.updateSettings(patch);
        if (patch.routing) {
          await this.syncRouterToEngine();
        } else if (patch.projectOverrides) {
          await this.refreshSessionRouting();
        }
        if (patch.execution) {
          await this.pushExecutionPolicyToActiveSessions();
        }
        if (patch.pluginsRegistry?.localPluginDirs !== undefined) {
          await this.reloadExtensionsAndBroadcast();
        }
        if (patch.appearance) this.computerController?.refreshPresentation();
        if (patch.appearance?.theme) {
          this.windowState = { ...this.windowState, theme: resolveTheme(patch.appearance.theme) };
          saveWindowState(this.windowStatePath, this.windowState);
          this.applyThemeToWindow(resolveTheme(patch.appearance.theme));
        }
        if (patch.appearance?.zoomLevel !== undefined) {
          const nextZoom = clampZoomLevel(patch.appearance.zoomLevel);
          this.windowState = { ...this.windowState, zoomLevel: nextZoom };
          saveWindowState(this.windowStatePath, this.windowState);
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            this.mainWindow.webContents.setZoomLevel(nextZoom);
          }
          this.emitEvent({ type: "window:state", payload: this.getWindowInfo() });
        }
        if (
          patch.appearance?.browserDefaultViewport !== undefined ||
          patch.appearance?.browserDefaultWireframes !== undefined
        ) {
          this.browserController.applyDefaults({
            ...(patch.appearance.browserDefaultViewport
              ? { viewport: patch.appearance.browserDefaultViewport }
              : {}),
            ...(patch.appearance.browserDefaultWireframes !== undefined
              ? { showWireframes: patch.appearance.browserDefaultWireframes }
              : {}),
          });
        }
        if (patch.appearance?.appIcon) {
          this.applyAppIcon(patch.appearance.appIcon);
        }
        if (patch.appearance?.locale !== undefined) {
          this.refreshTrayContextMenu();
        }
        if (patch.appearance?.keepAwake !== undefined) {
          this.syncPowerSaveBlocker();
        }
        return this.workspace.getPublicSettings();
      },
      "settings.getEffective": ({ projectId }) =>
        this.workspace.getEffectiveProjectSettings(projectId),
      "settings.updateProjectOverride": async ({ override }) => {
        this.workspace.updateProjectOverride(override);
        await this.refreshSessionRouting();
        await this.pushExecutionPolicyToActiveSessions();
        return this.workspace.getPublicSettings();
      },
      "settings.resetProjectOverride": async ({ projectId }) => {
        this.workspace.resetProjectOverride(projectId);
        await this.refreshSessionRouting();
        await this.pushExecutionPolicyToActiveSessions();
        return this.workspace.getPublicSettings();
      },

      "swarm.updateMemberModels": async ({ sessionId, updates }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const remoteId = await this.ensureRemoteSession(rec);
        if (!remoteId) throw new Error("Swarm session unavailable.");
        const owner = this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId).sessionId;
        if (owner && owner !== sessionId) throw new Error("Swarm session changed.");
        await this.sidecar.request("swarm.updateMemberModels", { sessionId: remoteId, updates });
        return this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId);
      },
      "swarm.resume": async ({ sessionId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        while (rec.pendingModelUpdate) await rec.pendingModelUpdate;
        // The paused notification can reach the UI before session.abort settles.
        if (rec.stoppingTurn) await rec.stoppingTurn;
        if (this.sessions.get(sessionId) !== rec) throw new Error("Swarm session changed.");
        const saved = this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId);
        if (saved.sessionId !== sessionId || !saved.paused) throw new Error("No paused swarm in this session.");
        const remoteId = rec.remoteSessionId ?? await this.ensureRemoteSession(rec);
        if (!remoteId || rec.remoteSessionId !== remoteId) throw new Error("Swarm session unavailable.");
        requireInteractiveTurn(sessionId);
        if (rec.swarmResume || rec.activeAssistantMsgId || rec.activeRunToken || rec.compacting ||
            rec.summary.archived || rec.summary.status === "working" || rec.summary.status === "waiting") {
          throw new Error("Session is busy.");
        }
        const pending: NonNullable<MainSessionRecord["swarmResume"]> = { remoteId };
        rec.swarmResume = pending;
        try {
          const ack = await this.sidecar.request<{ ok: boolean; sessionId?: string }>("swarm.resume", { sessionId: remoteId });
          if (!ack?.ok || (ack.sessionId !== undefined && ack.sessionId !== remoteId) || rec.remoteSessionId !== remoteId) {
            throw new Error("Could not resume this swarm.");
          }
          return this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId);
        } finally {
          if (!pending.token && rec.swarmResume === pending) delete rec.swarmResume;
        }
      },
      "swarm.discard": async ({ sessionId }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const saved = this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId);
        if (!saved.paused || saved.sessionId !== sessionId) throw new Error("No paused swarm in this session.");
        const remoteId = rec.remoteSessionId ?? await this.ensureRemoteSession(rec);
        if (!remoteId || rec.remoteSessionId !== remoteId) throw new Error("Swarm session unavailable.");
        const ack = await this.sidecar.request<{ ok: boolean; sessionId: string }>("swarm.discard", { sessionId: remoteId });
        if (!ack?.ok || ack.sessionId !== remoteId || rec.remoteSessionId !== remoteId) {
          throw new Error("The swarm did not confirm discarding its queue.");
        }
        return this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId);
      },
      "swarm.readBoard": ({ sessionId, ...request }) => {
        const rec = this.getSessionOrThrow(sessionId);
        const owner = this.resolveSwarmOverviewForCwd(rec.summary.cwd, sessionId).sessionId;
        if (owner && owner !== sessionId) throw new Error("Swarm session changed.");
        const dispatch = rec.swarmDispatch;
        if (dispatch && dispatch.remoteId === rec.remoteSessionId) {
          return this.workspace.readSwarmBoard(rec.summary.cwd, request, dispatch.scope);
        }
        const stored = this.storedSwarm(rec);
        if (!stored) return { messages: [], total: 0, raw: "" };
        return this.workspace.readSwarmBoard(rec.summary.cwd, request, stored.scope);
      },
      "swarm.getOverview": ({ cwd, sessionId }) => this.resolveSwarmOverviewForCwd(cwd, sessionId),

      "tasks.list": () => [...this.backgroundTasks],
      "tasks.sendInput": async ({ taskId, input }) => {
        const task = this.backgroundTasks.find((t) => t.id === taskId);
        if (task?.source !== "command" || task.status !== "running" ||
            this.sidecar.getStatus().state !== "ready") return { ok: false };
        const res = await this.sidecar
          .request<{ readonly ok: boolean }>("tasks.sendInput", { taskId, input, sessionId: task.sessionId })
          .catch(() => undefined);
        return { ok: res?.ok === true };
      },
      "tasks.kill": async ({ taskId }) => {
        const task = this.backgroundTasks.find((t) => t.id === taskId);
        if (task?.status !== "running") return { ok: false };
        if (task.source === "scheduler") {
          return { ok: (await this.scheduledStops.get(taskId)?.()) ?? false };
        }
        if (this.sidecar.getStatus().state !== "ready") return { ok: false };
        const res = await this.sidecar
          .request<{ readonly ok: boolean }>("tasks.kill", { taskId, sessionId: task.sessionId })
          .catch(() => undefined);
        if (res?.ok !== true) return { ok: false };
        // A notification may already have settled the row or moved it during the request.
        const idx = this.backgroundTasks.findIndex((t) => t.id === taskId);
        const current = this.backgroundTasks[idx];
        if (current?.status === "running" && current.sessionId === task.sessionId) {
          const updated: BackgroundTaskItem = { ...current, status: "stopped", finishedAt: Date.now() };
          this.backgroundTasks[idx] = updated;
          this.emitEvent({ type: "task:updated", payload: updated });
        }
        return { ok: true };
      },

      "scheduled.list": () => this.workspace.listScheduledTasks(),
      "scheduled.create": (input) => this.workspace.createScheduledTask(input),
      "scheduled.toggle": ({ id, enabled }) => this.workspace.toggleScheduledTask(id, enabled),
      "scheduled.update": ({ id, ...patch }) => this.workspace.updateScheduledTask(id, patch),
      "scheduled.runNow": async ({ id }) => {
        const task = await this.executeScheduledTaskById(id);
        return { ok: true, task };
      },
      "scheduled.delete": ({ id }) => ({ ok: this.workspace.deleteScheduledTask(id) }),

      "plugins.list": ({ cwd }) => this.workspace.listPlugins(cwd),
      "plugins.openSourceDirectory": async ({ id, cwd }) => {
        const plugin = this.workspace.listPlugins(cwd).find((entry) => entry.id === id);
        return { ok: await openPluginDirectory(plugin, (dir) => shell.openPath(dir)) };
      },
      "plugins.syncMarketplace": ({ registryUrl, includeCommunity }) =>
        this.workspace.syncMarketplaceRegistry(registryUrl, {
          ...(includeCommunity !== undefined ? { includeCommunity } : {}),
        }),
      "plugins.discoverCommunity": ({ topic }) =>
        this.workspace.discoverCommunityTopicPlugins(topic),
      "plugins.toggle": async ({ id, enabled, cwd }) => {
        const toggled = this.workspace.togglePlugin(id, enabled, cwd);
        await this.reloadExtensionsAndBroadcast(cwd, true, toggled.category === "mcp");
        return toggled;
      },
      "plugins.uninstall": async ({ id, cwd }) => {
        const mcp = this.workspace.listPlugins(cwd).some((item) => item.id === id && item.category === "mcp");
        const updated = this.workspace.uninstallPlugin(id, cwd);
        await this.reloadExtensionsAndBroadcast(cwd, true, mcp);
        return updated;
      },
      "plugins.installLocal": async ({ path: pluginPath, kind }) => {
        const installed = this.workspace.installLocalPlugin(pluginPath, kind);
        await this.reloadExtensionsAndBroadcast(undefined, false, installed.category === "mcp");
        return installed;
      },
      "plugins.installRemote": async (params) => {
        const installed = await this.workspace.installRemotePlugin(params);
        await this.reloadExtensionsAndBroadcast(undefined, false, installed.category === "mcp");
        return installed;
      },
      "plugins.pickPath": async ({ kind }) => {
        const properties: Array<"openFile" | "openDirectory"> =
          kind === "mcp"
            ? ["openFile"]
            : kind === "plugin"
              ? ["openDirectory", "openFile"]
              : ["openDirectory", "openFile"];
        const filters =
          kind === "mcp"
            ? [{ name: "MCP JSON", extensions: ["json"] }]
            : undefined;
        const dialogOpts: Electron.OpenDialogOptions = {
          properties,
          ...(filters ? { filters } : {}),
        };
        const res = this.mainWindow
          ? await dialog.showOpenDialog(this.mainWindow, dialogOpts)
          : await dialog.showOpenDialog(dialogOpts);
        if (res.canceled || res.filePaths.length === 0) {
          return { path: null };
        }
        return { path: res.filePaths[0] ?? null };
      },
      "plugins.listSettingsPages": async ({ cwd }) => {
        const revision = this.pluginRevision;
        const fullSettings = this.workspace.getSettings();
        const providers = fullSettings.routing.endpoints.map((ep) => ({
          id: ep.id,
          name: ep.label?.trim() || ep.id,
          ...(ep.providerLabel?.trim() ? { providerLabel: ep.providerLabel.trim() } : {}),
          model: ep.model,
          protocol: ep.dialect,
          ...(ep.baseUrl ? { baseUrl: ep.baseUrl } : {}),
          enabled: ep.enabled !== false,
        }));
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const effectiveCwd =
          cwd ?? activeRec?.summary.cwd ?? this.workspace.listProjects()[0]?.path ?? process.cwd();
        if (this.sidecar.getStatus().state !== "ready") {
          return { pages: [], providers };
        }
        try {
          const res = await this.sidecar.request<{
            readonly pages?: readonly import("../shared/contracts.js").PluginSettingsPageContract[];
          }>("plugins.listSettingsPages", {
            cwd: effectiveCwd,
            extensionsDir: this.workspace.getExtensionsDir(),
            disabledCapabilities: this.workspace.getDisabledPluginIds(),
            localPluginDirs: fullSettings.pluginsRegistry.localPluginDirs,
          });
          const disabled = new Set(this.workspace.getDisabledPluginIds());
          return { pages: revision === this.pluginRevision && !this.pluginReloads
            ? (res.pages ?? []).filter((page) => !pluginDisabled(disabled, page.pluginId)) : [], providers };
        } catch {
          return { pages: [], providers };
        }
      },
      "plugins.listComposerActions": async ({ sessionId, globalSidebar }) => {
        const revision = this.pluginRevision;
        if (this.pluginReloads || this.sidecar.getStatus().state !== "ready") {
          return { actions: [], slots: [], mascots: [] };
        }
        try {
          if (globalSidebar) {
            if (sessionId !== undefined) return { actions: [], slots: [], mascots: [] };
            const disabled = new Set(this.workspace.getDisabledPluginIds());
            const res = await this.sidecar.request<
              import("../shared/contracts.js").DesktopRpcMap["plugins.listComposerActions"]["result"]
            >("plugins.listComposerActions", {
              globalSidebar: true, extensionsDir: this.workspace.getExtensionsDir(),
              localPluginDirs: this.workspace.getSettings().pluginsRegistry.localPluginDirs,
              disabledCapabilities: [...disabled],
            });
            return enabledPluginUi({ revision, actions: [], slots: revision === this.pluginRevision
              ? res.slots?.filter((entry) => entry.slot?.startsWith("sidebar.")) ?? [] : [] }, disabled);
          }
          const target = await this.resolvePluginSession(sessionId);
          if (!target) return { actions: [], slots: [], mascots: [] };
          const res = await this.sidecar.request<
            import("../shared/contracts.js").DesktopRpcMap["plugins.listComposerActions"]["result"]
          >("plugins.listComposerActions", { sessionId: target.remoteId });
          if (revision !== this.pluginRevision || this.sessions.get(target.localId)?.remoteSessionId !== target.remoteId) {
            return { actions: [], slots: [], mascots: [] };
          }
          const snapshot = enabledPluginUi({
            actions: res.actions ?? [],
            slots: res.slots ?? [],
            mascots: res.mascots ?? [],
          }, new Set(this.workspace.getDisabledPluginIds()));
          return revision ? { ...snapshot, revision } : snapshot;
        } catch {
          return { actions: [], slots: [], mascots: [] };
        }
      },
      "plugins.invokeSidebarAction": async ({ sessionId, target, slotId, actionId, revision }) => {
        const noop = { action: "noop" } as const;
        if (this.pluginReloads || this.sidecar.getStatus().state !== "ready" || revision !== this.pluginRevision ||
            pluginDisabled(new Set(this.workspace.getDisabledPluginIds()), actionId.split(":")[0]!)) return noop;
        // Resolve only existing bindings. A menu click must never create or select a chat.
        const remoteId = sessionId ? this.sessions.get(sessionId)?.remoteSessionId : undefined;
        if (sessionId !== undefined && !remoteId) return noop;
        const slot = target.slot;
        const context = () => {
          if (target.slot === "sidebar.session.actions") {
            const rec = this.sessions.get(target.sessionId);
            if (!rec || (sessionId !== undefined && sessionId !== target.sessionId)) return;
            return { slot, slotId, sessionId: remoteId ?? target.sessionId, projectId: rec.summary.projectId, cwd: rec.summary.cwd };
          }
          if (target.slot === "sidebar.project.actions") {
            const project = this.workspace.listProjects().find((item) => item.id === target.projectId);
            if (!project) return;
            const bound = sessionId ? this.sessions.get(sessionId)?.summary : undefined;
            if (sessionId && (bound?.projectId !== project.id || bound.cwd !== project.path)) return;
            return { slot, slotId, projectId: project.id, cwd: project.path };
          }
          if (slot === "sidebar.navigation" || slot === "sidebar.footer") return { slot, slotId };
        };
        const sidebar = context();
        if (!sidebar) return noop;
        try {
          const result = await this.sidecar.request<
            import("../shared/contracts.js").DesktopRpcMap["plugins.invokeSidebarAction"]["result"]
          >("plugins.invokeSidebarAction", { actionId, sidebar, ...(remoteId ? { sessionId: remoteId } : {}) });
          if (revision !== this.pluginRevision || (sessionId && this.sessions.get(sessionId)?.remoteSessionId !== remoteId) ||
              !context()) return noop;
          return result.action === "openPanel" || result.action === "closePanel" || result.action === "noop" ? result : noop;
        } catch {
          return noop;
        }
      },
      "plugins.invokeComposerAction": async ({ sessionId, actionId, draft, revision = 0 }) => {
        if (this.pluginReloads || revision !== this.pluginRevision ||
          pluginDisabled(new Set(this.workspace.getDisabledPluginIds()), actionId.split(":")[0]!)) {
          return { action: "noop" };
        }
        if (this.sidecar.getStatus().state !== "ready") {
          return { action: "noop", notice: "Sidecar is not ready." };
        }
        try {
          const target = await this.resolvePluginSession(sessionId);
          if (!target || (draft.sessionId !== undefined && draft.sessionId !== target.localId)) {
            return { action: "noop", notice: "No matching draft session." };
          }
          if (revision !== this.pluginRevision) return { action: "noop" };
          // Plugins compare draft.sessionId to session.getInfo().id. The editor uses the local ID.
          const result = await this.sidecar.request<
            import("../shared/contracts.js").DesktopRpcMap["plugins.invokeComposerAction"]["result"]
          >("plugins.invokeComposerAction", {
            sessionId: target.remoteId,
            actionId,
            draft: { ...draft, sessionId: target.remoteId },
          });
          if (this.sessions.get(target.localId)?.remoteSessionId !== target.remoteId) {
            return { action: "noop", notice: "Draft session changed." };
          }
          if (revision !== this.pluginRevision) return { action: "noop" };
          if (result.expectedSessionId === undefined) return result;
          if (result.expectedSessionId !== target.remoteId) {
            return { action: "noop", notice: "Draft session changed." };
          }
          return { ...result, expectedSessionId: target.localId };
        } catch (err) {
          return {
            action: "noop",
            notice: err instanceof Error ? err.message : String(err),
          };
        }
      },
      "plugin.rpcCall": async ({ pluginId, method, payload, sessionId, globalSidebar }) => {
        const revision = this.pluginRevision;
        if (this.pluginReloads || pluginDisabled(new Set(this.workspace.getDisabledPluginIds()), pluginId)) {
          return { ok: false };
        }
        if (this.sidecar.getStatus().state !== "ready") {
          return { ok: false, error: "Sidecar is not ready." };
        }
        try {
          if (globalSidebar && sessionId !== undefined) return { ok: false };
          const target = globalSidebar ? undefined : await this.resolvePluginSession(sessionId);
          if (!globalSidebar && !target) return { ok: false, error: "No matching session." };
          if (revision !== this.pluginRevision) return { ok: false };
          const res = await this.sidecar.request<{
            readonly ok?: boolean;
            readonly result?: unknown;
            readonly value?: unknown;
            readonly error?: string;
          }>("plugin.rpcCall", {
            pluginId,
            method,
            ...(payload !== undefined ? { payload } : {}),
            ...(target ? { sessionId: target.remoteId } : { globalSidebar: true }),
          });
          if (revision !== this.pluginRevision || (target && this.sessions.get(target.localId)?.remoteSessionId !== target.remoteId)) {
            return { ok: false };
          }
          const val = res?.result !== undefined ? res.result : res?.value;
          return {
            ok: Boolean(res?.ok),
            ...(val !== undefined ? { value: val, result: val } : {}),
            ...(res?.error ? { error: res.error } : {}),
          };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      },
      "plugins.getConfig": async ({ pluginId }) => {
        if (this.sidecar.getStatus().state === "ready") {
          try {
            return await this.sidecar.request<{
              readonly pluginId: string;
              readonly config: Readonly<Record<string, unknown>>;
            }>("plugins.getConfig", { pluginId });
          } catch {
            // Fall through to local file read
          }
        }
        return { pluginId, config: {} };
      },
      "plugins.setConfig": async ({ pluginId, patch }) => {
        if (this.sidecar.getStatus().state === "ready") {
          return await this.sidecar.request<{
            readonly ok: boolean;
            readonly pluginId: string;
            readonly config: Readonly<Record<string, unknown>>;
          }>("plugins.setConfig", { pluginId, patch });
        }
        return { ok: false, pluginId, config: patch };
      },
      "plugins.readExtensionSource": ({ id, cwd, forMcpEdit }) => {
        if (id.startsWith("local.skill.workspace.")) this.requireSkillProject(cwd);
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const effectiveCwd =
          cwd ?? activeRec?.summary.cwd ?? this.workspace.listProjects()[0]?.path ?? process.cwd();
        const snap = this.workspace.readExtensionSource(id, effectiveCwd);
        if (snap.kind !== "mcp" || forMcpEdit === true) return snap;
        // Passive source previews must not contain headers, arguments, URLs or environment values.
        return { ...snap, sourceText: snap.mcpServerName ?? "MCP", mcpServerSpec: undefined };
      },
      "plugins.saveSkill": (input) => {
        if (input.scope === "workspace" || input.edit?.scope === "workspace") this.requireSkillProject(input.cwd);
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const effectiveCwd =
          input.cwd ??
          activeRec?.summary.cwd ??
          this.workspace.listProjects()[0]?.path ??
          process.cwd();
        const saved = this.workspace.saveCustomSkill({ ...input, cwd: effectiveCwd });
        void this.reloadExtensionsAndBroadcast(effectiveCwd, true).catch(() => undefined);
        return saved;
      },
      "mcp.saveServer": (input) => {
        if (input.trusted !== true) throw new Error("Confirm trust in this MCP server before saving.");
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const effectiveCwd =
          input.cwd ??
          activeRec?.summary.cwd ??
          this.workspace.listProjects()[0]?.path ??
          process.cwd();
        const saved = this.workspace.saveMcpServer({ ...input, cwd: effectiveCwd });
        void this.reloadExtensionsAndBroadcast(effectiveCwd, true, true).catch(() => undefined);
        return saved;
      },
      "mcp.cancelTest": ({ requestId }) => ({ ok: this.workspace.cancelMcpTest(requestId) }),
      "mcp.testServer": (input) => {
        if (input.trusted !== true) throw new Error("Confirm trust in this MCP server before testing.");
        const activeRec = this.activeSessionId
          ? (this.sessions.get(this.activeSessionId) ?? null)
          : null;
        const effectiveCwd =
          input.cwd ??
          activeRec?.summary.cwd ??
          this.workspace.listProjects()[0]?.path ??
          process.cwd();
        return this.workspace.testMcpServer({ ...input, cwd: effectiveCwd });
      },

      "terminal.create": (params) => this.terminals.create(params),
      "terminal.list": () => this.terminals.list(),
      "terminal.getScrollback": ({ terminalId, maxChars }) =>
        this.terminals.getScrollbackSnapshot(terminalId, maxChars),
      "terminal.write": ({ terminalId, data }) => ({
        ok: this.terminals.write(terminalId, data),
      }),
      "terminal.resize": ({ terminalId, cols, rows }) => ({
        ok: this.terminals.resize(terminalId, cols, rows),
      }),
      "terminal.kill": ({ terminalId }) => ({ ok: this.terminals.kill(terminalId) }),

      "pluginView.open": (input) => this.pluginViews.open(input),
      "pluginView.attach": ({ viewId, bounds }) => this.pluginViews.attach(viewId, bounds),
      "pluginView.detach": ({ viewId }) => ({ ok: this.pluginViews.detach(viewId) }),
      "pluginView.send": ({ viewId, payload }) => ({ ok: this.pluginViews.send(viewId, payload) }),
      "pluginView.close": ({ viewId }) => ({ ok: this.pluginViews.close(viewId) }),

      "shell.openExternal": async ({ url }) => {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          throw new Error(`Blocked external URL protocol: ${parsed.protocol}`);
        }
        await shell.openExternal(parsed.toString());
        return { ok: true };
      },

      "clipboard.writeText": ({ text }) => {
        clipboard.writeText(String(text ?? ""));
        return { ok: true };
      },

      "updater.getState": () => this.updater.getState(),
      "updater.setChannel": ({ channel }) => this.updater.setChannel(channel),
      "updater.check": ({ channel }) => this.updater.checkForUpdates(channel),
      "updater.download": () => this.updater.downloadUpdate(),
      "updater.install": () => this.updater.applyUpdateAndRestart(),
      "updater.rollbackRuntime": async ({ reason }) => {
        const res = this.updater.rollbackRuntime(reason);
        this.sidecar.setCliBinPath(this.runtimeManager.getActiveEntryPath());
        this.routerConfigured = false;
        await this.sidecar.restart();
        await this.syncRouterToEngine();
        return res;
      },
      "updater.exportDiagnostics": ({ targetPath }) =>
        this.updater.exportDiagnostics(targetPath),
    };
    return handlers;
  }

  private registerIpcHandlers(): void {
    ipcMain.handle(DESKTOP_IPC_CHANNELS.RPC, (event, envelope: unknown) =>
      this.ipcBus.handleRpcInvoke(event.senderFrame?.url, envelope),
    );
    ipcMain.handle(DESKTOP_IPC_CHANNELS.WINDOW, (event, request: unknown) =>
      this.ipcBus.handleWindowInvoke(event.senderFrame?.url, request),
    );
  }

  private resolveAppIconFile(
    iconId: AppIconId = "portrait-light",
    kind: "window" | "dock" | "tray" = "window",
  ): string | null {
    const safeId: AppIconId =
      iconId === "portrait-light" ||
      iconId === "starflower-dark" ||
      iconId === "starflower-light"
        ? iconId
        : "portrait-light";

    const fileName =
      kind === "tray"
        ? `${safeId}-tray.png`
        : kind === "dock" && process.platform === "darwin"
          ? `${safeId}-mac.png`
          : kind === "window" && process.platform === "win32"
            ? `${safeId}.ico`
            : `${safeId}.png`;

    const fallbackName =
      kind === "tray"
        ? "tray.png"
        : kind === "dock" && process.platform === "darwin"
          ? "icon-mac.png"
          : kind === "window" && process.platform === "win32"
            ? "icon.ico"
            : "icon.png";

    const candidates = [
      path.join(process.resourcesPath ?? "", "icons", fileName),
      path.resolve(currentDir, "../../build/icons", fileName),
      path.resolve(currentDir, "../../../build/icons", fileName),
      path.join(process.resourcesPath ?? "", "icons", fallbackName),
      path.resolve(currentDir, "../../build", fallbackName),
      path.resolve(currentDir, "../../../build", fallbackName),
    ];

    return candidates.find((p) => fs.existsSync(p)) ?? null;
  }

  private applyAppIcon(iconId?: AppIconId): void {
    const targetId = iconId ?? this.workspace.getSettings().appearance.appIcon ?? "portrait-light";

    const winPath = this.resolveAppIconFile(targetId, "window");
    if (winPath && this.mainWindow && !this.mainWindow.isDestroyed()) {
      try {
        const img = nativeImage.createFromPath(winPath);
        if (!img.isEmpty()) {
          this.mainWindow.setIcon(img);
        }
      } catch {
        // Ignore platform window icon errors gracefully
      }
    }

    if (process.platform === "darwin" && app.dock) {
      const dockPath = this.resolveAppIconFile(targetId, "dock");
      if (dockPath) {
        try {
          const dockImg = nativeImage.createFromPath(dockPath);
          if (!dockImg.isEmpty()) {
            app.dock.setIcon(dockImg);
          }
        } catch {
          // Ignore dock icon errors
        }
      }
    }

    const trayPath = this.resolveAppIconFile(targetId, "tray");
    if (trayPath && this.tray && !this.tray.isDestroyed()) {
      try {
        const trayImg = nativeImage.createFromPath(trayPath);
        if (!trayImg.isEmpty()) {
          this.tray.setImage(trayImg);
        }
      } catch {
        // Ignore tray image errors
      }
    }
  }

  private isZhUi(): boolean {
    const uiLocale = this.workspace.getSettings().appearance.locale;
    return (
      uiLocale === "zh-CN" ||
      uiLocale === "zh-TW" ||
      ((!uiLocale || uiLocale === "system") &&
        app.getLocale().toLowerCase().startsWith("zh"))
    );
  }

  private focusMainWindow(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      this.createMainWindow();
    }
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) {
      win.restore();
    }
    win.show();
    if (process.platform === "win32") {
      win.setAlwaysOnTop(true);
      win.focus();
      win.moveTop();
      win.setAlwaysOnTop(false);
    } else {
      win.focus();
    }
  }

  private closeActiveContextMenu(): void {
    const cur = this.activeContextMenu;
    if (!cur) return;
    this.activeContextMenu = null;
    if (!cur.window.isDestroyed()) {
      try {
        cur.menu.closePopup(cur.window);
      } catch {
        // Ignore already-closed menu
      }
    }
  }

  private installNativeContextMenu(win: BrowserWindow): void {
    const wc = win.webContents;
    const isInternalScheme = (rawUrl: string): boolean => {
      const lower = rawUrl.trim().toLowerCase();
      return (
        !lower ||
        lower.startsWith(`${MEDIA_VIEW_PROTOCOL}:`) ||
        lower.startsWith(`${PLUGIN_VIEW_PROTOCOL}:`) ||
        lower.startsWith("file:") ||
        lower.startsWith("blob:") ||
        lower.startsWith("data:") ||
        lower === "about:blank" ||
        lower === "about:blank#blocked"
      );
    };

    const handleBlur = () => {
      if (win.isFocused()) this.closeActiveContextMenu();
    };
    wc.on("blur", handleBlur);
    win.once("closed", () => this.closeActiveContextMenu());

    wc.on("context-menu", (_event, params) => {
      if (win.isDestroyed() || wc.isDestroyed()) return;
      const isZh = this.isZhUi();
      const menu = new Menu();
      let needsSep = false;
      const sep = () => {
        if (needsSep) {
          menu.append(new MenuItem({ type: "separator" }));
          needsSep = false;
        }
      };

      // 1. Spellcheck suggestions & Add to dictionary
      if (Array.isArray(params.dictionarySuggestions) && params.dictionarySuggestions.length > 0) {
        for (const suggestion of params.dictionarySuggestions) {
          menu.append(
            new MenuItem({
              label: suggestion,
              click: () => wc.replaceMisspelling(suggestion),
            }),
          );
          needsSep = true;
        }
      }
      if (params.misspelledWord) {
        sep();
        menu.append(
          new MenuItem({
            label: isZh ? "添加到词典" : "Add to dictionary",
            click: () => wc.session.addWordToSpellCheckerDictionary(params.misspelledWord),
          }),
        );
        needsSep = true;
      }

      // 2. External link actions
      if (params.linkURL && !isInternalScheme(params.linkURL)) {
        sep();
        try {
          const parsed = new URL(params.linkURL);
          if (
            (parsed.protocol === "http:" || parsed.protocol === "https:") &&
            parsed.username === "" &&
            parsed.password === ""
          ) {
            menu.append(
              new MenuItem({
                label: isZh ? "在默认浏览器中打开链接" : "Open Link in Default Browser",
                click: () => {
                  void shell.openExternal(parsed.toString()).catch(() => {});
                },
              }),
            );
          }
        } catch {
          // Malformed URL
        }
        menu.append(
          new MenuItem({
            label: isZh ? "复制链接地址" : "Copy Link Address",
            click: () => clipboard.writeText(params.linkURL),
          }),
        );
        needsSep = true;
      }

      // 3. Image / media actions
      const mediaKind =
        params.mediaType === "video" || params.mediaType === "audio"
          ? params.mediaType
          : params.hasImageContents
            ? "image"
            : null;
      const copyableImgUrl =
        params.hasImageContents && params.srcURL && !isInternalScheme(params.srcURL)
          ? params.srcURL
          : "";
      if (mediaKind || copyableImgUrl) {
        sep();
        if (mediaKind && params.srcURL) {
          const saveLabel =
            mediaKind === "video"
              ? isZh
                ? "视频另存为…"
                : "Save Video As…"
              : mediaKind === "audio"
                ? isZh
                  ? "音频另存为…"
                  : "Save Audio As…"
                : isZh
                  ? "图片另存为…"
                  : "Save Image As…";
          menu.append(
            new MenuItem({
              label: saveLabel,
              click: () => {
                void this.saveMediaUrlAs(win, params.srcURL, mediaKind);
              },
            }),
          );
        }
        if (params.hasImageContents) {
          menu.append(
            new MenuItem({
              label: isZh ? "复制图片" : "Copy Image",
              click: () => wc.copyImageAt(params.x, params.y),
            }),
          );
        }
        if (copyableImgUrl && !(params.isEditable && params.linkURL)) {
          menu.append(
            new MenuItem({
              label: isZh ? "复制图片地址" : "Copy Image Address",
              click: () => clipboard.writeText(copyableImgUrl),
            }),
          );
        }
        needsSep = true;
      }

      // 4. Undo / Redo (editable inputs when available)
      const { editFlags } = params;
      if (params.isEditable && (editFlags.canUndo || editFlags.canRedo)) {
        sep();
        menu.append(
          new MenuItem({
            label: isZh ? "撤销" : "Undo",
            accelerator: "CmdOrCtrl+Z",
            role: "undo",
            enabled: editFlags.canUndo,
          }),
        );
        menu.append(
          new MenuItem({
            label: isZh ? "重做" : "Redo",
            accelerator: process.platform === "darwin" ? "Cmd+Shift+Z" : "Ctrl+Y",
            role: "redo",
            enabled: editFlags.canRedo,
          }),
        );
        needsSep = true;
      }

      // 5. Cut / Copy / Paste (editable) or Copy (read-only selection)
      if (params.isEditable) {
        sep();
        menu.append(
          new MenuItem({
            label: isZh ? "剪切" : "Cut",
            accelerator: "CmdOrCtrl+X",
            role: "cut",
            enabled: editFlags.canCut,
          }),
        );
        menu.append(
          new MenuItem({
            label: isZh ? "复制" : "Copy",
            accelerator: "CmdOrCtrl+C",
            role: "copy",
            enabled: editFlags.canCopy,
          }),
        );
        menu.append(
          new MenuItem({
            label: isZh ? "粘贴" : "Paste",
            accelerator: "CmdOrCtrl+V",
            role: "paste",
            enabled: editFlags.canPaste,
          }),
        );
        needsSep = true;
      } else if (editFlags.canCopy || params.selectionText.trim().length > 0) {
        sep();
        menu.append(
          new MenuItem({
            label: isZh ? "复制" : "Copy",
            accelerator: "CmdOrCtrl+C",
            role: "copy",
            enabled: editFlags.canCopy,
          }),
        );
        needsSep = true;
      }

      // 6. Select All
      if (editFlags.canSelectAll) {
        sep();
        menu.append(
          new MenuItem({
            label: isZh ? "全选" : "Select All",
            accelerator: "CmdOrCtrl+A",
            role: "selectAll",
          }),
        );
        needsSep = true;
      }

      // 7. Inspect Element (non-packaged / DevTools enabled)
      if (!app.isPackaged || process.env["ZENSHI_DEVTOOLS"] === "1") {
        sep();
        menu.append(
          new MenuItem({
            label: isZh ? "检查元素" : "Inspect Element",
            click: () => {
              wc.inspectElement(params.x, params.y);
              if (wc.isDevToolsOpened()) {
                wc.devToolsWebContents?.focus();
              }
            },
          }),
        );
      }

      if (menu.items.length === 0) return;
      this.closeActiveContextMenu();
      this.activeContextMenu = { menu, window: win };
      menu.popup({
        window: win,
        callback: () => {
          if (this.activeContextMenu?.menu === menu) {
            this.activeContextMenu = null;
          }
        },
      });
    });
  }

  private async saveMediaUrlAs(
    win: BrowserWindow,
    srcUrl: string,
    kind: "image" | "video" | "audio",
  ): Promise<void> {
    try {
      let localSourcePath: string | null = null;
      if (srcUrl.startsWith(`${MEDIA_VIEW_PROTOCOL}://`)) {
        const u = new URL(srcUrl);
        const p = u.searchParams.get("path");
        if (p && path.isAbsolute(p) && fs.existsSync(p)) {
          localSourcePath = path.resolve(p);
        }
      }
      const defaultName = localSourcePath
        ? path.basename(localSourcePath)
        : kind === "video"
          ? "video.mp4"
          : kind === "audio"
            ? "audio.mp3"
            : "image.png";
      const picked = await dialog.showSaveDialog(win, { defaultPath: defaultName });
      if (picked.canceled || !picked.filePath) return;
      if (localSourcePath) {
        fs.copyFileSync(localSourcePath, picked.filePath);
        return;
      }
      const resp = await net.fetch(srcUrl);
      if (!resp.ok) return;
      const buf = Buffer.from(await resp.arrayBuffer());
      fs.writeFileSync(picked.filePath, buf);
    } catch {
      // Ignore save cancellation or I/O errors
    }
  }

  private dispatchMenuAction(
    action:
      | "open-settings"
      | "open-about"
      | "new-conversation"
      | "toggle-sidebar"
      | "toggle-aux"
      | "command-palette",
  ): void {
    this.focusMainWindow();
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return;
    if (win.webContents.isLoading()) {
      win.webContents.once("did-finish-load", () => {
        this.emitEvent({ type: "app:menuAction", payload: { action } });
      });
      return;
    }
    this.emitEvent({ type: "app:menuAction", payload: { action } });
  }

  private installMacApplicationMenu(): void {
    if (process.platform !== "darwin") return;
    try {
      const dispatchMenuAction = (
        action:
          | "open-settings"
          | "open-about"
          | "new-conversation"
          | "toggle-sidebar"
          | "toggle-aux"
          | "command-palette",
      ) => this.dispatchMenuAction(action);

      const template: Electron.MenuItemConstructorOptions[] = [
        {
          label: app.name || "Zenshi",
          submenu: [
            {
              label: "About Zenshi",
              click: () => dispatchMenuAction("open-about"),
            },
            {
              label: "Check for Updates…",
              click: () => {
                this.focusMainWindow();
                void this.updater.checkForUpdates().catch(() => undefined);
                this.emitEvent({ type: "app:menuAction", payload: { action: "open-about" } });
              },
            },
            { type: "separator" },
            {
              label: "Settings…",
              accelerator: "CommandOrControl+,",
              click: () => dispatchMenuAction("open-settings"),
            },
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            { role: "quit" },
          ],
        },
        {
          label: "File",
          submenu: [
            {
              label: "New Conversation",
              accelerator: "CommandOrControl+N",
              click: () => dispatchMenuAction("new-conversation"),
            },
            { type: "separator" },
            { role: "close" },
          ],
        },
        {
          label: "Edit",
          submenu: [
            { role: "undo" },
            { role: "redo" },
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "pasteAndMatchStyle" },
            { role: "delete" },
            { role: "selectAll" },
          ],
        },
        {
          label: "View",
          submenu: [
            {
              label: "Command Palette…",
              accelerator: "CommandOrControl+K",
              click: () => dispatchMenuAction("command-palette"),
            },
            {
              label: "Toggle Sidebar",
              accelerator: "CommandOrControl+B",
              click: () => dispatchMenuAction("toggle-sidebar"),
            },
            {
              label: "Toggle Side Panel",
              accelerator: "CommandOrControl+J",
              click: () => dispatchMenuAction("toggle-aux"),
            },
            { type: "separator" },
            { role: "reload" },
            { role: "forceReload" },
            { role: "toggleDevTools" },
            { type: "separator" },
            { role: "resetZoom" },
            { role: "zoomIn" },
            { role: "zoomOut" },
            { type: "separator" },
            { role: "togglefullscreen" },
          ],
        },
        {
          label: "Window",
          submenu: [
            { role: "minimize" },
            { role: "zoom" },
            { type: "separator" },
            { role: "front" },
          ],
        },
      ];

      Menu.setApplicationMenu(Menu.buildFromTemplate(template));
    } catch {
      // Ignore menu setup failure in headless test environments
    }
  }

  private refreshTrayContextMenu(): void {
    if (!this.tray || this.tray.isDestroyed()) return;
    const isZh = this.isZhUi();
    this.tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: isZh ? "显示 Zenshi" : "Show Zenshi",
          click: () => this.focusMainWindow(),
        },
        {
          label: isZh ? "新建对话" : "New Conversation",
          click: () => this.dispatchMenuAction("new-conversation"),
        },
        { type: "separator" },
        {
          label: isZh ? "设置…" : "Settings…",
          click: () => this.dispatchMenuAction("open-settings"),
        },
        {
          label: isZh ? "检查更新…" : "Check for Updates…",
          click: () => {
            this.dispatchMenuAction("open-about");
            void this.updater.checkForUpdates().catch(() => undefined);
          },
        },
        {
          label: isZh ? "关于 Zenshi" : "About Zenshi",
          click: () => this.dispatchMenuAction("open-about"),
        },
        { type: "separator" },
        {
          label: isZh ? "退出 Zenshi" : "Quit Zenshi",
          click: () => {
            this.markExplicitQuit();
            app.quit();
          },
        },
      ]),
    );
  }

  private ensureSystemTray(): void {
    if (this.tray) return;
    const activeIcon = this.workspace.getSettings().appearance.appIcon ?? "portrait-light";
    const trayPath = this.resolveAppIconFile(activeIcon, "tray");
    if (!trayPath) return;
    try {
      const img = nativeImage.createFromPath(trayPath);
      if (img.isEmpty()) return;
      const tray = new Tray(img);
      tray.setToolTip("Zenshi");
      this.tray = tray;
      this.refreshTrayContextMenu();
      tray.on("click", () => this.focusMainWindow());
    } catch {
      // Headless / CI environment without system tray support
    }
  }

  createMainWindow(): BrowserWindow {
    const displays = getDisplayWorkAreas();
    const bounds = clampWindowBoundsToDisplays(this.windowState, displays);
    const resolvedTheme = resolveTheme(this.windowState.theme);
    const bgHex = resolvedTheme === "dark" ? SURFACE_HEX.dark : SURFACE_HEX.light;

    const preloadPath = path.resolve(currentDir, "../preload/index.cjs");
    const activeAppIcon = this.workspace.getSettings().appearance.appIcon ?? "portrait-light";
    const initialIconPath = this.resolveAppIconFile(activeAppIcon, "window");

    const win = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT,
      show: false,
      backgroundColor: bgHex,
      ...(initialIconPath ? { icon: initialIconPath } : {}),
      titleBarStyle: "hidden",
      ...(process.platform === "darwin" ? { trafficLightPosition: { x: 12, y: 12 } } : {}),
      titleBarOverlay: false,
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webviewTag: true,
        webSecurity: true,
      },
    });

    this.mainWindow = win;
    let lastRendererCrashReloadAt = 0;
    win.webContents.on("render-process-gone", (_event, details) => {
      console.error(
        `[main] Renderer process gone (reason=${details.reason}, exitCode=${details.exitCode})`,
      );
      if (
        (details.reason === "crashed" || details.reason === "oom") &&
        !win.isDestroyed() &&
        !win.webContents.isDestroyed()
      ) {
        const now = Date.now();
        if (now - lastRendererCrashReloadAt >= 30_000) {
          lastRendererCrashReloadAt = now;
          console.warn("[main] Reloading main window after renderer crash.");
          win.webContents.reload();
        } else {
          console.warn("[main] Skipping automatic reload after repeated renderer crash.");
        }
      }
    });
    // Enforce strict sandbox isolation on embedded built-in browser <webview> tags
    win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
      delete (webPreferences as { preload?: string }).preload;
      delete (webPreferences as { preloadURL?: string }).preloadURL;
      webPreferences.nodeIntegration = false;
      webPreferences.nodeIntegrationInWorker = false;
      webPreferences.contextIsolation = true;
      webPreferences.sandbox = true;
      webPreferences.webSecurity = true;
      webPreferences.allowRunningInsecureContent = false;
      webPreferences.partition = "persist:zenshi-browser";
      const src = String(params["src"] ?? "").trim();
      if (src && src !== "about:blank" && !/^https?:\/\//i.test(src)) {
        event.preventDefault();
      }
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") {
          void shell.openExternal(parsed.toString());
        }
      } catch {
        // Block malformed popups
      }
      return { action: "deny" };
    });
    this.installNativeContextMenu(win);
    const fgHex = resolvedTheme === "dark" ? SURFACE_HEX.darkFg : SURFACE_HEX.lightFg;
    const maskFileName = activeAppIcon.startsWith("starflower")
      ? "mask-starflower.png"
      : "mask-portrait.png";
    let maskDataUrl: string | undefined;
    for (const candidate of [
      path.resolve(currentDir, "../../build/icons", maskFileName),
      path.resolve(process.resourcesPath ?? "", "icons", maskFileName),
      path.resolve(process.resourcesPath ?? "", "build/icons", maskFileName),
    ]) {
      if (fs.existsSync(candidate)) {
        try {
          maskDataUrl = `data:image/png;base64,${fs.readFileSync(candidate).toString("base64")}`;
          break;
        } catch {
          // Optional fallback to SVG emblem in overlay
        }
      }
    }

    attachStartupLoadingOverlay(win, {
      foregroundHex: fgHex,
      backgroundHex: bgHex,
      ...(maskDataUrl ? { maskDataUrl } : {}),
      drawWindowControls: process.platform !== "darwin",
      minDisplayMs: 480,
    });

    const detachSink = this.ipcBus.attachSink({
      send: (channel, event) => win.webContents.send(channel, event),
      isDestroyed: () => win.isDestroyed() || win.webContents.isDestroyed(),
    });

    // Show window immediately once created so the pulsing startup emblem overlay greets the user without delay
    win.webContents.setZoomLevel(clampZoomLevel(this.windowState.zoomLevel));
    if (this.windowState.isMaximized) {
      win.maximize();
    }
    if (this.windowState.isFullScreen) {
      win.setFullScreen(true);
    }
    win.show();

    const persistBounds = (): void => {
      if (win.isDestroyed()) return;
      const isMax = win.isMaximized();
      const isFull = win.isFullScreen();
      if (!isMax && !isFull) {
        const b = win.getBounds();
        this.windowState = {
          ...this.windowState,
          x: b.x,
          y: b.y,
          width: b.width,
          height: b.height,
          isMaximized: false,
          isFullScreen: false,
        };
      } else {
        this.windowState = {
          ...this.windowState,
          isMaximized: isMax,
          isFullScreen: isFull,
        };
      }
      saveWindowState(this.windowStatePath, this.windowState);
    };

    win.on("resize", persistBounds);
    win.on("move", persistBounds);
    win.on("move", () => this.computerController.refreshAppDisplay());
    win.on("maximize", () => {
      persistBounds();
      this.emitEvent({ type: "window:state", payload: this.getWindowInfo() });
    });
    win.on("unmaximize", () => {
      persistBounds();
      this.emitEvent({ type: "window:state", payload: this.getWindowInfo() });
    });
    win.on("close", (event) => {
      persistBounds();
      if (
        !this.isExplicitlyQuitting &&
        this.isBackgroundRunEnabled() &&
        this.tray &&
        !this.tray.isDestroyed()
      ) {
        event.preventDefault();
        if (win.isFullScreen()) {
          win.setFullScreen(false);
        }
        win.hide();
        try {
          this.tray.setToolTip(
            this.hasActiveBackgroundWork() ? "Zenshi (Active background session)" : "Zenshi",
          );
        } catch {
          // Ignore tray tooltip update failure
        }
      }
    });
    win.on("closed", () => {
      detachSink();
      if (this.mainWindow === win) {
        this.mainWindow = null;
      }
    });

    const devUrl = process.env["ELECTRON_RENDERER_URL"];
    if (devUrl) {
      const target = new URL(devUrl);
      target.searchParams.set("hostTheme", resolvedTheme);
      void win.loadURL(target.toString());
    } else {
      const htmlPath = path.resolve(currentDir, "../renderer/index.html");
      void win.loadFile(htmlPath, { query: { hostTheme: resolvedTheme } });
    }

    return win;
  }

  private async executeScheduledTaskById(id: string): Promise<ScheduledTaskItem> {
    const found = this.workspace.listScheduledTasks().find((t) => t.id === id);
    if (!found) {
      throw new Error(`Unknown scheduled task "${id}".`);
    }
    if (this.runningScheduledIds.has(id)) {
      return found;
    }

    const project = found.projectId
      ? this.workspace.listProjects().find((p) => p.id === found.projectId)
      : this.workspace.listProjects()[0];
    const cwd = project?.path ?? this.resolveScratchDir();
    const bgId = `sched-run-${crypto.randomUUID()}`;
    const bgItem: BackgroundTaskItem = {
      id: bgId,
      title: `[Schedule] ${found.name}`,
      command: found.prompt,
      cwd,
      status: "running",
      startedAt: Date.now(),
      logLines: [`[${new Date().toISOString()}] Triggered scheduled prompt: ${found.prompt}`],
      source: "scheduler",
      scheduledTaskId: found.id,
    };
    let tempRemoteSessionId: string | undefined;
    let stopping: Promise<boolean> | undefined;
    let result: ScheduledTaskItem | undefined;
    const finish = (status: "done" | "failed" | "stopped", lines: string[] = []): ScheduledTaskItem => {
      if (result) return result;
      this.scheduledStops.delete(bgId);
      const finishedAt = Date.now();
      const row: BackgroundTaskItem = {
        ...bgItem, status, finishedAt,
        ...(status === "stopped" ? {} : { exitCode: status === "done" ? 0 : 1 }),
        logLines: [...bgItem.logLines, ...lines],
      };
      const idx = this.backgroundTasks.findIndex((b) => b.id === bgId);
      if (idx >= 0) this.backgroundTasks[idx] = row;
      this.persistScheduledRunsHistory();
      this.emitEvent({ type: "task:updated", payload: row });
      // Deleting the schedule mid-run must not recreate it or change the terminal row.
      result = found;
      if (this.workspace.listScheduledTasks().some((task) => task.id === id)) {
        result = this.workspace.recordScheduledTaskExecution(id, status === "done" ? "success" : status, finishedAt);
        this.emitEvent({ type: "scheduled:updated", payload: result });
      }
      return result;
    };
    const stop = async (): Promise<boolean> => {
      if (tempRemoteSessionId) {
        if (this.sidecar.getStatus().state !== "ready") return false;
        const ack = await this.sidecar.request<{ ok: boolean; idle?: boolean; sessionId?: string }>(
          "session.abort", { sessionId: tempRemoteSessionId, scheduledRunId: bgId },
        ).catch(() => undefined);
        if (ack?.ok !== true || ack.idle === false ||
            (ack.sessionId !== undefined && ack.sessionId !== tempRemoteSessionId)) return false;
      }
      // During warm-up the local guard below can still prevent dispatch entirely.
      finish("stopped");
      return true;
    };
    this.runningScheduledIds.add(id);
    this.scheduledStops.set(bgId, () => stopping ??= stop().finally(() => { stopping = undefined; }));
    this.backgroundTasks.unshift(bgItem);
    this.emitEvent({ type: "task:updated", payload: bgItem });
    try {
      const routerState = buildEngineRouterPayload(this.workspace.getSettings().routing);
      if (this.sidecar.getStatus().state !== "ready" || !routerState.hasConfiguredEndpoint) {
        throw new Error(
          "No active model provider configured. Add a model API key in Settings -> Models.",
        );
      }

      if (!this.routerConfigured) await this.syncRouterToEngine();
      if (result) return result;
      const effective = this.workspace.getEffectiveProjectSettings(project?.id ?? "");
      const sessionFile = path.join(this.sessionsDir, `sched-${found.id}.jsonl`);
      const created = await this.sidecar.request<{ readonly sessionId: string }>(
        "session.create",
        {
          cwd,
          group: effective.activeRoutingGroupId,
          scheduledRunId: bgId,
          sessionFile,
          approvalPolicy: mapExecutionPolicyToApproval(effective.execution.policy),
          executionPolicy: effective.execution,
          disabledCapabilities: this.workspace.getDisabledPluginIds(),
          extensionsDir: this.workspace.getExtensionsDir(),
          enableSearchTools: true,
          enableWebTools: true,
          webOptions: buildEngineWebOptions(this.workspace.getSettings().webSearch),
          enableKnowledgeTools: true,
          autoMemory: this.workspace.getSettings().appearance.autoMemory !== false,
          autoCompact: this.workspace.getSettings().appearance.autoCompact !== false,
          enableOrchestrationTools: true,
          maxTurns: 100,
        },
      );
      if (typeof created.sessionId !== "string" || !created.sessionId.trim()) {
        throw new Error("Scheduled session unavailable.");
      }
      tempRemoteSessionId = created.sessionId;
      if (result) return result;
      const summary = await this.sidecar.request<{ readonly finalText?: string; readonly stopReason?: string }>(
        "session.prompt",
        {
          sessionId: tempRemoteSessionId,
          scheduledRunId: bgId,
          prompt: `[Scheduled Automation Trigger: ${found.name}]\n${found.prompt}`,
        },
      );
      // The prompt can settle before the abort reply. Only one outcome owns history.
      if (stopping) await stopping;
      if (summary.stopReason === "cancelled") return finish("stopped");
      const failed = summary.stopReason === "error";
      return finish(failed ? "failed" : "done", summary.finalText
        ? summary.finalText.split(/\r?\n/).slice(0, 60) : [failed ? "(failed)" : "(completed)"]);
    } catch (err) {
      if (stopping) await stopping;
      return finish("failed", [`Error: ${err instanceof Error ? err.message : String(err)}`]);
    } finally {
      this.scheduledStops.delete(bgId);
      if (tempRemoteSessionId && this.sidecar.getStatus().state === "ready") {
        await this.sidecar
          .request("session.dispose", { sessionId: tempRemoteSessionId, scheduledRunId: bgId })
          .catch(() => undefined);
      }
      this.runningScheduledIds.delete(id);
    }
  }

  private startScheduleSupervisor(): void {
    if (this.scheduleSupervisorTimer) return;
    this.scheduleSupervisorTimer = setInterval(() => {
      const due = this.workspace.listDueScheduledTasks(Date.now());
      for (const item of due) {
        if (!this.runningScheduledIds.has(item.id)) {
          void this.executeScheduledTaskById(item.id).catch(() => undefined);
        }
      }
    }, 15_000);
    this.scheduleSupervisorTimer.unref();
  }

  private quickEntryWindow: BrowserWindow | null = null;

  toggleQuickEntryWindow(): void {
    if (this.quickEntryWindow && !this.quickEntryWindow.isDestroyed()) {
      if (this.quickEntryWindow.isVisible()) {
        this.quickEntryWindow.hide();
        return;
      }
      const cursor = screen.getCursorScreenPoint();
      const display = screen.getDisplayNearestPoint(cursor);
      const x = Math.round(display.workArea.x + (display.workArea.width - 560) / 2);
      const y = Math.round(display.workArea.y + Math.min(200, display.workArea.height * 0.2));
      this.quickEntryWindow.setBounds({ x, y, width: 560, height: 112 });
      this.quickEntryWindow.show();
      this.quickEntryWindow.focus();
      return;
    }

    const resolvedTheme = resolveTheme(this.windowState.theme);
    const bgHex = resolvedTheme === "dark" ? SURFACE_HEX.dark : SURFACE_HEX.light;
    const preloadPath = path.resolve(currentDir, "../preload/index.cjs");
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const x = Math.round(display.workArea.x + (display.workArea.width - 560) / 2);
    const y = Math.round(display.workArea.y + Math.min(200, display.workArea.height * 0.2));

    const qWin = new BrowserWindow({
      x,
      y,
      width: 560,
      height: 112,
      frame: false,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      backgroundColor: bgHex,
      webPreferences: {
        preload: preloadPath,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    this.quickEntryWindow = qWin;
    qWin.on("blur", () => {
      if (!qWin.isDestroyed() && qWin.isVisible()) {
        qWin.hide();
      }
    });
    qWin.on("closed", () => {
      if (this.quickEntryWindow === qWin) {
        this.quickEntryWindow = null;
      }
    });
    qWin.once("ready-to-show", () => {
      if (!qWin.isDestroyed()) {
        qWin.show();
        qWin.focus();
      }
    });

    const devUrl = process.env["ELECTRON_RENDERER_URL"];
    if (devUrl) {
      const target = new URL(devUrl);
      target.searchParams.set("hostTheme", resolvedTheme);
      target.searchParams.set("quickEntry", "1");
      target.searchParams.set("skipOnboarding", "1");
      void qWin.loadURL(target.toString());
    } else {
      const htmlPath = path.resolve(currentDir, "../renderer/index.html");
      void qWin.loadFile(htmlPath, {
        query: { hostTheme: resolvedTheme, quickEntry: "1", skipOnboarding: "1" },
      });
    }
  }

  private registerQuickEntryShortcut(): void {
    if (process.env["ZENSHI_DISABLE_GLOBAL_SHORTCUTS"] === "1") return;
    const hotkey =
      this.workspace.getSettings().appearance.quickEntryHotkey?.trim() || "Alt+Space";
    try {
      globalShortcut.unregister(hotkey);
      globalShortcut.register(hotkey, () => {
        this.toggleQuickEntryWindow();
      });
    } catch {
      // Ignore shortcut registration collision with OS/other apps
    }
  }

  start(): void {
    try {
      electronSession.defaultSession.setPermissionCheckHandler((webContents, permission) => {
        if (permission === "media") {
          const url = webContents?.getURL() ?? "";
          return (
            url.startsWith("file://") ||
            url.startsWith("http://127.0.0.1") ||
            url.startsWith("http://localhost")
          );
        }
        return false;
      });
      electronSession.defaultSession.setPermissionRequestHandler(
        (webContents, permission, callback) => {
          if (permission === "media") {
            const url = webContents?.getURL() ?? "";
            const allowed =
              url.startsWith("file://") ||
              url.startsWith("http://127.0.0.1") ||
              url.startsWith("http://localhost");
            callback(allowed);
            return;
          }
          callback(false);
        },
      );
    } catch {
      // Ignore headless test session permission handler setup errors
    }
    this.registerIpcHandlers();
    this.sidecar.start();
    void this.syncRouterToEngine();
    this.syncPowerSaveBlocker();
    this.startScheduleSupervisor();
    this.createMainWindow();
    this.installMacApplicationMenu();
    this.ensureSystemTray();
    this.applyAppIcon();
    this.registerQuickEntryShortcut();

    const runAutoUpdateCycle = (): void => {
      if (this.workspace.getSettings().appearance.autoCheckUpdates === false) return;
      void this.updater
        .checkForUpdates()
        .then((next) => {
          if (
            next.status === "available" &&
            next.isPackaged &&
            this.workspace.getSettings().appearance.autoCheckUpdates !== false
          ) {
            return this.updater.downloadUpdate();
          }
          return next;
        })
        .catch(() => undefined);
    };

    if (
      this.workspace.getSettings().appearance.autoCheckUpdates !== false &&
      (app.isPackaged || Boolean(process.env["ZENSHI_UPDATE_FEED_URL"]?.trim()))
    ) {
      const timer = setTimeout(runAutoUpdateCycle, 3500);
      timer.unref();
      if (!this.periodicUpdateTimer) {
        this.periodicUpdateTimer = setInterval(runAutoUpdateCycle, 6 * 60 * 60 * 1000);
        this.periodicUpdateTimer.unref();
      }
    }

    nativeTheme.on("updated", () => {
      if (this.windowState.theme === "system") {
        this.applyThemeToWindow(resolveTheme("system"));
      }
    });
  }

  shutdownSyncCleanup(): void {
    this.peers.dispose();
    try {
      globalShortcut.unregisterAll();
    } catch {
      // Ignore if app was not ready
    }
    if (this.quickEntryWindow && !this.quickEntryWindow.isDestroyed()) {
      this.quickEntryWindow.destroy();
      this.quickEntryWindow = null;
    }
    this.flushSessionsIndexSync();
    this.flushTracesSync();
    this.flushUsageLedgerSync();
    this.flushArtifactsSync();
    this.devServers.dispose();
    this.computerController.dispose();
    this.browserController.dispose();
    this.pluginViews.disposeAll();
    this.terminals.killAll();
  }

  async shutdown(): Promise<void> {
    this.peers.dispose();
    try {
      globalShortcut.unregisterAll();
    } catch {
      // Ignore
    }
    if (this.quickEntryWindow && !this.quickEntryWindow.isDestroyed()) {
      this.quickEntryWindow.destroy();
      this.quickEntryWindow = null;
    }
    this.flushSessionsIndexSync();
    this.flushTracesSync();
    this.flushUsageLedgerSync();
    this.flushArtifactsSync();
    if (this.scheduleSupervisorTimer) {
      clearInterval(this.scheduleSupervisorTimer);
      this.scheduleSupervisorTimer = null;
    }
    for (const [id, entry] of this.pendingApprovals.entries()) {
      entry.resolve("decline");
      this.pendingApprovals.delete(id);
    }
    for (const [id, entry] of this.pendingQuestions.entries()) {
      entry.resolve({});
      this.pendingQuestions.delete(id);
    }
    this.devServers.dispose();
    this.computerController.dispose();
    this.browserController.dispose();
    this.pluginViews.disposeAll();
    this.terminals.killAll();
    if (this.tray && !this.tray.isDestroyed()) {
      this.tray.destroy();
      this.tray = null;
    }
    if (this.powerSaveBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(this.powerSaveBlockerId)) {
          powerSaveBlocker.stop(this.powerSaveBlockerId);
        }
      } catch {
        // Ignore
      }
      this.powerSaveBlockerId = null;
    }
    await this.sidecar.stop();
  }
}

app.setName("Zenshi");
const customUserDataDir = process.env["ZENSHI_USER_DATA_DIR"]?.trim();
if (customUserDataDir) {
  app.setPath("userData", path.resolve(customUserDataDir));
}

// Windows GPU hardware pipeline tuning with automatic crash circuit-breaker.
// Prevents Win11 25H2 / workstation drivers from being conservatively dropped
// into SwiftShader CPU software WebGL2, while automatically falling back to
// safe defaults if the GPU process ever crashes twice.
const GPU_GUARD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const gpuGuardPath = path.join(app.getPath("userData"), "gpu-guard.json");
interface GpuGuardState {
  crashes: number;
  safeMode: boolean;
  updatedAt: number;
}
const readGpuGuard = (): GpuGuardState => {
  try {
    if (!fs.existsSync(gpuGuardPath)) {
      return { crashes: 0, safeMode: false, updatedAt: Date.now() };
    }
    const parsed = JSON.parse(fs.readFileSync(gpuGuardPath, "utf8")) as Partial<GpuGuardState>;
    const updatedAt = typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now();
    if (Date.now() - updatedAt > GPU_GUARD_TTL_MS) {
      return { crashes: 0, safeMode: false, updatedAt: Date.now() };
    }
    return {
      crashes: typeof parsed.crashes === "number" ? parsed.crashes : 0,
      safeMode: parsed.safeMode === true,
      updatedAt,
    };
  } catch {
    return { crashes: 0, safeMode: false, updatedAt: Date.now() };
  }
};
const writeGpuGuard = (state: GpuGuardState): void => {
  try {
    fs.mkdirSync(path.dirname(gpuGuardPath), { recursive: true });
    fs.writeFileSync(gpuGuardPath, JSON.stringify(state), "utf8");
  } catch {
    // Ignore non-fatal guard persistence failure
  }
};

if (process.platform === "win32") {
  app.setAppUserModelId("dev.zenshi.desktop");
}

const initialGpuGuard = readGpuGuard();
const gpuSafeMode =
  process.env["ZENSHI_GPU_SAFE_MODE"] === "1" || initialGpuGuard.safeMode;
if (process.platform === "win32" && !gpuSafeMode) {
  app.commandLine.appendSwitch("ignore-gpu-blocklist");
  app.commandLine.appendSwitch("use-angle", "d3d11");
  app.commandLine.appendSwitch("enable-gpu-rasterization");
  app.commandLine.appendSwitch("enable-zero-copy");
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  let runtime: DesktopMainRuntime | null = null;
  let gpuCrashCountThisRun = initialGpuGuard.crashes;

  app.on("child-process-gone", (_event, details) => {
    if (details.type !== "GPU") return;
    if (details.reason === "clean-exit" || details.reason === "killed") return;
    gpuCrashCountThisRun += 1;
    writeGpuGuard({
      crashes: gpuCrashCountThisRun,
      safeMode: gpuCrashCountThisRun >= 2,
      updatedAt: Date.now(),
    });
  });

  app.on("second-instance", () => {
    const win = BrowserWindow.getAllWindows().find((win) => win.isFocusable());
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      if (!win.isVisible()) win.show();
      win.focus();
    } else if (runtime) {
      runtime.createMainWindow();
    }
  });

  void app.whenReady().then(() => {
    try {
      electronSession.defaultSession.protocol.handle(MEDIA_VIEW_PROTOCOL, (request) =>
        serveLocalMediaRequest(request),
      );
    } catch {
      // Ignore if already registered
    }
    runtime = new DesktopMainRuntime();
    runtime.start();

    if (!gpuSafeMode && initialGpuGuard.crashes > 0) {
      const healthyTimer = setTimeout(() => {
        if (gpuCrashCountThisRun === initialGpuGuard.crashes) {
          writeGpuGuard({ crashes: 0, safeMode: false, updatedAt: Date.now() });
        }
      }, 20_000);
      healthyTimer.unref();
    }

    app.on("activate", () => {
      const existing = BrowserWindow.getAllWindows().find((win) => win.isFocusable());
      if (existing && !existing.isDestroyed()) {
        if (!existing.isVisible()) existing.show();
        existing.focus();
      } else if (runtime) {
        runtime.createMainWindow();
      }
    });
  });

  app.on("before-quit", () => {
    runtime?.markExplicitQuit();
    void runtime?.shutdown();
  });

  process.once("exit", () => {
    try {
      runtime?.shutdownSyncCleanup();
    } catch {
      // Ignore exit cleanup error
    }
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin" && !runtime?.isBackgroundRunEnabled()) {
      app.quit();
    }
  });
}
