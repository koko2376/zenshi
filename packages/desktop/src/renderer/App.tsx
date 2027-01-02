import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { delegationDefault, eligibleGroups } from "./lib/delegation.js";
import { ArrowDown, ArrowUp, CornerDownLeft, Search, X } from "lucide-react";
import {
  appendSegmentTextDelta,
  appendSegmentThinkingDelta,
  appendSegmentToolCall,
  freezeTrailingThinkingSegment,
  resolveExecutionPresetPatch,
  type AppIconId,
  type AppUpdaterState,
  ApprovalDecisionType,
  ArtifactSummary,
  AuxPaneTabId,
  BackgroundTaskItem,
  BrowserSnapshotState,
  ChatMessageItem,
  ContextMentionCandidate,
  ConversationAttachment,
  DesktopBootstrapPayload,
  DesktopCheckpointItem,
  DesktopGoalSnapshot,
  DesktopSettings,
  ExecutionPolicyMode,
  LocalAuthStatus,
  LocaleMode,
  PendingQuestionRequest,
  PendingToolApprovalItem,
  PluginCatalogItem,
  type DesktopRpcMap,
  type PluginSidebarTarget,
  type PluginUiSlotContract,
  type PluginUiToastContract,
  ProjectWorkspace,
  ReasoningEffort,
  ResolvedTheme,
  RevertFilePreviewItem,
  RouteTraceRecord,
  ScheduledTaskItem,
  SessionCompactionStatus,
  SessionDetail,
  SessionSummary,
  SettingsTabId,
  SidebarSectionId,
  SlashCommandItem,
  SubagentItem,
  SwarmOverviewSnapshot,
  ThemeMode,
  WindowInfo,
  WorkspaceGitStatus,
} from "../shared/contracts.js";
import type {
  ComputerApprovalDecision,
  ComputerApprovalRequestEvent,
  ComputerOverlayState,
  ComputerRuntimeSnapshot,
  ComputerUseSettings,
} from "../shared/computer-types.js";
import { getDesktopClient, type ZenshiDesktopClient } from "./lib/client.js";
import { TerminalSessions } from "./lib/terminal-sessions.js";
import { retryHistoryMessage, sendSessionTurn } from "./lib/chat-submission.js";
import { routeGraphGroup } from "./components/route-graph/route-sources.js";
import { ordinaryReasoningNotice } from "./lib/reasoning-notice.js";
import {
  mergeGlobalSwarmSnapshot,
  mergeSwarmSnapshotBySession,
  resolveVisibleSwarm,
} from "./lib/swarm-state.js";
import { swarmLabels } from "./lib/swarm-labels.js";
import { resolveVisibleSubagents } from "./lib/subagent-scope.js";
import {
  getLocaleDescriptor,
  I18nProvider,
  parseLocaleArg,
  resolveLocale,
  translateMessage,
  type TranslationKey,
} from "./lib/i18n.js";
import {
  DAYLIGHT_WAVE_PALETTE,
  NIGHT_WAVE_PALETTE,
  SAKURA_WAVE_PALETTE,
  spawnLiquidWave,
  sweepThemeWithLiquid,
} from "./lib/liquid-fx.js";
import { playApprovalNeededCue, playCompletionCue } from "./lib/sound-cues.js";
import { applyStudioThemeToRoot } from "../shared/theme-presets.js";
import type { ConversationBatch } from "../shared/archive-deletion.js";
import { enabledPluginUi, pluginDisabled } from "../shared/plugin-lifecycle.js";
import { collapseBlankSessions, hasBlankContent } from "../shared/blank-session.js";
import { conversationProject } from "../shared/session-directory.js";
import { goalBusyMessage, goalCommandKind } from "../shared/goal-command.js";
import { ChatCanvas, PendingApprovalBanner } from "./components/chat/ChatCanvas.js";
import {
  ComputerUseApprovalCard,
  ComputerUsePipBadge,
} from "./components/chat/ComputerUseOverlay.js";
import {
  PluginDockModal,
  type PluginDockModalDraftDirective,
  type PluginDockModalToastEvent,
} from "./components/sidebar/PluginSettingsPanel.js";
import { RevertConfirmModal } from "./components/chat/RevertConfirmModal.js";
import { SessionProgressBar } from "./components/chat/SessionProgressBar.js";
import {
  GlyphWaveField,
} from "./components/chrome/GlyphWaveField.js";
import {
  HorizonAuraCanvas,
  type HorizonAuraPhase,
} from "./components/chrome/HorizonAuraCanvas.js";
import {
  TitleBar,
  ZenshiInkMark,
  type CelestialSkyVariant,
} from "./components/chrome/TitleBar.js";
import type { CommandPaletteCategory } from "./components/command-palette/CommandPalette.js";
import {
  clearThreadDraftText,
  Composer,
  createThreadDraftMap,
  DEFAULT_SLASH_COMMANDS,
  draftHoldReason,
  getCompactionGuard,
  getDraftSessionIds,
  getThreadDraft,
  applyComposerDraftDirective,
  normalizeDraftSelection,
  resolvePluginSlotActionId,
  resolveSubmissionAction,
  restoreThreadDraftIfUnchanged,
  updateThreadDraft,
  updateThreadScroll,
  type ComposerLiveDraftSnapshot,
  type MidTurnMode,
  type ThreadDraftMap,
} from "./components/composer/Composer.js";
import { TooltipLayer } from "./components/common/TooltipLayer.js";
import { approvalLocation, hasActivePeerTurn, peerSessionLabel, usePeerMailbox } from "./lib/peer-messages.js";
import { ErrorBoundary, lazyWithRetry } from "./components/ErrorBoundary.js";
import { OnboardingGate } from "./components/onboarding/OnboardingGate.js";
import {
  type PluginsTopTabId,
  Sidebar,
  type SplitDirection,
} from "./components/sidebar/Sidebar.js";

const EMPTY_GIT_STATUS: WorkspaceGitStatus = Object.freeze({
  cwd: "",
  branch: "",
  ahead: 0,
  behind: 0,
  files: [],
  updatedAt: 0,
});

const LazyAuxPane = lazyWithRetry(async () => {
  const m = await import("./components/aux-pane/AuxPane.js");
  return { default: m.AuxPane };
});
const LazyWorktreeManager = lazyWithRetry(() => import("./components/composer/WorktreeManager.js"));
const LazySettingsView = lazyWithRetry(async () => {
  const m = await import("./components/settings/SettingsView.js");
  return { default: m.SettingsView };
});
const LazyPeerDialog = lazyWithRetry(() => import("./components/chat/PeerDialog.js"));
const LazyCommandPalette = lazy(async () => {
  const m = await import("./components/command-palette/CommandPalette.js");
  return { default: m.CommandPalette };
});
const LazyScheduledTasksPanel = lazy(async () => {
  const m = await import("./components/sidebar/AutomationsView.js");
  return { default: m.AutomationsView };
});
const LazyPluginsPanel = lazy(async () => {
  const m = await import("./components/sidebar/PluginsView.js");
  return { default: m.PluginsView };
});
const LazyFloatingRouteHud = lazy(async () => {
  const m = await import("./components/route-graph/FloatingRouteHud.js");
  return { default: m.FloatingRouteHud };
});

const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_DEFAULT_WIDTH = 260;

const AUX_DEFAULT_WIDTH = 440;

