/**
 * Single source of truth for `@zenshi/desktop` IPC contracts, single-bus RPC
 * definitions, streaming event types, and workbench state models.
 *
 * Pure TypeScript (zero Node runtime imports) so Main, Preload, Renderer, and
 * Vitest consume the exact same types.
 */

// ---------------------------------------------------------------------------
// Core Shell Constants & Single-Bus IPC Channels
// ---------------------------------------------------------------------------

export const DESKTOP_IPC_CHANNELS = Object.freeze({
  /** Single typed request/response RPC bus for all workbench domains. */
  RPC: "zenshi:rpc",
  /** Dedicated lightweight window chrome controls (min/max/close/zoom/theme). */
  WINDOW: "zenshi:window",
  /** Single multiplexed Main -> Renderer event stream. */
  EVENT: "zenshi:event",
  /** Isolated WebContentsView plugin-host message channel. */
  PLUGIN_VIEW_MESSAGE: "zenshi:plugin-view:message",
} as const);

export const PLUGIN_VIEW_PROTOCOL = "zenshi-view" as const;
export const PLUGIN_VIEW_PARTITION_PREFIX = "persist:zenshi-view-" as const;
export const UNATTACHED_VIEW_TTL_MS = 60_000;
export const MAX_PLUGIN_VIEW_DOCUMENT_BYTES = 16 * 1024 * 1024; // 16 MiB

export const DEFAULT_WINDOW_WIDTH = 1400;
export const DEFAULT_WINDOW_HEIGHT = 900;
export const MIN_WINDOW_WIDTH = 500;
export const MIN_WINDOW_HEIGHT = 400;
export const MIN_VISIBLE_PX = 64;
export const ZOOM_STEP = 0.5;
export const MIN_ZOOM_LEVEL = -3;
export const MAX_ZOOM_LEVEL = 4;

export const SURFACE_HEX = Object.freeze({
  dark: "#121316",
  light: "#F7F7F8",
  darkFg: "#F2F3F5",
  lightFg: "#141518",
} as const);

// ---------------------------------------------------------------------------
// Theme, Layout & Window Types
// ---------------------------------------------------------------------------

export type ThemeMode = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";
export type ResolvedLocale =
  | "en-US"
  | "zh-CN"
  | "zh-TW"
  | "ja"
  | "ko"
  | "de"
  | "fr"
  | "es"
  | "es-419"
  | "pt-BR"
  | "ru"
  | "it"
  | "nl"
  | "pl"
  | "tr"
  | "vi"
  | "th"
  | "id"
  | "ms"
  | "fil"
  | "hi"
  | "bn"
  | "cs"
  | "fi"
  | "kk"
  | "ro"
  | "si"
  | "sv"
  | "uk"
  | "uz";
export type LocaleMode = "system" | ResolvedLocale;
export type ConversationWidthPreset = "760px" | "920px" | "full";
export type SidebarSectionId = "chat" | "scheduled" | "plugins" | "settings";
export type AuxPaneTabId =
  | "launcher"
  | "editor"
  | "swarm"
  | "subagents"
  | "tasks"
  | "browser"
  | "artifacts"
  | "files"
  | "terminals"
  | "side-question"
  | "plugin-view";
export type SettingsTabId =
  | "account"
  | "general"
  | "models-routing"
  | "skills"
  | "mcp-servers"
  | "memory-rules"
  | "usage"
  | "execution-permissions"
  | "appearance-shortcuts"
  | "voice"
  | "shortcuts"
  | "notifications"
  | "browser"
  | "computer-use"
  | "plugins-registry"
  | "project"
  | "about"
  | "about-app";

export interface WindowInfo {
  readonly platform: string;
  readonly isMaximized: boolean;
  readonly isFullScreen: boolean;
  readonly zoomLevel: number;
  readonly resolvedTheme: ResolvedTheme;
}

export type WindowControlRequest =
  | { readonly action: "minimize" }
  | { readonly action: "maximize" }
  | { readonly action: "unmaximize" }
  | { readonly action: "close" }
  | { readonly action: "isMaximized" }
  | { readonly action: "setTheme"; readonly theme: ResolvedTheme }
  | { readonly action: "zoomIn" }
  | { readonly action: "zoomOut" }
  | { readonly action: "resetZoom" }
  | { readonly action: "getInfo" };

export interface WindowControlResponse {
  readonly ok: boolean;
  readonly isMaximized?: boolean;
  readonly zoomLevel?: number;
  readonly info?: WindowInfo;
}

// ---------------------------------------------------------------------------
// Sidecar Supervision Types
// ---------------------------------------------------------------------------

export type SidecarState = "starting" | "ready" | "restarting" | "fallback" | "stopped";

export interface SidecarStatusSnapshot {
  readonly state: SidecarState;
  readonly pid: number | null;
  readonly restartCount: number;
  readonly mode: "stdio-rpc" | "embedded-app-server" | "in-process-fallback";
  readonly lastError?: string;
  readonly cliPath?: string;
  readonly updatedAt: number;
}

// ---------------------------------------------------------------------------
// Routing Pool & Telemetry Types (Aligned with @zenshi/ai)
// ---------------------------------------------------------------------------

export type ProtocolDialect =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "gemini";

export type RoutingStrategy =
  | "smart"
  | "orchestrator"
  | "fastest"
  | "cheapest"
  | "context-fit"
  | "drain"
  | "pace"
  | "pace-drain"
  | "sequential"
  | "round-robin"
  | "least-used"
  | "free-first"
  | "free-cheap"
  | "weighted"
  | "manual";

export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh" | "max";
export type EndpointTier = "fast" | "standard" | "flagship" | "reasoning";
export type BillingMode = "free" | "subscription" | "payg" | "local";
export type EndpointHealthStatus = "healthy" | "degraded" | "cooldown" | "disabled" | "paused";

export interface DesktopTokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly estimatedCostUsd?: number;
}

export interface ProviderConnectionSettings {
  readonly headers?: Readonly<Record<string, string>>;
  readonly proxyUrl?: string;
  readonly maxConcurrency?: number;
  readonly requestsPerMinute?: number;
  readonly minIntervalMs?: number;
}

export interface ProviderKeyEntry extends ProviderConnectionSettings {
  readonly id: string;
  /** Unix milliseconds, -1 for manual resume, 0 to clear. Independent of enabled and health. */
  readonly pausedUntil?: number;
  /** Exact upstream model IDs. Omitted includes future models, [] allows none. */
  readonly allowedModels?: readonly string[];
  readonly key?: string;
  readonly keyMasked?: string;
  readonly note?: string;
  readonly enabled?: boolean;
  readonly isPrimary?: boolean;
}