interface NavHistoryEntry {
  readonly section: SidebarSectionId;
  readonly sessionId: string | null;
  readonly scheduledTaskId?: string | null;
  readonly pluginsTopTab?: PluginsTopTabId;
  readonly selectedPluginId?: string | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function resolveInitialTheme(): ResolvedTheme {
  if (typeof document !== "undefined") {
    if (document.documentElement.classList.contains("dark")) return "dark";
    if (document.documentElement.classList.contains("light")) return "light";
  }
  return "light";
}

function mergeSessionSummary(
  list: readonly SessionSummary[],
  updated: SessionSummary,
): readonly SessionSummary[] {
  const exists = list.some((s) => s.id === updated.id);
  if (!exists) return [updated, ...list];
  return list.map((s) => (s.id === updated.id ? updated : s));
}

function upsertMessage(
  messages: readonly ChatMessageItem[],
  incoming: ChatMessageItem,
): readonly ChatMessageItem[] {
  const exists = messages.some((m) => m.id === incoming.id);
  if (!exists) return [...messages, incoming];
  return messages.map((m) => (m.id === incoming.id ? incoming : m));
}

export interface AppProps {
  readonly client?: ZenshiDesktopClient;
}

export function App({ client: injectedClient }: AppProps = {}) {
  const client = useMemo(() => injectedClient ?? getDesktopClient(), [injectedClient]);

  // Core workbench state loaded via system.getBootstrap
  const [bootLoaded, setBootLoaded] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<LocalAuthStatus | null>(null);
  const [userName, setUserName] = useState<string>("");
  const [osUserName, setOsUserName] = useState<string>("");
  const [osHostName, setOsHostName] = useState<string>("");
  const [projects, setProjects] = useState<readonly ProjectWorkspace[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
  const [sessions, setSessions] = useState<readonly SessionSummary[]>([]);
  const [activeSession, setActiveSession] = useState<SessionDetail | null>(null);
  const activeSessionRef = useRef<SessionDetail | null>(null);
  activeSessionRef.current = activeSession;
  const mentionDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [settings, setSettings] = useState<DesktopSettings | null>(null);
  const activeLocale = resolveLocale(settings?.appearance.locale ?? "system");
  const tApp = useCallback(
    (key: TranslationKey, vars?: Readonly<Record<string, string | number>>) =>
      translateMessage(activeLocale, key, vars),
    [activeLocale],
  );
  const streamerTerms = useMemo(
    () => [
      settings?.appearance.displayName ?? "",
      userName,
      authStatus?.currentUser?.username ?? "",
      osUserName,
      osHostName,
      ...(settings?.appearance.streamerCustomTerms ?? []),
    ],
    [
      settings?.appearance.displayName,
      settings?.appearance.streamerCustomTerms,
      userName,
      authStatus?.currentUser?.username,
      osUserName,
      osHostName,
    ],
  );
  const [plugins, setPlugins] = useState<readonly PluginCatalogItem[]>([]);
  const pluginEpoch = useRef(0);
  const catalogEpoch = useRef(0);
  const toggling = useRef(new Set<string>());
  const [pendingPluginIds, setPendingPluginIds] = useState<ReadonlySet<string>>(new Set());
  const [slashCommands, setSlashCommands] = useState<readonly SlashCommandItem[]>(
    DEFAULT_SLASH_COMMANDS,
  );
  const [scheduledTasks, setScheduledTasks] = useState<readonly ScheduledTaskItem[]>([]);
  const [swarm, setSwarm] = useState<SwarmOverviewSnapshot | null>(null);
  const [swarmBySession, setSwarmBySession] = useState<Record<string, SwarmOverviewSnapshot>>({});
  const swarmRefreshSeqRef = useRef(0);
  const [subagents, setSubagents] = useState<readonly SubagentItem[]>([]);
  const [backgroundTasks, setBackgroundTasks] = useState<readonly BackgroundTaskItem[]>([]);
  const terminalSessions = useMemo(() => new TerminalSessions(client), [client]);
  const terminals = useSyncExternalStore(terminalSessions.subscribe, terminalSessions.list, terminalSessions.list);
  const [artifacts, setArtifacts] = useState<readonly ArtifactSummary[]>([]);
  const [scrollToBottomNonce, setScrollToBottomNonce] = useState(0);
  const [pluginPanelModal, setPluginPanelModal] = useState<{
    readonly sessionId: string | null;
    readonly sidebar?: boolean;
    readonly globalSidebar?: boolean;
    readonly pluginId: string;
    readonly title: string;
    readonly html: string;
    readonly panelId?: string;
    readonly width?: number;
    readonly height?: number;
    readonly placement?: "modal" | "popover" | "drawer-right" | "composer-above";
    readonly closable?: boolean;
  } | null>(null);
  const liveComposerSnapshotRef = useRef<ComposerLiveDraftSnapshot | null>(null);
  const [pluginHostReady, setPluginHostReady] = useState<boolean>();
  const [globalMenuOpen, setGlobalMenuOpen] = useState(false);
  const [globalCatalog, setGlobalCatalog] = useState<DesktopRpcMap["plugins.listComposerActions"]["result"] | null>(null);
  const [pluginCatalog, setPluginCatalog] = useState<{
    sessionId: string | null;
    snapshot: DesktopRpcMap["plugins.listComposerActions"]["result"];
  } | null>(null);
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatus | null>(null);
  const [routeTraces, setRouteTraces] = useState<readonly RouteTraceRecord[]>([]);
  const [browserState, setBrowserState] = useState<BrowserSnapshotState | null>(null);
  const [computerSnapshot, setComputerSnapshot] = useState<ComputerRuntimeSnapshot | null>(null);
  const [computerOverlay, setComputerOverlay] = useState<ComputerOverlayState | null>(null);
  const [computerApprovals, setComputerApprovals] = useState<
    readonly ComputerApprovalRequestEvent[]
  >([]);
  const [pendingApprovals, setPendingApprovals] = useState<readonly PendingToolApprovalItem[]>([]);
  const [pendingQuestions, setPendingQuestions] = useState<readonly PendingQuestionRequest[]>([]);
  const [goalBySession, setGoalBySession] = useState<Readonly<Record<string, DesktopGoalSnapshot>>>({});
  const [compactionStatusBySession, setCompactionStatusBySession] = useState<
    Readonly<Record<string, SessionCompactionStatus>>
  >({});
  const compactionStatusBySessionRef = useRef<
    Readonly<Record<string, SessionCompactionStatus>>
  >({});
  compactionStatusBySessionRef.current = compactionStatusBySession;
  const compactingSessionsRef = useRef<Set<string>>(new Set());
  const lastSeenCompactionKeyBySessionRef = useRef<Map<string, string>>(new Map());
  const compactionSourceMsgIdBySessionRef = useRef<Map<string, string>>(new Map());
  const [checkpointsBySession, setCheckpointsBySession] = useState<
    Readonly<Record<string, readonly DesktopCheckpointItem[]>>
  >({});
  const [reconnectingBySession, setReconnectingBySession] = useState<
    Readonly<
      Record<
        string,
        {
          readonly attempt: number;
          readonly maxAttempts: number;
          readonly infinite?: boolean;
          readonly statusCode?: number;
          readonly errorCode?: string;
          readonly reason?: string;
          readonly retryDelayMs?: number;
          readonly receivedAt: number;
        }
      >
    >
  >({});

  // Adaptive 60fps requestAnimationFrame streaming token pacer + thinking stopwatch + real-time live tok/s meter
  const pendingDeltasRef = useRef<
    Map<string, { sessionId: string; messageId: string; delta: string; thinkingDelta: string }>
  >(new Map());
  const thinkingStartByMsgRef = useRef<Map<string, number>>(new Map());
  const deltaRafRef = useRef<number | null>(null);
  const liveStreamSpeedRef = useRef<
    Map<
      string,
      {
        dispatchAt: number;
        firstDeltaAt: number | null;
        estTokens: number;
        emaTps: number;
        lastUiPushAt: number;
      }
    >
  >(new Map());
  const [liveSpeedBySession, setLiveSpeedBySession] = useState<
    Readonly<Record<string, { readonly ttftMs?: number; readonly tps?: number }>>
  >({});
  const [windowInfo, setWindowInfo] = useState<WindowInfo>(() => ({
    platform:
      typeof navigator !== "undefined" && /Mac/i.test(navigator.platform) ? "darwin" : "win32",
    isMaximized: false,
    isFullScreen: false,
    zoomLevel: 0,
    resolvedTheme: resolveInitialTheme(),
  }));

  // Layout & Navigation state (AuxPane starts closed so empty/normal canvas matches clean 2-pane focus)
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1440,
  );
  const isCompactSidebar = viewportWidth < 960;
  const isCompactAux = viewportWidth < 860;
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 960 : true,
  );
  const [sidebarWidth, setSidebarWidth] = useState(SIDEBAR_DEFAULT_WIDTH);
  const [auxPaneOpen, setAuxPaneOpen] = useState(false);
  const [auxPaneWidth, setAuxPaneWidth] = useState(AUX_DEFAULT_WIDTH);
  const [auxPaneTab, setAuxPaneTab] = useState<AuxPaneTabId>("launcher");
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [selectedAuxPluginId, setSelectedAuxPluginId] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState<SidebarSectionId>("chat");
  const activeSectionRef = useRef<SidebarSectionId>("chat");
  activeSectionRef.current = activeSection;
  const [selectedScheduledTaskId, setSelectedScheduledTaskId] = useState<string | null>(null);
  const [pluginsTopTab, setPluginsTopTab] = useState<PluginsTopTabId>("browse");
  const [selectedPluginId, setSelectedPluginId] = useState<string | null>(null);
  const [worktreeManager, setWorktreeManager] = useState<ProjectWorkspace | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const settingsModalOpenRef = useRef(false);
  settingsModalOpenRef.current = settingsModalOpen;
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>("general");
  const [floatingRouteHudOpen, setFloatingRouteHudOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const commandPaletteOpenRef = useRef(false);
  commandPaletteOpenRef.current = commandPaletteOpen;
  const [commandPaletteCategory, setCommandPaletteCategory] = useState<
    "all" | CommandPaletteCategory
  >("all");
  const [paletteFiles, setPaletteFiles] = useState<readonly ContextMentionCandidate[]>([]);
  const [requestedEditorFile, setRequestedEditorFile] = useState<{
    readonly path: string;
    readonly line?: number;
    readonly nonce: number;
  } | null>(null);
  const [navHistory, setNavHistory] = useState<readonly NavHistoryEntry[]>([]);
  const [navIndex, setNavIndex] = useState<number>(-1);

  // Per-thread draft & scroll position preservation + composer state
  const [threadDrafts, setThreadDrafts] = useState<ThreadDraftMap>(() =>
    createThreadDraftMap(),
  );
  const threadDraftsRef = useRef<ThreadDraftMap>(threadDrafts);
  threadDraftsRef.current = threadDrafts;
  const [revertConversationOnly, setRevertConversationOnly] = useState<boolean>(() => {
    try {
      return typeof localStorage !== "undefined" &&
        localStorage.getItem("zenshi.revertModalConversationOnly") === "true";
    } catch {
      return false;
    }
  });
  const [revertModal, setRevertModal] = useState<{
    readonly sessionId: string;
    readonly messageId: string;
    readonly loading: boolean;
    readonly submitting: boolean;
    readonly checkpointId: string | null;
    readonly files: readonly RevertFilePreviewItem[];
    readonly fetchError: string | null;
    readonly fileRevertBlockedByFork: boolean;
  } | null>(null);
  const [idleReasoningEffort, setIdleReasoningEffort] = useState<ReasoningEffort>("medium");
  const [idlePersistentReasoning, setIdlePersistentReasoning] = useState<boolean>(false);
  const [midTurnMode, setMidTurnMode] = useState<MidTurnMode>("followUp");
  const [contextCandidates, setContextCandidates] = useState<
    readonly ContextMentionCandidate[]
  >([]);
  interface ToastItem {
    readonly id: string;
    readonly message: string;
    readonly status: "info" | "success" | "warning" | "error" | "loading";
    readonly dismissible: boolean;
  }
  const [toasts, setToasts] = useState<readonly ToastItem[]>([]);
  const toastTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const [splitPane, setSplitPane] = useState<{
    readonly sessionId: string;
    readonly direction: SplitDirection;
  } | null>(null);
  const [splitSession, setSplitSession] = useState<SessionDetail | null>(null);
  const [auraSettlePhase, setAuraSettlePhase] = useState<
    "idle" | "complete" | "long-task-complete" | "error-halted"
  >("idle");
  const runStartedAtRef = useRef<number>(0);
  const prevSessionStatusRef = useRef<string | null>(null);
  const settingsRef = useRef<DesktopSettings | null>(null);
  settingsRef.current = settings;

  // Ctrl+F in-conversation find bar state & Quick Entry spotlight state
  const [findBarOpen, setFindBarOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [updaterState, setUpdaterState] = useState<AppUpdaterState | null>(null);
  const [findCursor, setFindCursor] = useState(0);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const [quickEntryDraft, setQuickEntryDraft] = useState("");
  const [quickEntrySubmitting, setQuickEntrySubmitting] = useState(false);
  const isQuickEntryWindow = useMemo(
    () =>
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("quickEntry") === "1",
    [],
  );

  // Sidebar sash resize drag state (AuxPane owns its own resize sash)
  const [draggingSidebarSash, setDraggingSidebarSash] = useState(false);
  const dragOriginRef = useRef<{ startX: number; startWidth: number }>({
    startX: 0,
    startWidth: 0,
  });

  const activeSessionId = activeSession?.summary.id ?? null;
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;
  const peers = usePeerMailbox(client, activeSessionId, sessions, projects);
  const peerTurnActive = hasActivePeerTurn(peers.mailbox?.snapshot, activeSessionId);
  const approvalPane = (item: PendingToolApprovalItem) => approvalLocation(item, activeSessionId,
    splitPane && splitSession ? splitSession.summary.id : undefined, peers.target && peers.owner ? peers.owner.id : undefined);

  const activeProject = useMemo(() => conversationProject(projects, activeSession?.summary, activeProjectId),
    [projects, activeProjectId, activeSession?.summary]);

  const [quickTarget, setQuickTarget] = useState<DesktopRpcMap["quickEntry.target"]["result"]>(null);
  const [quickChanged, setQuickChanged] = useState(false);
  const quickRequest = useRef(0);
  const refreshQuickTarget = useCallback(async () => {
    const request = ++quickRequest.current;
    const target = await client.invoke("quickEntry.target", {}).catch(() => null);
    if (request === quickRequest.current) setQuickTarget(target);
  }, [client]);
  useEffect(() => {
    if (!isQuickEntryWindow) return;
    const refresh = () => { setQuickTarget(null); void refreshQuickTarget(); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => { ++quickRequest.current; window.removeEventListener("focus", refresh); };
  }, [isQuickEntryWindow, refreshQuickTarget]);

  const catalogCwd = useRef(activeProject?.path);
  catalogCwd.current = activeProject?.path;
  const refreshCatalog = useCallback(async () => {
    const cwd = catalogCwd.current;
    const epoch = ++catalogEpoch.current;
    const items = await client.invoke("plugins.list", { cwd });
    if (cwd === catalogCwd.current && epoch === catalogEpoch.current) setPlugins(items);
  }, [client]);
  useEffect(() => {
    if (activeSection !== "plugins" || settingsModalOpen) return;
    void refreshCatalog().catch(() => undefined);
  }, [activeSection, activeProject?.path, refreshCatalog, settingsModalOpen]);

  const pushNavEntry = useCallback((entry: NavHistoryEntry) => {
    setNavHistory((prev) => {
      const sliced = navIndex >= 0 ? prev.slice(0, navIndex + 1) : prev;
      const top = sliced[sliced.length - 1];
      if (
        top &&
        top.section === entry.section &&
        top.sessionId === entry.sessionId &&
        (top.scheduledTaskId ?? null) === (entry.scheduledTaskId ?? null) &&
        (top.pluginsTopTab ?? "browse") === (entry.pluginsTopTab ?? "browse") &&
        (top.selectedPluginId ?? null) === (entry.selectedPluginId ?? null)
      ) {
        return sliced;
      }
      const next = [...sliced, entry].slice(-40);
      setNavIndex(next.length - 1);
      return next;
    });
  }, [navIndex]);

  const dismissToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer) {
      clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const showToast = useCallback(
    (input: {
      readonly id?: string;
      readonly message: string;
      readonly status?: "info" | "success" | "warning" | "error" | "loading";
      readonly durationMs?: number;
      readonly dismissible?: boolean;
    }) => {
      const id = input.id?.trim() || `toast-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const status = input.status ?? "info";
      const dismissible = input.dismissible !== false;
      const existingTimer = toastTimersRef.current.get(id);
      if (existingTimer) {
        clearTimeout(existingTimer);
        toastTimersRef.current.delete(id);
      }
      setToasts((prev) => {
        const nextItem: ToastItem = { id, message: input.message, status, dismissible };
        const idx = prev.findIndex((item) => item.id === id);
        if (idx >= 0) {
          const copy = prev.slice();
          copy[idx] = nextItem;
          return copy;
        }
        return [...prev.slice(-4), nextItem];
      });
      const defaultDuration = status === "loading" ? 0 : 2800;
      const durationMs = input.durationMs !== undefined ? input.durationMs : defaultDuration;
      if (durationMs > 0) {
        const timer = setTimeout(() => {
          toastTimersRef.current.delete(id);
          setToasts((prev) => prev.filter((item) => item.id !== id));
        }, durationMs);
        toastTimersRef.current.set(id, timer);
      }
      return id;
    },
    [],
  );

  const handlePluginToast = useCallback(
    (ev: PluginDockModalToastEvent | PluginUiToastContract) => {
      if ("action" in ev) {
        if (ev.action === "dismiss") {
          if (ev.id) dismissToast(ev.id);
          return;
        }
        if (ev.message) {
          showToast({
            ...(ev.id ? { id: ev.id } : {}),
            message: ev.message,
            ...(ev.status ? { status: ev.status } : {}),
            ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
            ...(ev.dismissible !== undefined ? { dismissible: ev.dismissible } : {}),
          });
        }
        return;
      }
      showToast({
        id: ev.id,
        message: ev.message,
        ...(ev.status ? { status: ev.status } : {}),
        ...(ev.durationMs !== undefined ? { durationMs: ev.durationMs } : {}),
        ...(ev.dismissible !== undefined ? { dismissible: ev.dismissible } : {}),
      });
    },
    [dismissToast, showToast],
  );

  const showNotice = useCallback(
    (message: string) => {
      showToast({ message, status: "info", durationMs: 2600 });
    },
    [showToast],
  );

  useEffect(() => {
    return () => {
      for (const timer of toastTimersRef.current.values()) {
        clearTimeout(timer);
      }
      toastTimersRef.current.clear();
    };
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsModalOpen(false);
  }, []);

  // All action surfaces share one session-scoped list, independent of draft updates.
  const disabledPlugins = useMemo(() => new Set([
    ...plugins.filter((item) => item.installed && !item.enabled).map((item) => item.id), ...pendingPluginIds,
  ]), [plugins, pendingPluginIds]);
  const pluginUi = useMemo(() => pluginHostReady && pluginCatalog?.sessionId === activeSessionId
    ? enabledPluginUi(pluginCatalog.snapshot, disabledPlugins)
    : undefined, [activeSessionId, pluginHostReady, pluginCatalog, disabledPlugins]);
  const pluginUiRef = useRef(pluginUi);
  pluginUiRef.current = pluginUi;
  const installedGenerations = useRef(new Map<string, string | undefined>());
  useEffect(() => {
    const old = installedGenerations.current;
    const next = new Map(plugins.filter((p) => p.installed).map((p) => [p.id, p.installationId]));
    installedGenerations.current = next;
    const replaced = new Set([...old.keys()].filter((id) => !next.has(id) || next.get(id) !== old.get(id)));
    if (pluginPanelModal && (!pluginHostReady || pluginDisabled(disabledPlugins, pluginPanelModal.pluginId) || pluginDisabled(replaced, pluginPanelModal.pluginId))) {
      setPluginPanelModal(null);
    }
    if (selectedAuxPluginId && (pluginDisabled(disabledPlugins, selectedAuxPluginId) || pluginDisabled(replaced, selectedAuxPluginId))) {
      setSelectedAuxPluginId(null);
      if (auxPaneTab === "plugin-view" || auxPaneTab === "swarm") setAuxPaneTab("launcher");
    }
  }, [plugins, disabledPlugins, pluginHostReady, pluginPanelModal, selectedAuxPluginId, auxPaneTab]);
  const pluginSlots = pluginUi?.slots ?? [];
  const pluginProjectId = useMemo(() => projects.find((project) => project.id === activeSession?.summary.projectId &&
    project.path === activeSession?.summary.cwd)?.id, [projects, activeSession?.summary.projectId, activeSession?.summary.cwd]);
  const composerActions = useMemo(() => pluginUi?.actions.filter((item) => item.placement !== "sidebar"), [pluginUi]);
  const globalUi = useMemo(() => !activeSessionId ? pluginUi :
    pluginHostReady && !pendingPluginIds.size && globalCatalog ? enabledPluginUi(globalCatalog, disabledPlugins) : undefined,
    [activeSessionId, pluginUi, pluginHostReady, pendingPluginIds, globalCatalog, disabledPlugins]);
  const pluginMascots = pluginUi?.mascots ?? [];
  useEffect(() => {
    setPluginPanelModal(null);
  }, [activeSessionId]);

  useEffect(() => {
    const epoch = ++pluginEpoch.current;
    setGlobalCatalog(null);
    if (!pluginHostReady || pendingPluginIds.size) {
      setPluginCatalog(null);
      return;
    }
    let cancelled = false;
    void client
      .invoke("plugins.listComposerActions", activeSessionId ? { sessionId: activeSessionId } : { globalSidebar: true })
      .then((snapshot) => {
        if (!cancelled && epoch === pluginEpoch.current) setPluginCatalog({ sessionId: activeSessionId, snapshot });
      })
      .catch(() => {
        if (!cancelled && epoch === pluginEpoch.current) setPluginCatalog(null);
      });
    return () => {
      cancelled = true;
    };
  }, [activeSessionId, client, pluginHostReady, plugins, pendingPluginIds]);

  // Never use the active workspace's registrations for an unrelated row.
  useEffect(() => {
    if (!activeSessionId || !globalMenuOpen || !pluginHostReady || pendingPluginIds.size || globalCatalog) return;
    const epoch = pluginEpoch.current;
    let cancelled = false;
    void client.invoke("plugins.listComposerActions", { globalSidebar: true }).then((snapshot) => {
      if (!cancelled && pluginEpoch.current === epoch) setGlobalCatalog(snapshot);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [activeSessionId, client, globalMenuOpen, globalCatalog, pluginHostReady, plugins, pendingPluginIds]);

  // Pause background CSS shimmer & halo animations when window loses OS focus
  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const onBlur = () => {
      document.documentElement.dataset.windowBlurred = "true";
    };
    const onFocus = () => {
      document.documentElement.dataset.windowBlurred = "false";
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // Keep resolvedTheme synchronized whenever SettingsView or slash commands invoke client.applyTheme
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onThemeChange = (ev: Event) => {
      const detail = (ev as CustomEvent<{ theme?: ResolvedTheme }>).detail;
      if (detail?.theme === "light" || detail?.theme === "dark") {
        setWindowInfo((prev) =>
          prev.resolvedTheme === detail.theme ? prev : { ...prev, resolvedTheme: detail.theme! },
        );
      }
    };
    window.addEventListener("themechange", onThemeChange);
    return () => window.removeEventListener("themechange", onThemeChange);
  }, []);

  // Sync OS platform & maximize state to root dataset for OS-aware concentric shell curvature
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.dataset.platform = windowInfo.platform;
    document.documentElement.dataset.maximized = windowInfo.isMaximized ? "true" : "false";
  }, [windowInfo.platform, windowInfo.isMaximized]);

  // Apply reduced-motion, optical surface palette, and Dual-Mode Studio Theme Engine tokens
  useEffect(() => {
    if (typeof document === "undefined" || !settings) return;
    document.documentElement.dataset.reducedMotion = settings.appearance.reducedMotion
      ? "true"
      : "false";
    document.documentElement.dataset.streamerMode = settings.appearance.streamerMode
      ? "true"
      : "false";
    document.documentElement.dataset.palette = settings.appearance.surfacePalette ?? "default";
    applyStudioThemeToRoot(
      document.documentElement,
      windowInfo.resolvedTheme,
      settings.appearance,
    );
  }, [settings, windowInfo.resolvedTheme]);

  // Initial bootstrap + single-bus event stream subscriptions
  useEffect(() => {
    let cancelled = false;

    const disconnectTerminals = terminalSessions.connect();
    const restoreTerminals = terminalSessions.beginRestore();
    const applyBootstrap = (boot: DesktopBootstrapPayload) => {
      if (cancelled) return;
      if (boot.auth) {
        setAuthStatus(boot.auth);
      }
      setUserName(
        boot.auth?.currentUser?.displayName ??
          boot.settings.appearance.displayName ??
          boot.userName ??
          "",
      );
      if (boot.osUserName) {
        setOsUserName(boot.osUserName);
      }
      if (boot.osHostName) {
        setOsHostName(boot.osHostName);
      }
      setProjects(boot.projects);
      const savedProjectId = boot.activeSession?.summary.projectId || null;
      const validSavedProject =
        savedProjectId && boot.projects.some((p) => p.id === savedProjectId)
          ? savedProjectId
          : null;
      setActiveProjectId(validSavedProject);
      setSessions(boot.sessions);
      setActiveSession(boot.activeSession);
      const initialEntry: NavHistoryEntry = {
        section: "chat",
        sessionId: boot.activeSession?.summary.id ?? null,
      };
      setNavHistory([initialEntry]);
      setNavIndex(0);
      setSettings(boot.settings);
      if (boot.settings.appearance.midTurnDefault) {
        setMidTurnMode(boot.settings.appearance.midTurnDefault);
      }
      if (boot.settings.appearance.defaultReasoningEffort) {
        setIdleReasoningEffort(boot.settings.appearance.defaultReasoningEffort);
      }
      if (typeof boot.settings.appearance.defaultPersistentReasoning === "boolean") {
        setIdlePersistentReasoning(boot.settings.appearance.defaultPersistentReasoning);
      }
      setPluginHostReady((ready) => ready ?? boot.sidecar.state === "ready");
      if (catalogEpoch.current === 0) setPlugins(boot.plugins);
      setSlashCommands(
        boot.slashCommands.length > 0 ? boot.slashCommands : DEFAULT_SLASH_COMMANDS,
      );
      setScheduledTasks(boot.scheduledTasks);
      setSwarm(boot.swarm);
      if (boot.swarm.sessionId) {
        setSwarmBySession((prev) =>
          mergeSwarmSnapshotBySession(prev, boot.swarm, boot.activeSession?.summary.id),
        );
      }
      setSubagents(boot.subagents);
      setBackgroundTasks(boot.backgroundTasks);
      restoreTerminals(boot.terminals);
      setArtifacts(boot.artifacts);
      setSelectedArtifactId(boot.artifacts[0]?.id ?? null);
      setGitStatus(boot.gitStatus);
      if (boot.routeActivity) client.routeActivity.restore(boot.routeActivity);
      setRouteTraces(boot.routeTraces);
      if (boot.browser) {
        setBrowserState(boot.browser);
      }
      setWindowInfo(boot.windowInfo);
      setBootLoaded(true);

      void client.applyTheme(boot.settings.appearance.theme);
    };

    client
      .invoke("system.getBootstrap", {})
      .then(applyBootstrap)
      .catch((err: unknown) => {
        if (!cancelled) {
          setBootError(err instanceof Error ? err.message : String(err));
        }
      });

    client
      .invoke("updater.getState", {})
      .then((st) => {
        if (!cancelled) setUpdaterState(st);
      })
      .catch(() => undefined);

    client
      .invoke("computer.getState", {})
      .then((snap) => {
        if (cancelled || !snap || typeof snap !== "object") return;
        setComputerSnapshot(snap);
        setComputerOverlay(snap.overlay);
        setComputerApprovals(snap.pendingApprovals);
      })
      .catch(() => undefined);

    const flushPendingDeltaFor = (sessionId: string, messageId: string): void => {
      const pendingKey = `${sessionId}::${messageId}`;
      const buffered = pendingDeltasRef.current.get(pendingKey);
      if (!buffered) return;
      pendingDeltasRef.current.delete(pendingKey);
      if (
        pendingDeltasRef.current.size === 0 &&
        deltaRafRef.current !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(deltaRafRef.current);
        deltaRafRef.current = null;
      }
      if (!buffered.delta && !buffered.thinkingDelta) return;
      const applyBuffered = (prev: SessionDetail | null): SessionDetail | null => {
        if (!prev || prev.summary.id !== sessionId) return prev;
        return {
          ...prev,
          messages: prev.messages.map((m) => {
            if (m.id !== messageId) return m;
            const startedMs = thinkingStartByMsgRef.current.get(m.id) ?? m.createdAt;
            const freezeThink =
              buffered.delta.length > 0 &&
              Boolean(m.thinking || buffered.thinkingDelta) &&
              m.thinkingDurationMs === undefined
                ? Math.max(1000, Date.now() - startedMs)
                : m.thinkingDurationMs;
            let nextSegments = m.segments;
            if (buffered.thinkingDelta) {
              nextSegments = appendSegmentThinkingDelta(
                nextSegments,
                m.id,
                buffered.thinkingDelta,
              );
            }
            if (buffered.delta) {
              nextSegments = appendSegmentTextDelta(nextSegments, m.id, buffered.delta);
            }
            return {
              ...m,
              content: `${m.content}${buffered.delta}`,
              ...(buffered.thinkingDelta
                ? { thinking: `${m.thinking ?? ""}${buffered.thinkingDelta}` }
                : {}),
              ...(nextSegments && nextSegments.length > 0 ? { segments: nextSegments } : {}),
              ...(freezeThink !== undefined ? { thinkingDurationMs: freezeThink } : {}),
            };
          }),
        };
      };
      setActiveSession(applyBuffered);
      setSplitSession(applyBuffered);
    };

    const unsubscribers: Array<() => void> = [
      client.on("sidecar:status", ({ state }) => setPluginHostReady(state === "ready")),
      client.on("window:state", (info) => {
        setWindowInfo(info);
      }),
      client.on("updater:state", (nextUpdater) => {
        setUpdaterState(nextUpdater);
      }),
      client.on("app:menuAction", ({ action }) => {
        if (action === "open-settings") {
          setSettingsTab("general");
          setSettingsModalOpen(true);
        } else if (action === "open-about") {
          setSettingsTab("about");
          setSettingsModalOpen(true);
        } else if (action === "new-conversation") {
          window.dispatchEvent(new CustomEvent("zenshi:new-conversation"));
        } else if (action === "toggle-sidebar") {
          setSidebarOpen((v) => !v);
        } else if (action === "toggle-aux") {
          setAuxPaneOpen((v) => !v);
        } else if (action === "command-palette") {
          setCommandPaletteCategory("all");
          setCommandPaletteOpen(true);
        }
      }),
      client.on("app:focusSession", ({ sessionId }) => {
        setActiveSection("chat");
        setSettingsModalOpen(false);
        void client
          .invoke("session.get", { sessionId })
          .then((detail) => {
            setActiveSession(detail);
            setActiveProjectId(detail.summary.projectId ?? null);
          })
          .catch(() => {});
      }),
      client.on("settings:updated", (nextSettings) => {
        setSettings(nextSettings);
        if (nextSettings.appearance.midTurnDefault) {
          setMidTurnMode(nextSettings.appearance.midTurnDefault);
        }
        void client.applyTheme(nextSettings.appearance.theme);
      }),
      client.on("auth:updated", (nextAuth) => {
        setAuthStatus(nextAuth);
        if (nextAuth.currentUser?.displayName) {
          setUserName(nextAuth.currentUser.displayName);
        }
      }),
      client.on("session:updated", ({ session }) => {
        setSessions((prev) => mergeSessionSummary(prev, session));
        setActiveSession((prev) =>
          prev && prev.summary.id === session.id ? { ...prev, summary: session } : prev,
        );
        setSplitSession((prev) =>
          prev && prev.summary.id === session.id ? { ...prev, summary: session } : prev,
        );
      }),
      client.on("session:message", ({ sessionId, message }) => {
        // Discard any buffered streaming deltas for this message because the main-process
        // snapshot is authoritative and already includes all characters up to this point.
        const pendingKey = `${sessionId}::${message.id}`;
        if (pendingDeltasRef.current.has(pendingKey)) {
          pendingDeltasRef.current.delete(pendingKey);
          if (
            pendingDeltasRef.current.size === 0 &&
            deltaRafRef.current !== null &&
            typeof window !== "undefined" &&
            typeof window.cancelAnimationFrame === "function"
          ) {
            window.cancelAnimationFrame(deltaRafRef.current);
            deltaRafRef.current = null;
          }
        }
        if (message.artifacts && message.artifacts.length > 0) {
          const stampedIncoming = message.artifacts.map((a) => ({
            ...a,
            sessionId: a.sessionId || sessionId,
          }));
          setArtifacts((prev) => {
            const byId = new Map(prev.map((a) => [a.id, a]));
            for (const art of stampedIncoming) {
              byId.set(art.id, art);
            }
            const freshIds = new Set(stampedIncoming.map((a) => a.id));
            const rest = prev.filter((a) => !freshIds.has(a.id));
            return [...stampedIncoming, ...rest];
          });
        }
        setActiveSession((prev) => {
          if (!prev || prev.summary.id !== sessionId) return prev;
          return {
            ...prev,
            messages: upsertMessage(prev.messages, message),
          };
        });
        setSplitSession((prev) => {
          if (!prev || prev.summary.id !== sessionId) return prev;
          return {
            ...prev,
            messages: upsertMessage(prev.messages, message),
          };
        });
        const lastCompactionSeg = message.segments
          ? [...message.segments].reverse().find((s) => s.kind === "compaction")
          : undefined;
        const inlineCompaction = message.compaction;
        if (lastCompactionSeg && lastCompactionSeg.kind === "compaction") {
          const key = `${message.id}:${lastCompactionSeg.id}:${lastCompactionSeg.status}`;
          if (lastSeenCompactionKeyBySessionRef.current.get(sessionId) !== key) {
            lastSeenCompactionKeyBySessionRef.current.set(sessionId, key);
            if (lastCompactionSeg.status === "running") {
              compactionSourceMsgIdBySessionRef.current.set(sessionId, message.id);
              setCompactionStatusBySession((prev) => ({
                ...prev,
                [sessionId]: {
                  phase: "running",
                  ...(lastCompactionSeg.reason ? { reason: lastCompactionSeg.reason } : {}),
                  updatedAt: Date.now(),
                  recentlyCompacted: prev[sessionId]?.recentlyCompacted ?? false,
                },
              }));
            } else if (lastCompactionSeg.status === "done") {
              compactionSourceMsgIdBySessionRef.current.set(sessionId, message.id);
              setCompactionStatusBySession((prev) => ({
                ...prev,
                [sessionId]: {
                  phase: "done",
                  ...(lastCompactionSeg.reason ? { reason: lastCompactionSeg.reason } : {}),
                  ...(lastCompactionSeg.tokensBefore !== undefined
                    ? { tokensBefore: lastCompactionSeg.tokensBefore }
                    : {}),
                  ...(lastCompactionSeg.tokensAfter !== undefined
                    ? { tokensAfter: lastCompactionSeg.tokensAfter }
                    : {}),
                  updatedAt: Date.now(),
                  recentlyCompacted: true,
                },
              }));
            } else if (lastCompactionSeg.status === "error") {
              setCompactionStatusBySession((prev) => ({
                ...prev,
                [sessionId]: {
                  phase: "error",
                  ...(lastCompactionSeg.reason ? { reason: lastCompactionSeg.reason } : {}),
                  updatedAt: Date.now(),
                  recentlyCompacted: prev[sessionId]?.recentlyCompacted ?? false,
                },
              }));
            } else if (lastCompactionSeg.status === "cancelled") {
              setCompactionStatusBySession((prev) => {
                const cur = prev[sessionId];
                if (!cur || cur.phase !== "running") return prev;
                return {
                  ...prev,
                  [sessionId]: {
                    phase: "idle",
                    updatedAt: Date.now(),
                    recentlyCompacted: cur.recentlyCompacted,
                  },
                };
              });
            }
          }
        } else if (inlineCompaction) {
          const key = `${message.id}:msg:${inlineCompaction.status}`;
          if (lastSeenCompactionKeyBySessionRef.current.get(sessionId) !== key) {
            lastSeenCompactionKeyBySessionRef.current.set(sessionId, key);
            compactionSourceMsgIdBySessionRef.current.set(sessionId, message.id);
            setCompactionStatusBySession((prev) => ({
              ...prev,
              [sessionId]: {
                phase: inlineCompaction.status === "running" ? "running" : "done",
                ...(inlineCompaction.reason ? { reason: inlineCompaction.reason } : {}),
                ...(inlineCompaction.tokensBefore !== undefined
                  ? { tokensBefore: inlineCompaction.tokensBefore }
                  : {}),
                ...(inlineCompaction.tokensAfter !== undefined
                  ? { tokensAfter: inlineCompaction.tokensAfter }
                  : {}),
                updatedAt: Date.now(),
                recentlyCompacted:
                  inlineCompaction.status === "done"
                    ? true
                    : (prev[sessionId]?.recentlyCompacted ?? false),
              },
            }));
          }
        } else if (
          message.role === "assistant" &&
          compactionStatusBySessionRef.current[sessionId]?.recentlyCompacted &&
          compactionSourceMsgIdBySessionRef.current.get(sessionId) !== message.id
        ) {
          setCompactionStatusBySession((prev) => {
            const cur = prev[sessionId];
            if (!cur?.recentlyCompacted) return prev;
            return {
              ...prev,
              [sessionId]: {
                ...cur,
                recentlyCompacted: false,
              },
            };
          });
        }
      }),
      client.on("session:delta", ({ sessionId, messageId, delta, thinkingDelta }) => {
        const nowTs = Date.now();
        const key = `${sessionId}::${messageId}`;
        if (thinkingDelta && !thinkingStartByMsgRef.current.has(messageId)) {
          thinkingStartByMsgRef.current.set(messageId, nowTs);
        }

        // Real-time streaming tok/s & TTFT estimation while the turn is in flight
        const combinedChunk = `${delta}${thinkingDelta ?? ""}`;
        if (combinedChunk.length > 0) {
          let cjkCount = 0;
          for (let ci = 0; ci < combinedChunk.length; ci += 1) {
            const cp = combinedChunk.charCodeAt(ci);
            if (
              (cp >= 0x3400 && cp <= 0x9fff) ||
              (cp >= 0x3040 && cp <= 0x30ff) ||
              (cp >= 0xac00 && cp <= 0xd7af)
            ) {
              cjkCount += 1;
            }
          }
          const chunkTokens = Math.max(
            0.25,
            cjkCount * 0.64 + (combinedChunk.length - cjkCount) * 0.27,
          );
          let meter = liveStreamSpeedRef.current.get(sessionId);
          if (!meter) {
            meter = {
              dispatchAt: nowTs - 120,
              firstDeltaAt: nowTs,
              estTokens: 0,
              emaTps: 0,
              lastUiPushAt: 0,
            };
            liveStreamSpeedRef.current.set(sessionId, meter);
          }
          const isFirstToken = meter.firstDeltaAt === null;
          if (meter.firstDeltaAt === null) {
            meter.firstDeltaAt = nowTs;
          }
          meter.estTokens += chunkTokens;
          const elapsedSec = (nowTs - meter.firstDeltaAt) / 1000;
          // Wait until at least 250ms of genuine streaming elapsed before computing live tok/s
          // so single-chunk buffered bursts never spike to ~900 tok/s.
          if (elapsedSec >= 0.25) {
            const instTps = meter.estTokens / elapsedSec;
            meter.emaTps = meter.emaTps > 0 ? meter.emaTps * 0.6 + instTps * 0.4 : instTps;
            if (nowTs - meter.lastUiPushAt >= 160) {
              meter.lastUiPushAt = nowTs;
              const snapTtft = Math.max(10, meter.firstDeltaAt - meter.dispatchAt);
              const snapTps = meter.emaTps;
              setLiveSpeedBySession((prev) => ({
                ...prev,
                [sessionId]: { ttftMs: snapTtft, tps: snapTps },
              }));
            }
          } else if (isFirstToken) {
            meter.lastUiPushAt = nowTs;
            const snapTtft = Math.max(10, meter.firstDeltaAt - meter.dispatchAt);
            setLiveSpeedBySession((prev) => ({
              ...prev,
              [sessionId]: { ttftMs: snapTtft, tps: prev[sessionId]?.tps ?? 0 },
            }));
          }
        }
        const existing = pendingDeltasRef.current.get(key);
        const effectiveThinkingDelta = thinkingDelta ?? "";
        if (existing) {
          // If a new non-whitespace thinking block starts after buffered text, flush the text first so segment order is preserved.
          if (effectiveThinkingDelta.trim().length > 0 && existing.delta.length > 0) {
            flushPendingDeltaFor(sessionId, messageId);
            pendingDeltasRef.current.set(key, {
              sessionId,
              messageId,
              delta,
              thinkingDelta: effectiveThinkingDelta,
            });
          } else {
            existing.delta += delta;
            if (effectiveThinkingDelta) existing.thinkingDelta += effectiveThinkingDelta;
          }
        } else {
          pendingDeltasRef.current.set(key, {
            sessionId,
            messageId,
            delta,
            thinkingDelta: effectiveThinkingDelta,
          });
        }

        const sliceSafeUtf16 = (str: string, maxUnits: number): string => {
          if (str.length <= maxUnits) return str;
          let end = maxUnits;
          const code = str.charCodeAt(end - 1);
          if (code >= 0xd800 && code <= 0xdbff && end < str.length) {
            end += 1;
          }
          return str.slice(0, end);
        };

        const flushDeltas = (drainAll = false): void => {
          deltaRafRef.current = null;
          if (pendingDeltasRef.current.size === 0) return;

          const frameSlices: Array<{
            sessionId: string;
            messageId: string;
            delta: string;
            thinkingDelta: string;
          }> = [];

          for (const [entryKey, buf] of pendingDeltasRef.current.entries()) {
            const textBudget = drainAll
              ? buf.delta.length
              : Math.max(8, Math.ceil(buf.delta.length * 0.34));
            const thinkBudget = drainAll
              ? buf.thinkingDelta.length
              : Math.max(12, Math.ceil(buf.thinkingDelta.length * 0.42));

            const outDelta = sliceSafeUtf16(buf.delta, textBudget);
            const outThink = sliceSafeUtf16(buf.thinkingDelta, thinkBudget);
            buf.delta = buf.delta.slice(outDelta.length);
            buf.thinkingDelta = buf.thinkingDelta.slice(outThink.length);

            if (outDelta.length > 0 || outThink.length > 0) {
              frameSlices.push({
                sessionId: buf.sessionId,
                messageId: buf.messageId,
                delta: outDelta,
                thinkingDelta: outThink,
              });
            }
            if (buf.delta.length === 0 && buf.thinkingDelta.length === 0) {
              pendingDeltasRef.current.delete(entryKey);
            }
          }

          if (frameSlices.length > 0) {
            const applySlices = (prev: SessionDetail | null): SessionDetail | null => {
              if (!prev) return prev;
              const relevant = frameSlices.filter((b) => b.sessionId === prev.summary.id);
              if (relevant.length === 0) return prev;
              const byMsg = new Map(relevant.map((b) => [b.messageId, b]));
              return {
                ...prev,
                messages: prev.messages.map((m) => {
                  const hit = byMsg.get(m.id);
                  if (!hit) return m;
                  const startedMs = thinkingStartByMsgRef.current.get(m.id) ?? m.createdAt;
                  const freezeThink =
                    hit.delta.length > 0 &&
                    Boolean(m.thinking || hit.thinkingDelta) &&
                    m.thinkingDurationMs === undefined
                      ? Math.max(1000, Date.now() - startedMs)
                      : m.thinkingDurationMs;
                  let nextSegments = m.segments;
                  if (hit.thinkingDelta) {
                    nextSegments = appendSegmentThinkingDelta(
                      nextSegments,
                      m.id,
                      hit.thinkingDelta,
                    );
                  }
                  if (hit.delta) {
                    nextSegments = appendSegmentTextDelta(nextSegments, m.id, hit.delta);
                  }
                  return {
                    ...m,
                    content: `${m.content}${hit.delta}`,
                    ...(hit.thinkingDelta
                      ? { thinking: `${m.thinking ?? ""}${hit.thinkingDelta}` }
                      : {}),
                    ...(nextSegments && nextSegments.length > 0 ? { segments: nextSegments } : {}),
                    ...(freezeThink !== undefined ? { thinkingDurationMs: freezeThink } : {}),
                  };
                }),
              };
            };
            setActiveSession(applySlices);
            setSplitSession(applySlices);
          }

          if (
            pendingDeltasRef.current.size > 0 &&
            typeof window !== "undefined" &&
            typeof window.requestAnimationFrame === "function"
          ) {
            deltaRafRef.current = window.requestAnimationFrame(() => flushDeltas(false));
          }
        };

        if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
          if (deltaRafRef.current === null) {
            deltaRafRef.current = window.requestAnimationFrame(() => flushDeltas(false));
          }
        } else {
          flushDeltas(true);
        }
      }),
      client.on("approval:requested", (item) => {
        setPendingApprovals((prev) => [
          ...prev.filter((p) => p.requestId !== item.requestId),
          item,
        ]);
        const curApp = settingsRef.current?.appearance;
        if ((curApp?.soundCues ?? true) && !curApp?.reducedMotion) {
          playApprovalNeededCue();
        }
      }),
      client.on("approval:resolved", ({ requestId }) => {
        setPendingApprovals((prev) => prev.filter((p) => p.requestId !== requestId));
      }),
      client.on("question:requested", (item) => {
        setPendingQuestions((prev) => [
          ...prev.filter((q) => q.requestId !== item.requestId),
          item,
        ]);
        const curApp = settingsRef.current?.appearance;
        if ((curApp?.soundCues ?? true) && !curApp?.reducedMotion) {
          playApprovalNeededCue();
        }
      }),
      client.on("question:resolved", ({ requestId }) => {
        setPendingQuestions((prev) => prev.filter((q) => q.requestId !== requestId));
      }),
      client.on("subagent:updated", (sub) => {
        setSubagents((prev) => {
          const exists = prev.some((s) => s.id === sub.id);
          return exists ? prev.map((s) => (s.id === sub.id ? sub : s)) : [sub, ...prev];
        });
      }),
      client.on("browser:updated", (nextBrowser) => {
        setBrowserState(nextBrowser);
        if (nextBrowser.url !== "about:blank" && nextBrowser.cursor) {
          setAuxPaneTab("browser");
          setAuxPaneOpen(true);
        }
      }),
      client.on("computer:overlay", (overlay) => {
        setComputerOverlay(overlay);
      }),
      client.on("computer:approval-request", (req) => {
        setComputerApprovals((prev) => [
          ...prev.filter((p) => p.requestId !== req.requestId),
          req,
        ]);
      }),
      client.on("computer:state-changed", (snap) => {
        setComputerSnapshot(snap);
        setComputerOverlay(snap.overlay);
        setComputerApprovals(snap.pendingApprovals);
      }),
      client.on("session:tool", ({ sessionId, messageId, toolCall }) => {
        // Flush any buffered text/thinking BEFORE inserting the tool segment so earlier text
        // is never appended AFTER the tool call and leaked outside the collapsed work fold.
        flushPendingDeltaFor(sessionId, messageId);
        const applyTool = (prev: SessionDetail | null): SessionDetail | null => {
          if (!prev || prev.summary.id !== sessionId) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) => {
              if (m.id !== messageId) return m;
              const existing = m.toolCalls ?? [];
              const found = existing.some((tc) => tc.id === toolCall.id);
              const nextCalls = found
                ? existing.map((tc) => (tc.id === toolCall.id ? toolCall : tc))
                : [...existing, toolCall];
              const nextSegments = appendSegmentToolCall(m.segments, m.id, toolCall.id);
              return {
                ...m,
                toolCalls: nextCalls,
                ...(nextSegments.length > 0 ? { segments: nextSegments } : {}),
              };
            }),
          };
        };
        setActiveSession(applyTool);
        setSplitSession(applyTool);
      }),
      client.on("session:done", ({ sessionId, messageId, usage }) => {
        flushPendingDeltaFor(sessionId, messageId);
        const startedMs = thinkingStartByMsgRef.current.get(messageId);
        thinkingStartByMsgRef.current.delete(messageId);

        const applyDone = (prev: SessionDetail | null): SessionDetail | null => {
          if (!prev || prev.summary.id !== sessionId) return prev;
          return {
            ...prev,
            messages: prev.messages.map((m) => {
              if (m.id !== messageId) return m;
              const nextSegments = freezeTrailingThinkingSegment(m.segments);
              const finalThinkMs =
                m.thinkingDurationMs ??
                (m.thinking
                  ? Math.max(1000, Date.now() - (startedMs ?? m.createdAt))
                  : undefined);
              return {
                ...m,
                ...(nextSegments && nextSegments.length > 0 ? { segments: nextSegments } : {}),
                ...(finalThinkMs !== undefined ? { thinkingDurationMs: finalThinkMs } : {}),
                ...(usage ? { usage } : {}),
              };
            }),
          };
        };
        setActiveSession(applyDone);
        setSplitSession(applyDone);
        setReconnectingBySession((prev) => {
          if (!(sessionId in prev)) return prev;
          const next = { ...prev };
          delete next[sessionId];
          return next;
        });
      }),
      client.on("session:queue", ({ sessionId, queuedTurns }) => {
        setActiveSession((prev) =>
          prev && prev.summary.id === sessionId ? { ...prev, queuedTurns } : prev,
        );
        setSplitSession((prev) =>
          prev && prev.summary.id === sessionId ? { ...prev, queuedTurns } : prev,
        );
      }),
      client.on("swarm:updated", (snapshot) => {
        setSwarm((prev) => mergeGlobalSwarmSnapshot(prev, snapshot));
        setSwarmBySession((prev) =>
          mergeSwarmSnapshotBySession(prev, snapshot, activeSessionIdRef.current),
        );
      }),
      client.on("task:updated", (task) => {
        setBackgroundTasks((prev) => {
          const exists = prev.some((t) => t.id === task.id);
          return exists ? prev.map((t) => (t.id === task.id ? task : t)) : [task, ...prev];
        });
      }),
      client.on("execution:policyChanged", ({ policy }) => {
        setSettings((prev) =>
          prev
            ? {
                ...prev,
                execution: { ...prev.execution, policy },
              }
            : prev,
        );
      }),
      client.on("goal:updated", (snap) => {
        setGoalBySession((prev) => ({ ...prev, [snap.sessionId]: snap }));
      }),
      client.on("checkpoint:updated", ({ sessionId, checkpoints }) => {
        setCheckpointsBySession((prev) => ({ ...prev, [sessionId]: checkpoints }));
      }),
      client.on("scheduled:updated", (updatedTask) => {
        setScheduledTasks((prev) =>
          prev.some((t) => t.id === updatedTask.id)
            ? prev.map((t) => (t.id === updatedTask.id ? updatedTask : t))
            : [updatedTask, ...prev],
        );
      }),
      client.on("plugins:updated", (items) => {
        pluginEpoch.current++;
        setPluginCatalog(null);
        setGlobalCatalog(null);
        if (!catalogCwd.current) { catalogEpoch.current++; setPlugins(items); }
        else void refreshCatalog().catch(() => undefined);
      }),
      client.on("slashCommands:updated", (nextSlash) => {
        setSlashCommands(nextSlash);
      }),
      client.on("git:updated", (nextGit) => {
        setGitStatus(nextGit);
      }),
      disconnectTerminals,
      client.on("route:dispatch", (payload) => {
        if (payload.reqId.startsWith("sim-") || payload.sourceId === "route-simulator") {
          return;
        }
        const sid = payload.sourceId ?? payload.sessionId ?? "workbench";
        liveStreamSpeedRef.current.set(sid, {
          dispatchAt: payload.timestamp || Date.now(),
          firstDeltaAt: null,
          estTokens: 0,
          emaTps: 0,
          lastUiPushAt: 0,
        });
        setRouteTraces((prev) => [
          {
            reqId: payload.reqId,
            sourceId: sid,
            groupId: payload.groupId,
            strategy: payload.strategy,
            status: "inflight",
            failovers: 0,
            timestamp: payload.timestamp,
          },
          ...prev.slice(0, 99),
        ]);
      }),
      client.on("route:hop", (payload) => {
        if (payload.reqId.startsWith("sim-")) return;
        setRouteTraces((prev) => prev.map((r) => r.reqId === payload.reqId
          ? { ...r, targetNode: payload.toNode, reason: r.failovers > 0 ? r.reason : payload.reason }
          : r));
        const sid = payload.sessionId ?? activeSessionIdRef.current;
        const notice = ordinaryReasoningNotice(
          payload, activeSessionIdRef.current, resolveLocale(settingsRef.current?.appearance.locale ?? "system"),
        );
        if (notice) showToast(notice);
        if (
          sid &&
          payload.reason.startsWith("transient_retry_") &&
          typeof payload.attempt === "number" &&
          (typeof payload.maxAttempts === "number" || payload.infinite === true)
        ) {
          setReconnectingBySession((prev) => ({
            ...prev,
            [sid]: {
              attempt: payload.attempt!,
              maxAttempts: payload.maxAttempts ?? 0,
              ...(payload.infinite ? { infinite: true } : {}),
              ...(payload.statusCode !== undefined ? { statusCode: payload.statusCode } : {}),
              ...(payload.errorCode ? { errorCode: payload.errorCode } : {}),
              ...(payload.reason ? { reason: payload.reason } : {}),
              ...(payload.retryDelayMs !== undefined ? { retryDelayMs: payload.retryDelayMs } : {}),
              receivedAt: Date.now(),
            },
          }));
        }
      }),
      client.on("route:failover", (payload) => {
        setRouteTraces((prev) =>
          prev.map((r) =>
            r.reqId === payload.reqId
              ? { ...r, targetNode: payload.nextNode, failovers: r.failovers + 1, reason: payload.reason }
              : r,
          ),
        );
      }),
      client.on("route:complete", (payload) => {
        setRouteTraces((prev) => {
          let matchedSourceId: string | undefined;
          const next = prev.map((r) => {
            if (r.reqId !== payload.reqId) return r;
            matchedSourceId = r.sourceId;
            return {
              ...r,
              targetNode: payload.targetNode,
              ...(payload.targetModel ? { targetModel: payload.targetModel } : {}),
              status: "complete" as const,
              ttftMs: payload.ttftMs,
              durationMs: payload.durationMs,
              usage: payload.usage,
              ...(payload.savedUsd !== undefined ? { savedUsd: payload.savedUsd } : {}),
            };
          });
          const outTok = payload.usage?.outputTokens ?? 0;
          if (outTok > 0 && matchedSourceId) {
            setReconnectingBySession((prev) => {
              if (!(matchedSourceId! in prev)) return prev;
              const next = { ...prev };
              delete next[matchedSourceId!];
              return next;
            });
          }
          const totalSec = (payload.durationMs ?? 0) / 1000;
          const rawGenSec = Math.max(0, totalSec - (payload.ttftMs ?? 0) / 1000);
          // Avoid dividing buffered/non-streaming payloads by a tiny clamped 0.05s window.
          if (matchedSourceId && outTok > 0 && totalSec >= 0.5) {
            const validDecodeWindow = rawGenSec >= 0.5 && rawGenSec >= totalSec * 0.05;
            const exactTps = validDecodeWindow ? outTok / rawGenSec : outTok / totalSec;
            const exactTtft = payload.ttftMs;
            setLiveSpeedBySession((sp) => ({
              ...sp,
              [matchedSourceId!]: {
                ...(exactTtft && exactTtft > 0 ? { ttftMs: exactTtft } : {}),
                tps: exactTps,
              },
            }));
          }
          return next;
        });
      }),
      client.on("route:error", (payload) => {
        setRouteTraces((prev) =>
          prev.map((r) =>
            r.reqId === payload.reqId
              ? { ...r, status: "error", error: payload.error }
              : r,
          ),
        );
      }),
    ];

    return () => {
      cancelled = true;
      if (
        deltaRafRef.current !== null &&
        typeof window !== "undefined" &&
        typeof window.cancelAnimationFrame === "function"
      ) {
        window.cancelAnimationFrame(deltaRafRef.current);
        deltaRafRef.current = null;
      }
      for (const unsub of unsubscribers) unsub();
    };
  }, [client, terminalSessions]);

  // Drag-resizable sash for Left Sidebar (AuxPane owns its own resize sash)
  useEffect(() => {
    if (!draggingSidebarSash) return;

    const handlePointerMove = (event: PointerEvent) => {
      const deltaX = event.clientX - dragOriginRef.current.startX;
      setSidebarWidth(
        clamp(
          dragOriginRef.current.startWidth + deltaX,
          SIDEBAR_MIN_WIDTH,
          SIDEBAR_MAX_WIDTH,
        ),
      );
    };

    const handlePointerUp = () => {
      setDraggingSidebarSash(false);
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [draggingSidebarSash]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    let wasCompact = window.innerWidth < 960;
    const onResize = () => {
      const w = window.innerWidth;
      setViewportWidth(w);
      const nowCompact = w < 960;
      if (nowCompact && !wasCompact) {
        // Keep the owner mounted while a conversation selection or confirmation is open.
        if (!document.querySelector("dialog[open][data-conversation-dialog]")) setSidebarOpen(false);
      } else if (!nowCompact && wasCompact) {
        setSidebarOpen(true);
      }
      wasCompact = nowCompact;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Global keyboard shortcuts (Cmd/Ctrl+K, Cmd/Ctrl+P, Cmd/Ctrl+B, Cmd/Ctrl+J)
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setCommandPaletteCategory("all");
        setCommandPaletteOpen((v) => !v);
      } else if (key === "p" && !event.shiftKey) {
        event.preventDefault();
        setCommandPaletteCategory("file");
        setCommandPaletteOpen(true);
      } else if (key === "b" && !event.shiftKey) {
        event.preventDefault();
        setSidebarOpen((v) => !v);
      } else if (key === "j" && !event.shiftKey) {
        event.preventDefault();
        setAuxPaneOpen((v) => !v);
      } else if (key === "n" && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("zenshi:new-conversation"));
      } else if (key === "," && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        setSettingsTab("general");
        setSettingsModalOpen((v) => !v);
      } else if (key === "f" && !event.shiftKey && !event.altKey) {
        if (
          activeSectionRef.current === "chat" &&
          !settingsModalOpenRef.current &&
          !commandPaletteOpenRef.current
        ) {
          event.preventDefault();
          setFindBarOpen(true);
          requestAnimationFrame(() => {
            findInputRef.current?.focus();
            findInputRef.current?.select();
          });
        }
      } else if (key === "a" && event.shiftKey && !event.altKey) {
        event.preventDefault();
        setActiveSection("scheduled");
      } else if (key === "x" && event.shiftKey && !event.altKey) {
        event.preventDefault();
        setActiveSection("plugins");
      } else if (key === "h" && event.shiftKey && !event.altKey) {
        event.preventDefault();
        const curApp = settingsRef.current?.appearance;
        if (!curApp) return;
        const nextStreamer = !(curApp.streamerMode === true);
        setSettings((prev) =>
          prev
            ? {
                ...prev,
                appearance: { ...prev.appearance, streamerMode: nextStreamer },
              }
            : prev,
        );
        void client
          .invoke("settings.update", {
            patch: {
              appearance: {
                ...curApp,
                streamerMode: nextStreamer,
              },
            },
          })
          .then((updated) => setSettings(updated))
          .catch(() => {});
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [client]);

  useEffect(() => {
    if (!findBarOpen) return;
    const onFindEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFindBarOpen(false);
      }
    };
    window.addEventListener("keydown", onFindEscape);
    return () => window.removeEventListener("keydown", onFindEscape);
  }, [findBarOpen]);

  // Handlers
  const handleSelectCelestialMode = useCallback(
    (
      variant: CelestialSkyVariant,
      origin?: { readonly clientX: number; readonly clientY: number },
    ) => {
      const nextThemeMode: ThemeMode = variant === "dark" ? "dark" : "light";
      const currentPalette = settings?.appearance.surfacePalette ?? "default";
      const nextPalette =
        variant === "sakura"
          ? ("sakura" as const)
          : variant === "dark"
            ? currentPalette === "obsidian" || currentPalette === "warm"
              ? currentPalette
              : ("default" as const)
            : currentPalette === "sakura" ||
                currentPalette === "obsidian" ||
                currentPalette === "warm"
              ? ("default" as const)
              : currentPalette;

      const sourceVariant: CelestialSkyVariant =
        windowInfo.resolvedTheme === "dark"
          ? "dark"
          : (settings?.appearance.surfacePalette ?? "default") === "sakura"
            ? "sakura"
            : "light";
      if (sourceVariant === variant) return;

      sweepThemeWithLiquid(
        origin,
        variant,
        () => {
          void client.applyTheme(nextThemeMode);
          if (typeof document !== "undefined") {
            document.documentElement.classList.toggle("dark", nextThemeMode === "dark");
            document.documentElement.dataset.theme = nextThemeMode;
            document.documentElement.dataset.palette = nextPalette;
            if (settings) {
              applyStudioThemeToRoot(document.documentElement, nextThemeMode, {
                ...settings.appearance,
                theme: nextThemeMode,
                surfacePalette: nextPalette,
              });
            }
          }
          setWindowInfo((prev) => ({ ...prev, resolvedTheme: nextThemeMode }));
          if (settings) {
            const nextAppearance = {
              ...settings.appearance,
              theme: nextThemeMode,
              surfacePalette: nextPalette,
            };
            setSettings({ ...settings, appearance: nextAppearance });
            void client
              .invoke("settings.update", { patch: { appearance: nextAppearance } })
              .then((updated) => setSettings(updated))
              .catch(() => {});
          }
        },
        sourceVariant,
      );
    },
    [client, settings, windowInfo.resolvedTheme],
  );

  const handleSelectThemeSystem = useCallback(() => {
    void client.applyTheme("system").then((resolved) => {
      setWindowInfo((prev) => ({ ...prev, resolvedTheme: resolved }));
    });
    if (settings) {
      const nextAppearance = { ...settings.appearance, theme: "system" as const };
      setSettings({ ...settings, appearance: nextAppearance });
      void client
        .invoke("settings.update", { patch: { appearance: nextAppearance } })
        .then((updated) => setSettings(updated))
        .catch(() => {});
    }
  }, [client, settings]);

  const handleSelectSurfacePalette = useCallback(
    (
      palette: NonNullable<DesktopSettings["appearance"]["surfacePalette"]>,
      origin?: { readonly clientX: number; readonly clientY: number },
    ) => {
      if (!settings) return;
      const nextThemeMode: ThemeMode =
        palette === "obsidian" || palette === "warm" ? "dark" : "light";
      const targetVariant: CelestialSkyVariant =
        palette === "sakura"
          ? "sakura"
          : nextThemeMode === "dark"
            ? "dark"
            : "light";

      const sourceVariant: CelestialSkyVariant =
        windowInfo.resolvedTheme === "dark"
          ? "dark"
          : (settings.appearance.surfacePalette ?? "default") === "sakura"
            ? "sakura"
            : "light";
      const nextResolved: ResolvedTheme = nextThemeMode === "dark" ? "dark" : "light";
      const presetPatch =
        palette === "default"
          ? { lightThemePreset: "Default Light" }
          : palette === "crystal"
            ? { lightThemePreset: "Crystal Daylight" }
            : palette === "alabaster"
              ? { lightThemePreset: "Warm Alabaster" }
              : palette === "sakura"
                ? { lightThemePreset: "Sakura Daylight" }
                : palette === "obsidian"
                  ? { darkThemePreset: "Obsidian Deep" }
                  : { darkThemePreset: "Warm Charcoal" };

      sweepThemeWithLiquid(
        origin,
        targetVariant,
        () => {
          void client.applyTheme(nextThemeMode).then((resolved) => {
            setWindowInfo((prev) => ({ ...prev, resolvedTheme: resolved }));
          });
          setWindowInfo((prev) => ({ ...prev, resolvedTheme: nextResolved }));
          const nextAppearance = {
            ...settings.appearance,
            ...presetPatch,
            theme: nextThemeMode,
            surfacePalette: palette,
          };
          if (typeof document !== "undefined") {
            document.documentElement.classList.toggle("dark", nextResolved === "dark");
            document.documentElement.dataset.theme = nextResolved;
            document.documentElement.dataset.palette = palette;
            applyStudioThemeToRoot(document.documentElement, nextResolved, nextAppearance);
          }
          setSettings({ ...settings, appearance: nextAppearance });
          void client
            .invoke("settings.update", { patch: { appearance: nextAppearance } })
            .then((updated) => setSettings(updated))
            .catch(() => {});
        },
        sourceVariant,
      );
    },
    [client, settings, windowInfo.resolvedTheme],
  );

  const handleTriggerLiquidWave = useCallback(
    (origin?: { readonly clientX: number; readonly clientY: number }) => {
      if (typeof window === "undefined") return;
      const isDark = windowInfo.resolvedTheme === "dark";
      const isSakura = !isDark && settings?.appearance.surfacePalette === "sakura";
      const x = origin?.clientX ?? window.innerWidth - 76;
      const y = origin?.clientY ?? 28;
      spawnLiquidWave(x, y, isDark, {
        mode: "center",
        palette: isSakura
          ? SAKURA_WAVE_PALETTE
          : isDark
            ? NIGHT_WAVE_PALETTE
            : DAYLIGHT_WAVE_PALETTE,
      });
    },
    [settings?.appearance.surfacePalette, windowInfo.resolvedTheme],
  );

  const handleToggleTheme = useCallback(() => {
    const nextVariant: CelestialSkyVariant =
      windowInfo.resolvedTheme === "dark" ? "light" : "dark";
    handleSelectCelestialMode(nextVariant);
  }, [handleSelectCelestialMode, windowInfo.resolvedTheme]);

  const handleSelectLanguage = useCallback(
    (nextLocale: LocaleMode) => {
      if (!settings) return;
      const nextAppearance = { ...settings.appearance, locale: nextLocale };
      setSettings({ ...settings, appearance: nextAppearance });
      void client
        .invoke("settings.update", { patch: { appearance: nextAppearance } })
        .then((updated) => setSettings(updated))
        .catch(() => {});
      const resolved = resolveLocale(nextLocale);
      showNotice(`${getLocaleDescriptor(resolved).nativeName} (${resolved})`);
    },
    [client, settings, showNotice],
  );

  const handleToggleLanguage = useCallback(() => {
    if (!settings) return;
    const currentResolved = resolveLocale(settings.appearance.locale);
    handleSelectLanguage(currentResolved === "zh-CN" ? "en-US" : "zh-CN");
  }, [handleSelectLanguage, settings]);

  const threadDraftIds = useMemo(() => getDraftSessionIds(threadDrafts), [threadDrafts]);
  const activeWithContent = activeSession && !hasBlankContent(activeSession) ? activeSession.summary.id : null;
  const protectedSessionIds = useMemo(() => {
    const ids = new Set(threadDraftIds);
    if (splitPane) ids.add(splitPane.sessionId);
    for (const request of computerApprovals) if (request.sessionId) ids.add(request.sessionId);
    for (const request of [...pendingApprovals, ...pendingQuestions]) ids.add(request.sessionId);
    for (const id of Object.keys(peers.pending ?? {})) if (peers.pending?.[id]) ids.add(id);
    for (const goal of Object.values(goalBySession)) if (goal.status !== "idle" && goal.status !== "done") ids.add(goal.sessionId);
    for (const [id, status] of Object.entries(compactionStatusBySession)) if (status.phase === "running") ids.add(id);
    return ids;
  }, [threadDraftIds, splitPane, computerApprovals, pendingApprovals, pendingQuestions, peers.pending,
    goalBySession, compactionStatusBySession]);
  const protectedBlankIds = useMemo(() => {
    const ids = new Set(protectedSessionIds);
    if (activeWithContent) ids.add(activeWithContent);
    for (const goal of Object.values(goalBySession)) if (goal.status === "done") ids.add(goal.sessionId);
    for (const [id, status] of Object.entries(compactionStatusBySession)) if (status.phase !== "idle") ids.add(id);
    return ids;
  }, [activeWithContent, protectedSessionIds, goalBySession, compactionStatusBySession]);
  const inheritedGroupId = useCallback((id: string) => settings?.projectOverrides[id]?.activeRoutingGroupId ||
    settings?.routing.activeGroupId, [settings]);
  const sidebarSessions = useMemo(() => collapseBlankSessions(sessions, activeSessionId, protectedBlankIds),
    [sessions, activeSessionId, protectedBlankIds]);

  const blankRequest = useRef(0);
  const openWorkspaceBlank = useCallback(async (project: ProjectWorkspace | null) => {
    const request = ++blankRequest.current;
    const protectedIds = new Set(protectedBlankIds);
    const live = liveComposerSnapshotRef.current;
    if (live?.sessionId && live.text.trim()) protectedIds.add(live.sessionId);
    const detail = await client.invoke("session.openBlank", {
      projectId: project?.id,
      preferredId: activeSessionIdRef.current,
      protectedIds: [...protectedIds],
      reasoningEffort: idleReasoningEffort,
      persistentReasoning: idlePersistentReasoning,
    });
    if (request !== blankRequest.current) return;
    activeSessionRef.current = detail;
    setActiveSession(detail);
    setActiveProjectId(project?.id ?? null);
    setSessions((prev) => mergeSessionSummary(prev, detail.summary));
    setActiveSection("chat");
    setSelectedArtifactId(null);
    pushNavEntry({ section: "chat", sessionId: detail.summary.id });
    if (!project) {
      setGitStatus(null);
      return;
    }
    void client.invoke("projects.gitStatus", { cwd: project.path }).then((status) => {
      if (request === blankRequest.current) setGitStatus(status);
    }).catch(() => undefined);
  }, [client, idlePersistentReasoning, idleReasoningEffort, protectedBlankIds, pushNavEntry]);

  const handleSelectProject = useCallback(
    (projectId: string | null) => {
      const project = projects.find((p) => p.id === projectId) ?? null;
      if (activeSessionRef.current?.messages.length === 0) {
        if (activeSessionRef.current.summary.projectId === (project?.id ?? "")) return;
        void openWorkspaceBlank(project).catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.openWorkspaceFailed"));
        });
        return;
      }
      setActiveProjectId(projectId);
      if (!project) {
        setGitStatus(null);
        return;
      }
      void client.invoke("projects.gitStatus", { cwd: project.path }).then(setGitStatus).catch(() => {});
    },
    [client, openWorkspaceBlank, projects, showNotice, tApp],
  );

  const handleOpenProjectPath = useCallback(
    (path: string) => {
      void client.invoke("projects.open", { path })
        .then((ws) => {
          setProjects((prev) => [ws, ...prev.filter((p) => p.id !== ws.id)]);
          return openWorkspaceBlank(ws);
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.openWorkspaceFailed"));
        });
    },
    [client, openWorkspaceBlank, showNotice, tApp],
  );

  const handlePickProjectFolder = useCallback(async (): Promise<string | null> => {
    try {
      const res = await client.invoke("projects.pickDirectory", {});
      if (res.path) {
        handleOpenProjectPath(res.path);
        return res.path;
      }
      return null;
    } catch {
      return null;
    }
  }, [client, handleOpenProjectPath]);

  const handleCreateWorktree = useCallback(async (): Promise<void> => {
    if (!activeProject?.path) return;
    try {
      const res = await client.invoke("projects.createWorktree", { cwd: activeProject.path });
      if (res.ok && res.project) {
        const ws = res.project;
        setProjects((prev) => [ws, ...prev.filter((p) => p.id !== ws.id)]);
        if (activeSessionRef.current?.messages.length === 0) {
          await openWorkspaceBlank(ws);
        } else {
          setActiveProjectId(ws.id);
          setGitStatus(await client.invoke("projects.gitStatus", { cwd: ws.path }));
        }
        showNotice(
          activeLocale.startsWith("zh")
            ? `已切换至隔离 Worktree: ${res.branch}`
            : `Switched to isolated worktree: ${res.branch}`,
        );
      }
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "Failed to create git worktree");
    }
  }, [activeLocale, activeProject?.path, client, openWorkspaceBlank, showNotice]);

  const handleSelectAppIcon = useCallback(
    (nextIcon: AppIconId) => {
      if (!settings) return;
      const nextAppearance = { ...settings.appearance, appIcon: nextIcon };
      setSettings({ ...settings, appearance: nextAppearance });
      void client
        .invoke("settings.update", { patch: { appearance: nextAppearance } })
        .then((updated) => setSettings(updated))
        .catch(() => {});
    },
    [client, settings],
  );

  const handleSelectSection = useCallback(
    (section: SidebarSectionId) => {
      if (section === "settings") {
        setSettingsTab("general");
        setSettingsModalOpen(true);
        return;
      }
      setActiveSection(section);
      if (section === "scheduled") {
        setSelectedScheduledTaskId(null);
        pushNavEntry({ section: "scheduled", sessionId: activeSessionId, scheduledTaskId: null });
      } else if (section === "plugins") {
        setSelectedPluginId(null);
        pushNavEntry({
          section: "plugins",
          sessionId: activeSessionId,
          pluginsTopTab,
          selectedPluginId: null,
        });
      } else {
        pushNavEntry({ section, sessionId: activeSessionId });
      }
    },
    [activeSessionId, pluginsTopTab, pushNavEntry],
  );

  const handleSelectSession = useCallback(
    (sessionId: string) => {
      ++blankRequest.current;
      setActiveSection("chat");
      setSelectedArtifactId(null);
      pushNavEntry({ section: "chat", sessionId });
      void client
        .invoke("session.get", { sessionId })
        .then((detail) => {
          setActiveSession(detail);
          const matchingProj = projects.some((p) => p.id === detail.summary.projectId)
            ? detail.summary.projectId
            : null;
          setActiveProjectId(matchingProj);
          if (detail.summary.cwd) {
            const reqSeq = ++swarmRefreshSeqRef.current;
            const targetSessionId = detail.summary.id;
            void client
              .invoke("swarm.getOverview", { cwd: detail.summary.cwd, sessionId: targetSessionId })
              .then((snapshot) => {
                if (reqSeq !== swarmRefreshSeqRef.current) return;
                setSwarm((prev) => mergeGlobalSwarmSnapshot(prev, snapshot));
                setSwarmBySession((prev) =>
                  mergeSwarmSnapshotBySession(
                    prev,
                    snapshot,
                    snapshot.sessionId ?? targetSessionId,
                  ),
                );
              })
              .catch(() => undefined);
          }
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.loadSessionFailed"));
        });
    },
    [activeProjectId, client, pushNavEntry, showNotice, tApp],
  );

  const handleTogglePinSession = useCallback(
    (sessionId: string) => {
      void client
        .invoke("session.togglePin", { sessionId })
        .then((updated) => {
          setSessions((prev) => mergeSessionSummary(prev, updated));
          setActiveSession((prev) =>
            prev && prev.summary.id === updated.id ? { ...prev, summary: updated } : prev,
          );
        })
        .catch(() => {});
    },
    [client],
  );

  const handleToggleArchiveSession = useCallback(
    (sessionId: string, archived?: boolean) => {
      void client
        .invoke("session.toggleArchive", {
          sessionId,
          ...(archived !== undefined ? { archived } : {}),
        })
        .then(async (updated) => {
          setSessions((prev) => mergeSessionSummary(prev, updated));
          setActiveSession((prev) =>
            prev && prev.summary.id === updated.id ? { ...prev, summary: updated } : prev,
          );
          if (updated.archived && splitPane?.sessionId === sessionId) {
            setSplitPane(null);
            setSplitSession(null);
          }
          if (updated.archived && activeSessionId === sessionId) {
            const nextOpen = sessions.find((s) => s.id !== sessionId && !s.archived);
            if (nextOpen) {
              const detail = await client.invoke("session.get", { sessionId: nextOpen.id });
              setActiveSession(detail);
            }
          }
        })
        .catch(() => {});
    },
    [activeSessionId, client, sessions, splitPane?.sessionId],
  );

  const handleToggleUnreadSession = useCallback(
    (sessionId: string, unread?: boolean) => {
      void client
        .invoke("session.toggleUnread", {
          sessionId,
          ...(unread !== undefined ? { unread } : {}),
        })
        .then((updated) => {
          setSessions((prev) => mergeSessionSummary(prev, updated));
          setActiveSession((prev) =>
            prev && prev.summary.id === updated.id ? { ...prev, summary: updated } : prev,
          );
        })
        .catch(() => {});
    },
    [client],
  );

  const handleCopySessionMeta = useCallback(
    (label: string, value: string) => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(value).catch(() => {});
      }
      showNotice(`${label}: ${value}`);
    },
    [showNotice],
  );

  const handleStopSession = useCallback(
    (sessionId: string) => {
      void client.invoke("session.abort", { sessionId }).catch(() => {});
    },
    [client],
  );

  const handleSplitSession = useCallback(
    (sessionId: string, action: "right" | "down" | "replace-new" | "remove") => {
      if (action === "remove") {
        setSplitPane(null);
        setSplitSession(null);
        return;
      }
      setActiveSection("chat");
      if (action === "replace-new") {
        void client
          .invoke("session.create", {
            ...(activeProject ? { projectId: activeProject.id, cwd: activeProject.path } : {}),
            reasoningEffort: idleReasoningEffort,
            persistentReasoning: idlePersistentReasoning,
          })
          .then((detail) => {
            setSessions((prev) => mergeSessionSummary(prev, detail.summary));
            setSplitPane((prev) => ({
              sessionId: detail.summary.id,
              direction: prev?.direction ?? "horizontal",
            }));
            setSplitSession(detail);
          })
          .catch(() => {});
        return;
      }
      const direction: SplitDirection = action === "down" ? "vertical" : "horizontal";
      setSplitPane({ sessionId, direction });
      void client
        .invoke("session.get", { sessionId })
        .then((detail) => setSplitSession(detail))
        .catch(() => {});
    },
    [activeProject, client, idleReasoningEffort, idlePersistentReasoning],
  );

  const handleRenameSession = useCallback(
    (sessionId: string, title: string) => {
      void client
        .invoke("session.rename", { sessionId, title })
        .then((updated) => {
          setSessions((prev) => mergeSessionSummary(prev, updated));
          setActiveSession((prev) =>
            prev && prev.summary.id === updated.id ? { ...prev, summary: updated } : prev,
          );
          setSplitSession((prev) =>
            prev && prev.summary.id === updated.id ? { ...prev, summary: updated } : prev,
          );
        })
        .catch(() => {});
    },
    [client],
  );

  const handleDuplicateSession = useCallback(
    (sessionId: string, openInSplit?: SplitDirection) => {
      void client
        .invoke("session.duplicate", { sessionId })
        .then((detail) => {
          setSessions((prev) => mergeSessionSummary(prev, detail.summary));
          setActiveSection("chat");
          if (openInSplit) {
            setSplitPane({ sessionId: detail.summary.id, direction: openInSplit });
            setSplitSession(detail);
          } else {
            setActiveSession(detail);
            pushNavEntry({ section: "chat", sessionId: detail.summary.id });
          }
          showNotice(tApp("notice.forkedTitle", { title: detail.summary.title }));
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.forkSessionFailed"));
        });
    },
    [client, pushNavEntry, showNotice, tApp],
  );

  const handleExportSession = useCallback(
    (sessionId: string) => {
      void client
        .invoke("session.exportMarkdown", { sessionId })
        .then((res) => {
          if (res.ok && res.filePath) {
            showNotice(tApp("notice.exportedTo", { path: res.filePath }));
          }
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.exportFailed"));
        });
    },
    [client, showNotice, tApp],
  );

  const handleSearchSessions = useCallback(
    async (query: string) => {
      return await client.invoke("session.search", { query });
    },
    [client],
  );

  const handleChangeExecutionPolicy = useCallback(
    (policy: ExecutionPolicyMode) => {
      if (!settings) return;
      const presetPatch = resolveExecutionPresetPatch(policy);
      if (activeProject && settings.projectOverrides[activeProject.id]?.execution) {
        const prevOverride = settings.projectOverrides[activeProject.id]!;
        const nextOverride = {
          ...prevOverride,
          execution: {
            ...(prevOverride.execution ?? {}),
            ...presetPatch,
          },
        };
        setSettings({
          ...settings,
          projectOverrides: {
            ...settings.projectOverrides,
            [activeProject.id]: nextOverride,
          },
        });
        void client
          .invoke("settings.updateProjectOverride", { override: nextOverride })
          .then((updated) => setSettings(updated))
          .catch(() => {});
        return;
      }
      const nextExec = { ...settings.execution, ...presetPatch };
      setSettings({ ...settings, execution: nextExec });
      void client
        .invoke("settings.update", { patch: { execution: nextExec } })
        .then((updated) => setSettings(updated))
        .catch(() => {});
    },
    [activeProject, client, settings],
  );

  const handleNewConversation = useCallback(
    (projectId?: string) => {
      const target = projectId === undefined ? activeProject : projects.find((p) => p.id === projectId) ?? null;
      void openWorkspaceBlank(target).catch((err: unknown) => {
        showNotice(err instanceof Error ? err.message : tApp("notice.createSessionFailed"));
      });
    },
    [activeProject, openWorkspaceBlank, projects, showNotice, tApp],
  );

  useEffect(() => {
    const onNewConversation = () => handleNewConversation();
    window.addEventListener("zenshi:new-conversation", onNewConversation);
    return () => window.removeEventListener("zenshi:new-conversation", onNewConversation);
  }, [handleNewConversation]);

  const handleOpenSettings = useCallback(
    (tab: SettingsTabId = "general") => {
      setSettingsTab(tab);
      setSettingsModalOpen(true);
    },
    [],
  );

  const applyNavTarget = useCallback(
    (target: NavHistoryEntry) => {
      setActiveSection(target.section);
      setSelectedScheduledTaskId(target.scheduledTaskId ?? null);
      if (target.pluginsTopTab) setPluginsTopTab(target.pluginsTopTab);
      setSelectedPluginId(target.selectedPluginId ?? null);
      if (target.sessionId && target.sessionId !== activeSessionId) {
        void client
          .invoke("session.get", { sessionId: target.sessionId })
          .then((detail) => setActiveSession(detail))
          .catch(() => {});
      }
    },
    [activeSessionId, client],
  );

  const handleGoBack = useCallback(() => {
    if (navIndex <= 0) return;
    const nextIdx = navIndex - 1;
    const target = navHistory[nextIdx];
    if (!target) return;
    setNavIndex(nextIdx);
    applyNavTarget(target);
  }, [applyNavTarget, navHistory, navIndex]);

  const handleGoForward = useCallback(() => {
    if (navIndex < 0 || navIndex >= navHistory.length - 1) return;
    const nextIdx = navIndex + 1;
    const target = navHistory[nextIdx];
    if (!target) return;
    setNavIndex(nextIdx);
    applyNavTarget(target);
  }, [applyNavTarget, navHistory, navIndex]);

  const handleOpenAuxTab = useCallback((tab: AuxPaneTabId) => {
    setAuxPaneTab(tab);
    setAuxPaneOpen(true);
  }, []);

  const handleOpenInBrowser = useCallback(
    (rawPath: string) => {
      const trimmed = rawPath.trim();
      if (!trimmed) return;
      let targetUrl = trimmed;
      if (!/^(?:https?|file):\/\//i.test(trimmed)) {
        const rootDir = (
          activeProject?.path ??
          activeSessionRef.current?.summary.cwd ??
          ""
        )
          .replace(/\\/g, "/")
          .replace(/\/+$/, "");
        let absPath = trimmed.replace(/\\/g, "/");
        const isAbsolute = /^[A-Za-z]:\//.test(absPath) || absPath.startsWith("/");
        if (!isAbsolute && rootDir) {
          absPath = `${rootDir}/${absPath.replace(/^\.\//, "")}`;
        }
        const encoded = absPath
          .split("/")
          .map((seg, idx) =>
            idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg),
          )
          .join("/");
        targetUrl = encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`;
      }
      setActiveSection("chat");
      setAuxPaneTab("browser");
      setAuxPaneOpen(true);
      void client
        .invoke("browser.act", { action: "navigate", url: targetUrl })
        .then((snap) => setBrowserState(snap))
        .catch(() => {});
    },
    [activeProject?.path, client],
  );

  const handleOpenWorkspaceFile = useCallback(
    (rawPath: string, line?: number) => {
      let cleanPath = rawPath.trim().replace(/^file:\/\/\/?/i, "");
      const rootDir = (activeProject?.path ?? activeSessionRef.current?.summary.cwd ?? "").replace(
        /\\/g,
        "/",
      );
      const normClean = cleanPath.replace(/\\/g, "/");
      if (rootDir && normClean.toLowerCase().startsWith(`${rootDir.toLowerCase()}/`)) {
        cleanPath = normClean.slice(rootDir.length + 1);
      } else {
        cleanPath = normClean.replace(/^\.\//, "");
      }
      if (line === undefined && /\.html?$/i.test(cleanPath)) {
        handleOpenInBrowser(rawPath);
        return;
      }
      setActiveSection("chat");
      setRequestedEditorFile({ path: cleanPath, line: Math.max(1, line ?? 1), nonce: Date.now() });
      setAuxPaneTab("editor");
      setAuxPaneOpen(true);
    },
    [activeProject?.path, handleOpenInBrowser],
  );

  const handleReadWorkspaceFile = useCallback(
    async (rawPath: string): Promise<string | null> => {
      const cwd = activeProject?.path ?? activeSessionRef.current?.summary.cwd;
      if (!cwd) return null;
      let cleanPath = rawPath.trim().replace(/^file:\/\/\/?/i, "").replace(/\\/g, "/");
      const normRoot = cwd.replace(/\\/g, "/");
      if (cleanPath.toLowerCase().startsWith(`${normRoot.toLowerCase()}/`)) {
        cleanPath = cleanPath.slice(normRoot.length + 1);
      }
      try {
        const doc = await client.invoke("workspace.readFile", { cwd, filePath: cleanPath });
        return doc.isBinary ? null : doc.content;
      } catch {
        return null;
      }
    },
    [activeProject?.path, client],
  );

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const cwd = activeProject?.path ?? activeSessionRef.current?.summary.cwd;
    if (!cwd) return;
    void client
      .invoke("projects.listContextCandidates", { cwd, query: "" })
      .then((list) => setPaletteFiles(list.filter((c) => c.kind === "file")))
      .catch(() => {});
  }, [commandPaletteOpen, client, activeProject?.path]);

  const handleRefreshGit = useCallback(() => {
    const cwd = activeProject?.path ?? activeSession?.summary.cwd;
    if (!cwd) return;
    void client
      .invoke("projects.gitStatus", { cwd })
      .then((status) => setGitStatus(status))
      .catch(() => {});
  }, [client, activeProject?.path, activeSession?.summary.cwd]);

  const handleRefreshSwarm = useCallback(() => {
    const cwd = activeProject?.path ?? activeSession?.summary.cwd;
    const reqSessionId = activeSessionIdRef.current;
    const reqSeq = ++swarmRefreshSeqRef.current;
    void client
      .invoke("swarm.getOverview", { ...(cwd ? { cwd } : {}), ...(reqSessionId ? { sessionId: reqSessionId } : {}) })
      .then((snapshot) => {
        if (reqSeq !== swarmRefreshSeqRef.current) return;
        setSwarm((prev) => mergeGlobalSwarmSnapshot(prev, snapshot));
        setSwarmBySession((prev) =>
          mergeSwarmSnapshotBySession(prev, snapshot, snapshot.sessionId ?? reqSessionId),
        );
      })
      .catch(() => {});
  }, [client, activeProject?.path, activeSession?.summary.cwd]);

  const handleQueryMentions = useCallback(
    (query: string) => {
      const cwd = activeProject?.path ?? activeSessionRef.current?.summary.cwd;
      if (!cwd) {
        setContextCandidates([]);
        return;
      }
      if (mentionDebounceRef.current) {
        clearTimeout(mentionDebounceRef.current);
      }
      mentionDebounceRef.current = setTimeout(() => {
        void client
          .invoke("projects.listContextCandidates", { cwd, query })
          .then((list) => setContextCandidates(list))
          .catch(() => {});
      }, 100);
    },
    [client, activeProject?.path],
  );

  const handleDraftSnapshotChange = useCallback((snapshot: ComposerLiveDraftSnapshot) => {
    liveComposerSnapshotRef.current = snapshot;
  }, []);

  const getLatestComposerDraftSnapshot = useCallback((): ComposerLiveDraftSnapshot => {
    const sid = activeSessionId ?? undefined;
    const record = sid ? getThreadDraft(threadDraftsRef.current, sid) : undefined;
    const recVersion = record?.version ?? 0;
    const cached = liveComposerSnapshotRef.current;
    const sameSession =
      cached !== null && (cached.sessionId ?? undefined) === sid;
    if (sameSession && cached.version >= recVersion) {
      const sel = normalizeDraftSelection(
        cached.text.length,
        cached.selectionStart,
        cached.selectionEnd,
      );
      return {
        text: cached.text,
        selectionStart: sel.selectionStart,
        selectionEnd: sel.selectionEnd,
        selectedText: cached.text.slice(sel.selectionStart, sel.selectionEnd),
        ...(sid ? { sessionId: sid } : {}),
        version: cached.version,
      };
    }
    const text = record?.text ?? "";
    const sel = normalizeDraftSelection(text.length, text.length, text.length);
    return {
      text,
      selectionStart: sel.selectionStart,
      selectionEnd: sel.selectionEnd,
      selectedText: "",
      ...(sid ? { sessionId: sid } : {}),
      version: recVersion,
    };
  }, [activeSessionId]);

  const invokeComposerAction = useCallback(async (
    actionId: string,
    draft: ComposerLiveDraftSnapshot,
  ): Promise<DesktopRpcMap["plugins.invokeComposerAction"]["result"]> => {
    const epoch = pluginEpoch.current;
    if (!activeSessionId || draft.sessionId !== activeSessionId || !pluginUi || pluginUi !== pluginUiRef.current ||
      toggling.current.size || !pluginUi.actions.some((action) => action.id === actionId)) return { action: "noop" };
    const res = await client.invoke("plugins.invokeComposerAction", {
      sessionId: activeSessionId, actionId, draft, revision: pluginUi.revision ?? 0,
    });
    if (epoch !== pluginEpoch.current || activeSessionIdRef.current !== activeSessionId ||
      pluginUi !== pluginUiRef.current) return { action: "noop" };
    if (res.toast) handlePluginToast(res.toast);
    else if (res.notice) showNotice(res.notice);
    if (res.action === "closePanel") {
      setPluginPanelModal(null);
    } else if (res.action === "openPanel" && res.html) {
      const action = pluginUi?.actions.find((entry) => entry.id === actionId);
      setPluginPanelModal({
        sessionId: activeSessionId,
        pluginId: action?.pluginId ?? actionId.split(":")[0]!,
        title: res.title || action?.label || actionId,
        html: res.html,
        ...(res.panelId ? { panelId: res.panelId } : {}),
        ...(res.width !== undefined ? { width: res.width } : {}),
        ...(res.height !== undefined ? { height: res.height } : {}),
        ...(res.placement ? { placement: res.placement } : {}),
        ...(res.closable !== undefined ? { closable: res.closable } : {}),
      });
    }
    return {
      ...res,
      expectedSessionId: res.expectedSessionId ?? activeSessionId,
      expectedVersion: res.expectedVersion ?? draft.version,
    };
  }, [activeSessionId, client, handlePluginToast, pluginUi, showNotice]);

  const applyPluginDraft = useCallback((directive: PluginDockModalDraftDirective) => {
    if (directive.notice) showNotice(directive.notice);
    if (directive.action === "closePanel") {
      setPluginPanelModal(null);
      return { applied: true };
    }
    if (directive.expectedSessionId !== undefined && directive.expectedSessionId !== activeSessionId) {
      return { applied: false, reason: "session_mismatch" };
    }
    if (!activeSessionId) return { applied: false, reason: "no_active_session" };
    const snapshot = getLatestComposerDraftSnapshot();
    const outcome = applyComposerDraftDirective(snapshot, directive);
    if (!outcome.applied) return { applied: false, reason: outcome.reason ?? "noop" };
    const nextDrafts = updateThreadDraft(
      threadDraftsRef.current, activeSessionId, outcome.nextText, undefined, snapshot.version + 1,
    );
    threadDraftsRef.current = nextDrafts;
    setThreadDrafts(nextDrafts);
    liveComposerSnapshotRef.current = {
      text: outcome.nextText,
      selectionStart: outcome.nextSelectionStart,
      selectionEnd: outcome.nextSelectionEnd,
      selectedText: outcome.nextText.slice(outcome.nextSelectionStart, outcome.nextSelectionEnd),
      sessionId: activeSessionId,
      version: nextDrafts[activeSessionId]?.version ?? snapshot.version + 1,
    };
    return { applied: true };
  }, [activeSessionId, getLatestComposerDraftSnapshot, showNotice]);

  const invokeSidebarSlot = useCallback((slot: PluginUiSlotContract, target: PluginSidebarTarget) => {
    const globalSidebar = !activeSessionId || (target.slot === "sidebar.project.actions" && target.projectId !== pluginProjectId) ||
      (target.slot === "sidebar.session.actions" && target.sessionId !== activeSessionId);
    const catalog = globalSidebar ? globalUi : pluginUi;
    const actionId = resolvePluginSlotActionId(slot);
    if (!actionId || toggling.current.size || !catalog?.slots?.includes(slot) || target.slot !== slot.slot) return;
    const epoch = pluginEpoch.current;
    void client.invoke("plugins.invokeSidebarAction", {
      target, actionId, slotId: slot.id, revision: catalog.revision ?? 0,
      ...(!globalSidebar && activeSessionId ? { sessionId: activeSessionId } : {}),
    }).then((res) => {
      if (epoch !== pluginEpoch.current || activeSessionIdRef.current !== activeSessionId || toggling.current.size) return;
      if (res.toast) handlePluginToast(res.toast);
      else if (res.notice) showNotice(res.notice);
      if (res.action === "closePanel") setPluginPanelModal(null);
      if (res.action === "openPanel" && res.html) {
        setPluginPanelModal({
          sessionId: activeSessionId, sidebar: true, globalSidebar, pluginId: slot.pluginId,
          title: res.title || slot.label, html: res.html,
          ...(res.panelId ? { panelId: res.panelId } : {}),
          ...(res.width !== undefined ? { width: res.width } : {}),
          ...(res.height !== undefined ? { height: res.height } : {}),
          ...(res.placement ? { placement: res.placement } : {}),
          ...(res.closable !== undefined ? { closable: res.closable } : {}),
        });
      }
    }).catch(() => {});
  }, [activeSessionId, pluginProjectId, globalUi, pluginUi, client, handlePluginToast, showNotice]);

  const invokePluginSlot = (slot: PluginUiSlotContract) => {
    const actionId = resolvePluginSlotActionId(slot);
    if (!actionId) return;
    void invokeComposerAction(actionId, getLatestComposerDraftSnapshot())
      .then((res) => {
        if (res.action === "noop" || res.action === "openPanel" || res.action === "closePanel") return;
        if (activeSessionIdRef.current === activeSessionId) {
          applyPluginDraft({ ...res, notice: undefined });
        }
      })
      .catch(() => {});
  };

  const handleDraftChange = useCallback(
    (text: string, editorVersion?: number) => {
      if (!activeSessionId) return;
      setThreadDrafts((prev) => updateThreadDraft(prev, activeSessionId, text, undefined, editorVersion));
    },
    [activeSessionId],
  );

  const handleAttachmentsChange = useCallback(
    (nextAttachments: readonly ConversationAttachment[]) => {
      if (!activeSessionId) return;
      setThreadDrafts((prev) => {
        const cur = getThreadDraft(prev, activeSessionId);
        return updateThreadDraft(prev, activeSessionId, cur.text, nextAttachments);
      });
    },
    [activeSessionId],
  );

  const handleScrollPositionChange = useCallback((sessionId: string, scrollTop: number) => {
    setThreadDrafts((prev) => updateThreadScroll(prev, sessionId, scrollTop));
  }, []);

  // A fork may finish after an approval arrives or another conversation becomes active.
  const sendHoldReason = (summary: SessionSummary) => draftHoldReason(
    summary.status === "waiting" || pendingApprovals.some((a) => a.sessionId === summary.id)
      || pendingQuestions.some((q) => q.sessionId === summary.id),
    peerTurnActive && summary.id === activeSessionId,
    activeLocale.startsWith("zh"),
  );
  const sendHoldReasonRef = useRef(sendHoldReason);
  sendHoldReasonRef.current = sendHoldReason;

  // Local workbench slash-command dispatch before sending normal prompt turns
  const executeSlashOrPrompt = useCallback(
    async (text: string, attachments: readonly ConversationAttachment[], midTurnOverride?: MidTurnMode) => {
      const trimmed = text.trim();
      const firstWord = trimmed.split(/\s+/)[0]?.toLowerCase() ?? "";
      const argText = trimmed.slice(firstWord.length).trim();

      if (firstWord === "/lang" || firstWord === "/language") {
        if (settings) {
          const parsed = argText === "system" ? "system" : parseLocaleArg(argText);
          const nextLocale: LocaleMode =
            parsed ??
            (resolveLocale(settings.appearance.locale) === "zh-CN" ? "en-US" : "zh-CN");
          handleSelectLanguage(nextLocale);
          if (activeSessionId) {
            setThreadDrafts((prev) => clearThreadDraftText(prev, activeSessionId));
          }
        }
        return;
      }

      if (firstWord === "/browser") {
        setAuxPaneTab("browser");
        setAuxPaneOpen(true);
        if (argText) {
          await client.invoke("browser.act", { action: "navigate", url: argText });
        }
        if (activeSessionId) {
          setThreadDrafts((prev) => clearThreadDraftText(prev, activeSessionId));
        }
        return;
      }

      if (firstWord === "/theme") {
        const mode: ThemeMode =
          argText === "light" || argText === "dark" || argText === "system"
            ? argText
            : windowInfo.resolvedTheme === "dark"
              ? "light"
              : "dark";
        const resolved = await client.applyTheme(mode);
        setWindowInfo((prev) => ({ ...prev, resolvedTheme: resolved }));
        if (settings) {
          const updated = await client.invoke("settings.update", {
            patch: { appearance: { ...settings.appearance, theme: mode } },
          });
          setSettings(updated);
        }
        if (activeSessionId) {
          setThreadDrafts((prev) => clearThreadDraftText(prev, activeSessionId));
        }
        const modeLabel =
          mode === "light"
            ? tApp("settings.theme.light")
            : mode === "dark"
              ? tApp("settings.theme.dark")
              : tApp("settings.theme.system");
        showNotice(tApp("notice.themeSwitched", { mode: modeLabel }));
        return;
      }

      if (firstWord === "/plugin") {
        setActiveSection("plugins");
        if (activeSessionId) {
          setThreadDrafts((prev) => clearThreadDraftText(prev, activeSessionId));
        }
        return;
      }

      if (firstWord === "/layout") {
        if (argText === "sidebar") setSidebarOpen((v) => !v);
        else setAuxPaneOpen((v) => !v);
        if (activeSessionId) {
          setThreadDrafts((prev) => clearThreadDraftText(prev, activeSessionId));
        }
        return;
      }

      let targetSession = activeSessionRef.current;
      if (!targetSession) {
        targetSession = await client.invoke("session.create", {
          ...(activeProject ? { projectId: activeProject.id, cwd: activeProject.path } : {}),
          reasoningEffort: idleReasoningEffort,
          persistentReasoning: idlePersistentReasoning,
        });
        activeSessionRef.current = targetSession;
        setActiveSession(targetSession);
        setSessions((prev) => mergeSessionSummary(prev, targetSession!.summary));
      }

      const sid = targetSession.summary.id;
      const isStreaming = targetSession.summary.status === "working";

      const goalKind = goalCommandKind(trimmed);
      if (goalKind === "prompt" && isStreaming) {
        showNotice(goalBusyMessage(activeLocale.startsWith("zh")));
        return;
      }
      if (goalKind === "control") {
        try {
          const res = await client.invoke("session.goalCommand", {
            sessionId: sid,
            command: trimmed,
          });
          if (res.goal !== undefined) {
            setGoalBySession((prev) => {
              const next = { ...prev };
              if (res.goal) next[sid] = res.goal;
              else delete next[sid];
              return next;
            });
          }
          if (res.handled && res.ok) setThreadDrafts((prev) => clearThreadDraftText(prev, sid));
          if (res.message || !res.ok || !res.handled) showNotice(res.message || tApp("notice.sendFailed"));
          return;
        } catch (err) {
          showNotice(err instanceof Error ? err.message : tApp("notice.sendFailed"));
          return;
        }
      }

      if (firstWord === "/compact") {
        const isZh = resolveLocale(settings?.appearance.locale ?? "system") === "zh-CN";
        const hasPendingDecision =
          pendingApprovals.some((a) => a.sessionId === sid) ||
          pendingQuestions.some((q) => q.sessionId === sid);
        const runningLocally = compactingSessionsRef.current.has(sid);
        const guard = getCompactionGuard({
          isStreaming,
          hasPendingApproval: hasPendingDecision,
          compactionPhase: runningLocally
            ? "running"
            : compactionStatusBySessionRef.current[sid]?.phase,
          isZh,
        });
        if (guard.blocked) {
          if (guard.hint) showNotice(guard.hint);
          return;
        }

        compactingSessionsRef.current.add(sid);
        setCompactionStatusBySession((prev) => ({
          ...prev,
          [sid]: {
            phase: "running",
            reason: "manual",
            updatedAt: Date.now(),
            recentlyCompacted: prev[sid]?.recentlyCompacted ?? false,
          },
        }));
        try {
          const res = await client.invoke("session.compact", {
            sessionId: sid,
            ...(argText ? { customInstructions: argText } : {}),
          });
          if (!res.ok) {
            const errText =
              res.summary || (isZh ? "上下文压缩失败" : "Context compaction failed");
            setCompactionStatusBySession((prev) => ({
              ...prev,
              [sid]: {
                phase: "error",
                reason: "manual",
                error: errText,
                updatedAt: Date.now(),
                recentlyCompacted: prev[sid]?.recentlyCompacted ?? false,
              },
            }));
            return;
          }
          if (res.compacted) {
            const refreshed = await client
              .invoke("session.get", { sessionId: sid })
              .catch(() => null);
            if (refreshed) {
              if (activeSessionRef.current?.summary.id === sid) {
                activeSessionRef.current = refreshed;
                setActiveSession(refreshed);
              }
              const lastCompactMsg = [...refreshed.messages]
                .reverse()
                .find((m) => Boolean(m.compaction));
              if (lastCompactMsg) {
                compactionSourceMsgIdBySessionRef.current.set(sid, lastCompactMsg.id);
              }
            }
            setCompactionStatusBySession((prev) => ({
              ...prev,
              [sid]: {
                phase: "done",
                reason: "manual",
                ...(res.tokensBefore !== undefined
                  ? { tokensBefore: res.tokensBefore }
                  : {}),
                ...(res.tokensAfter !== undefined
                  ? { tokensAfter: res.tokensAfter }
                  : {}),
                updatedAt: Date.now(),
                recentlyCompacted: true,
              },
            }));
            setThreadDrafts((prev) => clearThreadDraftText(prev, sid));
          } else {
            setCompactionStatusBySession((prev) => ({
              ...prev,
              [sid]: {
                phase: "skipped",
                reason: "manual",
                updatedAt: Date.now(),
                recentlyCompacted: prev[sid]?.recentlyCompacted ?? false,
              },
            }));
            setThreadDrafts((prev) => clearThreadDraftText(prev, sid));
          }
        } catch (err) {
          const errMsg =
            err instanceof Error
              ? err.message
              : isZh
                ? "上下文压缩失败"
                : "Context compaction failed";
          setCompactionStatusBySession((prev) => ({
            ...prev,
            [sid]: {
              phase: "error",
              reason: "manual",
              error: errMsg,
              updatedAt: Date.now(),
              recentlyCompacted: prev[sid]?.recentlyCompacted ?? false,
            },
          }));
        } finally {
          compactingSessionsRef.current.delete(sid);
        }
        return;
      }

      if (firstWord === "/fork" && !isStreaming) {
        const forked = await client.invoke("session.fork", {
          sessionId: sid,
          entryId: argText || targetSession.summary.leafId,
        });
        activeSessionRef.current = forked;
        setActiveSession(forked);
        setThreadDrafts((prev) => clearThreadDraftText(prev, sid));
        showNotice(tApp("notice.forkedBranches", { count: forked.branches.length }));
        return;
      }

      const holdReason = sendHoldReasonRef.current(targetSession.summary);
      if (holdReason) {
        showNotice(holdReason);
        return;
      }
      const action = resolveSubmissionAction({
        isStreaming,
        midTurnMode: midTurnOverride ?? midTurnMode,
        text: trimmed,
        attachmentsCount: attachments.length,
      });

      if (action === "noop") return;

      const submitted = liveComposerSnapshotRef.current;
      const clearedDrafts = clearThreadDraftText(
        threadDraftsRef.current, sid, submitted?.sessionId === sid ? submitted.version : 0,
      );
      const expectedDraftVersion = clearedDrafts[sid]?.version ?? 1;
      threadDraftsRef.current = clearedDrafts;
      setThreadDrafts(clearedDrafts);
      setScrollToBottomNonce((n) => n + 1);

      try {
        await sendSessionTurn({ client, setActiveSession, sessionId: sid, action, text: trimmed, attachments });
      } catch (err) {
        // Restore the failed send draft only if the user hasn't started typing a newer draft.
        const currentSnap = threadDraftsRef.current[sid];
        const canRestore =
          (currentSnap?.version ?? 0) === expectedDraftVersion &&
          (currentSnap?.text.trim().length ?? 0) === 0 &&
          (currentSnap?.attachments.length ?? 0) === 0;
        const nextDrafts = restoreThreadDraftIfUnchanged(
          threadDraftsRef.current,
          sid,
          expectedDraftVersion,
          text,
          attachments,
        );
        threadDraftsRef.current = nextDrafts;
        setThreadDrafts((prev) =>
          restoreThreadDraftIfUnchanged(
            prev,
            sid,
            expectedDraftVersion,
            text,
            attachments,
          ),
        );
        const errMsg = err instanceof Error ? err.message : tApp("notice.sendFailed");
        const isZh = resolveLocale(settings?.appearance.locale ?? "system") === "zh-CN";
        showNotice(
          canRestore
            ? errMsg
            : isZh
              ? `${errMsg}（已保留你正在输入的新草稿）`
              : `${errMsg} (kept your newer draft)`,
        );
      }
    },
    [
      activeProject,
      activeSession,
      activeSessionId,
      client,
      midTurnMode,
      activeLocale,
      pendingApprovals,
      pendingQuestions,
      settings,
      showNotice,
      tApp,
      windowInfo.resolvedTheme,
    ],
  );

  const handleConversationOnlyChange = useCallback((next: boolean) => {
    setRevertConversationOnly(next);
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem("zenshi.revertModalConversationOnly", String(next));
      }
    } catch {
      // Ignore storage quota errors
    }
  }, []);

  const handleRequestRevertMessage = useCallback(
    (messageId: string) => {
      const cur = activeSessionRef.current;
      if (!cur || !activeSessionId || cur.summary.status === "working") return;
      const targetMsg = cur.messages.find((m) => m.id === messageId && m.role === "user");
      if (!targetMsg) return;
      setRevertModal({
        sessionId: activeSessionId,
        messageId,
        loading: true,
        submitting: false,
        checkpointId: null,
        files: [],
        fetchError: null,
        fileRevertBlockedByFork: false,
      });
      void client
        .invoke("session.revertPreview", { sessionId: activeSessionId, messageId })
        .then((preview) => {
          setRevertModal((prev) =>
            prev && prev.sessionId === activeSessionId && prev.messageId === messageId
              ? {
                  ...prev,
                  loading: false,
                  checkpointId: preview.checkpointId ?? null,
                  files: preview.files ?? [],
                  fetchError: preview.error ?? null,
                  fileRevertBlockedByFork: Boolean(preview.fileRevertBlockedByFork),
                }
              : prev,
          );
        })
        .catch((err: unknown) => {
          setRevertModal((prev) =>
            prev && prev.sessionId === activeSessionId && prev.messageId === messageId
              ? {
                  ...prev,
                  loading: false,
                  fetchError: err instanceof Error ? err.message : String(err),
                }
              : prev,
          );
        });
    },
    [activeSessionId, client],
  );

  const handleConfirmRevert = useCallback(() => {
    if (!revertModal || revertModal.submitting) return;
    const { sessionId, messageId, checkpointId, fileRevertBlockedByFork } = revertModal;
    const cur = activeSessionRef.current;
    const targetMsg = cur?.messages.find((m) => m.id === messageId);
    const effectiveConversationOnly = fileRevertBlockedByFork || revertConversationOnly;

    // Save prior composer state so we can restore it cleanly if revert fails
    const priorDraft = getThreadDraft(threadDrafts, sessionId);
    if (targetMsg) {
      setThreadDrafts((prev) =>
        updateThreadDraft(prev, sessionId, targetMsg.content, targetMsg.attachments ?? []),
      );
    }
    setRevertModal((prev) => (prev ? { ...prev, submitting: true } : null));

    void client
      .invoke("session.revert", {
        sessionId,
        messageId,
        conversationOnly: effectiveConversationOnly,
        ...(checkpointId ? { checkpointId } : {}),
      })
      .then((res) => {
        activeSessionRef.current = res.session;
        setActiveSession(res.session);
        setSessions((prev) => mergeSessionSummary(prev, res.session.summary));
        setThreadDrafts((prev) =>
          updateThreadDraft(prev, sessionId, res.restoredText, res.restoredAttachments),
        );
        setRevertModal(null);
        const isZh = activeLocale.startsWith("zh");
        const touchedCount = res.restoredFiles.length + res.deletedNewFiles.length;
        if (!effectiveConversationOnly && touchedCount > 0) {
          showNotice(
            isZh
              ? `已撤销至此处，还原 ${touchedCount} 个文件更改，消息已填回输入框`
              : `Reverted to here, restored ${touchedCount} file(s), and placed prompt in composer`,
          );
        } else {
          showNotice(
            isZh
              ? "已撤销至此处，消息已填回输入框"
              : "Reverted to here and restored prompt to composer",
          );
        }
        if (typeof document !== "undefined") {
          requestAnimationFrame(() => {
            const box = document.querySelector<HTMLTextAreaElement>(
              '[data-testid="agent-input-box"]',
            );
            if (box) {
              box.focus();
              const end = box.value.length;
              box.setSelectionRange(end, end);
            }
          });
        }
      })
      .catch((err: unknown) => {
        setThreadDrafts((prev) =>
          updateThreadDraft(prev, sessionId, priorDraft.text, priorDraft.attachments),
        );
        setRevertModal(null);
        const isZh = activeLocale.startsWith("zh");
        showNotice(
          err instanceof Error
            ? `${isZh ? "未能还原对话：" : "Failed to revert conversation: "}${err.message}`
            : isZh
              ? "未能还原对话"
              : "Failed to revert conversation",
        );
      });
  }, [
    revertModal,
    revertConversationOnly,
    threadDrafts,
    client,
    activeLocale,
    showNotice,
  ]);

  const handleForkMessage = useCallback(
    (messageId: string) => {
      if (!activeSessionId) return;
      void client
        .invoke("session.fork", { sessionId: activeSessionId, entryId: messageId })
        .then((forked) => {
          activeSessionRef.current = forked;
          setActiveSession(forked);
          showNotice(tApp("notice.forkedBranches", { count: forked.branches.length }));
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.forkFailed"));
        });
    },
    [activeSessionId, client, showNotice, tApp],
  );

  const removeDeletedRows = useCallback((removed: ReadonlySet<string>) => {
    if (!removed.size) return;
    setSessions((prev) => prev.filter((session) => !removed.has(session.id)));
    const keep = (entry: NavHistoryEntry) => !entry.sessionId || !removed.has(entry.sessionId);
    setNavIndex((index) => navHistory.slice(0, index + 1).filter(keep).length - 1);
    setNavHistory((prev) => prev.filter(keep));
  }, [navHistory]);

  const protectedAtConfirmation = useCallback(() => {
    const ids = new Set([...protectedSessionIds, ...getDraftSessionIds(threadDraftsRef.current)]);
    const live = liveComposerSnapshotRef.current;
    if (live?.sessionId && live.text.trim()) ids.add(live.sessionId);
    return ids;
  }, [protectedSessionIds]);

  const handleManageConversations = useCallback(async (request: ConversationBatch) => {
    const protectedIds = protectedAtConfirmation();
    const selected = request.selected.filter(({ id }) => id !== activeSessionIdRef.current && !protectedIds.has(id));
    const result = await client.invoke("session.manage", { ...request, selected });
    removeDeletedRows(new Set(result.deleted));
    const changed = result.deleted.length + (result.archived?.length ?? 0);
    const skipped = request.selected.length - changed;
    const isZh = activeLocale.startsWith("zh");
    if (result.persistenceFailed) {
      showToast({ status: "error", durationMs: 0, message: isZh
        ? `已处理 ${changed} 个会话，跳过 ${skipped} 个。会话列表保存失败，重启后更改可能丢失。`
        : `Updated ${changed}, skipped ${skipped}. Couldn’t save the list. Changes may be lost after restart.` });
    } else if (skipped) {
      showToast({ status: "warning", durationMs: 6000, message: isZh
        ? `已处理 ${changed} 个会话，${skipped} 个已变更、正在使用或操作失败。`
        : `Updated ${changed}. ${skipped} changed, were in use, or could not be updated.` });
    }
    return result;
  }, [activeLocale, client, protectedAtConfirmation, removeDeletedRows, showToast]);

  const handleDeleteSession = useCallback(
    async (sessionId: string, expected: SessionSummary) => {
      if (protectedAtConfirmation().has(sessionId) || !(await client.invoke("session.delete", { sessionId, expected })).ok) {
        throw new Error("Conversation changed or is in use.");
      }
      removeDeletedRows(new Set([sessionId]));
      if (activeSessionIdRef.current !== sessionId) return;
      const next = sessions.find((s) => s.id !== sessionId && !s.archived);
      if (next) handleSelectSession(next.id);
      else handleNewConversation();
    },
    [client, handleNewConversation, handleSelectSession, protectedAtConfirmation, removeDeletedRows, sessions],
  );

  const handleRetryMessage = useCallback(
    (assistantMsgId: string) => {
      const cur = activeSessionRef.current;
      if (!cur || cur.summary.id !== activeSessionId) return;
      void retryHistoryMessage({
        client, session: cur, assistantMsgId, midTurnMode, setActiveSession,
        holdReason: (summary, text) => {
          if (summary.status === "working" && goalCommandKind(text) === "prompt") {
            return goalBusyMessage(activeLocale.startsWith("zh"));
          }
          return sendHoldReasonRef.current(summary);
        },
        onForked: (summary) => {
          setSessions((prev) => mergeSessionSummary(prev, summary));
          if (activeSessionIdRef.current === summary.id) setScrollToBottomNonce((n) => n + 1);
        },
      }).catch((err: unknown) => {
        showNotice(err instanceof Error ? err.message : tApp("notice.retryFailed"));
      });
    },
    [activeLocale, activeSessionId, client, midTurnMode, showNotice, tApp],
  );

  const handleEditMessage = useCallback(
    (userMsgId: string, newContent: string) => {
      const cur = activeSessionRef.current;
      if (!cur || !activeSessionId) return;
      const targetMsg = cur.messages.find((m) => m.id === userMsgId);
      if (!targetMsg) return;
      void client
        .invoke("session.fork", { sessionId: activeSessionId, entryId: targetMsg.parentId })
        .then((forked) => {
          activeSessionRef.current = forked;
          setActiveSession(forked);
          setSessions((prev) => mergeSessionSummary(prev, forked.summary));
          return executeSlashOrPrompt(newContent, targetMsg.attachments ?? []);
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.editResendFailed"));
        });
    },
    [activeSessionId, client, executeSlashOrPrompt, showNotice, tApp],
  );

  const handleCancelQueued = useCallback(
    (turnId: string) => {
      if (!activeSessionId) return;
      void client
        .invoke("session.cancelQueued", { sessionId: activeSessionId, turnId })
        .then((res) => {
          setActiveSession((prev) =>
            prev && prev.summary.id === activeSessionId
              ? { ...prev, queuedTurns: res.queuedTurns }
              : prev,
          );
        })
        .catch(() => {});
    },
    [activeSessionId, client],
  );

  const handleReorderQueued = useCallback(
    (orderedIds: readonly string[]) => {
      if (!activeSessionId) return;
      void client
        .invoke("session.reorderQueued", { sessionId: activeSessionId, orderedIds })
        .then((res) => {
          setActiveSession((prev) =>
            prev && prev.summary.id === activeSessionId
              ? { ...prev, queuedTurns: res.queuedTurns }
              : prev,
          );
        })
        .catch(() => {});
    },
    [activeSessionId, client],
  );

  const handlePromoteQueued = useCallback(
    (turnId: string) => {
      if (!activeSessionId) return;
      void client
        .invoke("session.promoteQueued", { sessionId: activeSessionId, turnId })
        .then((res) => {
          setActiveSession((prev) =>
            prev && prev.summary.id === activeSessionId
              ? { ...prev, queuedTurns: res.queuedTurns }
              : prev,
          );
          if (!res.ok) {
            showNotice(res.error ?? tApp("notice.sendFailed"));
          }
        })
        .catch((err: unknown) => {
          showNotice(err instanceof Error ? err.message : tApp("notice.sendFailed"));
        });
    },
    [activeSessionId, client, showNotice, tApp],
  );

  const handleRespondApproval = useCallback(
    (requestId: string, decision: ApprovalDecisionType) => {
      void client.invoke("session.respondApproval", { requestId, decision }).then(({ ok }) => {
        if (ok) setPendingApprovals((prev) => prev.filter((p) => p.requestId !== requestId));
      }).catch(() => showNotice(activeLocale.startsWith("zh") ? "审批未送达，请重试" : "Couldn’t send the decision. Try again."));
    },
    [client, activeLocale, showNotice],
  );

  const handleRespondQuestion = useCallback(
    (requestId: string, answers: Readonly<Record<string, readonly string[]>>) => {
      setPendingQuestions((prev) => prev.filter((q) => q.requestId !== requestId));
      void client.invoke("session.respondQuestion", { requestId, answers }).catch(() => {});
    },
    [client],
  );

  const handleOpenArtifact = useCallback(
    (artifact: ArtifactSummary) => {
      const scoped: ArtifactSummary =
        artifact.sessionId || !activeSessionId
          ? artifact
          : { ...artifact, sessionId: activeSessionId };
      setArtifacts((prev) => {
        const exists = prev.some((a) => a.id === scoped.id);
        return exists
          ? prev.map((a) => (a.id === scoped.id ? scoped : a))
          : [scoped, ...prev];
      });
      setSelectedArtifactId(scoped.id);
      setAuxPaneTab("artifacts");
      setAuxPaneOpen(true);
    },
    [activeSessionId],
  );

  const handleSelectSlashFromPalette = useCallback(
    (commandName: string) => {
      setActiveSection("chat");
      if (activeSessionId) {
        setThreadDrafts((prev) => updateThreadDraft(prev, activeSessionId, `${commandName} `));
      }
    },
    [activeSessionId],
  );

  // Derived counters & active records
  const activeDraft = getThreadDraft(threadDrafts, activeSessionId);

  const shareAgentsAcrossSessions = settings?.appearance.shareAgentsAcrossSessions === true;

  const visibleSubagents = useMemo(
    () => resolveVisibleSubagents(subagents, activeSessionId, shareAgentsAcrossSessions),
    [shareAgentsAcrossSessions, subagents, activeSessionId],
  );
  const subagentSessionTitles = useMemo(() => {
    const titles = new Map<string, string>();
    if (shareAgentsAcrossSessions) {
      for (const session of sessions) titles.set(session.id, session.title);
    }
    if (activeSessionId && activeSession?.summary.title) {
      titles.set(activeSessionId, activeSession.summary.title);
    }
    return titles;
  }, [sessions, shareAgentsAcrossSessions, activeSessionId, activeSession?.summary.title]);

  const visibleArtifacts = useMemo(() => {
    if (!activeSessionId) return [];
    const byKey = new Map<string, ArtifactSummary>();
    const put = (art: ArtifactSummary) => {
      const stamped: ArtifactSummary = { ...art, sessionId: activeSessionId };
      const dedupeKey = stamped.path ? `${stamped.id}::${stamped.path.toLowerCase()}` : stamped.id;
      const existing = byKey.get(dedupeKey) ?? byKey.get(stamped.id);
      if (!existing || stamped.updatedAt >= existing.updatedAt) {
        byKey.set(stamped.id, stamped);
      }
    };
    for (const art of artifacts) {
      if (art.sessionId === activeSessionId) {
        put(art);
      }
    }
    if (activeSession && activeSession.summary.id === activeSessionId) {
      for (const msg of activeSession.messages) {
        if (!msg.artifacts) continue;
        for (const art of msg.artifacts) {
          put(art);
        }
      }
    }
    return [...byKey.values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }, [activeSession, activeSessionId, artifacts]);

  const activeSessionHasSwarmActivity = useMemo(() => {
    if (!activeSession) return false;
    for (const msg of activeSession.messages) {
      if (!msg.toolCalls) continue;
      for (const tc of msg.toolCalls) {
        if (
          tc.name === "swarm" ||
          tc.name === "post_message" ||
          tc.name === "read_board" ||
          tc.name === "swarm_wait"
        ) {
          return true;
        }
      }
    }
    return false;
  }, [activeSession]);

  const visibleSwarm = useMemo<SwarmOverviewSnapshot>(
    () =>
      resolveVisibleSwarm({
        swarm,
        swarmBySession,
        activeSessionId,
        activeCwd: activeSession?.summary.cwd,
        shareAgentsAcrossSessions,
        activeSessionHasSwarmActivity,
      }),
    [
      shareAgentsAcrossSessions,
      swarm,
      swarmBySession,
      activeSession?.summary.cwd,
      activeSessionId,
      activeSessionHasSwarmActivity,
    ],
  );

  const activeAgentCount = useMemo(() => {
    const workingSessions = sessions.filter((s) => s.status === "working").length;
    const runningSubagents = visibleSubagents.filter((s) => s.status === "running").length;
    const runningSubagentNames = new Set(
      visibleSubagents.filter((s) => s.status === "running").map((s) => s.name.replace(/^@/, "")),
    );
    const distinctWorkingSwarmWorkers = visibleSwarm.members.filter(
      (m) =>
        m.state === "working" &&
        m.name.toLowerCase() !== "coordinator" &&
        !runningSubagentNames.has(m.name),
    ).length;
    // Avoid double-counting the coordinator session and swarm workers mirrored into subagents.
    const childCount = runningSubagents + distinctWorkingSwarmWorkers;
    if (childCount > 0) return childCount;
    return workingSessions;
  }, [sessions, visibleSubagents, visibleSwarm]);

  const activeGroupId = activeSession?.summary.groupId ??
    settings?.projectOverrides[activeProject?.id ?? ""]?.activeRoutingGroupId ??
    settings?.routing.activeGroupId ?? "";
  const activeRoutingGroupLabel = useMemo(() => {
    const pinned = settings?.routing.endpoints.find((ep) => `model/${ep.id}` === activeGroupId);
    const found = settings?.routing.groups.find((g) => g.id === activeGroupId);
    return pinned?.model ?? found?.label ?? activeGroupId;
  }, [settings, activeGroupId]);

  const swarmOwner = visibleSwarm.sessionId && visibleSwarm.sessionId !== activeSessionId
    ? sessions.find((session) => session.id === visibleSwarm.sessionId)
    : activeSession?.summary;
  const swarmText = swarmLabels(activeLocale);
  const chatSwarm = activeSessionId ? swarmBySession[activeSessionId] : undefined;
  const frozenSwarm = chatSwarm?.members.some((member) => member.state === "frozen");
  const canControlSwarm = activeSessionId && visibleSwarm.sessionId === activeSessionId && visibleSwarm.paused !== undefined;
  const changeSwarm = async (action: "pause" | "resume" | "discard") => {
    const sessionId = activeSessionId;
    if (!sessionId || sessionId !== activeSessionIdRef.current) return;
    try {
      if (action === "resume" || (action === "discard" && chatSwarm?.paused)) {
        const snapshot = await client.invoke(action === "resume" ? "swarm.resume" : "swarm.discard", { sessionId });
        setSwarmBySession((prev) => mergeSwarmSnapshotBySession(prev, snapshot, sessionId));
        if (sessionId === activeSessionIdRef.current) setSwarm((prev) => mergeGlobalSwarmSnapshot(prev, snapshot));
      } else {
        await client.invoke("session.abort", { sessionId, discardSwarm: action === "discard" });
      }
    } catch {
      showNotice(swarmText.controlError);
    }
  };
  const swarmMainModel = swarmOwner?.groupId || swarmOwner?.model;
  const delegation = swarmOwner?.swarmModel || (settings && delegationDefault(settings.routing, "worker"));
  const swarmDefaultModel = delegation && delegation !== "inherit" ? delegation : swarmMainModel;

  const enabledPluginsCount = useMemo(
    () => plugins.filter((p) => p.installed && p.enabled).length,
    [plugins],
  );

  const hasLiveEndpoint = useMemo(
    () =>
      Boolean(
        settings?.routing.endpoints.some(
          (ep) =>
            ep.enabled &&
            (Boolean(ep.hasApiKey) ||
              ep.billing === "local" ||
              ep.billing === "subscription" ||
              ep.baseUrl.includes("127.0.0.1") ||
              ep.baseUrl.includes("localhost")),
        ),
      ),
    [settings?.routing.endpoints],
  );

  const currentSessionStatus = activeSession?.summary.status ?? null;
  useEffect(() => {
    const prev = prevSessionStatusRef.current;
    prevSessionStatusRef.current = currentSessionStatus;
    if (prev !== "working" && currentSessionStatus === "working") {
      runStartedAtRef.current = Date.now();
    }
    if (prev === "working" && currentSessionStatus && currentSessionStatus !== "working") {
      const elapsedMs = runStartedAtRef.current > 0 ? Date.now() - runStartedAtRef.current : 0;
      runStartedAtRef.current = 0;
      const nextPhase =
        currentSessionStatus === "error"
          ? "error-halted"
          : elapsedMs >= 15_000
            ? "long-task-complete"
            : "complete";
      setAuraSettlePhase(nextPhase);
      if (
        (nextPhase === "complete" || nextPhase === "long-task-complete") &&
        (settingsRef.current?.appearance.soundCues ?? true) &&
        !settingsRef.current?.appearance.reducedMotion
      ) {
        playCompletionCue();
      }
      const timer = setTimeout(() => setAuraSettlePhase("idle"), 1600);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [currentSessionStatus]);

  const findMatchedMsgIds = useMemo(() => {
    const q = findQuery.trim().toLowerCase();
    if (!findBarOpen || !q || !activeSession) return [];
    const ids: string[] = [];
    for (const m of activeSession.messages) {
      const hay = `${m.content}\n${m.thinking ?? ""}\n${m.compaction?.summary ?? ""}`.toLowerCase();
      if (hay.includes(q)) {
        ids.push(m.id);
      }
    }
    return ids;
  }, [activeSession, findBarOpen, findQuery]);

  const jumpToFindMatch = useCallback(
    (delta: 1 | -1) => {
      if (findMatchedMsgIds.length === 0) return;
      const nextIdx =
        (findCursor + delta + findMatchedMsgIds.length) % findMatchedMsgIds.length;
      setFindCursor(nextIdx);
      const targetId = findMatchedMsgIds[nextIdx];
      if (targetId && typeof document !== "undefined") {
        document.getElementById(`zenshi-msg-${targetId}`)?.scrollIntoView({
          behavior: settingsRef.current?.appearance.reducedMotion ? "auto" : "smooth",
          block: "center",
        });
      }
    },
    [findCursor, findMatchedMsgIds],
  );

  if (isQuickEntryWindow) {
    const isZhQuick = activeLocale.startsWith("zh");
    const submitQuickEntry = async () => {
      const clean = quickEntryDraft.trim();
      if (!clean || quickEntrySubmitting || !quickTarget?.available) return;
      setQuickEntrySubmitting(true);
      try {
        const result = await client.invoke("quickEntry.submit", { prompt: clean, expected: quickTarget });
        if (result.ok) {
          setQuickEntryDraft("");
          setQuickChanged(false);
        } else {
          setQuickChanged(true);
          await refreshQuickTarget();
        }
      } catch {
        setQuickChanged(true);
        await refreshQuickTarget();
      } finally {
        setQuickEntrySubmitting(false);
      }
    };
    return (
      <main
        data-testid="quick-entry-spotlight"
        className="zenshi-drag-region flex h-full w-full flex-col justify-between rounded-xl border border-zenshi-border-strong bg-zenshi-card px-4 py-3 text-zenshi-fg"
      >
        <div className="zenshi-no-drag flex items-center gap-2.5">
          <ZenshiInkMark
            className="h-5 w-5 shrink-0"
            iconId={settings?.appearance.appIcon ?? "starflower-light"}
          />
          <input
            type="text"
            value={quickEntryDraft}
            onChange={(e) => setQuickEntryDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submitQuickEntry();
              } else if (e.key === "Escape") {
                e.preventDefault();
                void client.window.close();
              }
            }}
            placeholder={
              isZhQuick ? "随时向 Zenshi 提问或派发编码任务…" : "Ask Zenshi or dispatch a task…"
            }
            aria-label="Quick entry prompt"
            className="zenshi-bare-input h-8 min-w-0 flex-1 bg-transparent text-sm text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
            autoFocus
          />
          <button
            type="button"
            disabled={!quickEntryDraft.trim() || quickEntrySubmitting || !quickTarget?.available}
            onClick={() => void submitQuickEntry()}
            aria-label="Send quick prompt"
            className="inline-flex h-7 items-center gap-1 rounded-full bg-zenshi-primary px-2.5 text-xs font-medium text-zenshi-primary-fg disabled:opacity-40"
          >
            <CornerDownLeft className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="flex items-center justify-between text-[11px] text-zenshi-muted">
          <span data-privacy="sensitive" className="min-w-0 truncate" title={quickTarget?.cwd}>{quickTarget?.label ?? "Zenshi Quick Entry"}</span>
          <span role="status" className="shrink-0">{quickTarget && !quickTarget.available
            ? (isZhQuick ? "请先选择可用项目" : "Select an available project")
            : quickChanged ? (isZhQuick ? "未发送，请确认目标后重试" : "Not sent. Check the destination and retry.") : "Enter · Esc"}</span>
        </div>
      </main>
    );
  }

  const activeSessionNeedsDecision = useMemo(
    () =>
      pendingApprovals.some((a) => activeSessionId === a.sessionId || a.peerTask?.senderId === activeSessionId) ||
      pendingQuestions.some((q) => !activeSessionId || q.sessionId === activeSessionId),
    [activeSessionId, pendingApprovals, pendingQuestions],
  );

  const auraPhase: HorizonAuraPhase = useMemo(() => {
    if (activeSessionNeedsDecision) return "awaiting-decision";
    if (currentSessionStatus === "working") return "running";
    if (currentSessionStatus === "error") return "error-halted";
    return auraSettlePhase;
  }, [activeSessionNeedsDecision, auraSettlePhase, currentSessionStatus]);

  const conversationWidth = settings?.appearance.conversationWidth ?? "760px";

  if (bootError) {
    return (
      <main className="flex h-full w-full items-center justify-center bg-zenshi-bg p-6 text-zenshi-fg">
        <div className="max-w-md rounded-lg border border-zenshi-border-strong bg-zenshi-card p-6">
          <h1 className="font-display text-base font-semibold text-zenshi-danger">
            Failed to initialize Zenshi Desktop
          </h1>
          <p className="mt-2 font-mono text-xs text-zenshi-muted">{bootError}</p>
        </div>
      </main>
    );
  }

  if (!bootLoaded || !settings || !swarm) {
    return (
      <main className="flex h-full w-full items-center justify-center bg-zenshi-bg text-zenshi-fg">
        <ZenshiInkMark
          className="h-16 w-16 opacity-20"
          iconId={settings?.appearance.appIcon ?? "portrait-light"}
        />
      </main>
    );
  }

  const skipOnboardingQuery =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("skipOnboarding") === "1";

  if (authStatus && !authStatus.authenticated && !skipOnboardingQuery) {
    return (
      <I18nProvider mode={settings.appearance.locale ?? "system"}>
        <OnboardingGate
          authStatus={authStatus}
          platform={windowInfo.platform}
          isMaximized={windowInfo.isMaximized}
          resolvedTheme={windowInfo.resolvedTheme}
          themeMode={settings.appearance.theme}
          appIcon={settings.appearance.appIcon ?? "portrait-light"}
          onSelectTheme={(mode) => {
            void client.applyTheme(mode).then((resolved) => {
              setWindowInfo((prev) => ({ ...prev, resolvedTheme: resolved }));
            });
            const nextAppearance = { ...settings.appearance, theme: mode };
            setSettings({ ...settings, appearance: nextAppearance });
            void client
              .invoke("settings.update", { patch: { appearance: nextAppearance } })
              .then((updated) => setSettings(updated))
              .catch(() => {});
          }}
          onSelectLanguage={handleSelectLanguage}
          onRegister={async (input) => {
            const nextAuth = await client.invoke("auth.register", {
              username: input.username,
              password: input.password,
              theme: input.theme,
            });
            setAuthStatus(nextAuth);
            if (nextAuth.currentUser?.displayName) {
              setUserName(nextAuth.currentUser.displayName);
            }
            if (input.layoutPreset) {
              const appearancePatch = {
                theme: input.theme,
                layoutPreset: input.layoutPreset,
                conversationWidth:
                  input.layoutPreset === "knowledge"
                    ? ("760px" as const)
                    : ("920px" as const),
              };
              setSettings({ ...settings, appearance: { ...settings.appearance, ...appearancePatch } });
              void client
                .invoke("settings.update", { patch: { appearance: appearancePatch } })
                .then((updated) => setSettings(updated))
                .catch(() => {});
            }
          }}
          onLogin={async (input) => {
            const nextAuth = await client.invoke("auth.login", input);
            setAuthStatus(nextAuth);
            if (nextAuth.currentUser?.displayName) {
              setUserName(nextAuth.currentUser.displayName);
            }
          }}
          onMinimize={() => {
            void client.window.minimize();
          }}
          onToggleMaximize={() => {
            void (windowInfo.isMaximized
              ? client.window.unmaximize()
              : client.window.maximize());
          }}
          onClose={() => {
            void client.window.close();
          }}
        />
      <TooltipLayer />
      </I18nProvider>
    );
  }

  return (
    <I18nProvider mode={settings.appearance.locale ?? "system"}>
      <div
        className="flex h-full w-full flex-col overflow-hidden bg-zenshi-bg text-zenshi-fg"
        data-testid="page-container"
      >
      {/* Frameless Minimal Top Bar */}
      <TitleBar
        platform={windowInfo.platform}
        isMaximized={windowInfo.isMaximized}
        resolvedTheme={windowInfo.resolvedTheme}
        themeMode={settings.appearance.theme}
        surfacePalette={settings.appearance.surfacePalette ?? "default"}
        appIcon={settings.appearance.appIcon ?? "portrait-light"}
        sidebarOpen={sidebarOpen}
        auxPaneOpen={auxPaneOpen}
        {...(activeProject?.name ? { projectName: activeProject.name } : {})}
        {...(activeProject?.gitBranch ? { gitBranch: activeProject.gitBranch } : {})}
        activeSection={activeSection}
        activeSessionId={activeSessionId}
        {...(activeSession?.summary.title
          ? { activeThreadTitle: activeSession.summary.title }
          : {})}
        activeSessionPinned={Boolean(activeSession?.summary.pinned)}
        activeSessionArchived={Boolean(activeSession?.summary.archived)}
        activeSessionUnread={(activeSession?.summary.unreadCount ?? 0) > 0}
        hasSplitPane={Boolean(splitPane)}
        mascotStyle={settings.appearance.mascotStyle ?? "obsidian"}
        onRenameSession={handleRenameSession}
        onTogglePinSession={handleTogglePinSession}
        onToggleUnreadSession={handleToggleUnreadSession}
        onToggleArchiveSession={handleToggleArchiveSession}
        onSplitSession={handleSplitSession}
        onCopySessionMeta={handleCopySessionMeta}
        onDuplicateSession={handleDuplicateSession}
        plugins={plugins}
        onOpenPlugins={() => setActiveSection("plugins")}
        onSelectPlugin={() => {
          setPluginsTopTab("installed");
          setActiveSection("plugins");
        }}
        streamerMode={settings.appearance.streamerMode === true}
        onToggleStreamerMode={() => {
          const nextStreamer = !(settings.appearance.streamerMode === true);
          setSettings((prev) =>
            prev
              ? {
                  ...prev,
                  appearance: { ...prev.appearance, streamerMode: nextStreamer },
                }
              : prev,
          );
          void client
            .invoke("settings.update", {
              patch: {
                appearance: {
                  ...settings.appearance,
                  streamerMode: nextStreamer,
                },
              },
            })
            .then((updated) => setSettings(updated))
            .catch(() => {});
        }}
        activeAgentCount={activeAgentCount}
        canGoBack={navIndex > 0}
        canGoForward={navIndex >= 0 && navIndex < navHistory.length - 1}
        onGoBack={handleGoBack}
        onGoForward={handleGoForward}
        onNewConversation={() => handleNewConversation()}
        onOpenFolder={() => {
          void handlePickProjectFolder();
        }}
        onOpenSettings={() => handleOpenSettings("general")}
        onOpenAbout={() => handleOpenSettings("about-app")}
        appVersion={updaterState?.currentVersion ?? "0.1.4"}
        onZoomIn={() => {
          void client.window
            .zoomIn()
            .then((next) => {
              setSettings((prev) =>
                prev ? { ...prev, appearance: { ...prev.appearance, zoomLevel: next } } : prev,
              );
              return client.invoke("settings.update", {
                patch: { appearance: { ...settings.appearance, zoomLevel: next } },
              });
            })
            .catch(() => {});
        }}
        onZoomOut={() => {
          void client.window
            .zoomOut()
            .then((next) => {
              setSettings((prev) =>
                prev ? { ...prev, appearance: { ...prev.appearance, zoomLevel: next } } : prev,
              );
              return client.invoke("settings.update", {
                patch: { appearance: { ...settings.appearance, zoomLevel: next } },
              });
            })
            .catch(() => {});
        }}
        onZoomReset={() => {
          void client.window
            .resetZoom()
            .then((next) => {
              setSettings((prev) =>
                prev ? { ...prev, appearance: { ...prev.appearance, zoomLevel: next } } : prev,
              );
              return client.invoke("settings.update", {
                patch: { appearance: { ...settings.appearance, zoomLevel: next } },
              });
            })
            .catch(() => {});
        }}
        onCheckUpdates={() => {
          void client
            .invoke("updater.check", { channel: updaterState?.channel ?? "stable" })
            .then((next) => {
              setUpdaterState(next);
              const isZhCheck = activeLocale.startsWith("zh");
              showNotice(
                next.status === "available" && next.availableRelease
                  ? isZhCheck
                    ? `发现新版本 v${next.availableRelease.version}`
                    : `Update available: v${next.availableRelease.version}`
                  : next.status === "downloaded" && next.availableRelease
                    ? isZhCheck
                      ? `新版本 v${next.availableRelease.version} 已就绪，可重启更新`
                      : `v${next.availableRelease.version} downloaded and ready to install`
                    : next.status === "error"
                      ? isZhCheck
                        ? `检查更新失败：${next.lastError || "无法连接更新源"}`
                        : `Update check failed: ${next.lastError || "Unable to reach update feed"}`
                      : isZhCheck
                        ? `当前已是最新版本 v${next.currentVersion}`
                        : `You're up to date (v${next.currentVersion})`,
              );
            })
            .catch(() => showNotice("检查更新失败，请稍后重试"));
        }}
        onSelectAppIcon={handleSelectAppIcon}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleAuxPane={() =>
          setAuxPaneOpen((wasOpen) => {
            if (!wasOpen) {
              setAuxPaneTab("launcher");
            }
            return !wasOpen;
          })
        }
        onToggleTheme={handleToggleTheme}
        onSelectCelestialMode={handleSelectCelestialMode}
        onSelectThemeSystem={handleSelectThemeSystem}
        onSelectSurfacePalette={handleSelectSurfacePalette}
        onTriggerLiquidWave={handleTriggerLiquidWave}
        onToggleLanguage={handleToggleLanguage}
        onSelectLanguage={handleSelectLanguage}
        onOpenCommandPalette={() => {
          setCommandPaletteCategory("all");
          setCommandPaletteOpen(true);
        }}
        onClickActiveAgents={() => {
          const runningSub = visibleSubagents.find((s) => s.status === "running");
          if (runningSub) {
            if (runningSub.parentSessionId && runningSub.parentSessionId !== activeSessionId) {
              setActiveSection("chat");
              void handleSelectSession(runningSub.parentSessionId);
            }
            handleOpenAuxTab("subagents");
            return;
          }
          const hasWorkingSwarm = Boolean(
            visibleSwarm.members.some((m) => m.state === "working"),
          );
          if (hasWorkingSwarm) {
            handleOpenAuxTab("swarm");
            return;
          }
          const workingSession =
            sessions.find((s) => s.status === "working" && s.id !== activeSessionId) ??
            sessions.find((s) => s.status === "working");
          if (workingSession) {
            setActiveSection("chat");
            if (workingSession.id !== activeSessionId) {
              void handleSelectSession(workingSession.id);
            }
            return;
          }
          handleOpenAuxTab("subagents");
        }}
        onMinimize={() => {
          void client.window.minimize();
        }}
        onToggleMaximize={() => {
          void (windowInfo.isMaximized
            ? client.window.unmaximize()
            : client.window.maximize());
        }}
        onClose={() => {
          void client.window.close();
        }}
        updaterState={updaterState}
        workingSessions={sessions.filter((s) => s.status === "working")}
        onDownloadUpdate={() => {
          void client
            .invoke("updater.download", {})
            .then((next) => setUpdaterState(next))
            .catch(() => undefined);
        }}
        onInstallUpdate={() => {
          void client.invoke("updater.install", {}).catch(() => undefined);
        }}
      />

      {/* Resizable Workbench Body: Seamless Outer Shell + Inset Rounded Primary Canvas Card */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Transparent drag shield preventing iframe/webview event capture during sidebar sash drag */}
        {draggingSidebarSash ? (
          <div
            className="fixed inset-0 z-40 cursor-col-resize"
            data-testid="sash-drag-shield"
          />
        ) : null}

        {/* Left Sidebar (docked on desktop >= 960px, slide-over drawer on compact widths / 200% zoom) */}
        {isCompactSidebar && sidebarOpen ? (
          <div
            className="fixed inset-0 z-30"
            style={{ backgroundColor: "var(--zenshi-scrim)" }}
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
        ) : null}
        <div
          className={
            isCompactSidebar
              ? "fixed top-10 bottom-0 left-0 z-40 flex shadow-xl"
              : "flex h-full shrink-0"
          }
        >
          <Sidebar
            open={sidebarOpen}
            pluginSlots={pluginSlots}
            globalPluginSlots={globalUi?.slots ?? []}
            pluginProjectId={pluginProjectId}
            onGlobalMenuChange={setGlobalMenuOpen}
            onPluginSlot={invokeSidebarSlot}
            widthPx={isCompactSidebar ? Math.min(264, Math.max(220, viewportWidth - 48)) : sidebarWidth}
            isDraggingSash={draggingSidebarSash}
            projects={projects}
            activeProjectId={activeProjectId}
            sessions={sidebarSessions}
            managementSessions={sessions}
            protectedSessionIds={protectedSessionIds}
            inheritedGroupId={inheritedGroupId}
            activeSessionId={activeSessionId}
            onOpenPeer={peers.open}
            peerPending={peers.pending}
            splitSessionId={splitPane?.sessionId ?? null}
            activeSection={activeSection}
            activeRoutingGroupLabel={activeRoutingGroupLabel}
            scheduledTasksCount={scheduledTasks.length}
            enabledPluginsCount={enabledPluginsCount}
            threadDraftIds={threadDraftIds}
            compactionStatusBySession={compactionStatusBySession}
            pendingApprovals={pendingApprovals}
            onRespondApproval={handleRespondApproval}
            onNewConversation={(pid) => {
              handleNewConversation(pid);
              if (isCompactSidebar) setSidebarOpen(false);
            }}
            onSelectProject={handleSelectProject}
            onOpenProjectPath={handleOpenProjectPath}
            onCreateProject={() => void handlePickProjectFolder()}
            onSelectSession={(sid) => {
              handleSelectSession(sid);
              if (isCompactSidebar) setSidebarOpen(false);
            }}
            onTogglePinSession={handleTogglePinSession}
            onToggleArchiveSession={handleToggleArchiveSession}
            onToggleUnreadSession={handleToggleUnreadSession}
            onRenameSession={handleRenameSession}
            onDuplicateSession={handleDuplicateSession}
            onSplitSession={handleSplitSession}
            onCopySessionMeta={handleCopySessionMeta}
            onStopSession={handleStopSession}
            onExportSession={handleExportSession}
            onDeleteSession={handleDeleteSession}
            onManageConversations={handleManageConversations}
            onRevealPath={(targetPath) => {
              void client.invoke("shell.revealPath", { path: targetPath }).catch(() => {});
            }}
            onArchiveProjectSessions={(projectId) => {
              const origin = activeSessionRef.current?.summary.id;
              const request = blankRequest.current;
              void client.invoke("projects.archiveAllSessions", { projectId })
                .then(({ archivedIds, nextSessionId }) => {
                  const archived = new Set(archivedIds);
                  if (splitPane && archived.has(splitPane.sessionId)) {
                    setSplitPane((prev) => prev && archived.has(prev.sessionId) ? null : prev);
                    setSplitSession((prev) => prev && archived.has(prev.summary.id) ? null : prev);
                  }
                  if (request !== blankRequest.current || origin !== activeSessionIdRef.current || !origin || !archived.has(origin)) return;
                  if (nextSessionId) handleSelectSession(nextSessionId);
                  else {
                    const fallback = sessions.find((s) => !s.archived && !archived.has(s.id));
                    if (fallback) handleSelectSession(fallback.id);
                    else handleNewConversation(projectId);
                  }
                })
                .catch(() => showNotice(activeLocale.startsWith("zh") ? "归档未完成" : "Couldn’t archive conversations."));
            }}
            onRemoveProject={(projectId) => {
              const origin = activeSessionRef.current?.summary.id;
              const request = blankRequest.current;
              void client.invoke("projects.remove", { projectId }).then(async ({ projects: remaining }) => {
                setProjects(remaining);
                setActiveProjectId((id) => id === projectId ? null : id);
                const current = activeSessionRef.current;
                if (request !== blankRequest.current || !current || current.summary.id !== origin ||
                    current.summary.projectId !== projectId || !hasBlankContent(current) || current.summary.status !== "idle") return;
                // Keep the removed project's drafts and files with their original conversation.
                await openWorkspaceBlank(remaining[0] ?? null);
              }).catch((err: unknown) => showNotice(err instanceof Error ? err.message : tApp("notice.openWorkspaceFailed")));
            }}
            appVersion={updaterState?.currentVersion ?? "0.1.23"}
            hasPendingUpdate={
              updaterState?.status === "available" ||
              updaterState?.status === "downloading" ||
              updaterState?.status === "downloaded"
            }
            updateStatus={updaterState?.status}
            onSearchSessions={handleSearchSessions}
            onSelectSection={(sec) => {
              handleSelectSection(sec);
              if (isCompactSidebar && sec !== "settings") setSidebarOpen(false);
            }}
            onOpenSettingsTab={(tab) => {
              handleOpenSettings(tab);
              if (isCompactSidebar) setSidebarOpen(false);
            }}
          />
        </div>