export interface ModelEndpointConfig extends ProviderConnectionSettings {
  readonly id: string;
  /** Provider-wide pause copied to every endpoint of the same connection. */
  readonly pausedUntil?: number;
  /** Restore the model's own switch when its parent provider is permanently re-enabled. */
  readonly enabledBeforeProviderDisable?: boolean;
  readonly label: string;
  readonly providerLabel?: string;
  readonly dialect: ProtocolDialect;
  readonly baseUrl: string;
  readonly model: string;
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  readonly apiKey?: string;
  readonly apiKeys?: readonly string[];
  readonly apiKeyEntries?: readonly ProviderKeyEntry[];
  readonly keySelectionMode?: "round-robin" | "sticky-primary";
  readonly authMode?: "auto" | "api-key" | "bearer" | "oauth";
  /** Provider default and optional model override. maxConcurrency holds their effective value. */
  readonly providerMaxConcurrency?: number;
  readonly modelMaxConcurrency?: number;
  readonly apiKeyMasked?: string;
  readonly hasApiKey?: boolean;
  readonly wireModel?: string;
  readonly dailyBudgetUsd?: number;
  readonly monthlyBudgetUsd?: number;
  readonly tier: EndpointTier;
  readonly billing: BillingMode;
  readonly priority: number;
  readonly weight: number;
  readonly enabled: boolean;
  readonly health: EndpointHealthStatus;
  readonly cooldownUntil?: number;
  readonly avgTtftMs?: number;
  readonly quotaUsedPct?: number;
  readonly quotaWeekUsedPct?: number;
  readonly quotaResetAt?: number;
  readonly warmupDailyAt?: string;
  readonly lastWarmupAt?: number;
  readonly costPer1kTokensUsd?: number;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export type RoutingRole = "main" | "subagent" | "coordinator" | "worker";

export interface RoutingGroupConfig {
  /** Allow retries to switch endpoints after selection. Defaults to true. */
  readonly enableFailover?: boolean;
  readonly allowedRoles?: readonly RoutingRole[];
  readonly memberRoles?: Readonly<Record<string, readonly RoutingRole[]>>;
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly strategy: RoutingStrategy;
  readonly endpointIds: readonly string[];
  readonly pinnedEndpointId?: string;
  readonly orchestratorEndpointId?: string;
  readonly executorEndpointId?: string;
}

export type RoutingRuleConditionKind =
  | "vision"
  | "long-context"
  | "high-reasoning"
  | "fast-aux"
  | "code-refactor";

export interface RoutingConditionRule {
  readonly id: string;
  readonly label: string;
  readonly condition: RoutingRuleConditionKind;
  readonly targetEndpointId: string;
  readonly enabled: boolean;
  readonly groupId?: string;
  readonly fallbackTargets?: readonly string[];
  readonly effortOverride?: ReasoningEffort;
  readonly minTokens?: number;
  readonly hasImages?: boolean;
  readonly isSubagent?: boolean;
  readonly isCompaction?: boolean;
  readonly promptPattern?: string;
  readonly timeWindowUtc?: string;
}

export type SubscriptionVendorId =
  | "claude"
  | "chatgpt"
  | "copilot"
  | "gemini"
  | "glm-coding"
  | "kimi-code";

export interface SubscriptionAccountStatus {
  readonly id: string;
  readonly vendor: SubscriptionVendorId;
  readonly title: string;
  readonly subtitle: string;
  readonly detected: boolean;
  readonly connected: boolean;
  readonly cliInstalled: boolean;
  readonly accountCount?: number;
  readonly accountHint?: string;
  readonly credentialPath?: string;
  readonly loginCommand: string;
  readonly dialect: ProtocolDialect;
  readonly baseUrl: string;
  readonly defaultModel: string;
  readonly quotaWindow5hRemainingPct?: number;
  readonly quotaWindowWeekRemainingPct?: number;
  readonly quotaResetAt?: number;
  readonly warmupDailyAt?: string;
  readonly lastWarmupAt?: number;
}

export type RetryPolicyMode = "off" | "limited" | "infinite";

export type RetryableErrorCategory =
  | "rate-limit"
  | "server-error"
  | "timeout"
  | "network"
  | "empty-response"
  | "quota";

export interface RetryPolicyConfig {
  readonly mode: RetryPolicyMode;
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly retryableCategories?: readonly RetryableErrorCategory[];
  readonly matchKeywords?: readonly string[];
}

export interface RoutingPoolConfig {
  readonly activeGroupId: string;
  readonly groups: readonly RoutingGroupConfig[];
  readonly endpoints: readonly ModelEndpointConfig[];
  readonly providerOrder?: readonly string[];
  readonly secretMaskingEnabled: boolean;
  readonly localGatewayEnabled?: boolean;
  readonly localGatewayPort?: number;
  readonly auxiliaryEndpointId?: string;
  readonly delegationEndpointId?: string;
  readonly defaultSubagentModel?: string;
  readonly defaultSwarmModel?: string;
  readonly cacheAffinityEnabled?: boolean;
  readonly cacheAffinityTtlSec?: number;
  readonly maxParallelWorkers?: number;
  readonly retryPolicy?: RetryPolicyConfig;
  readonly rules?: readonly RoutingConditionRule[];
}

/** Ephemeral snapshots. Key values and error messages never belong in these events. */
export interface RouteKeyActivity {
  readonly endpointId: string;
  readonly endpointInflight?: number;
  readonly keyId: string;
  readonly inflight: number;
  readonly status: "active" | "idle" | "cooldown" | "error";
  readonly cooldownUntil: number;
  readonly lastErrorCode?: number | string;
  readonly timestamp: number;
}

export interface RouteDispatchPayload {
  readonly reqId: string;
  readonly agentKind?: "worker" | "subagent";
  readonly agentId?: string;
  readonly agentName?: string;
  readonly sessionId?: string;
  readonly sourceId?: string;
  readonly groupId: string;
  readonly strategy: string;
  readonly timestamp: number;
}

export interface RouteHopPayload {
  readonly reqId: string;
  readonly sessionId?: string;
  readonly fromNode: string;
  readonly toNode: string;
  readonly reason: string;
  readonly attempt?: number;
  readonly maxAttempts?: number;
  readonly infinite?: boolean;
  readonly statusCode?: number;
  readonly errorCode?: string;
  readonly retryDelayMs?: number;
  readonly decisionSteps?: readonly string[];
  readonly timestamp: number;
}

export interface RouteFailoverPayload {
  readonly reqId: string;
  readonly sessionId?: string;
  readonly failedNode: string;
  readonly nextNode: string;
  readonly statusCode?: number;
  readonly reason: string;
  readonly timestamp: number;
}

export interface RouteCompletePayload {
  readonly reqId: string;
  readonly sessionId?: string;
  readonly targetNode: string;
  readonly targetModel?: string;
  readonly ttftMs: number;
  readonly durationMs: number;
  readonly usage: DesktopTokenUsage;
  readonly savedUsd?: number;
  readonly timestamp: number;
}

export interface RouteErrorPayload {
  readonly reqId: string;
  readonly code?: string;
  readonly sessionId?: string;
  readonly error: string;
  readonly timestamp: number;
}

export interface RouteTraceRecord {
  readonly reqId: string;
  readonly sourceId: string;
  readonly groupId: string;
  readonly strategy: string;
  readonly targetNode?: string;
  /** Model recorded at request time, even if the endpoint is later edited or removed. */
  readonly targetModel?: string;
  readonly status: "inflight" | "complete" | "error" | "paused";
  readonly failovers: number;
  readonly ttftMs?: number;
  readonly durationMs?: number;
  readonly savedUsd?: number;
  readonly reason?: string;
  readonly decisionSteps?: readonly string[];
  readonly error?: string;
  readonly usage?: DesktopTokenUsage;
  readonly timestamp: number;
}

export interface UsageLedgerRollup {
  readonly requests: number;
  readonly errors: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly totalTokens: number;
  readonly estimatedCostUsd: number;
  readonly savedUsd: number;
}

export interface UsageLedgerSnapshot {
  readonly updatedAt: number;
  readonly totals: UsageLedgerRollup;
  readonly byDay: Readonly<Record<string, UsageLedgerRollup>>;
  readonly byModel: Readonly<Record<string, UsageLedgerRollup>>;
}

export interface SessionSearchHit {
  readonly sessionId: string;
  readonly snippet: string;
}

// ---------------------------------------------------------------------------
// Projects, Worktrees, Sessions, Messages & Composer
// ---------------------------------------------------------------------------

export type ThreadStatus = "idle" | "working" | "waiting" | "done" | "error";

export interface WorktreeStoragePolicy {
  readonly reuse: boolean;
  readonly maxBytes: number;
  readonly idleDays: number;
  readonly autoCheckpoint: boolean;
}

export interface WorktreeStorageRow {
  readonly id: string;
  readonly path: string;
  readonly source: "worker" | "desktop";
  readonly mode: "share" | "branch";
  readonly branch: string;
  readonly backendId: string;
  readonly bytes: number;
  readonly allocatedBytes?: number;
  readonly lastUsedAt: number;
  readonly registered: boolean;
  readonly blocked?: string;
  readonly orphaned?: boolean;
  readonly dependencyDirectories?: readonly string[];
}

export interface WorktreeStorageSnapshot {
  readonly policy: WorktreeStoragePolicy;
  readonly mode: "git" | "reflink" | "compact";
  readonly entries: readonly WorktreeStorageRow[];
}

export interface ProjectWorktreeInfo {
  readonly path: string;
  readonly branch: string;
  readonly isMain: boolean;
  readonly dirtyCount: number;
}

export interface ProjectWorkspace {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly gitBranch?: string;
  readonly worktrees: readonly ProjectWorktreeInfo[];
  readonly lastOpenedAt: number;
}

export interface ConversationAttachment {
  readonly id: string;
  readonly kind: "image" | "file" | "context";
  readonly chipKind?:
    | "file"
    | "folder"
    | "image"
    | "browser-element"
    | "browser-page"
    | "console-errors"
    | "paste"
    | "mcp-resource";
  readonly name: string;
  readonly path?: string;
  readonly mimeType?: string;
  readonly sizeBytes?: number;
  readonly previewDataUrl?: string;
  readonly textContent?: string;
  readonly meta?: Readonly<{
    readonly url?: string;
    readonly selector?: string;
    readonly tag?: string;
    readonly lineCount?: number;
    readonly errorCount?: number;
    readonly server?: string;
    readonly uri?: string;
  }>;
}

export interface ToolCallBlock {
  readonly id: string;
  readonly name: string;
  readonly argsSummary: string;
  readonly argsJson: string;
  readonly status: "running" | "done" | "error" | "cancelled";
  readonly output?: string;
  readonly diff?: string;
  readonly durationMs?: number;
  readonly startedAt: number;
}

export type ArtifactKind = "markdown" | "mermaid" | "html" | "code" | "diff";

export interface ArtifactSummary {
  readonly id: string;
  readonly title: string;
  readonly kind: ArtifactKind;
  readonly language?: string;
  readonly path?: string;
  readonly content: string;
  readonly updatedAt: number;
  readonly sessionId?: string;
}

export type ChatTurnSegment =
  | {
      readonly id: string;
      readonly kind: "thinking";
      readonly thinking: string;
      readonly startedAt: number;
      readonly durationMs?: number;
    }
  | {
      readonly id: string;
      readonly kind: "tools";
      readonly toolCallIds: readonly string[];
    }
  | {
      readonly id: string;
      readonly kind: "text";
      readonly content: string;
    }
  | {
      readonly id: string;
      readonly kind: "compaction";
      readonly status: "running" | "done" | "cancelled" | "error";
      readonly reason?: "manual" | "auto" | "overflow";
      readonly summary?: string;
      readonly tokensBefore?: number;
      readonly tokensAfter?: number;
      readonly summaryVersion?: number;
      readonly customInstructions?: string;
    };

export function freezeTrailingThinkingSegment(
  segments: readonly ChatTurnSegment[] | undefined,
  now = Date.now(),
): readonly ChatTurnSegment[] {
  if (!segments || segments.length === 0) return [];
  const lastIdx = segments.length - 1;
  const tail = segments[lastIdx]!;
  if (tail.kind === "thinking" && tail.durationMs === undefined) {
    const next = [...segments];
    next[lastIdx] = {
      ...tail,
      durationMs: Math.max(800, now - tail.startedAt),
    };
    return next;
  }
  return segments;
}

export function appendSegmentThinkingDelta(
  segments: readonly ChatTurnSegment[] | undefined,
  messageId: string,
  thinkingChunk: string,
  now = Date.now(),
): readonly ChatTurnSegment[] {
  if (!thinkingChunk) return segments ?? [];
  const list = segments ? [...segments] : [];
  const tail = list[list.length - 1];
  if (tail && tail.kind === "thinking" && tail.durationMs === undefined) {
    list[list.length - 1] = {
      ...tail,
      thinking: `${tail.thinking}${thinkingChunk}`,
    };
    return list;
  }
  if (thinkingChunk.trim().length === 0) {
    return list;
  }
  list.push({
    id: `${messageId}-seg-${list.length + 1}`,
    kind: "thinking",
    thinking: thinkingChunk,
    startedAt: now,
  });
  return list;
}

export function appendSegmentToolCall(
  segments: readonly ChatTurnSegment[] | undefined,
  messageId: string,
  toolCallId: string,
  now = Date.now(),
): readonly ChatTurnSegment[] {
  if (!toolCallId) return segments ?? [];
  const frozen = [...freezeTrailingThinkingSegment(segments, now)];
  const alreadyPresent = frozen.some(
    (seg) => seg.kind === "tools" && seg.toolCallIds.includes(toolCallId),
  );
  if (alreadyPresent) return frozen;
  const tail = frozen[frozen.length - 1];
  if (tail && tail.kind === "tools") {
    frozen[frozen.length - 1] = {
      ...tail,
      toolCallIds: [...tail.toolCallIds, toolCallId],
    };
    return frozen;
  }
  frozen.push({
    id: `${messageId}-seg-${frozen.length + 1}`,
    kind: "tools",
    toolCallIds: [toolCallId],
  });
  return frozen;
}

export function appendSegmentTextDelta(
  segments: readonly ChatTurnSegment[] | undefined,
  messageId: string,
  textChunk: string,
  now = Date.now(),
): readonly ChatTurnSegment[] {
  if (!textChunk) return segments ?? [];
  const frozen = [...freezeTrailingThinkingSegment(segments, now)];
  const tail = frozen[frozen.length - 1];
  if (tail && tail.kind === "text") {
    frozen[frozen.length - 1] = {
      ...tail,
      content: `${tail.content}${textChunk}`,
    };
    return frozen;
  }
  const cleanInitial = textChunk.replace(/^\n+/, "");
  if (!cleanInitial) return frozen;
  frozen.push({
    id: `${messageId}-seg-${frozen.length + 1}`,
    kind: "text",
    content: cleanInitial,
  });
  return frozen;
}

export type TurnErrorCategory =
  | "max_turns"
  | "max_tokens"
  | "rate_limit"
  | "overloaded"
  | "server_error"
  | "auth"
  | "forbidden"
  | "context_length"
  | "network"
  | "model_not_found"
  | "content_filter"
  | "execution";

export interface TurnErrorNotice {
  readonly category: TurnErrorCategory;
  readonly code?: string;
  readonly httpStatus?: number;
  readonly rawMessage: string;
  readonly retryable?: boolean;
  readonly continuable?: boolean;
  readonly modelSwitchHelps?: boolean;
  readonly timestamp: number;
}

export type SessionCompactionPhase = "idle" | "running" | "done" | "error" | "skipped";

export interface SessionCompactionStatus {
  readonly phase: SessionCompactionPhase;
  readonly tokensBefore?: number;
  readonly tokensAfter?: number;
  readonly error?: string;
  readonly reason?: string;
  readonly updatedAt: number;
  readonly recentlyCompacted: boolean;
}

export interface ChatMessageItem {
  readonly peer?: { readonly id: string; readonly from: string; readonly title: string };
  readonly id: string;
  readonly parentId: string | null;
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
  readonly thinking?: string;
  readonly thinkingDurationMs?: number;
  readonly toolCalls?: readonly ToolCallBlock[];
  readonly segments?: readonly ChatTurnSegment[];
  readonly turnError?: TurnErrorNotice;
  readonly compaction?: {
    readonly status: "running" | "done";
    readonly reason?: "manual" | "auto" | "overflow";
    readonly summary?: string;
    readonly tokensBefore?: number;
    readonly tokensAfter?: number;
    readonly summaryVersion?: number;
    readonly customInstructions?: string;
  };
  readonly attachments?: readonly ConversationAttachment[];
  readonly artifacts?: readonly ArtifactSummary[];
  readonly usage?: DesktopTokenUsage;
  readonly model?: string;
  readonly createdAt: number;
  readonly branchLabel?: string;
}

export type ApprovalDecisionType = "accept" | "acceptForSession" | "decline";

export interface PendingToolApprovalItem {
  /** Host-bound metadata for the same one-time decision in either conversation. */
  readonly peerTask?: { readonly messageId: string; readonly senderId: string; readonly recipientTitle: string };
  readonly externalDesktopInput?: boolean;
  readonly oneTimeOnly?: boolean;
  readonly requestId: string;
  readonly sessionId: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly argsSummary: string;
  readonly argsJson: string;
  readonly cwd: string;
  readonly reason: string;
  readonly previewDiff?: string;
  readonly approvalScopeLabel?: string;
  readonly createdAt: number;
}

export interface VoiceTranscriptionResult {
  readonly ok: boolean;
  readonly text: string;
  readonly provider: "whisper-api" | "windows-speech" | "preview";
  readonly error?: string;
}

export interface DiscoveredModelLimit {
  readonly reasoningEfforts?: readonly ReasoningEffort[];
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export interface EndpointTestResult {
  readonly ok: boolean;
  readonly status: number;
  readonly latencyMs: number;
  readonly message: string;
  readonly discoveredModels?: readonly string[];
  readonly discoveredModelLimits?: Readonly<Record<string, DiscoveredModelLimit>>;
}

/**
 * Pure semantic major/minor model context window inference shared across
 * Desktop Main, Preload, and Renderer (1:1 mirror of `@zenshi/ai` `resolveCatalogContextWindow`).
 */
export function inferDesktopModelContextWindow(modelId: string, baseUrl = ""): number {
  const raw = modelId.trim().toLowerCase();
  if (!raw) return 200_000;
  const id = raw.replace(/:(?:nitro|floor|exacto|online|batch|us)$/i, "");
  const host = baseUrl.trim().toLowerCase();
  const bare = id.split("/").pop() ?? id;

  if (id.includes("[1m]") || /(?:^|[-_])1m(?:$|[-_])/.test(id)) {
    return 1_000_000;
  }

  if (
    /grok-4-fast/.test(bare) ||
    id === "openrouter/auto" ||
    (bare === "auto" && host.includes("openrouter.ai"))
  ) {
    return 2_000_000;
  }

  const gptMatch = id.match(/(?:^|\/)gpt-(\d+)(?:\.(\d+))?/);
  if (gptMatch?.[1]) {
    const gptMajor = Number.parseInt(gptMatch[1], 10);
    const gptMinorRaw = gptMatch[2] ? Number.parseInt(gptMatch[2], 10) : 0;
    const gptMinor = gptMinorRaw >= 1000 ? 0 : gptMinorRaw;
    if (gptMajor >= 6) return 1_050_000;
    if (gptMajor === 5) {
      if (bare.startsWith("gpt-5.1-chat") || bare.includes("-spark")) return 128_000;
      if (bare.startsWith("gpt-5.4-mini") || bare.startsWith("gpt-5.4-nano")) return 400_000;
      if (gptMinor >= 4) return 1_050_000;
      return 400_000;
    }
    if (gptMajor === 4 && gptMinor === 1) return 1_047_576;
    return 128_000;
  }

  const cleanClaude = id
    .replace(/^~?anthropic\//, "")
    .replace(/^(?:us|eu|global)\.anthropic\./, "");
  const claudeFam = cleanClaude.match(
    /claude-(opus|sonnet|haiku|fable|mythos)(?:-(\d+)(?:[.-](\d+))?)?/,
  );
  const claudeVer = !claudeFam
    ? cleanClaude.match(/claude-(\d+)(?:[.-](\d+))?(?:-(opus|sonnet|haiku|fable|mythos))?/)
    : null;
  if (claudeFam || claudeVer || /^~?anthropic\/claude-[a-z]+-latest$/.test(id)) {
    const family = (claudeFam?.[1] ?? claudeVer?.[3]) as
      | "opus"
      | "sonnet"
      | "haiku"
      | "fable"
      | "mythos"
      | undefined;
    const major = claudeFam
      ? claudeFam[2]
        ? Number.parseInt(claudeFam[2], 10)
        : family === "fable" || family === "mythos"
          ? 5
          : 4
      : claudeVer?.[1]
        ? Number.parseInt(claudeVer[1], 10)
        : 4;
    const minorRaw = claudeFam?.[3]
      ? Number.parseInt(claudeFam[3], 10)
      : claudeVer?.[2]
        ? Number.parseInt(claudeVer[2], 10)
        : 0;
    const minor = minorRaw >= 1000 ? 0 : minorRaw;
    if (
      /^~?anthropic\/claude-[a-z]+-latest$/.test(id) ||
      family === "fable" ||
      family === "mythos" ||
      major >= 5 ||
      (major === 4 && ((family === "opus" && minor >= 6) || (family === "sonnet" && minor >= 6)))
    ) {
      return 1_000_000;
    }
    return 200_000;
  }

  const geminiMatch = id.match(/gemini(?:-live)?-(\d+)/);
  const geminiMajor = geminiMatch?.[1]
    ? Number.parseInt(geminiMatch[1], 10)
    : /(?:^|\/)gemini(?:-\d+)?[-_](?:neon|carbon|helium|hydrogen|argon)(?:$|[-_. ])/.test(id)
      ? 4
      : undefined;
  if (
    (geminiMajor !== undefined && geminiMajor >= 3) ||
    /gemini-2\.5/.test(bare) ||
    /gemini-1\.5-pro/.test(bare) ||
    /^gemini-[a-z0-9.-]+-latest$/.test(bare)
  ) {
    return 1_048_576;
  }
  if (/gemma-?4/.test(bare)) return 256_000;
  if (/gemma-?3/.test(bare)) return 131_072;

  if (bare.includes("deepseek")) {
    if (/deepseek-v3\.2/.test(bare)) return 65_536;
    if (/deepseek-(?:v3|r1|coder|v2)/.test(bare)) return 128_000;
    const dsV = bare.match(/deepseek-v(\d+)/)?.[1];
    const dsR = bare.match(/deepseek-r(\d+)/)?.[1];
    if (
      (dsV !== undefined && Number.parseInt(dsV, 10) >= 4) ||
      (dsR !== undefined && Number.parseInt(dsR, 10) >= 2) ||
      /^deepseek-(?:flash|chat|reasoner)(?:$|[-_:])/.test(bare)
    ) {
      return 1_000_000;
    }
    return 128_000;
  }

  if (bare.startsWith("glm-")) {
    if (id.endsWith(":free") && bare.startsWith("glm-5.2")) return 256_000;
    const glmVer = bare.match(/^glm-(\d+)(?:\.(\d+))?/);
    const gMaj = glmVer?.[1] ? Number.parseInt(glmVer[1], 10) : 4;
    const gMin = glmVer?.[2] ? Number.parseInt(glmVer[2], 10) : 0;
    if (gMaj >= 6 || (gMaj === 5 && gMin >= 2)) return 1_048_576;
    if (bare.startsWith("glm-4.6v")) return 131_072;
    if (bare.includes("-turbo") || bare.startsWith("glm-4.7-flash")) return 202_752;
    if (gMaj === 5 || (gMaj === 4 && gMin >= 6)) return 204_800;
    return 128_000;
  }

  if (bare.startsWith("kimi-") || /^k[23](?:$|[.-])/.test(bare) || bare.startsWith("moonshot-")) {
    if ((bare.startsWith("kimi-k3") || /^k3(?:$|[.-])/.test(bare)) && !bare.includes("256k")) {
      return 1_048_576;
    }
    if (bare.startsWith("moonshot-v1")) return 128_000;
    return 262_144;
  }

  if (bare.startsWith("qwen")) {
    if (/^qwen3\.[67]-plus/.test(bare)) return 1_048_576;
    if (/^qwen(?:3\.[89]|[4-9])/.test(bare) || bare.startsWith("qwen3-coder-plus")) {
      return 1_000_000;
    }
    if (/^qwen\d*-coder/.test(bare) || bare.startsWith("qwen3-max")) return 262_144;
    return 131_072;
  }

  if (bare.startsWith("minimax")) {
    const mm = bare.match(/^minimax-m(\d+)/)?.[1];
    if (mm !== undefined && Number.parseInt(mm, 10) >= 3) return 1_000_000;
    return 204_800;
  }

  if (bare.startsWith("grok-")) {
    if (/^grok-4\.(?:20|3)/.test(bare)) return 1_000_000;
    if (/^grok-4\.[567]/.test(bare) || bare === "grok-build-latest") return 500_000;
    if (bare.startsWith("grok-composer")) return 200_000;
    if (bare.startsWith("grok-4") || bare.startsWith("grok-code-fast") || bare.startsWith("grok-build")) {
      return 256_000;
    }
    return 131_072;
  }

  if (/^mimo-v2(?:\.[5-9]|-pro)/.test(bare)) return 1_048_576;
  if (bare.startsWith("mimo-v2")) return 262_144;
  if (
    bare.startsWith("muse-spark") ||
    bare.startsWith("inkling") ||
    bare.startsWith("hy4") ||
    bare.startsWith("ergo-1") ||
    bare.startsWith("ox-alpha") ||
    bare.startsWith("x-preview-f")
  ) {
    return 1_048_576;
  }
  if (
    bare.startsWith("nemotron-3.5-lightning") ||
    bare.startsWith("nemotron-3.5-super") ||
    id === "openrouter/fusion"
  ) {
    return 1_000_000;
  }
  if (bare.startsWith("solar-")) {
    if (bare.startsWith("solar-open2")) return 262_144;
    if (bare.startsWith("solar-pro3")) return 131_072;
    if (bare.startsWith("solar-pro2")) return 65_536;
    if (bare.startsWith("solar-mini")) return 32_768;
    return 524_288;
  }
  if (bare.startsWith("hy3") || bare.startsWith("laguna-") || bare.startsWith("union-alpha")) {
    return 262_144;
  }

  if (/^(?:o1|o3|o4)/.test(bare)) return 200_000;
  if (
    host.includes("deepseek.com") ||
    host.includes("api.x.ai") ||
    /^(?:llama-|mistral-|codestral|nemotron)/.test(bare)
  ) {
    return 128_000;
  }
  return 200_000;
}

/**
 * Resolve the effective context window (in tokens) for a routing group or pinned `model/<epId>`.
 */
export function resolveRoutingGroupContextWindow(
  routing: RoutingPoolConfig,
  groupId: string,
): number {
  const enabledEndpoints = routing.endpoints.filter((e) => e.enabled);
  if (groupId.startsWith("model/")) {
    const pinned = routing.endpoints.find((e) => `model/${e.id}` === groupId);
    if (pinned) {
      return pinned.contextWindow ?? inferDesktopModelContextWindow(pinned.model, pinned.baseUrl);
    }
    return inferDesktopModelContextWindow(groupId);
  }
  const group =
    routing.groups.find((g) => g.id === groupId) ??
    routing.groups.find((g) => g.id === routing.activeGroupId);
  if (group) {
    const candidates =
      group.endpointIds.length > 0
        ? group.endpointIds
            .map((id) => enabledEndpoints.find((e) => e.id === id))
            .filter((e): e is ModelEndpointConfig => e !== undefined)
        : enabledEndpoints;
    const primary = [...candidates].sort((a, b) => a.priority - b.priority)[0];
    if (primary) {
      return primary.contextWindow ?? inferDesktopModelContextWindow(primary.model, primary.baseUrl);
    }
  }
  const fallbackPrimary = [...enabledEndpoints].sort((a, b) => a.priority - b.priority)[0];
  if (fallbackPrimary) {
    return (
      fallbackPrimary.contextWindow ??
      inferDesktopModelContextWindow(fallbackPrimary.model, fallbackPrimary.baseUrl)
    );
  }
  return inferDesktopModelContextWindow(groupId);
}

export interface ContextBreakdownSnapshot {
  readonly sessionId: string;
  readonly systemTokens: number;
  readonly toolTokens: number;
  readonly memoryTokens: number;
  readonly messageTokens: number;
  readonly totalTokens: number;
  readonly windowTokens: number;
  readonly toolCount: number;
  readonly messageCount: number;
  readonly prefixHash: string;
}

export interface PromptQuestionItem {
  readonly id: string;
  readonly question: string;
  readonly options: readonly string[];
  readonly multiSelect?: boolean;
}

export interface PendingQuestionRequest {
  readonly requestId: string;
  readonly sessionId: string;
  readonly questions: readonly PromptQuestionItem[];
  readonly createdAt: number;
}

export type BrowserViewportPreset = "desktop" | "tablet" | "mobile";
export type BrowserEngineMode = "embedded" | "cdp";

export interface BrowserConsoleEntry {
  readonly level: "info" | "warn" | "error";
  readonly message: string;
  readonly sourceId?: string;
  readonly lineNumber?: number;
  readonly timestamp: number;
}

export interface BrowserInteractiveElement {
  readonly index: number;
  readonly ref: string;
  readonly tag: string;
  readonly role?: string;
  readonly label: string;
  readonly selector: string;
  readonly x: number;
  readonly y: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly htmlSnippet?: string;
  readonly computedStyles?: Readonly<Record<string, string>>;
  readonly highRisk?: boolean;
}

export interface BrowserAnnotationPin {
  readonly number: number;
  readonly mode: "element" | "region";
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly note: string;
  readonly ref?: string;
  readonly tag?: string;
  readonly label?: string;
  readonly selector?: string;
  readonly htmlSnippet?: string;
  readonly computedStyles?: Readonly<Record<string, string>>;
}

export interface BrowserTabSummary {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly loading: boolean;
}

export interface BrowserCursorAction {
  readonly x: number;
  readonly y: number;
  readonly kind: "click" | "fill" | "scroll" | "hover" | "press";
  readonly label: string;
  readonly ref?: string;
  readonly rect?: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
  readonly timestamp: number;
}

export interface BrowserSnapshotState {
  readonly activeTabId?: string;
  readonly tabs?: readonly BrowserTabSummary[];
  readonly snapshotId?: string;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack?: boolean;
  readonly canGoForward?: boolean;
  readonly viewport: BrowserViewportPreset;
  readonly width: number;
  readonly height: number;
  readonly engine?: BrowserEngineMode;
  readonly cdpEndpoint?: string;
  readonly cdpBrowserName?: string;
  readonly showWireframes?: boolean;
  readonly liveGuestAttached?: boolean;
  readonly screenshotDataUrl?: string;
  readonly cursor?: BrowserCursorAction;
  readonly elements: readonly BrowserInteractiveElement[];
  readonly annotations?: readonly BrowserAnnotationPin[];
  readonly consoleEntries: readonly BrowserConsoleEntry[];
  readonly userControl: boolean;
  readonly updatedAt: number;
}

export interface BrowserActionInput {
  readonly action:
    | "navigate"
    | "click"
    | "fill"
    | "press"
    | "scroll"
    | "snapshot"
    | "back"
    | "forward"
    | "reload"
    | "newTab"
    | "switchTab"
    | "closeTab"
    | "setViewport"
    | "setEngine"
    | "setUserControl"
    | "setWireframes"
    | "syncAnnotations"
    | "attachGuest"
    | "detachGuest";
  readonly tabId?: string;
  readonly guestWebContentsId?: number;
  readonly snapshotId?: string;
  readonly ref?: string;
  readonly url?: string;
  readonly x?: number;
  readonly y?: number;
  readonly elementIndex?: number;
  readonly selector?: string;
  readonly text?: string;
  readonly key?: string;
  readonly deltaY?: number;
  readonly viewport?: BrowserViewportPreset;
  readonly engine?: BrowserEngineMode;
  readonly cdpEndpoint?: string;
  readonly userControl?: boolean;
  readonly showWireframes?: boolean;
  readonly annotations?: readonly BrowserAnnotationPin[];
  readonly allowHighRisk?: boolean;
}

export interface DetectedDevServerItem {
  readonly id: string;
  readonly name: string;
  readonly port: number;
  readonly url: string;
  readonly status: "running" | "starting" | "stopped";
  readonly source: "launch-config" | "package-script" | "listening-port";
  readonly command?: string;
  readonly managed?: boolean;
  readonly recentLogs?: readonly string[];
}

export interface McpResourceItem {
  readonly server: string;
  readonly uri: string;
  readonly name?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface DesktopScreenPreviewSource {
  readonly id: string;
  readonly name: string;
  readonly kind: "screen" | "window";
  readonly width: number;
  readonly height: number;
  readonly dataUrl: string;
}

export interface VisualViewportDefect {
  readonly ruleId: string;
  readonly message: string;
  readonly selector?: string;
}

export interface VisualViewportAuditSummary {
  readonly viewport: string;
  readonly width: number;
  readonly height: number;
  readonly defectCount: number;
  readonly defects: readonly VisualViewportDefect[];
}

export interface VisualArtifactAuditReport {
  readonly passed: boolean;
  readonly totalDefects: number;
  readonly durationMs: number;
  readonly viewports: readonly VisualViewportAuditSummary[];
}

export interface QueuedTurnItem {
  readonly id: string;
  readonly text: string;
  readonly mode: "steer" | "followUp";
  readonly attachments?: readonly ConversationAttachment[];
  readonly createdAt: number;
}

export interface SessionSummary {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly cwd: string;
  /** Configured root and allocated directory, retained across project switches. Null marks an explicit cwd. */
  readonly scratch?: { readonly root: string; readonly cwd: string } | null;
  readonly model: string;
  readonly groupId: string;
  /** Older summaries lack provenance. Keep their recorded selection on restore. */
  readonly groupSource?: "session" | "inherited";
  /** Includes peer mail, queued work and goals that may precede the first message. */
  readonly hasSessionActivity?: boolean;
  readonly reasoningEffort: ReasoningEffort;
  readonly persistentReasoning?: boolean;
  readonly subagentModel?: string;
  readonly swarmModel?: string;
  readonly subagentReasoningEffort?: ReasoningEffort;
  readonly status: ThreadStatus;
  readonly pinned?: boolean;
  readonly archived?: boolean;
  readonly unreadCount: number;
  readonly messageCount: number;
  readonly leafId: string | null;
  readonly branchCount: number;
  readonly updatedAt: number;
  readonly lastPromptAt?: number;
  readonly contextUsedTokens: number;
  readonly contextWindowTokens: number;
  readonly cacheHitRatePct: number;
  readonly estimatedCostUsd: number;
}

export interface SessionTreeBranch {
  readonly branchId: string;
  readonly leafId: string;
  readonly label?: string;
  readonly messageCount: number;
  readonly updatedAt: number;
}

export interface SessionDetail {
  readonly summary: SessionSummary;
  readonly messages: readonly ChatMessageItem[];
  readonly queuedTurns: readonly QueuedTurnItem[];
  readonly branches: readonly SessionTreeBranch[];
}

export interface SlashCommandItem {
  readonly name: string;
  readonly description: string;
  readonly category: "workflow" | "session" | "system" | "skill";
  readonly usage?: string;
}

export type ExternalEditorId = "zed" | "vscode" | "system";

export interface DetectedExternalEditor {
  readonly id: ExternalEditorId;
  readonly label: string;
  readonly available: boolean;
  readonly executable?: string;
}

export interface WorkspaceTreeEntry {
  readonly name: string;
  readonly relPath: string;
  readonly kind: "file" | "folder";
  readonly sizeBytes?: number;
}

export interface WorkspaceTextFormat {
  readonly encoding: "utf8" | "utf8bom" | "utf16le" | "utf16be";
  readonly eol: "\n" | "\r\n" | "\r";
}

export type WorkspaceFileWriteOptions =
  | { readonly expectedRevision: string; readonly createOnly?: false }
  | { readonly createOnly: true; readonly format?: WorkspaceTextFormat };

export type WorkspaceFileWriteResult =
  | {
      readonly ok: true;
      readonly relPath: string;
      readonly absPath: string;
      readonly revision: string;
      readonly bytesWritten: number;
      readonly mtimeMs: number;
      readonly format: WorkspaceTextFormat;
    }
  | { readonly ok: false; readonly reason: "conflict" | "exists" | "readOnly" | "invalidText" | "tooLarge" };

export interface WorkspaceFileDocument {
  /** Opaque disk identity. Only complete, losslessly decoded text can be saved. */
  readonly revision?: string;
  readonly format?: WorkspaceTextFormat;
  readonly readOnlyReason?: "external" | "encoding" | "gbk" | "mixedEol";
  readonly relPath: string;
  readonly absPath: string;
  readonly content: string;
  readonly isBinary: boolean;
  readonly truncated: boolean;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly imageDataUrl?: string;
  readonly mediaUrl?: string;
  readonly mediaKind?: "image" | "video";
  readonly mimeType?: string;
}

export interface ContextMentionCandidate {
  readonly id: string;
  readonly kind: "file" | "folder" | "conversation" | "terminal" | "rule" | "mcp-tool";
  readonly label: string;
  readonly detail: string;
  readonly value: string;
}

// ---------------------------------------------------------------------------
// Git Files Changed
// ---------------------------------------------------------------------------

export type FileChangeStatus = "modified" | "added" | "deleted" | "renamed" | "untracked";

export interface GitChangedFile {
  /** Exact repository-relative names, including for nested projects. */
  readonly path: string;
  readonly oldPath?: string;
  /** Absolute project file for editor/preview actions, or null if unavailable. */
  readonly openPath?: string | null;
  readonly readOnly?: boolean;
  readonly status: FileChangeStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly staged: boolean;
  readonly diff: string;
}

export interface WorkspaceGitStatus {
  /** The open project remains the scope for all actions. */
  readonly cwd: string;
  readonly repositoryRoot?: string;
  readonly branch: string;
  readonly ahead: number;
  readonly behind: number;
  readonly files: readonly GitChangedFile[];
  readonly updatedAt: number;
}

// ---------------------------------------------------------------------------
// Swarm Overview, Subagents, Background Tasks & Terminals
// ---------------------------------------------------------------------------

export type SwarmMemberState = "working" | "waiting" | "frozen" | "stopped" | "killed";
export type SwarmWorkspaceMode = "inherit" | "share" | "branch";

export interface SwarmMemberModelUpdate {
  readonly name: string;
  /** null follows the main conversation, omission leaves this setting alone. */
  readonly model?: string | null;
  readonly reasoningEffort?: ReasoningEffort | null;
}

export interface SwarmMemberItem {
  readonly name: string;
  readonly role: string;
  readonly model: string;
  readonly modelSource?: "main" | "default" | "fixed";
  readonly reasoningEffort?: ReasoningEffort;
  readonly state: SwarmMemberState;
  readonly workspaceMode: SwarmWorkspaceMode;
  readonly branch?: string;
  readonly group?: string;
  readonly addedBy?: string;
  readonly forkedFrom?: string;
  readonly channels?: readonly string[];
  readonly lastSeenAt: number;
  readonly taskSummary?: string;
}

export interface SwarmChannelItem {
  readonly name: string;
  readonly topic?: string;
  readonly archived?: boolean;
  readonly subscribers: readonly string[];
}

export interface SwarmPlanTaskItem {
  readonly id: string;
  readonly title: string;
  readonly status: "pending" | "in_progress" | "done" | "blocked";
  readonly owner?: string;
}

export interface SwarmPlanThreadItem {
  readonly id: string;
  readonly title: string;
  readonly status: "active" | "done" | "blocked";
  readonly tasks: readonly SwarmPlanTaskItem[];
}

export interface SwarmScreenshotItem {
  readonly id: string;
  readonly title: string;
  readonly path: string;
  readonly dataUrl?: string;
  readonly capturedAt: number;
  readonly author: string;
}

export interface SwarmBoardMessageItem {
  readonly seq: number;
  readonly agent: string;
  readonly channel?: string;
  readonly replyTo?: number;
  readonly text: string;
  readonly kind?: "message" | "brief" | "done" | "stall" | "system";
  readonly mentions: readonly string[];
  readonly timestamp: string;
}

export interface SwarmBoardPageRequest {
  readonly before?: number;
  readonly search?: string;
  readonly agent?: string;
  readonly channel?: string;
  readonly filter?: "all" | "done" | "stall";
}

export interface SwarmBoardPage {
  readonly messages: readonly SwarmBoardMessageItem[];
  readonly raw: string;
  readonly total: number;
  readonly before?: number;
  readonly channels?: readonly string[];
}

export interface SwarmOverviewSnapshot {
  readonly active: boolean;
  /** True for paused runtimes and saved snapshots awaiting an explicit start. */
  readonly paused?: boolean;
  /** Offline after discard, without permanently retiring the roster. */
  readonly discarded?: boolean;
  readonly pendingCount?: number;
  readonly boardTotal?: number;
  readonly boardBefore?: number;
  readonly boardChannels?: readonly string[];
  readonly goal: string;
  readonly cwd?: string;
  readonly sessionId?: string;
  readonly updatedAt: number;
  readonly threads: readonly SwarmPlanThreadItem[];
  readonly members: readonly SwarmMemberItem[];
  readonly messages: readonly SwarmBoardMessageItem[];
  readonly screenshots: readonly SwarmScreenshotItem[];
  readonly channels?: readonly SwarmChannelItem[];
  readonly rawFiles?: {
    readonly membersJson: string;
    readonly boardJsonl: string;
    readonly planJson: string;
  };
}

export interface SubagentTranscriptEntry {
  readonly id: string;
  readonly role: "user" | "assistant" | "tool";
  readonly content: string;
  readonly thinking?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
  readonly timestamp: number;
}

export interface SubagentItem {
  readonly id: string;
  readonly parentSessionId: string;
  readonly name: string;
  readonly role: string;
  readonly status: "running" | "waiting" | "done" | "error";
  readonly model: string;
  readonly requestedModel?: string;
  readonly resolvedEndpointId?: string;
  readonly tokenUsage: DesktopTokenUsage;
  readonly startedAt: number;
  readonly completedAt?: number;
  readonly summary: string;
  readonly transcriptPath?: string;
  readonly transcript?: readonly SubagentTranscriptEntry[];
}

export interface DesktopTodoItem {
  readonly id: string;
  readonly content: string;
  readonly status: "pending" | "in_progress" | "completed" | "done" | "skipped" | "failed" | "cancelled";
  readonly parent?: string;
}

export interface DesktopTodoSnapshot {
  readonly sessionId: string;
  readonly revision: number;
  readonly focus?: string;
  readonly items: readonly DesktopTodoItem[];
  readonly updatedAt: number;
}

export interface DesktopGoalSnapshot {
  readonly sessionId: string;
  readonly status: "idle" | "active" | "paused" | "done" | "blocked";
  readonly goalText: string;
  readonly subgoals: readonly string[];
  readonly qualityGateCount: number;
  readonly iterationsUsed: number;
  readonly maxIterations: number;
  readonly lastReason?: string;
  readonly updatedAt: number;
}

export interface DesktopCheckpointItem {
  readonly id: string;
  readonly index: number;
  readonly label: string;
  readonly createdAt: number;
  readonly files: readonly string[];
}

export interface RevertFilePreviewItem {
  readonly filePath: string;
  readonly actionType: "create" | "delete" | "modify";
  readonly additions: number;
  readonly deletions: number;
  readonly diff: string;
}

export interface BackgroundTaskItem {
  readonly id: string;
  readonly title: string;
  readonly command: string;
  readonly cwd: string;
  readonly status: "running" | "done" | "failed" | "stopped";
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly exitCode?: number;
  readonly logLines: readonly string[];
  readonly source: "command" | "scheduler";
  /** Engine owner for command controls in the shared task list. */
  readonly sessionId?: string;
  readonly scheduledTaskId?: string;
}

export type MemoryRuleTargetId =
  | "user-memory"
  | "global-agents"
  | "workspace-memory"
  | "workspace-agents";

export interface MemoryRuleFileEntry {
  readonly id: MemoryRuleTargetId;
  readonly label: string;
  readonly path: string;
  readonly exists: boolean;
  readonly content: string;
  readonly sizeBytes: number;
  readonly updatedAt: number;
}

export interface TerminalSessionInfo {
  readonly id: string;
  readonly title: string;
  readonly shell: string;
  readonly cwd: string;
  readonly status: "running" | "exited";
  readonly exitCode?: number;
  readonly signal?: string;
  readonly cols: number;
  readonly rows: number;
  readonly createdAt: number;
}

export interface TerminalChunkEvent {
  readonly terminalId: string;
  readonly stream: "stdout" | "stderr" | "system";
  readonly data: string;
  /** End position in the session's UTF-16 output, including discarded scrollback. */
  readonly offset?: number;
  readonly timestamp: number;
}

// ---------------------------------------------------------------------------
// Scheduled Tasks & Plugins / Skills / Agents / MCP
// ---------------------------------------------------------------------------

export interface ScheduledTaskItem {
  readonly id: string;
  readonly name: string;
  readonly prompt: string;
  readonly kind: "cron" | "once";
  readonly cronExpression?: string;
  readonly runAt?: number;
  readonly enabled: boolean;
  readonly status: "active" | "paused" | "completed" | "failed";
  readonly lastRunAt?: number;
  readonly nextRunAt?: number;
  readonly lastStatus?: "success" | "failed" | "stopped";
  readonly runCount: number;
  readonly projectId?: string;
}

export type PluginCategory = "plugin" | "skill" | "agent" | "mcp";

export type PluginMarketplaceShelf =
  | "featured"
  | "developer-tools"
  | "cloud-deploy"
  | "research-browser"
  | "productivity"
  | "community";

export interface PluginProviderSummaryContract {
  readonly id: string;
  readonly name: string;
  readonly providerLabel?: string;
  readonly model: string;
  readonly protocol: string;
  readonly baseUrl?: string;
  readonly enabled: boolean;
}

export interface PluginSettingsSelectOptionContract {
  readonly value: string;
  readonly label: string;
  readonly description?: string;
}

export interface PluginSettingsProviderColumnContract {
  readonly key: string;
  readonly label: string;
  readonly type: "boolean" | "string" | "number" | "select";
  readonly placeholder?: string;
  readonly defaultValue?: unknown;
  readonly options?: readonly PluginSettingsSelectOptionContract[];
}

export interface PluginSettingsFieldContract {
  readonly key: string;
  readonly label: string;
  readonly description?: string;
  readonly type: "boolean" | "string" | "number" | "select" | "multi-select" | "provider-table";
  readonly section?: string;
  readonly placeholder?: string;
  readonly defaultValue?: unknown;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly options?: readonly PluginSettingsSelectOptionContract[];
  readonly columns?: readonly PluginSettingsProviderColumnContract[];
}

export interface PluginSettingsPageContract {
  readonly pluginId: string;
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly fields?: readonly PluginSettingsFieldContract[];
  readonly html?: string;
}

export interface PluginCatalogItem {
  /** Local install generation, including reinstalls of the same version. */
  readonly installationId?: string;
  readonly id: string;
  readonly skillOrigin?: "workspace-agents" | "global-agents" | "workspace-declared" | "global-declared";
  readonly skillReadOnly?: boolean;
  readonly skillSlash?: string | null;
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly descriptionZh?: string;
  readonly category: PluginCategory;
  readonly shelf?: PluginMarketplaceShelf;
  readonly userCount?: number;
  readonly hasAuxPanel?: boolean;
  readonly author: string;
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly verifiedSignature: boolean;
  readonly source: "builtin" | "local" | "registry";
  readonly path?: string;
  readonly capabilities?: readonly string[];
  readonly installSpec?: {
    readonly sourceKind: "github" | "npm";
    readonly spec: string;
  };
  readonly quarantined?: boolean;
  readonly repository?: string;
  readonly homepage?: string;
  readonly packageName?: string;
  readonly iconUrl?: string;
  readonly iconEmoji?: string;
  readonly stars?: number;
  readonly likes?: number;
  readonly weeklyInstalls?: number;
  readonly publishedVersion?: string;
  readonly developmentLink?: boolean;
  readonly installSource?: string;
}

export interface SkillEditTarget {
  readonly id: string;
  readonly path: string;
  readonly scope: "global" | "workspace";
  readonly cwd?: string;
  readonly revision: string;
}

export interface ExtensionSourceSnapshot {
  readonly pluginId: string;
  readonly kind: "skill" | "mcp" | "plugin";
  readonly path?: string;
  readonly editable: boolean;
  readonly sourceText: string;
  readonly skillEdit?: SkillEditTarget;
  readonly skillFields?: {
    readonly description: string;
    readonly command: string;
    readonly bodyOffset: number;
    readonly sourceLength: number;
  };
  readonly mcpServerName?: string;
  readonly mcpServerSpec?: Readonly<Record<string, unknown>>;
}

export interface McpToolPreviewItem {
  readonly name: string;
  readonly description?: string;
}

export interface McpConnectionTestResult {
  readonly ok: boolean;
  readonly phase?: "config" | "initialize" | "tools/list" | "complete" | "cancelled";
  readonly initializeMs?: number;
  readonly listMs?: number;
  readonly timeoutMs?: number;
  readonly serverName: string;
  readonly serverVersion?: string;
  readonly latencyMs: number;
  readonly tools: readonly McpToolPreviewItem[];
  readonly error?: string;
}

// ---------------------------------------------------------------------------
// Isolated Plugin WebContentsView Host Contracts
// ---------------------------------------------------------------------------

export interface PluginViewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PluginViewOpenInput {
  readonly viewId: string;
  readonly pluginId: string;
  readonly title: string;
  readonly html: string;
  readonly bounds?: PluginViewBounds;
}

export interface PluginViewInfo {
  readonly viewId: string;
  readonly pluginId: string;
  readonly title: string;
  readonly partition: string;
  readonly attached: boolean;
  readonly byteLength: number;
  readonly createdAt: number;
}

export interface PluginViewMessageEvent {
  readonly viewId: string;
  readonly pluginId: string;
  readonly payload: unknown;
  readonly timestamp: number;
}

// ---------------------------------------------------------------------------
// Settings (Global + Project-Level Overrides)
// ---------------------------------------------------------------------------

export type ExecutionPolicyMode =
  | "plan"
  | "request-review"
  | "accept-edits"
  | "proceed-in-sandbox"
  | "always-proceed"
  | "strict";

export type FileAccessPolicy = "allow" | "ask" | "deny";
export type InternetPolicy = "allow" | "ask" | "deny";

export interface ExecutionSettings {
  readonly policy: ExecutionPolicyMode;
  readonly nonWorkspaceFileAccess: FileAccessPolicy;
  readonly internetPolicy: InternetPolicy;
  readonly commandAllowlist: readonly string[];
  readonly commandDenylist: readonly string[];
  readonly pathAllowlist?: readonly string[];
  readonly pathDenylist?: readonly string[];
  readonly urlAllowlist?: readonly string[];
  readonly urlDenylist?: readonly string[];
  readonly mcpAllowlist?: readonly string[];
  readonly mcpDenylist?: readonly string[];
  readonly presetMigratedV2?: boolean;
}

/**
 * Resolve the canonical policy + boundary preset patch when switching between
 * Plan (read-only), Request Review, Accept Edits, Auto (sandbox), Turbo, and Strict modes.
 */
export function resolveExecutionPresetPatch(
  policy: ExecutionPolicyMode,
): Pick<ExecutionSettings, "policy" | "nonWorkspaceFileAccess" | "internetPolicy" | "presetMigratedV2"> {
  switch (policy) {
    case "plan":
      return {
        policy: "plan",
        nonWorkspaceFileAccess: "deny",
        internetPolicy: "allow",
        presetMigratedV2: true,
      };
    case "accept-edits":
      return {
        policy: "accept-edits",
        nonWorkspaceFileAccess: "ask",
        internetPolicy: "allow",
        presetMigratedV2: true,
      };
    case "always-proceed":
      return {
        policy: "always-proceed",
        nonWorkspaceFileAccess: "allow",
        internetPolicy: "allow",
        presetMigratedV2: true,
      };
    case "proceed-in-sandbox":
      return {
        policy: "proceed-in-sandbox",
        nonWorkspaceFileAccess: "ask",
        internetPolicy: "allow",
        presetMigratedV2: true,
      };
    case "request-review":
      return {
        policy: "request-review",
        nonWorkspaceFileAccess: "ask",
        internetPolicy: "ask",
        presetMigratedV2: true,
      };
    case "strict":
      return {
        policy: "strict",
        nonWorkspaceFileAccess: "deny",
        internetPolicy: "ask",
        presetMigratedV2: true,
      };
  }
}

export type AppIconId =
  | "portrait-light"
  | "starflower-dark"
  | "starflower-light";

export type SurfacePaletteId =
  | "default"
  | "crystal"
  | "alabaster"
  | "sakura"
  | "obsidian"
  | "warm";

export type MascotCompanionStyle = "obsidian" | "cobalt" | "off" | `plugin:${string}`;

export type PluginSidebarTarget =
  | { readonly slot: "sidebar.navigation" | "sidebar.footer" }
  | { readonly slot: "sidebar.project.actions"; readonly projectId: string }
  | { readonly slot: "sidebar.session.actions"; readonly sessionId: string };

export type PluginUiSlotLocation =
  | PluginSidebarTarget["slot"]
  | "composer.above"
  | "composer.below"
  | "titlebar.right"
  | "statusbar.left"
  | "statusbar.right"
  | "contextMenu.message"
  | "contextMenu.composer";

export interface PluginUiSlotContract {
  readonly id: string;
  readonly pluginId: string;
  readonly slot: PluginUiSlotLocation;
  readonly kind: "button" | "badge" | "chip" | "menuItem";
  readonly label: string;
  readonly tooltip?: string;
  readonly icon?: string;
  readonly tone?: "neutral" | "primary" | "success" | "warning" | "danger";
  readonly order?: number;
  readonly priority?: number;
  readonly actionId?: string;
}

export interface PluginMascotPoseSpec {
  readonly frames: readonly string[];
  readonly fps?: number;
  readonly loop?: boolean;
}

export interface PluginMascotContract {
  readonly id: string;
  readonly pluginId: string;
  readonly name: string;
  readonly description?: string;
  readonly width?: number;
  readonly height?: number;
  readonly defaultFps?: number;
  readonly spriteSheet?: string;
  readonly frameWidth?: number;
  readonly frameHeight?: number;
  readonly staticFrame?: string;
  readonly poses: Readonly<Record<string, PluginMascotPoseSpec>>;
}

export interface PluginUiToastContract {
  readonly id: string;
  readonly pluginId?: string;
  readonly message: string;
  readonly status?: "info" | "success" | "warning" | "error" | "loading";
  readonly durationMs?: number;
  readonly dismissible?: boolean;
}

export interface ThemeSeedOverrides {
  readonly background?: string;
  readonly foreground?: string;
  readonly primary?: string;
}

export interface AppearanceSettings {
  readonly theme: ThemeMode;
  readonly surfacePalette?: SurfacePaletteId;
  readonly lightThemePreset?: string;
  readonly darkThemePreset?: string;
  readonly customLightSeeds?: ThemeSeedOverrides;
  readonly customDarkSeeds?: ThemeSeedOverrides;
  readonly strongContrast?: boolean;
  readonly daltonized?: boolean;
  readonly homeWallpaper?: string;
  readonly chatWallpaper?: string;
  readonly wallpaperOpacity?: number;
  readonly mascotStyle?: MascotCompanionStyle;
  readonly smoothCaret?: boolean;
  readonly streamChoreography?: boolean;
  readonly keepWorkCollapsed?: boolean;
  readonly autoMemory?: boolean;
  readonly autoCompact?: boolean;
  readonly shareAgentsAcrossSessions?: boolean;
  readonly streamerMode?: boolean;
  readonly streamerCustomTerms?: readonly string[];
  readonly streamerBlurOutputs?: boolean;
  readonly defaultReasoningEffort?: ReasoningEffort;
  readonly defaultPersistentReasoning?: boolean;
  readonly soundCues?: boolean;
  readonly quickEntryHotkey?: string;
  readonly displayName?: string;
  readonly appIcon?: AppIconId;
  readonly locale?: LocaleMode;
  readonly layoutPreset?: "knowledge" | "engineering";
  readonly sendKey?: "enter" | "ctrl-enter";
  readonly midTurnDefault?: "followUp" | "steer";
  readonly autoCheckUpdates?: boolean;
  /** Root for individual working directories of new non-project conversations. */
  readonly defaultScratchDir?: string;
  readonly voiceEngine?: "auto" | "local";
  readonly preferredExternalEditor?: ExternalEditorId;
  readonly browserDefaultWireframes?: boolean;
  readonly browserDefaultViewport?: BrowserViewportPreset;
  readonly conversationWidth: ConversationWidthPreset;
  readonly zoomLevel: number;
  readonly reducedMotion: boolean;
  readonly keepAwake: boolean;
  readonly backgroundRun: boolean;
  readonly desktopNotifications: boolean;
}

export interface PluginRegistrySettings {
  readonly localPluginDirs: readonly string[];
  readonly registryUrl: string;
  readonly requireEd25519Signature: boolean;
  readonly quarantineEnabled: boolean;
  readonly autoRollbackOnCrash: boolean;
}

export interface ProjectSettingsOverride {
  readonly projectId: string;
  readonly customName?: string;
  readonly trusted?: boolean;
  readonly extraFolders?: readonly string[];
  readonly execution?: Partial<ExecutionSettings>;
  readonly activeRoutingGroupId?: string;
  readonly reasoningEffort?: ReasoningEffort;
}

export type WebSearchBackendMode =
  | "auto"
  | "exa"
  | "parallel"
  | "tavily"
  | "firecrawl"
  | "perplexity"
  | "brave"
  | "keenable"
  | "searxng"
  | "ddg";

export interface WebSearchSettings {
  readonly preferredBackend: WebSearchBackendMode;
  readonly exaApiKey?: string;
  readonly exaApiKeyMasked?: string;
  readonly tavilyApiKey?: string;
  readonly tavilyApiKeyMasked?: string;
  readonly firecrawlApiKey?: string;
  readonly firecrawlApiKeyMasked?: string;
  readonly braveApiKey?: string;
  readonly braveApiKeyMasked?: string;
  readonly perplexityApiKey?: string;
  readonly perplexityApiKeyMasked?: string;
  readonly searxngUrl?: string;
}

export interface DesktopSettings {
  readonly schemaVersion: 1;
  readonly routing: RoutingPoolConfig;
  readonly execution: ExecutionSettings;
  readonly appearance: AppearanceSettings;
  readonly pluginsRegistry: PluginRegistrySettings;
  readonly webSearch?: WebSearchSettings;
  readonly projectOverrides: Readonly<Record<string, ProjectSettingsOverride>>;
}

/** Keep selection separate from the node that served the last request. */
export function resolveSessionRouting(
  settings: Pick<DesktopSettings, "routing" | "projectOverrides">,
  projectId: string,
  selection?: string,
): Pick<SessionSummary, "groupId" | "groupSource" | "model" | "contextWindowTokens"> {
  const { routing, projectOverrides } = settings;
  const groupId = selection || projectOverrides[projectId]?.activeRoutingGroupId || routing.activeGroupId;
  const pinned = groupId.startsWith("model/")
    ? routing.endpoints.find((ep) => `model/${ep.id}` === groupId)
    : undefined;
  return {
    groupId,
    groupSource: selection ? "session" : "inherited",
    model: pinned?.model ?? groupId,
    contextWindowTokens: resolveRoutingGroupContextWindow(routing, groupId),
  };
}

export interface EffectiveProjectSettings {
  readonly projectId: string;
  readonly hasOverride: boolean;
  readonly execution: ExecutionSettings;
  readonly activeRoutingGroupId: string;
  readonly reasoningEffort: ReasoningEffort;
}

// ---------------------------------------------------------------------------
// Enterprise Auto-Updater, Hot-Sidecar Runtime & Diagnostics Contracts
// ---------------------------------------------------------------------------

export type UpdateChannel = "stable" | "beta" | "canary";

export type AppUpdaterStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "downloaded"
  | "up-to-date"
  | "error";

export interface AppUpdateManifestFile {
  readonly url: string;
  readonly sha512: string;
  readonly size: number;
  readonly blockMapSize?: number;
}

export interface AppUpdateReleaseInfo {
  readonly version: string;
  readonly channel: UpdateChannel;
  readonly releaseDate?: string;
  readonly releaseNotes?: string;
  readonly path: string;
  readonly sha512: string;
  readonly size?: number;
  readonly blockmapUrl?: string;
  readonly files: readonly AppUpdateManifestFile[];
}

export interface HotRuntimeState {
  readonly activeVersion: string;
  readonly activeEntryPath: string | null;
  readonly lastKnownGoodVersion: string | null;
  readonly lastKnownGoodEntryPath: string | null;
  readonly installedVersions: readonly string[];
  readonly lastRollbackReason?: string;
  readonly updatedAt: number;
}

export interface AppUpdaterState {
  readonly currentVersion: string;
  readonly channel: UpdateChannel;
  readonly feedUrl: string;
  readonly status: AppUpdaterStatus;
  readonly isPackaged: boolean;
  readonly downloadProgressPct: number;
  readonly availableRelease?: AppUpdateReleaseInfo;
  readonly downloadedPath?: string;
  readonly lastCheckedAt?: number;
  readonly lastError?: string;
  readonly runtime: HotRuntimeState;
}

export interface DiagnosticsErrorEntry {
  readonly timestamp: number;
  readonly source: string;
  readonly message: string;
}

export interface DiagnosticsBundle {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly appVersion: string;
  readonly channel: UpdateChannel;
  readonly isPackaged: boolean;
  readonly platform: string;
  readonly arch: string;
  readonly osRelease: string;
  readonly nodeVersion: string;
  readonly electronVersion: string | null;
  readonly sidecar: SidecarStatusSnapshot;
  readonly runtime: HotRuntimeState;
  readonly updaterStatus: AppUpdaterStatus;
  readonly recentErrors: readonly DiagnosticsErrorEntry[];
  readonly redactedFieldsNote: string;
}

export interface DiagnosticsExportResult {
  readonly ok: boolean;
  readonly filePath?: string;
  readonly bundle: DiagnosticsBundle;
}

// ---------------------------------------------------------------------------
// Bootstrap Snapshot
// ---------------------------------------------------------------------------

export interface LocalUserProfile {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly createdAt: number;
  readonly lastLoginAt: number;
}

export interface LocalAuthStatus {
  readonly authenticated: boolean;
  readonly hasAccounts: boolean;
  readonly currentUser: LocalUserProfile | null;
  readonly accounts: readonly {
    readonly id: string;
    readonly username: string;
    readonly displayName: string;
  }[];
}

export interface DesktopBootstrapPayload {
  readonly auth?: LocalAuthStatus;
  readonly userName?: string;
  readonly osUserName?: string;
  readonly osHostName?: string;
  readonly projects: readonly ProjectWorkspace[];
  readonly sessions: readonly SessionSummary[];
  readonly activeSession: SessionDetail | null;
  readonly settings: DesktopSettings;
  readonly plugins: readonly PluginCatalogItem[];
  readonly slashCommands: readonly SlashCommandItem[];
  readonly scheduledTasks: readonly ScheduledTaskItem[];
  readonly swarm: SwarmOverviewSnapshot;
  readonly subagents: readonly SubagentItem[];
  readonly backgroundTasks: readonly BackgroundTaskItem[];
  readonly terminals: readonly TerminalSessionInfo[];
  readonly artifacts: readonly ArtifactSummary[];
  readonly gitStatus: WorkspaceGitStatus;
  readonly routeTraces: readonly RouteTraceRecord[];
  readonly routeActivity?: {
    readonly requests: readonly (RouteDispatchPayload & { readonly targetNode?: string })[];
    readonly queuedSessionIds: readonly string[];
  };
  readonly usageLedger?: UsageLedgerSnapshot;
  readonly browser?: BrowserSnapshotState;
  readonly sidecar: SidecarStatusSnapshot;
  readonly windowInfo: WindowInfo;
}

// ---------------------------------------------------------------------------
// Single-Bus Typed RPC Method Map (`zenshi:rpc`)
// ---------------------------------------------------------------------------

export interface QuickEntryTarget {
  readonly sessionId: string;
  readonly projectId: string;
  readonly cwd: string;
  readonly label: string;
  readonly available: boolean;
}

export interface DesktopRpcMap {
  "peer.manage": {
    readonly params: import("./peer-messages.js").PeerCommand;
    readonly result: import("./peer-messages.js").PeerSnapshot;
  };
  "system.getBootstrap": {
    readonly params: Record<string, never>;
    readonly result: DesktopBootstrapPayload;
  };
  "auth.getStatus": {
    readonly params: Record<string, never>;
    readonly result: LocalAuthStatus;
  };
  "auth.register": {
    readonly params: {
      readonly username: string;
      readonly password: string;
      readonly displayName?: string;
      readonly theme?: ThemeMode;
    };
    readonly result: LocalAuthStatus;
  };
  "auth.login": {
    readonly params: {
      readonly username: string;
      readonly password: string;
    };
    readonly result: LocalAuthStatus;
  };
  "auth.logout": {
    readonly params: Record<string, never>;
    readonly result: LocalAuthStatus;
  };
  "auth.updateProfile": {
    readonly params: {
      readonly displayName?: string;
      readonly currentPassword?: string;
      readonly newPassword?: string;
    };
    readonly result: LocalAuthStatus;
  };
  "memory.getFiles": {
    readonly params: { readonly cwd?: string };
    readonly result: readonly MemoryRuleFileEntry[];
  };
  "memory.saveFile": {
    readonly params: {
      readonly id: MemoryRuleTargetId;
      readonly content: string;
      readonly cwd?: string;
    };
    readonly result: MemoryRuleFileEntry;
  };
  "voice.transcribe": {
    readonly params: {
      readonly audioWavBase64: string;
      readonly locale?: string;
      readonly engine?: "auto" | "local";
    };
    readonly result: VoiceTranscriptionResult;
  };
  "sidecar.status": {
    readonly params: Record<string, never>;
    readonly result: SidecarStatusSnapshot;
  };
  "sidecar.restart": {
    readonly params: Record<string, never>;
    readonly result: SidecarStatusSnapshot;
  };
  "projects.list": {
    readonly params: Record<string, never>;
    readonly result: readonly ProjectWorkspace[];
  };
  "projects.open": {
    readonly params: { readonly path: string };
    readonly result: ProjectWorkspace;
  };
  "projects.remove": {
    readonly params: { readonly projectId: string };
    readonly result: { readonly projects: readonly ProjectWorkspace[] };
  };
  "projects.archiveAllSessions": {
    readonly params: { readonly projectId: string };
    readonly result: { readonly archivedCount: number; readonly archivedIds: readonly string[]; readonly nextSessionId?: string };
  };
  "projects.pickDirectory": {
    readonly params: Record<string, never>;
    readonly result: { readonly path: string | null };
  };
  "projects.gitStatus": {
    readonly params: { readonly cwd: string };
    readonly result: WorkspaceGitStatus;
  };
  "git.stage": {
    readonly params: {
      readonly cwd: string;
      readonly paths: readonly string[];
      readonly stage: boolean;
    };
    readonly result: WorkspaceGitStatus;
  };
  "git.discard": {
    readonly params: {
      readonly cwd: string;
      readonly paths?: readonly string[];
      readonly patch?: string;
      readonly reverse?: boolean;
    };
    readonly result: WorkspaceGitStatus;
  };
  "git.commit": {
    readonly params: {
      readonly cwd: string;
      readonly message: string;
    };
    readonly result: {
      readonly ok: boolean;
      readonly commitHash?: string;
      readonly summary: string;
      readonly status: WorkspaceGitStatus;
    };
  };
  "shell.openPath": {
    readonly params: {
      readonly cwd?: string;
      readonly filePath: string;
      readonly line?: number;
      readonly editor?: ExternalEditorId;
    };
    readonly result: { readonly ok: boolean; readonly openedWith?: ExternalEditorId };
  };
  "shell.revealPath": {
    readonly params: {
      readonly path: string;
      readonly openDir?: boolean;
    };
    readonly result: { readonly ok: boolean };
  };
  "editors.detect": {
    readonly params: Record<string, never>;
    readonly result: {
      readonly editors: readonly DetectedExternalEditor[];
      readonly preferred: ExternalEditorId;
    };
  };
  "workspace.listTree": {
    readonly params: { readonly cwd: string; readonly relDir?: string };
    readonly result: readonly WorkspaceTreeEntry[];
  };
  "workspace.readFile": {
    readonly params: {
      readonly cwd: string;
      readonly filePath: string;
      readonly allowExternal?: boolean;
    };
    readonly result: WorkspaceFileDocument;
  };
  "workspace.writeFile": {
    readonly params: WorkspaceFileWriteOptions & {
      readonly cwd: string;
      readonly filePath: string;
      readonly content: string;
    };
    readonly result: WorkspaceFileWriteResult;
  };
  "workspace.createEntry": {
    readonly params: {
      readonly cwd: string;
      readonly relPath: string;
      readonly kind: "file" | "folder";
      readonly content?: string;
    };
    readonly result: { readonly ok: boolean; readonly relPath: string };
  };
  "workspace.renameEntry": {
    readonly params: {
      readonly cwd: string;
      readonly oldRelPath: string;
      readonly newRelPath: string;
    };
    readonly result: { readonly ok: boolean; readonly relPath: string };
  };
  "workspace.deleteEntry": {
    readonly params: {
      readonly cwd: string;
      readonly relPath: string;
    };
    readonly result: { readonly ok: boolean };
  };
  "projects.listContextCandidates": {
    readonly params: { readonly cwd: string; readonly query?: string };
    readonly result: readonly ContextMentionCandidate[];
  };
  "session.list": {
    readonly params: { readonly projectId?: string };
    readonly result: readonly SessionSummary[];
  };
  "session.get": {
    readonly params: { readonly sessionId: string };
    readonly result: SessionDetail;
  };
  "session.openBlank": {
    readonly params: {
      readonly projectId?: string;
      readonly protectedIds: readonly string[];
      readonly preferredId?: string | null;
      readonly reasoningEffort?: ReasoningEffort;
      readonly persistentReasoning?: boolean;
    };
    readonly result: SessionDetail;
  };
  "session.create": {
    readonly params: {
      readonly projectId?: string;
      readonly cwd?: string;
      readonly title?: string;
      readonly groupId?: string;
      readonly reasoningEffort?: ReasoningEffort;
      readonly persistentReasoning?: boolean;
    };
    readonly result: SessionDetail;
  };
  "session.prompt": {
    readonly params: {
      readonly sessionId: string;
      readonly prompt: string;
      readonly attachments?: readonly ConversationAttachment[];
    };
    readonly result: { readonly ok: boolean; readonly messageId: string };
  };
  "session.steer": {
    readonly params: {
      readonly sessionId: string;
      readonly instruction: string;
      readonly attachments?: readonly ConversationAttachment[];
      readonly interrupt?: boolean;
    };
    readonly result: { readonly ok: boolean; readonly queuedTurns: readonly QueuedTurnItem[] };
  };
  "session.followUp": {
    readonly params: {
      readonly sessionId: string;
      readonly instruction: string;
      readonly attachments?: readonly ConversationAttachment[];
      readonly interrupt?: boolean;
    };
    readonly result: { readonly ok: boolean; readonly queuedTurns: readonly QueuedTurnItem[] };
  };
  "session.cancelQueued": {
    readonly params: { readonly sessionId: string; readonly turnId: string };
    readonly result: { readonly ok: boolean; readonly queuedTurns: readonly QueuedTurnItem[] };
  };
  "session.reorderQueued": {
    readonly params: { readonly sessionId: string; readonly orderedIds: readonly string[] };
    readonly result: { readonly ok: boolean; readonly queuedTurns: readonly QueuedTurnItem[] };
  };
  "session.promoteQueued": {
    readonly params: { readonly sessionId: string; readonly turnId: string };
    readonly result: {
      readonly ok: boolean;
      readonly queuedTurns: readonly QueuedTurnItem[];
      readonly error?: string;
      readonly mode?: "steered" | "prompted";
    };
  };
  "session.abort": {
    readonly params: { readonly sessionId: string; readonly discardSwarm?: boolean };
    readonly result: { readonly ok: boolean };
  };
  "session.goalCommand": {
    readonly params: { readonly sessionId: string; readonly command: string; readonly attachments?: readonly ConversationAttachment[] };
    readonly result: {
      readonly ok: boolean;
      readonly handled: boolean;
      readonly message?: string;
      readonly goal?: DesktopGoalSnapshot | null;
    };
  };
  "session.fork": {
    readonly params: { readonly sessionId: string; readonly entryId: string | null };
    readonly result: SessionDetail;
  };
  "session.btw": {
    readonly params: { readonly sessionId: string; readonly question: string };
    readonly result: { readonly sessionId: string; readonly answer: string };
  };
  "session.compact": {
    readonly params: { readonly sessionId: string; readonly customInstructions?: string };
    readonly result: {
      readonly ok: boolean;
      readonly compacted: boolean;
      readonly summary?: string;
      readonly tokensBefore?: number;
      readonly tokensAfter?: number;
    };
  };
  "projects.worktreeStorage": {
    readonly params: { readonly cwd: string };
    readonly result: WorktreeStorageSnapshot;
  };
  "projects.saveWorktreePolicy": {
    readonly params: { readonly cwd: string; readonly policy: WorktreeStoragePolicy };
    readonly result: WorktreeStoragePolicy;
  };
  "projects.cleanWorktrees": {
    readonly params: { readonly cwd: string; readonly ids: readonly string[] };
    readonly result: { readonly removed: readonly string[]; readonly skipped: readonly string[];
      readonly interrupted?: readonly { readonly id: string; readonly recoveryPath: string }[];
      readonly projects: readonly ProjectWorkspace[] };
  };
  "projects.worktreeCheckpoints": {
    readonly params: { readonly cwd: string; readonly id: string; readonly create?: boolean };
    readonly result: readonly { readonly id: string; readonly createdAt: number; readonly commit: string }[];
  };
  "projects.forkWorktreeCheckpoint": {
    readonly params: { readonly cwd: string; readonly id: string; readonly checkpointId: string };
    readonly result: { readonly worktreePath: string };
  };
  "projects.createWorktree": {
    readonly params: { readonly cwd: string; readonly branchName?: string };
    readonly result: {
      readonly ok: boolean;
      readonly worktreePath: string;
      readonly branch: string;
      readonly project?: ProjectWorkspace;
    };
  };
  "quickEntry.target": {
    readonly params: Record<string, never>;
    readonly result: QuickEntryTarget | null;
  };
  "quickEntry.submit": {
    readonly params: { readonly prompt: string; readonly expected?: QuickEntryTarget };
    readonly result: { readonly ok: boolean; readonly sessionId?: string };
  };
  "session.rollback": {
    readonly params: {
      readonly sessionId: string;
      readonly count?: number;
      readonly checkpointId?: string;
      readonly forceAll?: boolean;
    };
    readonly result: {
      readonly ok: boolean;
      readonly restoredFiles: readonly string[];
      readonly deletedNewFiles: readonly string[];
      readonly skippedHandEditedFiles: readonly string[];
      readonly checkpoints: readonly DesktopCheckpointItem[];
    };
  };
  "session.revertPreview": {
    readonly params: {
      readonly sessionId: string;
      readonly messageId: string;
    };
    readonly result: {
      readonly ok: boolean;
      readonly checkpointId: string | null;
      readonly files: readonly RevertFilePreviewItem[];
      readonly fileRevertBlockedByFork: boolean;
      readonly error?: string;
    };
  };
  "session.revert": {
    readonly params: {
      readonly sessionId: string;
      readonly messageId: string;
      readonly conversationOnly?: boolean;
      readonly checkpointId?: string | null;
    };
    readonly result: {
      readonly ok: boolean;
      readonly session: SessionDetail;
      readonly restoredText: string;
      readonly restoredAttachments: readonly ConversationAttachment[];
      readonly restoredFiles: readonly string[];
      readonly deletedNewFiles: readonly string[];
      readonly skippedHandEditedFiles: readonly string[];
    };
  };
  "session.setGroup": {
    readonly params: { readonly sessionId: string; readonly groupId: string };
    readonly result: SessionSummary;
  };
  "session.setWorkspace": {
    readonly params: {
      readonly sessionId: string;
      readonly projectId: string | null;
      readonly cwd?: string;
    };
    readonly result: SessionSummary;
  };
  "session.setReasoningEffort": {
    readonly params: {
      readonly sessionId: string;
      readonly reasoningEffort: ReasoningEffort;
      readonly persistentReasoning?: boolean;
    };
    readonly result: SessionSummary;
  };
  "session.setAgentModels": {
    readonly params: {
      readonly sessionId: string;
      readonly subagentModel?: string | null;
      readonly swarmModel?: string | null;
      readonly subagentReasoningEffort?: ReasoningEffort | null;
    };
    readonly result: SessionSummary;
  };
  "session.togglePin": {
    readonly params: { readonly sessionId: string; readonly pinned?: boolean };
    readonly result: SessionSummary;
  };
  "session.toggleArchive": {
    readonly params: { readonly sessionId: string; readonly archived?: boolean };
    readonly result: SessionSummary;
  };
  "session.toggleUnread": {
    readonly params: { readonly sessionId: string; readonly unread?: boolean };
    readonly result: SessionSummary;
  };
  "session.rename": {
    readonly params: { readonly sessionId: string; readonly title: string };
    readonly result: SessionSummary;
  };
  "session.delete": {
    readonly params: { readonly sessionId: string; readonly expected?: SessionSummary };
    readonly result: { readonly ok: boolean };
  };
  "session.manage": {
    readonly params: import("./archive-deletion.js").ConversationBatch;
    readonly result: import("./archive-deletion.js").ConversationBatchResult;
  };
  "session.deleteArchived": {
    readonly params: import("./archive-deletion.js").ArchiveDeletion;
    readonly result: import("./archive-deletion.js").ArchiveDeletionResult;
  };
  "session.search": {
    readonly params: { readonly query: string; readonly projectId?: string };
    readonly result: readonly SessionSearchHit[];
  };
  "session.duplicate": {
    readonly params: { readonly sessionId: string };
    readonly result: SessionDetail;
  };
  "session.exportMarkdown": {
    readonly params: { readonly sessionId: string; readonly targetPath?: string };
    readonly result: {
      readonly ok: boolean;
      readonly canceled?: boolean;
      readonly filePath?: string;
      readonly markdown: string;
    };
  };
  "session.getContextBreakdown": {
    readonly params: { readonly sessionId: string };
    readonly result: ContextBreakdownSnapshot;
  };
  "session.respondApproval": {
    readonly params: { readonly requestId: string; readonly decision: ApprovalDecisionType };
    readonly result: { readonly ok: boolean };
  };
  "session.respondQuestion": {
    readonly params: {
      readonly requestId: string;
      readonly answers: Readonly<Record<string, readonly string[]>>;
    };
    readonly result: { readonly ok: boolean };
  };
  "browser.getState": {
    readonly params: Record<string, never>;
    readonly result: BrowserSnapshotState;
  };
  "browser.act": {
    readonly params: BrowserActionInput;
    readonly result: BrowserSnapshotState;
  };
  "computer.getState": {
    readonly params: Record<string, never>;
    readonly result: import("./computer-types.js").ComputerRuntimeSnapshot;
  };
  "computer.getSettings": {
    readonly params: Record<string, never>;
    readonly result: import("./computer-types.js").ComputerUseSettings;
  };
  "computer.updateSettings": {
    readonly params: Partial<import("./computer-types.js").ComputerUseSettings>;
    readonly result: import("./computer-types.js").ComputerRuntimeSnapshot;
  };
  "computer.listApps": {
    readonly params: Record<string, never>;
    readonly result: readonly import("./computer-types.js").ComputerAppEntry[];
  };
  "computer.listWindows": {
    readonly params: Record<string, never>;
    readonly result: readonly import("./computer-types.js").ComputerWindow[];
  };
  "computer.getWindowState": {
    readonly params: {
      readonly window: import("./computer-types.js").ComputerWindow;
      readonly include_screenshot?: boolean;
      readonly include_text?: boolean;
    };
    readonly result: import("./computer-types.js").ComputerWindowState;
  };
  "computer.executeAction": {
    readonly params: import("./computer-types.js").ComputerActionRequest;
    readonly result: import("./computer-types.js").ComputerActionResult;
  };
  "computer.requestPermissions": {
    readonly params: Record<string, never>;
    readonly result: { readonly permission: import("./computer-types.js").ComputerPermissionState };
  };
  "computer.resolveApproval": {
    readonly params: {
      readonly requestId: string;
      readonly decision: import("./computer-types.js").ComputerApprovalDecision;
    };
    readonly result: { readonly ok: boolean };
  };
  "computer.removeAppApproval": {
    readonly params: { readonly appId: string };
    readonly result: import("./computer-types.js").ComputerRuntimeSnapshot;
  };
  "computer.stop": {
    readonly params: { readonly sessionId?: string };
    readonly result: import("./computer-types.js").ComputerRuntimeSnapshot;
  };
  "computer.setOverlayVisibility": {
    readonly params: { readonly hidden: boolean };
    readonly result: import("./computer-types.js").ComputerRuntimeSnapshot;
  };
  "browser.clearSession": {
    readonly params: Record<string, never>;
    readonly result: BrowserSnapshotState;
  };
  "browser.detectDevServers": {
    readonly params: { readonly cwd?: string };
    readonly result: readonly DetectedDevServerItem[];
  };
  "browser.toggleDevServer": {
    readonly params: {
      readonly id: string;
      readonly action: "start" | "stop";
      readonly cwd?: string;
    };
    readonly result: {
      readonly ok: boolean;
      readonly server?: DetectedDevServerItem;
      readonly servers: readonly DetectedDevServerItem[];
    };
  };
  "browser.pickElementAt": {
    readonly params: { readonly x: number; readonly y: number; readonly tabId?: string };
    readonly result: BrowserInteractiveElement | null;
  };
  "projects.pickFiles": {
    readonly params: Record<string, never>;
    readonly result: readonly ConversationAttachment[];
  };
  "projects.pickFolderAttachment": {
    readonly params: Record<string, never>;
    readonly result: ConversationAttachment | null;
  };
  "mcp.listResources": {
    readonly params: { readonly sessionId?: string };
    readonly result: readonly McpResourceItem[];
  };
  "mcp.readResource": {
    readonly params: { readonly sessionId?: string; readonly server: string; readonly uri: string };
    readonly result: {
      readonly server: string;
      readonly uri: string;
      readonly content: string;
      readonly mimeType?: string;
    };
  };
  "router.clearCooldown": {
    readonly params: { readonly endpointId: string };
    readonly result: RoutingPoolConfig;
  };
  "router.importLocalProviders": {
    readonly params: Record<string, never>;
    readonly result: {
      readonly ok: boolean;
      readonly importedCount: number;
      readonly sources: readonly string[];
      readonly message: string;
      readonly routing: RoutingPoolConfig;
    };
  };
  "computer.capturePreview": {
    readonly params: { readonly maxSources?: number };
    readonly result: { readonly sources: readonly DesktopScreenPreviewSource[] };
  };
  "ui.auditArtifact": {
    readonly params: { readonly html: string; readonly title?: string };
    readonly result: VisualArtifactAuditReport;
  };
  "router.getConfig": {
    readonly params: Record<string, never>;
    readonly result: RoutingPoolConfig;
  };
  "router.updateConfig": {
    readonly params: { readonly routing: RoutingPoolConfig };
    readonly result: RoutingPoolConfig;
  };
  "router.simulateRoute": {
    readonly params: {
      readonly groupId?: string;
      readonly sourceId?: string;
      readonly triggerFailover?: boolean;
      readonly statusCode?: number;
    };
    readonly result: { readonly reqId: string; readonly ok: boolean };
  };
  "router.testEndpoint": {
    readonly params: {
      readonly dialect: ProtocolDialect;
      readonly baseUrl: string;
      readonly model: string;
      readonly apiKey?: string;
      readonly authMode?: "auto" | "api-key" | "bearer" | "oauth";
      readonly headers?: Readonly<Record<string, string>>;
      readonly billing?: BillingMode;
      readonly proxyUrl?: string;
    };
    readonly result: EndpointTestResult;
  };
  "router.copyKeys": {
    readonly params: {
      readonly dialect: ProtocolDialect;
      readonly baseUrl: string;
      readonly keyId?: string;
      readonly all?: boolean;
      readonly format?: "json";
    };
    readonly result: { readonly ok: boolean; readonly count: number };
  };
  "router.detectSubscriptions": {
    readonly params: Record<string, never>;
    readonly result: readonly SubscriptionAccountStatus[];
  };
  "router.connectSubscription": {
    readonly params: {
      readonly vendor: SubscriptionVendorId;
      readonly action: "connect" | "import" | "launch-login";
      readonly token?: string;
      readonly manualToken?: string;
      readonly model?: string;
      readonly label?: string;
      readonly addAsNewAccount?: boolean;
      readonly warmupDailyAt?: string;
    };
    readonly result: {
      readonly ok: boolean;
      readonly message: string;
      readonly endpoint?: ModelEndpointConfig;
      readonly routing: RoutingPoolConfig;
      readonly subscriptions: readonly SubscriptionAccountStatus[];
    };
  };
  "router.warmupSubscription": {
    readonly params: {
      readonly vendor?: SubscriptionVendorId;
      readonly endpointId?: string;
      readonly warmupDailyAt?: string | null;
    };
    readonly result: {
      readonly ok: boolean;
      readonly message: string;
      readonly latencyMs: number;
      readonly quotaResetAt?: number;
      readonly routing: RoutingPoolConfig;
      readonly subscriptions: readonly SubscriptionAccountStatus[];
    };
  };
  "traces.exportOtlp": {
    readonly params: { readonly targetPath?: string };
    readonly result: {
      readonly ok: boolean;
      readonly filePath?: string;
      readonly spanCount: number;
      readonly json: string;
    };
  };
  "usage.getLedger": {
    readonly params: Record<string, never>;
    readonly result: UsageLedgerSnapshot;
  };
  "usage.resetLedger": {
    readonly params: Record<string, never>;
    readonly result: UsageLedgerSnapshot;
  };
  "settings.get": {
    readonly params: Record<string, never>;
    readonly result: DesktopSettings;
  };
  "settings.update": {
    readonly params: {
      readonly patch: Partial<
        Omit<DesktopSettings, "schemaVersion" | "appearance"> & {
          readonly appearance: Partial<DesktopSettings["appearance"]>;
        }
      >;
    };
    readonly result: DesktopSettings;
  };
  "settings.getEffective": {
    readonly params: { readonly projectId: string };
    readonly result: EffectiveProjectSettings;
  };
  "settings.updateProjectOverride": {
    readonly params: { readonly override: ProjectSettingsOverride };
    readonly result: DesktopSettings;
  };
  "settings.resetProjectOverride": {
    readonly params: { readonly projectId: string };
    readonly result: DesktopSettings;
  };
  "swarm.updateMemberModels": {
    readonly params: {
      readonly sessionId: string;
      readonly updates: readonly SwarmMemberModelUpdate[];
    };
    readonly result: SwarmOverviewSnapshot;
  };
  "swarm.resume": {
    readonly params: { readonly sessionId: string };
    readonly result: SwarmOverviewSnapshot;
  };
  "swarm.discard": {
    readonly params: { readonly sessionId: string };
    readonly result: SwarmOverviewSnapshot;
  };
  "swarm.readBoard": {
    readonly params: SwarmBoardPageRequest & { readonly sessionId: string };
    readonly result: SwarmBoardPage;
  };
  "swarm.getOverview": {
    readonly params: { readonly cwd?: string; readonly sessionId?: string };
    readonly result: SwarmOverviewSnapshot;
  };
  "tasks.list": {
    readonly params: Record<string, never>;
    readonly result: readonly BackgroundTaskItem[];
  };
  "tasks.sendInput": {
    readonly params: { readonly taskId: string; readonly input: string };
    readonly result: { readonly ok: boolean };
  };
  "tasks.kill": {
    readonly params: { readonly taskId: string };
    readonly result: { readonly ok: boolean };
  };
  "scheduled.list": {
    readonly params: Record<string, never>;
    readonly result: readonly ScheduledTaskItem[];
  };
  "scheduled.create": {
    readonly params: {
      readonly name: string;
      readonly prompt: string;
      readonly kind: "cron" | "once";
      readonly cronExpression?: string;
      readonly runAt?: number;
      readonly projectId?: string;
    };
    readonly result: ScheduledTaskItem;
  };
  "scheduled.toggle": {
    readonly params: { readonly id: string; readonly enabled: boolean };
    readonly result: ScheduledTaskItem;
  };
  "scheduled.update": {
    readonly params: {
      readonly id: string;
      readonly name?: string;
      readonly prompt?: string;
      readonly kind?: "cron" | "once";
      readonly cronExpression?: string;
      readonly runAt?: number;
      readonly projectId?: string | null;
    };
    readonly result: ScheduledTaskItem;
  };
  "scheduled.runNow": {
    readonly params: { readonly id: string };
    readonly result: { readonly ok: boolean; readonly task: ScheduledTaskItem };
  };
  "scheduled.delete": {
    readonly params: { readonly id: string };
    readonly result: { readonly ok: boolean };
  };
  "plugins.list": {
    readonly params: { readonly cwd?: string };
    readonly result: readonly PluginCatalogItem[];
  };
  "plugins.openSourceDirectory": {
    readonly params: { readonly id: string; readonly cwd?: string };
    readonly result: { readonly ok: boolean };
  };
  "plugins.syncMarketplace": {
    readonly params: { readonly registryUrl?: string; readonly includeCommunity?: boolean };
    readonly result: {
      readonly syncedCount: number;
      readonly discoveredCount?: number;
      readonly updatedAt: string;
      readonly registryUrl: string;
      readonly fromCache: boolean;
      readonly error?: string;
      readonly plugins: readonly PluginCatalogItem[];
    };
  };
  "plugins.discoverCommunity": {
    readonly params: { readonly topic?: string };
    readonly result: {
      readonly topic: string;
      readonly discoveredCount: number;
      readonly updatedAt: string;
      readonly fromCache: boolean;
      readonly error?: string;
      readonly plugins: readonly PluginCatalogItem[];
    };
  };
  "plugins.toggle": {
    readonly params: { readonly id: string; readonly enabled: boolean; readonly cwd?: string };
    readonly result: PluginCatalogItem;
  };
  "plugins.uninstall": {
    readonly params: { readonly id: string; readonly cwd?: string };
    readonly result: PluginCatalogItem | null;
  };
  "plugins.installLocal": {
    readonly params: {
      readonly path: string;
      readonly kind?: "plugin" | "skill" | "mcp";
    };
    readonly result: PluginCatalogItem;
  };
  "plugins.installRemote": {
    readonly params: {
      readonly catalogId?: string;
      readonly sourceKind: "auto" | "github" | "npm" | "dev-link";
      readonly spec: string;
      readonly kind?: "plugin" | "skill" | "mcp";
      readonly trusted?: boolean;
      readonly developmentLink?: boolean;
    };
    readonly result: PluginCatalogItem;
  };
  "plugins.pickPath": {
    readonly params: { readonly kind?: "plugin" | "skill" | "mcp" };
    readonly result: { readonly path: string | null };
  };
  "plugins.listSettingsPages": {
    readonly params: { readonly cwd?: string };
    readonly result: {
      readonly pages: readonly PluginSettingsPageContract[];
      readonly providers: readonly PluginProviderSummaryContract[];
    };
  };
  "plugins.listComposerActions": {
    readonly params: { readonly sessionId?: string; readonly globalSidebar?: boolean };
    readonly result: {
      readonly revision?: number;
      readonly actions: readonly {
        readonly id: string;
        readonly pluginId: string;
        readonly label: string;
        readonly tooltip?: string;
        readonly panelHtml?: string;
        readonly icon?: string;
        readonly placement?: "menu" | "toolbar-left" | "toolbar-right" | "sidebar";
        readonly defaultPinned?: boolean;
        readonly settingsActionId?: string;
        readonly hideMenuWhenPinned?: boolean;
        readonly shortcut?: string;
        readonly order?: number;
        readonly loadingLabel?: string;
        readonly allowConcurrent?: boolean;
      }[];
      readonly slots?: readonly PluginUiSlotContract[];
      readonly mascots?: readonly PluginMascotContract[];
    };
  };
  "plugins.invokeSidebarAction": {
    readonly params: {
      readonly target: PluginSidebarTarget;
      readonly slotId: string;
      readonly actionId: string;
      readonly revision: number;
      /** Omitted for the isolated global host, never defaults to the active session. */
      readonly sessionId?: string;
    };
    readonly result: DesktopRpcMap["plugins.invokeComposerAction"]["result"];
  };
  "plugins.invokeComposerAction": {
    readonly params: {
      readonly sessionId?: string;
      readonly revision?: number;
      readonly actionId: string;
      readonly draft: {
        readonly text: string;
        readonly selectionStart: number;
        readonly selectionEnd: number;
        readonly selectedText: string;
        readonly sessionId?: string;
        readonly version?: number;
      };
    };
    readonly result: {
      readonly action:
        | "insert"
        | "replaceSelection"
        | "replaceAll"
        | "setCursor"
        | "openPanel"
        | "closePanel"
        | "noop";
      readonly text?: string;
      readonly cursor?: number;
      readonly title?: string;
      readonly html?: string;
      readonly notice?: string;
      readonly expectedSessionId?: string;
      readonly expectedVersion?: number;
      readonly panelId?: string;
      readonly width?: number;
      readonly height?: number;
      readonly placement?: "modal" | "popover" | "drawer-right" | "composer-above";
      readonly closable?: boolean;
      readonly toast?: PluginUiToastContract;
    };
  };
  "plugin.rpcCall": {
    readonly params: {
      readonly globalSidebar?: boolean;
      readonly pluginId: string;
      readonly method: string;
      readonly payload?: unknown;
      readonly sessionId?: string;
    };
    readonly result: {
      readonly ok: boolean;
      readonly value?: unknown;
      readonly result?: unknown;
      readonly error?: string;
    };
  };
  "plugins.getConfig": {
    readonly params: { readonly pluginId: string };
    readonly result: {
      readonly pluginId: string;
      readonly config: Readonly<Record<string, unknown>>;
    };
  };
  "plugins.setConfig": {
    readonly params: {
      readonly pluginId: string;
      readonly patch: Readonly<Record<string, unknown>>;
    };
    readonly result: {
      readonly ok: boolean;
      readonly pluginId: string;
      readonly config: Readonly<Record<string, unknown>>;
    };
  };
  "plugins.readExtensionSource": {
    readonly params: { readonly id: string; readonly cwd?: string; readonly forMcpEdit?: boolean };
    readonly result: ExtensionSourceSnapshot;
  };
  "plugins.saveSkill": {
    readonly params: {
      /** Without a snapshot this is an exclusive create, never an overwrite. */
      readonly edit?: SkillEditTarget;
      readonly format?: "body" | "source";
      readonly name: string;
      readonly description: string;
      readonly slash?: string;
      readonly body: string;
      readonly scope?: "global" | "workspace";
      readonly cwd?: string;
    };
    readonly result: PluginCatalogItem;
  };
  "mcp.saveServer": {
    readonly params: {
      readonly name: string;
      readonly editProjectConfig?: boolean;
      readonly timeoutMs?: number;
      readonly startupTimeoutMs?: number;
      readonly toolTimeoutMs?: number;
      readonly serverCwd?: string;
      readonly trusted?: boolean;
      readonly transport: "stdio" | "http";
      readonly command?: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly url?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly rawJson?: string;
      readonly scope?: "global" | "workspace";
      readonly cwd?: string;
    };
    readonly result: PluginCatalogItem;
  };
  "mcp.cancelTest": {
    readonly params: { readonly requestId: string };
    readonly result: { readonly ok: boolean };
  };
  "mcp.testServer": {
    readonly params: {
      readonly pluginId?: string;
      readonly requestId?: string;
      readonly timeoutMs?: number;
      readonly startupTimeoutMs?: number;
      readonly toolTimeoutMs?: number;
      readonly serverCwd?: string;
      readonly trusted?: boolean;
      readonly name?: string;
      readonly transport?: "stdio" | "http";
      readonly command?: string;
      readonly args?: readonly string[];
      readonly env?: Readonly<Record<string, string>>;
      readonly url?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly rawJson?: string;
      readonly cwd?: string;
    };
    readonly result: McpConnectionTestResult;
  };
  "terminal.create": {
    readonly params: { readonly cwd?: string; readonly title?: string; readonly cols?: number; readonly rows?: number };
    readonly result: TerminalSessionInfo;
  };
  "terminal.list": {
    readonly params: Record<string, never>;
    readonly result: readonly TerminalSessionInfo[];
  };
  "terminal.getScrollback": {
    readonly params: { readonly terminalId: string; readonly maxChars?: number };
    readonly result: { readonly scrollback: string; readonly offset?: number };
  };
  "terminal.write": {
    readonly params: { readonly terminalId: string; readonly data: string };
    readonly result: { readonly ok: boolean };
  };
  "terminal.resize": {
    readonly params: { readonly terminalId: string; readonly cols: number; readonly rows: number };
    readonly result: { readonly ok: boolean };
  };
  "terminal.kill": {
    readonly params: { readonly terminalId: string };
    readonly result: { readonly ok: boolean };
  };
  "pluginView.open": {
    readonly params: PluginViewOpenInput;
    readonly result: PluginViewInfo;
  };
  "pluginView.attach": {
    readonly params: { readonly viewId: string; readonly bounds: PluginViewBounds };
    readonly result: PluginViewInfo;
  };
  "pluginView.detach": {
    readonly params: { readonly viewId: string };
    readonly result: { readonly ok: boolean };
  };
  "pluginView.send": {
    readonly params: { readonly viewId: string; readonly payload: unknown };
    readonly result: { readonly ok: boolean };
  };
  "pluginView.close": {
    readonly params: { readonly viewId: string };
    readonly result: { readonly ok: boolean };
  };
  "shell.openExternal": {
    readonly params: { readonly url: string };
    readonly result: { readonly ok: boolean };
  };
  "clipboard.writeText": {
    readonly params: { readonly text: string };
    readonly result: { readonly ok: boolean };
  };
  "updater.getState": {
    readonly params: Record<string, never>;
    readonly result: AppUpdaterState;
  };
  "updater.setChannel": {
    readonly params: { readonly channel: UpdateChannel };
    readonly result: AppUpdaterState;
  };
  "updater.check": {
    readonly params: { readonly channel?: UpdateChannel };
    readonly result: AppUpdaterState;
  };
  "updater.download": {
    readonly params: Record<string, never>;
    readonly result: AppUpdaterState;
  };
  "updater.install": {
    readonly params: Record<string, never>;
    readonly result: { readonly ok: boolean; readonly restarting: boolean; readonly message: string };
  };
  "updater.rollbackRuntime": {
    readonly params: { readonly reason?: string };
    readonly result: { readonly ok: boolean; readonly rolledBack: boolean; readonly state: AppUpdaterState };
  };
  "updater.exportDiagnostics": {
    readonly params: { readonly targetPath?: string };
    readonly result: DiagnosticsExportResult;
  };
}

export type DesktopRpcMethod = keyof DesktopRpcMap;

export interface DesktopRpcEnvelope<M extends DesktopRpcMethod = DesktopRpcMethod> {
  readonly method: M;
  readonly params: DesktopRpcMap[M]["params"];
}

export type DesktopRpcResultEnvelope<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

// ---------------------------------------------------------------------------
// Single-Bus Typed Event Stream (`zenshi:event`)
// ---------------------------------------------------------------------------

export interface DesktopEventMap {
  readonly "peer:changed": { readonly sessionIds: readonly string[] };
  readonly "window:state": WindowInfo;
  readonly "sidecar:status": SidecarStatusSnapshot;
  readonly "session:updated": { readonly session: SessionSummary };
  readonly "session:message": { readonly sessionId: string; readonly message: ChatMessageItem };
  readonly "session:delta": {
    readonly sessionId: string;
    readonly messageId: string;
    readonly delta: string;
    readonly thinkingDelta?: string;
  };
  readonly "session:tool": {
    readonly sessionId: string;
    readonly messageId: string;
    readonly toolCall: ToolCallBlock;
  };
  readonly "session:done": {
    readonly sessionId: string;
    readonly newerTurnRunning?: boolean;
    readonly messageId: string;
    readonly usage?: DesktopTokenUsage;
  };
  readonly "session:queue": {
    readonly sessionId: string;
    readonly queuedTurns: readonly QueuedTurnItem[];
  };
  readonly "approval:requested": PendingToolApprovalItem;
  readonly "approval:resolved": {
    readonly requestId: string;
    readonly sessionId: string;
    readonly decision: ApprovalDecisionType;
  };
  readonly "question:requested": PendingQuestionRequest;
  readonly "question:resolved": {
    readonly requestId: string;
    readonly sessionId: string;
  };
  readonly "subagent:updated": SubagentItem;
  readonly "browser:updated": BrowserSnapshotState;
  readonly "route:key-activity": RouteKeyActivity;
  readonly "route:dispatch": RouteDispatchPayload;
  readonly "route:cancel": { readonly sessionId: string };
  readonly "route:hop": RouteHopPayload;
  readonly "route:failover": RouteFailoverPayload;
  readonly "route:complete": RouteCompletePayload;
  readonly "route:error": RouteErrorPayload;
  readonly "usage:ledger": UsageLedgerSnapshot;
  readonly "terminal:data": TerminalChunkEvent;
  readonly "terminal:exit": {
    readonly terminalId: string;
    readonly exitCode: number | null;
    readonly signal: string | null;
  };
  readonly "swarm:updated": SwarmOverviewSnapshot;
  readonly "git:updated": WorkspaceGitStatus;
  readonly "task:updated": BackgroundTaskItem;
  readonly "todo:updated": DesktopTodoSnapshot;
  readonly "goal:updated": DesktopGoalSnapshot;
  readonly "checkpoint:updated": {
    readonly sessionId: string;
    readonly checkpoints: readonly DesktopCheckpointItem[];
  };
  readonly "scheduled:updated": ScheduledTaskItem;
  readonly "plugins:updated": readonly PluginCatalogItem[];
  readonly "slashCommands:updated": readonly SlashCommandItem[];
  readonly "pluginView:message": PluginViewMessageEvent;
  readonly "settings:updated": DesktopSettings;
  readonly "execution:policyChanged": {
    readonly sessionId: string;
    readonly policy: ExecutionPolicyMode;
    readonly planFilePath?: string;
  };
  readonly "auth:updated": LocalAuthStatus;
  readonly "updater:state": AppUpdaterState;
  readonly "app:menuAction": {
    readonly action:
      | "open-settings"
      | "open-about"
      | "new-conversation"
      | "toggle-sidebar"
      | "toggle-aux"
      | "command-palette";
  };
  readonly "app:focusSession": {
    readonly sessionId: string;
  };
  readonly "computer:overlay": import("./computer-types.js").ComputerOverlayState;
  readonly "computer:approval-request": import("./computer-types.js").ComputerApprovalRequestEvent;
  readonly "computer:state-changed": import("./computer-types.js").ComputerRuntimeSnapshot;
}

export type DesktopEventType = keyof DesktopEventMap;

export type DesktopEvent = {
  [K in DesktopEventType]: {
    readonly type: K;
    readonly payload: DesktopEventMap[K];
  };
}[DesktopEventType];

// ---------------------------------------------------------------------------
// Minimal Preload Bridge Interfaces
// ---------------------------------------------------------------------------

export interface ZenshiWindowControls {
  minimize(): Promise<void>;
  maximize(): Promise<void>;
  unmaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  setTheme(theme: ResolvedTheme): Promise<void>;
  zoomIn(): Promise<number>;
  zoomOut(): Promise<number>;
  resetZoom(): Promise<number>;
}

/**
 * The ONLY bridge exposed on `window.zenshiBridge` by the main renderer preload.
 * Single RPC invoke + single Event Stream + minimal window chrome controls.
 */
export interface ZenshiDesktopBridge {
  invoke<M extends DesktopRpcMethod>(
    method: M,
    params: DesktopRpcMap[M]["params"],
  ): Promise<DesktopRpcMap[M]["result"]>;
  onEvent(listener: (event: DesktopEvent) => void): () => void;
  getPathForFile?(file: File): string;
  readonly window: ZenshiWindowControls;
}

/**
 * The ONLY bridge exposed on `window.zenshiViewHost` inside isolated
 * `WebContentsView` plugin/MCP views.
 */
export interface ZenshiPluginViewHostBridge {
  send(payload: unknown): void;
  onMessage(listener: (payload: unknown) => void): () => void;
}