        {/* Sidebar Resize Sash */}
        {sidebarOpen && !isCompactSidebar ? (
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            onPointerDown={(e) => {
              dragOriginRef.current = { startX: e.clientX, startWidth: sidebarWidth };
              setDraggingSidebarSash(true);
            }}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
            className="w-1 shrink-0 cursor-col-resize bg-transparent transition-colors duration-150 ease-out hover:bg-zenshi-primary motion-reduce:transition-none"
          />
        ) : null}

        {/* Unified Inset Rounded Sheet Hosting Both Center Canvas & Right AuxPane Launcher */}
        <div
          data-sidebar-collapsed={sidebarOpen && !isCompactSidebar ? "false" : "true"}
          className="zenshi-inset-shell relative flex min-w-0 flex-1 overflow-hidden"
        >
          <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-zenshi-card">
          {activeSection === "chat" ? (
            <>
              {(() => {
                const isHomeEmpty = (activeSession?.messages.length ?? 0) === 0;
                const activeWp = isHomeEmpty
                  ? settings.appearance.homeWallpaper
                  : (settings.appearance.chatWallpaper ?? settings.appearance.homeWallpaper);
                if (activeWp) {
                  return (
                    <img
                      src={activeWp}
                      alt=""
                      aria-hidden="true"
                      data-testid="ambient-theme-wallpaper"
                      className={`pointer-events-none absolute inset-0 z-0 h-full w-full object-cover select-none ${
                        isHomeEmpty ? "zenshi-wallpaper-home" : "zenshi-wallpaper-chat"
                      }`}
                      style={{ opacity: settings.appearance.wallpaperOpacity ?? 0.28 }}
                    />
                  );
                }
                return (
                  <GlyphWaveField
                    mode={isHomeEmpty ? "home" : "chat"}
                    resolvedTheme={windowInfo.resolvedTheme}
                    surfacePalette={settings.appearance.surfacePalette ?? "default"}
                    reducedMotion={settings.appearance.reducedMotion}
                  />
                );
              })()}
              <HorizonAuraCanvas
                phase={auraPhase}
                resolvedTheme={windowInfo.resolvedTheme}
                surfacePalette={settings.appearance.surfacePalette ?? "default"}
                reducedMotion={settings.appearance.reducedMotion}
              />
              <div
                className={`relative z-10 flex min-h-0 flex-1 overflow-hidden ${
                  splitPane && splitSession
                    ? splitPane.direction === "vertical"
                      ? "flex-col divide-y divide-zenshi-border"
                      : "flex-row divide-x divide-zenshi-border"
                    : "flex-col"
                }`}
              >
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              <div
                aria-hidden="true"
                data-testid="conversation-top-fade"
                className="zenshi-scroll-top-fade pointer-events-none absolute inset-x-0 top-0 z-20 h-8"
              />
              {findBarOpen ? (
                <div
                  role="search"
                  data-testid="conversation-find-bar"
                  className="absolute top-3 right-5 z-30 flex h-9 items-center gap-1.5 rounded-xl border border-zenshi-border-strong bg-zenshi-card px-2.5 text-xs"
                  style={{ boxShadow: "var(--zenshi-shadow-md)" }}
                >
                  <Search className="h-3.5 w-3.5 shrink-0 text-zenshi-muted" aria-hidden="true" />
                  <input
                    ref={findInputRef}
                    type="text"
                    value={findQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFindQuery(val);
                      setFindCursor(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        setFindBarOpen(false);
                      } else if (e.key === "Enter") {
                        e.preventDefault();
                        jumpToFindMatch(e.shiftKey ? -1 : 1);
                      }
                    }}
                    placeholder={
                      activeLocale.startsWith("zh") ? "在当前会话中查找…" : "Find in conversation…"
                    }
                    aria-label="Find in conversation"
                    className="zenshi-bare-input h-7 w-44 bg-transparent text-xs text-zenshi-fg placeholder:text-[var(--zenshi-placeholder)]"
                  />
                  <span className="min-w-9 text-right font-mono text-[11px] tabular-nums text-zenshi-muted">
                    {findQuery.trim()
                      ? `${findMatchedMsgIds.length > 0 ? Math.min(findCursor + 1, findMatchedMsgIds.length) : 0}/${findMatchedMsgIds.length}`
                      : "0/0"}
                  </span>
                  <button
                    type="button"
                    disabled={findMatchedMsgIds.length === 0}
                    onClick={() => jumpToFindMatch(-1)}
                    aria-label="Previous match"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                  >
                    <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    disabled={findMatchedMsgIds.length === 0}
                    onClick={() => jumpToFindMatch(1)}
                    aria-label="Next match"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg disabled:opacity-35"
                  >
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setFindBarOpen(false)}
                    aria-label="Close find bar"
                    className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              ) : null}
              <ChatCanvas
                session={activeSession}
                compactionStatus={activeSession ? compactionStatusBySession[activeSession.summary.id] ?? null : null}
                onDismissCompactionStatus={() => {
                  if (!activeSession) return;
                  const sid = activeSession.summary.id;
                  setCompactionStatusBySession((prev) => {
                    const cur = prev[sid];
                    if (!cur || cur.phase === "running") return prev;
                    return { ...prev, [sid]: { ...cur, phase: "idle", updatedAt: Date.now() } };
                  });
                }}
                peerMailbox={peers.mailbox?.snapshot.sessionId === activeSessionId ? peers.mailbox : undefined}
                onJumpSession={handleSelectSession}
                userName={settings.appearance.displayName ?? userName}
                {...(activeProject?.name ? { projectName: activeProject.name } : {})}
                {...(activeProject?.gitBranch ? { gitBranch: activeProject.gitBranch } : {})}
                conversationWidth={conversationWidth}
                resolvedTheme={windowInfo.resolvedTheme}
                appIcon={settings.appearance.appIcon ?? "portrait-light"}
                hasLiveEndpoint={hasLiveEndpoint}
                onConfigureEndpoints={() => handleOpenSettings("models-routing")}
                pendingApprovals={pendingApprovals.filter((a) => approvalPane(a) === "main")}
                onRespondApproval={handleRespondApproval}
                pendingQuestions={pendingQuestions.filter(
                  (q) => !activeSessionId || q.sessionId === activeSessionId,
                )}
                onRespondQuestion={handleRespondQuestion}
                savedScrollTop={activeDraft.scrollTop}
                scrollToBottomNonce={scrollToBottomNonce}
                onScrollPositionChange={handleScrollPositionChange}
                onForkMessage={handleForkMessage}
                onRevertMessage={handleRequestRevertMessage}
                onRetryMessage={handleRetryMessage}
                onContinueTurn={() => {
                  const continueText = resolveLocale(settings.appearance.locale).startsWith("zh")
                    ? "继续"
                    : "Continue";
                  void executeSlashOrPrompt(continueText, []);
                }}
                onEditMessage={handleEditMessage}
                onOpenArtifact={handleOpenArtifact}
                onOpenChangesPane={() => handleOpenAuxTab("files")}
                onOpenAuxTab={(tab) => handleOpenAuxTab(tab)}
                onOpenWorkspaceFile={handleOpenWorkspaceFile}
                onOpenExternalUrl={(url) => {
                  void client.invoke("shell.openExternal", { url }).catch(() => {});
                }}
                onReadWorkspaceFile={handleReadWorkspaceFile}
                onCancelQueued={handleCancelQueued}
                onReorderQueued={handleReorderQueued}
                onPromoteQueued={handlePromoteQueued}
                onQuickPrompt={(prompt) => {
                  void executeSlashOrPrompt(prompt, []);
                }}
                streamChoreography={settings.appearance.streamChoreography ?? true}
                keepWorkCollapsed={settings.appearance.keepWorkCollapsed === true}
                reducedMotion={settings.appearance.reducedMotion}
                mascotActive={(settings.appearance.mascotStyle ?? "obsidian") !== "off"}
                streamerMode={settings.appearance.streamerMode === true}
                streamerTerms={streamerTerms}
                streamerBlurOutputs={settings.appearance.streamerBlurOutputs === true}
                reconnectingNotice={
                  activeSessionId ? (reconnectingBySession[activeSessionId] ?? null) : null
                }
                onQuoteSelection={(excerpt) => {
                  const quoted = excerpt
                    .split(/\r?\n/)
                    .map((l) => `> ${l}`)
                    .join("\n");
                  const next = activeDraft.text.trim()
                    ? `${activeDraft.text.trim()}\n\n${quoted}\n\n`
                    : `${quoted}\n\n`;
                  handleDraftChange(next);
                  const inputEl = document.querySelector<HTMLTextAreaElement>(
                    '[data-testid="agent-input-box"]',
                  );
                  inputEl?.focus();
                }}
                onAskBtwSelection={(excerpt) => {
                  handleDraftChange(`/btw "${excerpt}" `);
                  const inputEl = document.querySelector<HTMLTextAreaElement>(
                    '[data-testid="agent-input-box"]',
                  );
                  inputEl?.focus();
                }}
              />
              </div>

              {splitPane && splitSession ? (
                <div
                  data-testid="split-conversation-pane"
                  className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-zenshi-bg/40"
                >
                  <div className="flex h-9 shrink-0 items-center justify-between border-b border-zenshi-border px-3 text-xs">
                    <span className="truncate font-medium text-zenshi-fg">
                      {splitSession.summary.title}
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const prevMainId = activeSessionId;
                          handleSelectSession(splitSession.summary.id);
                          if (prevMainId && prevMainId !== splitSession.summary.id) {
                            handleSplitSession(
                              prevMainId,
                              splitPane.direction === "vertical" ? "down" : "right",
                            );
                          }
                        }}
                        className="rounded-md px-2 py-0.5 text-[11px] text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        {resolveLocale(settings.appearance.locale).startsWith("zh")
                          ? "设为主视图"
                          : "Focus"}
                      </button>
                      <button
                        type="button"
                        aria-label="Close split view"
                        onClick={() => {
                          setSplitPane(null);
                          setSplitSession(null);
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-md text-zenshi-muted transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg motion-reduce:transition-none"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  <ChatCanvas
                    session={splitSession}
                    compactionStatus={compactionStatusBySession[splitSession.summary.id] ?? null}
                    onJumpSession={handleSelectSession}
                    userName={settings.appearance.displayName ?? userName}
                    conversationWidth="full"
                    resolvedTheme={windowInfo.resolvedTheme}
                    appIcon={settings.appearance.appIcon ?? "portrait-light"}
                    hasLiveEndpoint={hasLiveEndpoint}
                    onConfigureEndpoints={() => handleOpenSettings("models-routing")}
                    pendingApprovals={pendingApprovals.filter((a) => approvalPane(a) === "split")}
                    onRespondApproval={handleRespondApproval}
                    pendingQuestions={pendingQuestions.filter(
                      (q) => q.sessionId === splitSession.summary.id,
                    )}
                    onRespondQuestion={handleRespondQuestion}
                    savedScrollTop={getThreadDraft(threadDrafts, splitSession.summary.id).scrollTop}
                    onScrollPositionChange={handleScrollPositionChange}
                    onForkMessage={(msgId) => {
                      void client
                        .invoke("session.fork", {
                          sessionId: splitSession.summary.id,
                          entryId: msgId,
                        })
                        .then((forked) => setSplitSession(forked))
                        .catch(() => {});
                    }}
                    onCancelQueued={(turnId) => {
                      void client
                        .invoke("session.cancelQueued", {
                          sessionId: splitSession.summary.id,
                          turnId,
                        })
                        .then((res) =>
                          setSplitSession((prev) =>
                            prev && prev.summary.id === splitSession.summary.id
                              ? { ...prev, queuedTurns: res.queuedTurns }
                              : prev,
                          ),
                        )
                        .catch(() => {});
                    }}
                    onReorderQueued={(orderedIds) => {
                      void client
                        .invoke("session.reorderQueued", {
                          sessionId: splitSession.summary.id,
                          orderedIds,
                        })
                        .then((res) =>
                          setSplitSession((prev) =>
                            prev && prev.summary.id === splitSession.summary.id
                              ? { ...prev, queuedTurns: res.queuedTurns }
                              : prev,
                          ),
                        )
                        .catch(() => {});
                    }}
                    onOpenArtifact={handleOpenArtifact}
                    onOpenWorkspaceFile={handleOpenWorkspaceFile}
                    onOpenExternalUrl={(url) => {
                      void client.invoke("shell.openExternal", { url }).catch(() => {});
                    }}
                    onReadWorkspaceFile={handleReadWorkspaceFile}
                    onQuickPrompt={(prompt) => {
                      handleSelectSession(splitSession.summary.id);
                      void executeSlashOrPrompt(prompt, []);
                    }}
                    streamChoreography={settings.appearance.streamChoreography ?? true}
                    keepWorkCollapsed={settings.appearance.keepWorkCollapsed === true}
                    reducedMotion={settings.appearance.reducedMotion}
                    mascotActive={false}
                  />
                </div>
              ) : null}
              </div>

              <SessionProgressBar
                widthPreset={conversationWidth}
                {...(activeSessionId && goalBySession[activeSessionId]
                  ? { goal: goalBySession[activeSessionId] }
                  : {})}
                checkpoints={
                  (activeSessionId ? checkpointsBySession[activeSessionId] : undefined) ?? []
                }
                onGoalCommand={(cmd) => {
                  void executeSlashOrPrompt(cmd, []);
                }}
                onRollbackLatest={() => {
                  if (!activeSessionId) return;
                  void client
                    .invoke("session.rollback", { sessionId: activeSessionId, count: 1 })
                    .then((res) => {
                      if (res.ok) {
                        const total = res.restoredFiles.length + res.deletedNewFiles.length;
                        showNotice(tApp("notice.rolledBackFiles", { count: total }));
                        handleRefreshGit();
                      }
                    });
                }}
              />

              {computerApprovals.length > 0 ? (
                <div className="px-4 pb-2">
                  <ComputerUseApprovalCard
                    request={computerApprovals[0]!}
                    onDecision={(requestId, decision: ComputerApprovalDecision) => {
                      setComputerApprovals((prev) =>
                        prev.filter((item) => item.requestId !== requestId),
                      );
                      void client
                        .invoke("computer.resolveApproval", { requestId, decision })
                        .catch(() => undefined);
                    }}
                  />
                </div>
              ) : null}

              {chatSwarm?.paused && (
                <div data-testid="chat-swarm-paused" className="flex flex-wrap items-center justify-center gap-2 px-4 pb-2 text-xs text-zenshi-muted">
                  <span role="status">{frozenSwarm ? swarmText.frozenSwarm : swarmText.paused} · {swarmText.queued(chatSwarm.pendingCount ?? 0)}</span>
                  <button type="button" onClick={() => void changeSwarm("resume")}
                    className="rounded-md px-2 py-1 font-medium text-zenshi-fg outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none">
                    {frozenSwarm ? swarmText.startFrozen : swarmText.resume}
                  </button>
                  <button type="button" onClick={() => void changeSwarm("discard")}
                    className="rounded-md px-2 py-1 outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none">
                    {swarmText.stopDiscard}
                  </button>
                </div>
              )}
              <Composer
                stopPausesSwarm={chatSwarm?.paused === false && (chatSwarm.active || Boolean(chatSwarm.pendingCount))}
                session={activeSession?.summary ?? null}
                onOpenPeer={peers.open}
                sessions={sessions}
                terminals={terminals}
                projects={projects}
                activeProject={activeProject}
                executionPolicy={
                  (activeProject
                    ? settings.projectOverrides[activeProject.id]?.execution?.policy
                    : undefined) ?? settings.execution.policy
                }
                conversationWidth={conversationWidth}
                draftText={activeDraft.text}
                draftVersion={activeDraft.version ?? 0}
                onDraftSnapshotChange={handleDraftSnapshotChange}
                attachments={activeDraft.attachments}
                slashCommands={slashCommands}
                contextCandidates={contextCandidates}
                endpoints={settings.routing.endpoints}
                providerOrder={settings.routing.providerOrder}
                routingGroups={eligibleGroups(settings.routing.groups, settings.routing.endpoints, "main")}
                activeGroupId={activeGroupId}
                reasoningEffort={activeSession?.summary.reasoningEffort ?? idleReasoningEffort}
                persistentReasoning={
                  activeSession?.summary.persistentReasoning ?? idlePersistentReasoning
                }
                sendKey={settings.appearance.sendKey ?? "enter"}
                isStreaming={activeSession?.summary.status === "working"}
                peerTurnActive={peerTurnActive}
                mascotStyle={settings.appearance.mascotStyle ?? "obsidian"}
                smoothCaret={settings.appearance.smoothCaret ?? true}
                reducedMotion={settings.appearance.reducedMotion}
                isThinking={Boolean(
                  activeSession?.summary.status === "working" &&
                    (() => {
                      const tailMsg =
                        activeSession.messages[activeSession.messages.length - 1];
                      if (tailMsg?.role !== "assistant") return false;
                      const tailSeg = tailMsg.segments?.[tailMsg.segments.length - 1];
                      if (tailSeg) {
                        return tailSeg.kind === "thinking" && tailSeg.durationMs === undefined;
                      }
                      return !tailMsg.content;
                    })(),
                )}
                hasError={
                  activeSession?.summary.status === "error" ||
                  Boolean(
                    activeSession?.summary.status === "working" &&
                      activeSession.messages[
                        activeSession.messages.length - 1
                      ]?.toolCalls?.some((tc) => tc.status === "error"),
                  )
                }
                hasPendingApproval={
                  pendingApprovals.some(
                    (a) => !activeSessionId || a.sessionId === activeSessionId,
                  ) ||
                  pendingQuestions.some(
                    (q) => !activeSessionId || q.sessionId === activeSessionId,
                  )
                }
                {...(() => {
                  const lastMsg = activeSession?.messages[activeSession.messages.length - 1];
                  const runningTc = lastMsg?.toolCalls?.find((tc) => tc.status === "running");
                  return runningTc ? { activeToolName: runningTc.name } : {};
                })()}
                activeGoalRunning={Boolean(
                  activeSessionId && goalBySession[activeSessionId]?.status === "active",
                )}
                swarmWorkerCount={
                  visibleSwarm.members.filter((m) => m.name !== "coordinator").length +
                  visibleSubagents.filter((s) => s.status === "running").length
                }
                latestRouteTrace={
                  routeTraces.find((r) => r.sourceId === activeSessionId && r.groupId === activeGroupId) ?? null
                }
                liveStreamSpeed={
                  activeSessionId ? (liveSpeedBySession[activeSessionId] ?? null) : null
                }
                midTurnMode={midTurnMode}
                onDraftChange={handleDraftChange}
                onAttachmentsChange={handleAttachmentsChange}
                onMidTurnModeChange={setMidTurnMode}
                onQueryMentions={handleQueryMentions}
                onSubmit={(text, atts, midTurnOverride) => {
                  void executeSlashOrPrompt(text, atts, midTurnOverride);
                }}
                onAbort={() => {
                  if (activeSessionId && activeSessionId === activeSessionIdRef.current) handleStopSession(activeSessionId);
                }}
                onChangeGroup={(groupId) => {
                  if (!activeSessionId) {
                    void client.invoke("session.create", {
                      ...(activeProject ? { projectId: activeProject.id, cwd: activeProject.path } : {}),
                      groupId,
                      reasoningEffort: idleReasoningEffort,
                      persistentReasoning: idlePersistentReasoning,
                    }).then((detail) => {
                      setActiveSession(detail);
                      setSessions((prev) => mergeSessionSummary(prev, detail.summary));
                    }).catch((err: unknown) => showNotice(String(err)));
                    return;
                  }
                  void client
                    .invoke("session.setGroup", { sessionId: activeSessionId, groupId })
                    .then((summary) => {
                      setSessions((prev) => mergeSessionSummary(prev, summary));
                      setActiveSession((prev) =>
                        prev && prev.summary.id === summary.id ? { ...prev, summary } : prev,
                      );
                    })
                    .catch((err: unknown) => showNotice(String(err)));
                }}
                onChangeReasoningEffort={(reasoningEffort: ReasoningEffort) => {
                  setIdleReasoningEffort(reasoningEffort);
                  setSettings((prev) =>
                    prev
                      ? {
                          ...prev,
                          appearance: { ...prev.appearance, defaultReasoningEffort: reasoningEffort },
                        }
                      : prev,
                  );
                  if (!activeSessionId) {
                    void client
                      .invoke("settings.update", {
                        patch: {
                          appearance: {
                            ...(settings?.appearance ?? { theme: "system" }),
                            defaultReasoningEffort: reasoningEffort,
                          },
                        },
                      })
                      .then((updated) => setSettings(updated))
                      .catch(() => {});
                    return;
                  }
                  void client
                    .invoke("session.setReasoningEffort", {
                      sessionId: activeSessionId,
                      reasoningEffort,
                    })
                    .then((summary) => {
                      setSessions((prev) => mergeSessionSummary(prev, summary));
                      setActiveSession((prev) =>
                        prev && prev.summary.id === summary.id ? { ...prev, summary } : prev,
                      );
                    })
                    .catch((err: unknown) => showNotice(String(err)));
                }}
                onChangePersistentReasoning={(persistentReasoning: boolean) => {
                  const curEffort = activeSession?.summary.reasoningEffort ?? idleReasoningEffort;
                  setIdlePersistentReasoning(persistentReasoning);
                  setSettings((prev) =>
                    prev
                      ? {
                          ...prev,
                          appearance: {
                            ...prev.appearance,
                            defaultPersistentReasoning: persistentReasoning,
                          },
                        }
                      : prev,
                  );
                  if (!activeSessionId) {
                    void client
                      .invoke("settings.update", {
                        patch: {
                          appearance: {
                            ...(settings?.appearance ?? { theme: "system" }),
                            defaultPersistentReasoning: persistentReasoning,
                          },
                        },
                      })
                      .then((updated) => setSettings(updated))
                      .catch(() => {});
                    return;
                  }
                  void client
                    .invoke("session.setReasoningEffort", {
                      sessionId: activeSessionId,
                      reasoningEffort: curEffort,
                      persistentReasoning,
                    })
                    .then((summary) => {
                      setSessions((prev) => mergeSessionSummary(prev, summary));
                      setActiveSession((prev) =>
                        prev && prev.summary.id === summary.id ? { ...prev, summary } : prev,
                      );
                    })
                    .catch((err: unknown) => showNotice(String(err)));
                }}
                onOpenRoutingSettings={() => handleOpenSettings("models-routing")}
                onOpenUsageSettings={() => handleOpenSettings("usage")}
                onRefreshModels={() => {
                  void client
                    .invoke("router.getConfig", {})
                    .then((routing) => {
                      setSettings((prev) => (prev ? { ...prev, routing } : prev));
                    })
                    .catch(() => {});
                }}
                onSelectProject={handleSelectProject}
                onPickProjectFolder={handlePickProjectFolder}
                onPickFiles={() => client.invoke("projects.pickFiles", {})}
                onPickFolderAttachment={() => client.invoke("projects.pickFolderAttachment", {})}
                onOpenBrowser={() => {
                  setAuxPaneOpen(true);
                  setAuxPaneTab("browser");
                }}
                onCaptureScreenshot={async () => {
                  const res = await client.invoke("computer.capturePreview", { maxSources: 1 });
                  const first = res.sources[0];
                  if (!first) return null;
                  return {
                    id: `att-screen-${Date.now().toString(36)}`,
                    kind: "image",
                    chipKind: "image",
                    name: `${first.name.slice(0, 24) || "screenshot"}.png`,
                    mimeType: "image/png",
                    previewDataUrl: first.dataUrl,
                  };
                }}
                onListMcpResources={() =>
                  client.invoke("mcp.listResources", {
                    ...(activeSessionId ? { sessionId: activeSessionId } : {}),
                  })
                }
                onReadMcpResource={(server, uri) =>
                  client.invoke("mcp.readResource", {
                    server,
                    uri,
                    ...(activeSessionId ? { sessionId: activeSessionId } : {}),
                  })
                }
                pluginSlots={pluginSlots}
                pluginMascots={pluginMascots}
                pluginComposerActions={composerActions}
                onInvokeComposerAction={invokeComposerAction}
                onOpenProjectPath={handleOpenProjectPath}
                onCreateWorktree={handleCreateWorktree}
                onManageWorktrees={client.isElectron && activeProject ? () => setWorktreeManager(activeProject) : undefined}
                onChangeExecutionPolicy={handleChangeExecutionPolicy}
                onOpenExecutionSettings={() => handleOpenSettings("execution-permissions")}
                onTranscribeVoice={(audioWavBase64, voiceLocale) =>
                  client.invoke("voice.transcribe", {
                    audioWavBase64,
                    locale: voiceLocale,
                    engine: settings.appearance.voiceEngine ?? "auto",
                  })
                }
                onNotice={showNotice}
                onInspectContext={async () => {
                  if (!activeSessionId) return null;
                  return await client
                    .invoke("session.getContextBreakdown", { sessionId: activeSessionId })
                    .catch(() => null);
                }}
                onCompactSession={() => {
                  void executeSlashOrPrompt("/compact", []);
                }}
                compactionStatus={
                  activeSessionId
                    ? (compactionStatusBySession[activeSessionId] ?? null)
                    : null
                }
              />
            </>
          ) : activeSection === "scheduled" ? (
            <Suspense fallback={null}>
              <LazyScheduledTasksPanel
              tasks={scheduledTasks}
              projects={projects}
              activeProjectId={activeProjectId}
              activeModelLabel={activeRoutingGroupLabel}
              runLogs={backgroundTasks}
              selectedTaskId={selectedScheduledTaskId}
              onSelectTask={(taskId) => {
                setSelectedScheduledTaskId(taskId);
                pushNavEntry({
                  section: "scheduled",
                  sessionId: activeSessionId,
                  scheduledTaskId: taskId,
                });
              }}
              onSetupInChat={(draftPrompt) => {
                setActiveSection("chat");
                pushNavEntry({ section: "chat", sessionId: activeSessionId });
                if (activeSessionId) {
                  setThreadDrafts((prev) => updateThreadDraft(prev, activeSessionId, draftPrompt));
                }
              }}
              onCreateTask={async (input) => {
                const created = await client.invoke("scheduled.create", input);
                setScheduledTasks((prev) => [created, ...prev]);
              }}
              onUpdateTask={async (input) => {
                const updated = await client.invoke("scheduled.update", input);
                setScheduledTasks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
              }}
              onToggleTask={async (id, enabled) => {
                const updated = await client.invoke("scheduled.toggle", { id, enabled });
                setScheduledTasks((prev) => prev.map((t) => (t.id === id ? updated : t)));
              }}
              onRunNow={async (id) => {
                const res = await client.invoke("scheduled.runNow", { id });
                setScheduledTasks((prev) => prev.map((t) => (t.id === id ? res.task : t)));
                if (res.task.lastStatus !== "stopped") {
                  showNotice(tApp("notice.triggeredTask", { name: res.task.name }));
                }
              }}
              onDeleteTask={async (id) => {
                await client.invoke("scheduled.delete", { id });
                setScheduledTasks((prev) => prev.filter((t) => t.id !== id));
              }}
            />
            </Suspense>
          ) : (
            <Suspense fallback={null}>
              <LazyPluginsPanel
              plugins={plugins}
              client={client}
              {...(activeProject?.path ? { activeCwd: activeProject.path } : {})}
              activeTopTab={pluginsTopTab}
              onChangeTopTab={(tab) => {
                setPluginsTopTab(tab);
                setSelectedPluginId(null);
                pushNavEntry({
                  section: "plugins",
                  sessionId: activeSessionId,
                  pluginsTopTab: tab,
                  selectedPluginId: null,
                });
              }}
              selectedPluginId={selectedPluginId}
              onSelectPlugin={(pluginId) => {
                setSelectedPluginId(pluginId);
                pushNavEntry({
                  section: "plugins",
                  sessionId: activeSessionId,
                  pluginsTopTab,
                  selectedPluginId: pluginId,
                });
              }}
              onOpenInAuxPane={(plugin) => {
                setSelectedAuxPluginId(plugin.id);
                setActiveSection("chat");
                setAuxPaneTab(plugin.id === "zenshi.bundle.swarm" ? "swarm" : "plugin-view");
                setAuxPaneOpen(true);
                pushNavEntry({ section: "chat", sessionId: activeSessionId });
              }}
              onOpenMcpSettings={() => {
                setSettingsTab("mcp-servers");
                setSettingsModalOpen(true);
              }}
              onPluginUpserted={(saved) => {
                void refreshCatalog().catch(() => undefined);
                showNotice(tApp("notice.savedItem", { name: saved.name }));
              }}
              pendingPluginIds={pendingPluginIds}
              onTogglePlugin={async (id, enabled) => {
                if (toggling.current.has(id)) return;
                toggling.current.add(id);
                catalogEpoch.current++;
                pluginEpoch.current++;
                setPendingPluginIds(new Set(toggling.current));
                setPluginCatalog(null);
                try {
                  await client.invoke("plugins.toggle", { id, enabled, cwd: activeProject?.path });
                  await refreshCatalog();
                } catch {
                  showNotice(activeLocale === "zh-CN" ? "插件状态更新失败" : "Couldn’t update plugin status");
                } finally {
                  toggling.current.delete(id);
                  setPendingPluginIds(new Set(toggling.current));
                }
              }}
              onUninstallPlugin={async (id) => {
                const updated = await client.invoke("plugins.uninstall", { id, cwd: activeProject?.path });
                if (updated === null) setSelectedPluginId((selected) => selected === id ? null : selected);
                await refreshCatalog();
              }}
              onSyncMarketplace={async () => {
                const res = await client.invoke("plugins.syncMarketplace", {
                  includeCommunity: true,
                });
                await refreshCatalog();
                const extra =
                  res.discoveredCount && res.discoveredCount > 0
                    ? ` + ${res.discoveredCount} 个社区`
                    : "";
                showNotice(
                  res.fromCache
                    ? `离线缓存 · ${res.syncedCount} 个扩展${extra}${res.error ? ` (${res.error})` : ""}`
                    : res.error
                      ? `已同步主索引 ${res.syncedCount} 个扩展，社区发现失败：${res.error}`
                      : `已同步插件市场 · ${res.syncedCount} 个扩展${extra}`,
                );
                return {
                  syncedCount: res.syncedCount,
                  ...(res.discoveredCount !== undefined
                    ? { discoveredCount: res.discoveredCount }
                    : {}),
                  fromCache: res.fromCache,
                  ...(res.error ? { error: res.error } : {}),
                };
              }}
              onInstallLocal={async (path, kind) => {
                try {
                  const installed = await client.invoke("plugins.installLocal", {
                    path,
                    ...(kind ? { kind } : {}),
                  });
                  await refreshCatalog();
                  showNotice(tApp("notice.addedItem", { name: installed.name }));
                } catch (err) {
                  showNotice(err instanceof Error ? err.message : tApp("notice.addExtensionFailed"));
                  throw err;
                }
              }}
            />
            </Suspense>
          )}
          </main>

          {/* Right Unified-Sheet Omnibox Launcher & Auxiliary Pane (kept mounted in chat for smooth slide) */}
          {activeSection === "chat" ? (
            <ErrorBoundary
              fallbackVariant="panel"
              resetKeys={[auxPaneOpen, auxPaneTab]}
              onClose={() => setAuxPaneOpen(false)}
            >
              <Suspense fallback={null}>
                <LazyAuxPane
                open={auxPaneOpen && activeSection === "chat"}
                compactOverlay={isCompactAux}
                isDraggingSash={draggingSidebarSash}
                onOpenInBrowser={handleOpenInBrowser}
                activeTab={auxPaneTab}
            onTabChange={setAuxPaneTab}
            onClose={() => setAuxPaneOpen(false)}
            widthPx={auxPaneWidth}
            maxWidthPx={Math.max(
              760,
              viewportWidth - (sidebarOpen && !isCompactSidebar ? sidebarWidth : 0) - 24,
            )}
            onWidthChange={setAuxPaneWidth}
            resolvedTheme={windowInfo.resolvedTheme}
            activeSessionId={activeSessionId}
            swarm={visibleSwarm}
            subagents={visibleSubagents}
            subagentSessionTitles={subagentSessionTitles}
            shareAgentsAcrossSessions={shareAgentsAcrossSessions}
            endpoints={settings?.routing.endpoints ?? []}
            streamerMode={settings?.appearance?.streamerMode === true}
            routingGroups={settings?.routing.groups}
            activeSubagentModel={activeSession?.summary.subagentModel}
            activeSwarmModel={activeSession?.summary.swarmModel}
            activeSubagentEffort={activeSession?.summary.subagentReasoningEffort}
            maxParallelWorkers={settings?.routing.maxParallelWorkers}
            onUpdateMaxParallelWorkers={
              settings
                ? (next) => {
                    const nextRouting = { ...settings.routing };
                    if (next === undefined) {
                      delete (nextRouting as { maxParallelWorkers?: number }).maxParallelWorkers;
                    } else {
                      nextRouting.maxParallelWorkers = next;
                    }
                    void client
                      .invoke("settings.update", { patch: { routing: nextRouting } })
                      .then((updated) => {
                        setSettings(updated);
                      })
                      .catch(() => {});
                  }
                : undefined
            }
            onOpenConcurrencySettings={() => handleOpenSettings("models-routing")}
            onUpdateAgentModels={
              activeSessionId
                ? (next) => {
                    void client
                      .invoke("session.setAgentModels", {
                        sessionId: activeSessionId,
                        ...next,
                      })
                      .then((summary) => {
                        setSessions((prev) => mergeSessionSummary(prev, summary));
                        setActiveSession((prev) =>
                          prev && prev.summary.id === summary.id ? { ...prev, summary } : prev,
                        );
                      })
                      .catch((err: unknown) => showNotice(String(err)));
                  }
                : undefined
            }
            tasks={backgroundTasks}
            artifacts={visibleArtifacts}
            selectedArtifactId={selectedArtifactId}
            onSelectArtifact={setSelectedArtifactId}
            plugins={plugins}
            selectedAuxPluginId={selectedAuxPluginId}
            onSelectAuxPlugin={(pluginId) => {
              setSelectedAuxPluginId(pluginId);
              setAuxPaneTab(pluginId === "zenshi.bundle.swarm" ? "swarm" : "plugin-view");
            }}
            onOpenPluginDetail={(pluginId) => {
              setActiveSection("plugins");
              setSelectedPluginId(pluginId);
              pushNavEntry({
                section: "plugins",
                sessionId: activeSessionId,
                pluginsTopTab,
                selectedPluginId: pluginId,
              });
            }}
            browserState={browserState}
            onBrowserStateChange={setBrowserState}
            onOpenPlugins={() => {
              setPluginsTopTab("browse");
              handleSelectSection("plugins");
            }}
            onOpenFileQuickSearch={() => {
              setCommandPaletteCategory("file");
              setCommandPaletteOpen(true);
            }}
            requestedEditorFile={requestedEditorFile}
            onAskSideQuestion={async (question) => {
              const sid = activeSessionIdRef.current;
              if (!sid) {
                return tApp("notice.selectSessionFirst");
              }
              const res = await client.invoke("session.btw", {
                sessionId: sid,
                question,
              });
              return res.answer;
            }}
            onSubmitBrowserAnnotations={({ prompt, attachments }) => {
              setActiveSection("chat");
              if (activeSessionId) {
                setThreadDrafts((prev) => {
                  const cur = getThreadDraft(prev, activeSessionId);
                  const mergedText = prompt.trim()
                    ? cur.text.trim()
                      ? `${cur.text.trim()}\n\n${prompt.trim()}`
                      : prompt.trim()
                    : cur.text;
                  return updateThreadDraft(prev, activeSessionId, mergedText, [
                    ...cur.attachments,
                    ...attachments,
                  ]);
                });
              }
              showNotice(tApp("notice.attachedWireframe"));
            }}
            gitStatus={gitStatus ?? EMPTY_GIT_STATUS}
            terminals={terminals}
            terminalSessions={terminalSessions}
            client={client}
            {...(activeProject?.path ? { activeCwd: activeProject.path } : {})}
            onRefreshGit={handleRefreshGit}
            onRefreshSwarm={handleRefreshSwarm}
            onPauseSwarm={canControlSwarm ? () => changeSwarm("pause") : undefined}
            onResumeSwarm={canControlSwarm && visibleSwarm.paused ? () => changeSwarm("resume") : undefined}
            onDiscardSwarm={canControlSwarm ? () => changeSwarm("discard") : undefined}
            swarmMainModel={swarmMainModel}
            swarmDefaultModel={swarmDefaultModel}
            onUpdateMemberModels={swarmOwner ? async (updates) => {
              const sessionId = swarmOwner.id;
              const snapshot = await client.invoke("swarm.updateMemberModels", { sessionId, updates });
              setSwarmBySession((prev) => mergeSwarmSnapshotBySession(prev, snapshot, sessionId));
              if (activeSessionIdRef.current === activeSessionId) {
                ++swarmRefreshSeqRef.current;
                setSwarm((prev) => mergeGlobalSwarmSnapshot(prev, snapshot));
              }
            } : undefined}
          />
              </Suspense>
            </ErrorBoundary>
          ) : null}
        </div>
      </div>

      {worktreeManager && <Suspense fallback={null}>
        <LazyWorktreeManager client={client} project={worktreeManager} isZh={activeLocale.startsWith("zh")}
          onClose={() => setWorktreeManager(null)} onProjects={setProjects} onOpen={handleOpenProjectPath} />
      </Suspense>}

      {/* Centered Floating Settings Modal Overlay */}
      {settingsModalOpen ? (
        <ErrorBoundary
          fallbackVariant="modal"
          resetKeys={[settingsModalOpen, settingsTab]}
          onClose={() => setSettingsModalOpen(false)}
        >
          <Suspense fallback={null}>
            <LazySettingsView
            open={settingsModalOpen}
        modal={true}
        currentUser={authStatus?.currentUser ?? null}
        onLogout={() => {
          setSettingsModalOpen(false);
          void client.invoke("auth.logout", {}).then((nextAuth) => {
            setAuthStatus(nextAuth);
            setUserName("");
          });
        }}
        client={client}
        settings={settings}
        projects={projects}
        activeProjectId={activeProjectId}
        sessions={sessions}
        activeSessionId={activeSessionId}
        initialRouteTraces={routeTraces}
        plugins={plugins}
        pluginMascots={pluginMascots}
        activeTab={settingsTab}
        onTabChange={setSettingsTab}
        onSettingsChange={(next) => {
          setSettings(next);
          void client.applyTheme(next.appearance.theme);
        }}
        onTrySkillInChat={(slashPrompt) => {
          setActiveSection("chat");
          if (activeSessionId) {
            handleDraftChange(slashPrompt);
          }
        }}
        floatingRouteHudOpen={floatingRouteHudOpen}
        updaterState={updaterState}
        onUpdaterStateChange={setUpdaterState}
        computerSnapshot={computerSnapshot}
        onUpdateComputerSettings={async (patch: Partial<ComputerUseSettings>) => {
          try {
            const next = await client.invoke("computer.updateSettings", patch);
            setComputerSnapshot(next);
            setComputerOverlay(next.overlay);
            setComputerApprovals(next.pendingApprovals);
          } catch {
            // Silently ignore when runtime does not support computer control.
          }
        }}
        onRequestComputerPermissions={async () => {
          try {
            const res = await client.invoke("computer.requestPermissions", {});
            setComputerSnapshot((prev) =>
              prev ? { ...prev, permission: res.permission } : prev,
            );
          } catch {
            // Silently ignore when unsupported.
          }
        }}
        onRemoveComputerAppApproval={async (appId: string) => {
          try {
            const next = await client.invoke("computer.removeAppApproval", { appId });
            setComputerSnapshot(next);
            setComputerOverlay(next.overlay);
            setComputerApprovals(next.pendingApprovals);
          } catch {
            // Silently ignore when unsupported.
          }
        }}
        onStopComputer={async () => {
          try {
            const next = await client.invoke("computer.stop", {});
            setComputerSnapshot(next);
            setComputerOverlay(next.overlay);
            setComputerApprovals(next.pendingApprovals);
          } catch {
            // Silently ignore when unsupported.
          }
        }}
        onRefreshComputerWindows={async () => {
          try {
            const list = await client.invoke("computer.listWindows", {});
            return list.length;
          } catch {
            return 0;
          }
        }}
        onToggleFloatingRouteHud={() => {
          setFloatingRouteHudOpen((was) => {
            const next = !was;
            if (next) {
              setSettingsModalOpen(false);
              setActiveSection("chat");
            }
            return next;
          });
        }}
        onClose={handleCloseSettings}
      />
          </Suspense>
        </ErrorBoundary>
      ) : null}

      {/* Draggable Floating Live Routing HUD over Chat Workspace */}
      {floatingRouteHudOpen && settings ? (
        <Suspense fallback={null}>
          <LazyFloatingRouteHud
            open={floatingRouteHudOpen}
            mascotStyle={settings.appearance.mascotStyle ?? "obsidian"}
            pluginMascots={pluginMascots}
            client={client}
            routing={settings.routing}
            activeGroup={routeGraphGroup(settings.routing, activeGroupId)}
            endpoints={settings.routing.endpoints}
            sessions={sessions}
            activeSessionId={activeSessionId}
            initialTraces={routeTraces}
            reducedMotion={settings.appearance.reducedMotion}
            maskSecrets={settings.routing.secretMaskingEnabled}
            onClose={() => setFloatingRouteHudOpen(false)}
          />
        </Suspense>
      ) : null}

      {peers.target && peers.owner ? (
        <Suspense fallback={null}>
          <LazyPeerDialog
            key={`${peers.owner.id}:${peers.target.to ?? ""}:${peers.target.replyTo ?? ""}`}
            approvals={pendingApprovals.filter((a) => approvalPane(a) === "inbox").map((item) => (
              <PendingApprovalBanner key={item.requestId} item={item} onRespond={handleRespondApproval} />
            ))}
            ownerLabel={peerSessionLabel(peers.owner, projects)}
            target={peers.target}
            mailbox={peers.mailbox}
            error={peers.loadError}
            onRetry={peers.refresh}
            onClose={() => peers.open(null)}
            onJumpSession={(id) => {
              peers.open(null);
              handleSelectSession(id);
              if (isCompactSidebar) setSidebarOpen(false);
            }}
          />
        </Suspense>
      ) : null}

      {/* Global Cmd/Ctrl+K & Ctrl+P Command Palette */}
      {commandPaletteOpen ? (
        <Suspense fallback={null}>
          <LazyCommandPalette
            open={commandPaletteOpen}
        initialCategory={commandPaletteCategory}
        workspaceFiles={paletteFiles}
        onQueryWorkspaceFiles={(q) => {
          const cwd = activeProject?.path ?? activeSession?.summary.cwd;
          if (!cwd) return;
          void client
            .invoke("projects.listContextCandidates", { cwd, query: q })
            .then((list) => setPaletteFiles(list.filter((c) => c.kind === "file")))
            .catch(() => {});
        }}
        onOpenWorkspaceFile={(relPath) => handleOpenWorkspaceFile(relPath)}
        onClose={() => setCommandPaletteOpen(false)}
        sessions={sessions}
        projects={projects}
        slashCommands={slashCommands}
        activeSessionId={activeSessionId}
        onNewConversation={() => handleNewConversation()}
        onSelectSession={handleSelectSession}
        onSelectProject={handleSelectProject}
        onSelectSlashCommand={handleSelectSlashFromPalette}
        onOpenSettings={handleOpenSettings}
        onOpenAuxTab={handleOpenAuxTab}
        onToggleTheme={handleToggleTheme}
        onToggleSidebar={() => setSidebarOpen((v) => !v)}
        onToggleAuxPane={() =>
          setAuxPaneOpen((wasOpen) => {
            if (!wasOpen) {
              setAuxPaneTab("launcher");
            }
            return !wasOpen;
          })
        }
      />
        </Suspense>
      ) : null}

      {/* Declarative Plugin Slot Strip: titlebar.right */}
      {(() => {
        const titlebarSlots = pluginSlots
          .filter((s) => s.slot === "titlebar.right")
          .slice()
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (titlebarSlots.length === 0) return null;
        return (
          <div
            data-testid="plugin-slot-titlebar-right"
            className="fixed top-1.5 right-36 z-30 flex items-center gap-1"
          >
            {titlebarSlots.map((slot) => (
              <button
                key={`${slot.pluginId}:${slot.id}`}
                type="button"
                title={slot.tooltip ?? slot.label}
                onClick={() => invokePluginSlot(slot)}
                className="inline-flex h-7 items-center gap-1 rounded-md border border-zenshi-border bg-zenshi-card px-2 text-xs text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
              >
                <span>{slot.label}</span>
              </button>
            ))}
          </div>
        );
      })()}

      {/* Declarative Plugin Slot Strip: statusbar.right */}
      {(() => {
        const statusSlots = pluginSlots
          .filter((s) => s.slot === "statusbar.right")
          .slice()
          .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        if (statusSlots.length === 0) return null;
        return (
          <div
            data-testid="plugin-slot-statusbar-right"
            className="fixed right-4 bottom-12 z-30 flex items-center gap-1.5"
          >
            {statusSlots.map((slot) => (
              <button
                key={`${slot.pluginId}:${slot.id}`}
                type="button"
                title={slot.tooltip ?? slot.label}
                onClick={() => invokePluginSlot(slot)}
                className="inline-flex h-6 items-center gap-1 rounded-full border border-zenshi-border bg-zenshi-card px-2.5 text-[11px] text-zenshi-fg-secondary outline-none transition-colors duration-150 hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)] motion-reduce:transition-none"
                style={{ boxShadow: "var(--zenshi-shadow-sm)" }}
              >
                <span>{slot.label}</span>
              </button>
            ))}
          </div>
        );
      })()}

      {/* Keyed Toast Notification Queue */}
      {toasts.length > 0 ? (
        <div
          aria-live="polite"
          data-testid="toast-queue"
          className="fixed right-4 bottom-4 z-50 flex max-w-sm flex-col items-end gap-2"
        >
          {toasts.map((toast) => {
            const accentClass =
              toast.status === "success"
                ? "border-zenshi-success/40 text-zenshi-fg"
                : toast.status === "warning"
                  ? "border-zenshi-warning/40 text-zenshi-fg"
                  : toast.status === "error"
                    ? "border-zenshi-danger/40 text-zenshi-danger"
                    : "border-zenshi-border-strong text-zenshi-fg";
            return (
              <div
                key={toast.id}
                role="status"
                data-testid="toast-notification"
                data-toast-status={toast.status}
                className={`flex items-center gap-2 rounded-md border bg-zenshi-card px-3 py-2 text-xs ${accentClass}`}
                style={{ boxShadow: "var(--zenshi-shadow-md)" }}
              >
                <span className="min-w-0 flex-1 break-words">{toast.message}</span>
                {toast.dismissible ? (
                  <button
                    type="button"
                    onClick={() => dismissToast(toast.id)}
                    aria-label="Dismiss notification"
                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-zenshi-muted outline-none hover:bg-[var(--zenshi-hover)] hover:text-zenshi-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--zenshi-focus-ring)]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      <RevertConfirmModal
        isOpen={Boolean(revertModal)}
        locale={activeLocale}
        loading={revertModal?.loading ?? false}
        submitting={revertModal?.submitting ?? false}
        files={revertModal?.files ?? []}
        fetchError={revertModal?.fetchError ?? null}
        fileRevertBlockedByFork={revertModal?.fileRevertBlockedByFork ?? false}
        conversationOnly={
          Boolean(revertModal?.fileRevertBlockedByFork) || revertConversationOnly
        }
        onConversationOnlyChange={handleConversationOnlyChange}
        onClose={() => setRevertModal(null)}
        onConfirm={handleConfirmRevert}
      />
      <PluginDockModal
        open={Boolean(pluginHostReady && pluginPanelModal && pluginPanelModal.sessionId === activeSessionId &&
          !pluginDisabled(disabledPlugins, pluginPanelModal.pluginId))}
        pluginId={pluginPanelModal?.pluginId ?? ""}
        title={pluginPanelModal?.title ?? ""}
        html={pluginPanelModal?.html ?? ""}
        {...(pluginPanelModal?.panelId ? { panelId: pluginPanelModal.panelId } : {})}
        {...(pluginPanelModal?.width !== undefined ? { width: pluginPanelModal.width } : {})}
        {...(pluginPanelModal?.height !== undefined ? { height: pluginPanelModal.height } : {})}
        {...(pluginPanelModal?.placement ? { placement: pluginPanelModal.placement } : {})}
        {...(pluginPanelModal?.closable !== undefined ? { closable: pluginPanelModal.closable } : {})}
        key={pluginPanelModal?.globalSidebar ? "global" : pluginPanelModal?.sidebar ? "sidebar" : "composer"}
        globalSidebar={Boolean(pluginPanelModal?.globalSidebar)}
        sessionId={pluginPanelModal?.globalSidebar ? null : pluginPanelModal?.sessionId ?? null}
        providers={(settings?.routing.endpoints ?? []).map((ep) => ({
          id: ep.id,
          name: ep.label?.trim() || ep.id,
          ...(ep.providerLabel?.trim() ? { providerLabel: ep.providerLabel.trim() } : {}),
          model: ep.model,
          protocol: ep.dialect,
          ...(ep.baseUrl ? { baseUrl: ep.baseUrl } : {}),
          enabled: ep.enabled !== false,
        }))}
        client={client}
        {...(!pluginPanelModal?.sidebar ? { onGetDraft: getLatestComposerDraftSnapshot, onApplyDraft: applyPluginDraft } : {})}
        onToast={handlePluginToast}
        onClose={() => setPluginPanelModal(null)}
      />
      {computerOverlay && computerOverlay.active && !computerOverlay.pipHidden ? (
        <ComputerUsePipBadge
          overlay={computerOverlay}
          onHidePip={() => {
            setComputerOverlay((prev) => (prev ? { ...prev, pipHidden: true } : prev));
            void client
              .invoke("computer.setOverlayVisibility", { hidden: true })
              .then((next) => {
                setComputerSnapshot(next);
                setComputerOverlay(next.overlay);
              })
              .catch(() => undefined);
          }}
          onStop={() => {
            void client
              .invoke("computer.stop", {})
              .then((next) => {
                setComputerSnapshot(next);
                setComputerOverlay(next.overlay);
                setComputerApprovals(next.pendingApprovals);
              })
              .catch(() => undefined);
          }}
        />
      ) : null}
      <TooltipLayer />
      </div>
    </I18nProvider>
  );
}

export default App;
