import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  AccountPool,
  DispatchScheduler,
  type ApiKeyActivity,
  createTokenUsage,
  inferModelCapabilities,
  RouteTelemetryBus,
  SmartRouter,
  type AfterRequestErrorHook,
  type BeforeSendRequestHook,
  type ModelEndpoint,
  type ProtocolDialect,
  type ReasoningEffort,
  type RetryPolicyConfig,
  type RoutingGroup,
  type SecretMasker,
} from "@zenshi/ai";
import {
  atomicWriteUtf8,
  buildCompactUnifiedDiff,
  composeToolGuards,
  computeContextBreakdown as computeBranchContextBreakdown,
  contextStatusTool,
  createLlmCompactionSummarizer,
  createLocalTrustGuard,
  getNativeEngineStatus,
  resolveContextStatusWindow,
  nativeSymbols,
  resolveNativeEngineBinaryPath,
  withFileMutationQueue,
  ZenshiAgent,
  type AgentEvent,
  type AgentEventListener,
  type AgentRunSummary,
  type AgentSessionStats,
  type CancelQueuedTurnTarget,
  type CoreTool,
  type OutputBudgetOptions,
  type PromptImageInput,
  type QueuedTurnOptions,
  type QueuedTurnsSnapshot,
  type SteerOptions,
  type StopGateContext,
  type StopGateDecision,
  type StreamGeneratorFn,
  type ToolGuard,
} from "@zenshi/core";
import {
  estimateTextTokens,
  SessionStore,
  type BranchInfo,
  type CompactionEntry,
  type CompactionSummarizer,
  type SessionTreeNode,
} from "@zenshi/session";
import { desktopInputGuard, isExternalDesktopInput } from "./desktop-input-guard.js";
import { authoredSwarmSelection, type DelegationSelection } from "./delegation-models.js";
import {
  buildPreApplyUnifiedDiff,
  createPostMutationDiagnosticsGuard,
} from "./diagnostics-hook.js";
import {
  buildCallableWorkflowToolMap,
  buildCodeReviewPrompt,
  buildRefineSessionPrompt,
  buildRepoInitPrompt,
  redactAdvisoryText,
  runEphemeralSideQuestion,
  runMoaAdvisoryFanout,
  SessionProactiveLoopManager,
  type LoopStatusSnapshot,
  type MoaAdvisorResult,
} from "./advanced-commands.js";
import {
  FileCheckpointManager,
  type CheckpointSummary,
  type RevertFilePreview,
  type RollbackPreviewResult,
  type RollbackQueryOptions,
  type RollbackResult,
} from "./checkpoints.js";
import {
  detectWorkspaceVerificationCommands,
  SessionGoalManager,
  type GoalCompletionContract,
  type GoalJudgeVerdict,
  type StandingGoalSnapshot,
  type StandingGoalStatus,
} from "./goal-loop.js";
import {
  compactMemoryLines,
  createKnowledgeToolset,
  extractMemoryKeyPrefix,
  isSubstantiveMemoryTurn,
  loadPersistentMemoryInstructions,
  normalizeTodoItemStatus,
  PROJECT_MEMORY_CHAR_LIMIT,
  readMemoryAuditHistory,
  resolveAuxiliaryModelId,
  resolveMemoryAuditPath,
  resolveMemoryFilePaths,
  scanMemoryThreat,
  scanSkillSecurity,
  SessionTodoStore,
  USER_MEMORY_CHAR_LIMIT,
  type AuxiliaryCandidateEndpoint,
  type CronjobBridgeItem,
  type CronjobManagementBridge,
  type MemoryAuditRecord,
  type ResolvedAuxiliaryModel,
  type StepItemInput,
  type StepItemStatus,
  type TodoItem,
  type TodoItemStatus,
  type TodoSnapshot,
} from "./knowledge-tools.js";
import {
  createOrchestrationToolset,
  type BackgroundTaskSnapshot,
  type BrowserInteractionCallback,
  type ComputerInteractionCallback,
  type OrchestrationToolsetHandle,
  type SwarmDispatchState,
  type SwarmMemberModelUpdate,
  type QuestionInteractionCallback,
  type SubagentTelemetrySnapshot,
} from "./orchestration-tools.js";
import {
  createWebTools,
  htmlToCleanMarkdown,
  type CreateWebToolsOptions,
  type WebBackendId,
} from "./web-tools.js";
import { createWorkflowExecutionTool } from "./workflow-tool.js";
import { PEER_BUSY, PeerMessaging, personalTranscript, type PeerBridge, type PeerMessage } from "./peer-messaging.js";

export {
  compactMemoryLines,
  createKnowledgeToolset,
  createWebTools,
  createWorkflowExecutionTool,
  detectWorkspaceVerificationCommands,
  extractMemoryKeyPrefix,
  FileCheckpointManager,
  htmlToCleanMarkdown,
  isSubstantiveMemoryTurn,
  loadPersistentMemoryInstructions,
  normalizeTodoItemStatus,
  PROJECT_MEMORY_CHAR_LIMIT,
  readMemoryAuditHistory,
  redactAdvisoryText,
  resolveAuxiliaryModelId,
  resolveMemoryAuditPath,
  resolveMemoryFilePaths,
  scanMemoryThreat,
  scanSkillSecurity,
  SessionGoalManager,
  SessionTodoStore,
  USER_MEMORY_CHAR_LIMIT,
  type AuxiliaryCandidateEndpoint,
  type CheckpointSummary,
  type RevertFilePreview,
  type RollbackPreviewResult,
  type RollbackQueryOptions,
  type CreateWebToolsOptions,
  type CronjobBridgeItem,
  type CronjobManagementBridge,
  type GoalCompletionContract,
  type GoalJudgeVerdict,
  type LoopStatusSnapshot,
  type MemoryAuditRecord,
  type MoaAdvisorResult,
  type PromptImageInput,
  type ResolvedAuxiliaryModel,
  type RollbackResult,
  type StandingGoalSnapshot,
  type StandingGoalStatus,
  type StepItemInput,
  type StepItemStatus,
  type TodoItem,
  type TodoItemStatus,
  type TodoSnapshot,
  type WebBackendId,
};

export type {
  BackgroundTaskSnapshot,
  BrowserInteractionCallback,
  BrowserToolActionRequest,
  BrowserToolActionResponse,
  ComputerInteractionCallback,
  ComputerToolActionName,
  ComputerToolActionRequest,
  ComputerToolActionResponse,
  QuestionInteractionCallback,
  QuestionInteractionRequest,
  StructuredQuestionSpec,
  SubagentTelemetrySnapshot,
  SubagentTranscriptItem,
  SubagentUsageSnapshot,
} from "./orchestration-tools.js";
export type { CancelQueuedTurnTarget, QueuedTurnOptions, QueuedTurnsSnapshot, SteerOptions } from "@zenshi/core";

export const CLI_VERSION = "0.1.0";

export type ApprovalDecision = "accept" | "acceptForSession" | "decline";

export interface ToolApprovalRequest {
  readonly requestId: string;
  readonly peerMessageId?: string;
  readonly externalDesktopInput?: boolean;
  readonly sessionId?: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly cwd: string;
  readonly reason: string;
  readonly previewDiff?: string;
  readonly approvalScopeLabel?: string;
}

export interface ExecutionSandboxPolicy {
  readonly policy:
    | "always-proceed"
    | "request-review"
    | "strict"
    | "proceed-in-sandbox"
    | "accept-edits"
    | "plan";
  readonly nonWorkspaceFileAccess?: "allow" | "ask" | "deny";
  readonly internetPolicy?: "allow" | "ask" | "deny";
  readonly commandAllowlist?: readonly string[];
  readonly commandDenylist?: readonly string[];
  readonly pathAllowlist?: readonly string[];
  readonly pathDenylist?: readonly string[];
  readonly urlAllowlist?: readonly string[];
  readonly urlDenylist?: readonly string[];
  readonly mcpAllowlist?: readonly string[];
  readonly mcpDenylist?: readonly string[];
}

export interface SessionContextBreakdown {
  readonly sessionId: string;
  readonly systemTokens: number;
  readonly toolTokens: number;
  readonly memoryTokens: number;
  readonly messageTokens: number;
  readonly totalTokens: number;
  readonly windowTokens: number;
  readonly toolCount: number;
  readonly deferredToolCount?: number;
  readonly messageCount: number;
  readonly prefixHash: string;
}

export interface SessionMcpStatus {
  readonly connectedServers: readonly string[];
  readonly toolCount: number;
  readonly errors: Readonly<Record<string, string>>;
}

export interface SessionMcpResourceItem {
  readonly server: string;
  readonly uri: string;
  readonly name?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface SessionMcpResourceContent {
  readonly server: string;
  readonly uri: string;
  readonly content: string;
  readonly mimeType?: string;
}

export interface ExecutionPolicyChangedContext {
  readonly planFilePath?: string;
  readonly planSummary?: string;
}

export type ToolApprovalCallback = (request: ToolApprovalRequest, signal?: AbortSignal) => Promise<ApprovalDecision>;

export interface SkillSummaryInfo {
  readonly sourceLayer?: string;
  readonly filePath?: string;
  readonly name: string;
  readonly description: string;
  readonly slashCommand?: string;
  readonly invoke: string;
}

interface LazySkillLoaderAdapter {
  readonly skills: readonly SkillSummaryInfo[];
  reload(): unknown;
  renderIndex(opts?: {
    readonly includeUserOnly?: boolean;
    readonly includeInternal?: boolean;
  }): {
    readonly text: string;
    readonly estimatedTokens: number;
  };
  loadBudgetedRules(): {
    readonly entries: readonly (
      | {
          readonly mode: "inline";
          readonly id: string;
          readonly filePath: string;
          readonly content: string;
        }
      | {
          readonly mode: "pointer";
          readonly id: string;
          readonly filePath: string;
          readonly pointerLine: string;
        }
    )[];
  };
  resolveSlashInvocation(input: string): {
    readonly command: string;
    readonly skill: { readonly name: string };
    readonly args: string;
  } | undefined;
  activateSkill(
    nameOrCommand: string,
    opts?: { readonly trigger?: "slash" | "model" | "explicit"; readonly args?: string },
  ): {
    readonly skill: { readonly name: string };
    readonly turnMessage: { readonly content: string };
  };
}

interface LazyHookRunnerAdapter {
  dispatch(payload: {
    readonly event:
      | "SessionStart"
      | "UserPromptSubmit"
      | "PreToolUse"
      | "PostToolUse"
      | "PreInvocation"
      | "PostInvocation"
      | "PreCompact"
      | "PostCompact"
      | "SubagentStart"
      | "SubagentStop"
      | "Stop";
    readonly sessionId: string;
    readonly cwd: string;
    readonly timestamp: string;
    readonly toolName?: string;
    readonly toolInput?: Readonly<Record<string, unknown>>;
    readonly toolOutput?: string;
    readonly toolError?: string;
    readonly skillName?: string;
    readonly stopReason?: string;
    readonly turnNumber?: number;
    readonly extra?: Readonly<Record<string, unknown>>;
  }): Promise<{
    readonly allowed: boolean;
    readonly shouldContinue: boolean;
    readonly reason?: string;
    readonly continuePrompt?: string;
    readonly additionalContext?: string | readonly string[];
    readonly updatedToolInput?: Readonly<Record<string, unknown>>;
  }>;
}

interface LoadedPluginHostAdapter {
  readonly tools: readonly CoreTool[];
  invokeSlashCommand(
    name: string,
    args: readonly string[],
    rawInput: string,
    cwd: string,
  ): Promise<{ readonly handled: boolean; readonly output?: string } | undefined>;
  emitPluginHook(
    event:
      | "beforeToolCall"
      | "afterToolCall"
      | "turn:before"
      | "turn:after"
      | "turn:complete"
      | "step:before"
      | "subagent:start"
      | "subagent:end"
      | "session:idle"
      | "context:transform"
      | "request:beforeSend"
      | "request:afterError",
    data: Readonly<Record<string, unknown>>,
    signal?: AbortSignal,
  ): Promise<{
    readonly cancelled: boolean;
    readonly cancelReason?: string;
    readonly modifiedArgs?: Record<string, unknown>;
    readonly additionalContext?: string;
    readonly injectPrompt?: string;
    readonly transformedMessages?: readonly unknown[];
    readonly maxOutputTokens?: number;
    readonly nextMaxOutputTokens?: number;
    readonly body?: unknown;
    readonly headers?: Readonly<Record<string, string>>;
    readonly url?: string;
    readonly action?: "retry" | "abort" | "continue" | "default";
    readonly continuePrompt?: string;
    readonly delayMs?: number;
    readonly compactFirst?: boolean;
    readonly reason?: string;
  }>;
  setSessionCompactor(
    compactor: (opts?: {
      readonly customInstructions?: string;
      readonly reason?: "manual" | "auto" | "overflow";
    }) => Promise<{
      readonly compacted: boolean;
      readonly summary?: string;
      readonly tokensBefore?: number;
      readonly tokensAfter?: number;
      readonly reason?: string;
    }>,
  ): void;
  setSessionMessageSender(
    sender: (text: string) => Promise<{ readonly queued: boolean; readonly reason?: string }>,
  ): void;
  setSessionInfoProvider(
    provider: (sessionId?: string) => Promise<
      | {
          readonly id: string;
          readonly cwd: string;
          readonly groupId?: string;
          readonly providerId?: string;
          readonly model: string;
          readonly reasoningEffort?: string;
          readonly status: "idle" | "running";
          readonly callCount: number;
          readonly callsByProvider: Readonly<Record<string, number>>;
          readonly turnCount: number;
          readonly queuedCount: number;
          readonly isSubagent: boolean;
          readonly parentSessionId?: string;
        }
      | undefined
    >,
  ): void;
  setSessionMessagesProvider(
    provider: (opts?: { readonly sessionId?: string; readonly limit?: number }) => Promise<
      readonly {
        readonly id: string;
        readonly role: string;
        readonly text: string;
        readonly providerId?: string;
        readonly model?: string;
        readonly interrupted?: boolean;
        readonly timestamp: number;
      }[]
    >,
  ): void;
  setSessionCreator(
    creator: (opts: {
      readonly cwd?: string;
      readonly groupId?: string;
      readonly model?: string;
      readonly reasoningEffort?: string;
      readonly initialPrompt?: string;
      readonly start?: boolean;
      readonly parentSessionId?: string;
      readonly metadata?: Readonly<Record<string, unknown>>;
    }) => Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }>,
  ): void;
  setSubagentsProvider(
    provider: (sessionId?: string) => Promise<
      readonly {
        readonly id: string;
        readonly runId: string;
        readonly name: string;
        readonly status: string;
        readonly parentSessionId: string;
        readonly providerId?: string;
        readonly model?: string;
      }[]
    >,
  ): void;
  setSessionSteerer(
    steerer: (
      text: string,
      opts?: { readonly sessionId?: string; readonly interrupt?: boolean },
    ) => Promise<{ readonly queued: boolean; readonly reason?: string }>,
  ): void;
  setLlmCompleter(
    completer: (options: {
      readonly prompt: string;
      readonly system?: string;
      readonly model?: string;
      readonly tier?: "auxiliary" | "primary";
      readonly maxTokens?: number;
      readonly temperature?: number;
    }) => Promise<{
      readonly ok: boolean;
      readonly text?: string;
      readonly model?: string;
      readonly error?: string;
    }>,
  ): void;
  listComposerActions(): readonly {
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
  listUiSlots(): readonly Record<string, unknown>[];
  listMascots(): readonly Record<string, unknown>[];
  invokeComposerAction(
    actionId: string,
    draft: {
      readonly text: string;
      readonly selectionStart: number;
      readonly selectionEnd: number;
      readonly selectedText: string;
      readonly sessionId?: string;
      readonly version?: number;
    },
  ): Promise<{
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
    readonly toast?: {
      readonly id?: string;
      readonly message: string;
      readonly status?: "info" | "success" | "warning" | "error" | "loading";
      readonly durationMs?: number;
      readonly dismissible?: boolean;
    };
  }>;
  callPluginRpc(
    pluginId: string,
    method: string,
    payload?: unknown,
  ): Promise<{ readonly ok: boolean; readonly result?: unknown; readonly error?: string }>;
  updateProviders(
    endpoints: readonly ModelEndpoint[],
    groups: readonly RoutingGroup[],
  ): Promise<void>;
  listSettingsPages(): readonly Record<string, unknown>[];
  getPluginConfig(pluginId: string): Readonly<Record<string, unknown>>;
  setPluginConfig(
    pluginId: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>>;
  reload(dirs: readonly string[], preserveMounted: boolean): Promise<readonly CoreTool[]>;
  dispose(): Promise<void>;
}

function buildPluginProvidersSnapshot(
  endpoints: readonly ModelEndpoint[] = [],
  groups: readonly RoutingGroup[] = [],
): {
  readonly providers: readonly {
    readonly id: string;
    readonly name: string;
    readonly providerLabel?: string;
    readonly model: string;
    readonly protocol: string;
    readonly baseUrl?: string;
    readonly enabled: boolean;
    readonly tier?: "fast" | "balanced" | "flagship";
    readonly billing?: "local" | "free" | "subscription" | "included" | "payg";
    readonly groupIds?: readonly string[];
  }[];
  readonly groups: readonly {
    readonly id: string;
    readonly strategy: string;
    readonly endpointIds: readonly string[];
    readonly description?: string;
  }[];
} {
  const safeGroups = groups.map((g) => ({
    id: g.id,
    strategy: g.strategy,
    endpointIds: [...g.endpointIds],
    ...(g.description ? { description: g.description } : {}),
  }));
  const safeProviders = endpoints.map((ep) => {
    const memberOf = groups
      .filter((g) => g.endpointIds.includes(ep.id))
      .map((g) => g.id);
    return {
      id: ep.id,
      name: ep.label?.trim() || ep.id,
      ...(ep.providerLabel?.trim() ? { providerLabel: ep.providerLabel.trim() } : {}),
      model: ep.model,
      protocol: ep.dialect,
      ...(ep.baseUrl ? { baseUrl: ep.baseUrl } : {}),
      enabled: ep.enabled !== false,
      ...(ep.tier ? { tier: ep.tier } : {}),
      ...(ep.billing ? { billing: ep.billing } : {}),
      ...(memberOf.length > 0 ? { groupIds: memberOf } : {}),
    };
  });
  return { providers: safeProviders, groups: safeGroups };
}

function resolvePluginStorageDir(homeDir = os.homedir()): string {
  return path.join(homeDir, ".zenshi", "plugin-storage");
}

function sanitizePluginStorageFileKey(pluginId: string): string {
  const cleaned = pluginId.trim().replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  return cleaned.length > 0 ? cleaned : "default";
}

export function readPersistedPluginConfig(
  pluginId: string,
  homeDir = os.homedir(),
): Readonly<Record<string, unknown>> {
  const filePath = path.join(
    resolvePluginStorageDir(homeDir),
    "config",
    `${sanitizePluginStorageFileKey(pluginId)}.json`,
  );
  if (!fs.existsSync(filePath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed plugin config file
  }
  return {};
}

export function writePersistedPluginConfig(
  pluginId: string,
  patch: Readonly<Record<string, unknown>>,
  homeDir = os.homedir(),
): Readonly<Record<string, unknown>> {
  const prev = readPersistedPluginConfig(pluginId, homeDir);
  const next = { ...prev, ...patch };
  const filePath = path.join(
    resolvePluginStorageDir(homeDir),
    "config",
    `${sanitizePluginStorageFileKey(pluginId)}.json`,
  );
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  fs.renameSync(tmpPath, filePath);
  return next;
}

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export function resolveBundleEntryCandidates(
  bundleName: string,
  baseDir = currentDir,
  resourcesPath =
    process.env["ZENSHI_RESOURCES_PATH"] ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
): readonly string[] {
  const fromResources = resourcesPath
    ? [
        path.resolve(resourcesPath, `bundles/${bundleName}/dist/index.js`),
        path.resolve(resourcesPath, `app.asar.unpacked/bundles/${bundleName}/dist/index.js`),
      ]
    : [];
  return [
    ...fromResources,
    path.resolve(baseDir, `../../../../bundles/${bundleName}/dist/index.js`),
    path.resolve(baseDir, `../../../bundles/${bundleName}/dist/index.js`),
    path.resolve(baseDir, `../../bundles/${bundleName}/dist/index.js`),
  ];
}

export function resolveSidecarPackageCandidates(
  packageName: "plugin-host" | "skills",
  baseDir = currentDir,
  resourcesPath =
    process.env["ZENSHI_RESOURCES_PATH"] ||
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
): readonly string[] {
  const fromResources = resourcesPath
    ? [
        path.resolve(resourcesPath, `sidecar/${packageName}/dist/index.js`),
        path.resolve(resourcesPath, `packages/${packageName}/dist/index.js`),
        path.resolve(resourcesPath, `app.asar.unpacked/packages/${packageName}/dist/index.js`),
      ]
    : [];
  return [
    ...fromResources,
    path.resolve(baseDir, `../../../${packageName}/dist/index.js`),
    path.resolve(baseDir, `../../${packageName}/dist/index.js`),
    path.resolve(baseDir, `../${packageName}/dist/index.js`),
  ];
}

async function loadOptionalSearchTools(): Promise<readonly CoreTool[]> {
  const candidates = resolveBundleEntryCandidates("search");
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        const mod = (await import(pathToFileURL(candidate).href)) as {
          createSearchTools?: () => readonly CoreTool[];
        };
        if (typeof mod.createSearchTools === "function") {
          return mod.createSearchTools();
        }
      } catch {
        // Ignore optional bundle failure cleanly
      }
    }
  }
  return [];
}

interface LoadedMcpResourceItem {
  readonly server: string;
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

interface LoadedMcpBundleHandle {
  readonly tools: readonly CoreTool[];
  watchToolChanges?(listener: (names: readonly string[]) => void): void;
  rediscover?(names?: readonly string[], signal?: AbortSignal): Promise<void>;
  readonly serverNames: readonly string[];
  readonly errors: Readonly<Record<string, string>>;
  listResources(serverName?: string, signal?: AbortSignal): Promise<readonly LoadedMcpResourceItem[]>;
  readResource(serverName: string, uri: string, signal?: AbortSignal): Promise<string>;
  readResourceDetail(
    serverName: string,
    uri: string,
    signal?: AbortSignal,
  ): Promise<SessionMcpResourceContent>;
  dispose(): Promise<void>;
}

async function loadOptionalWorkspaceMcpTools(
  cwd: string,
  extensionsDir?: string,
  disabledSet?: ReadonlySet<string>,
): Promise<LoadedMcpBundleHandle | null> {
  const configCandidates = [
    ...(extensionsDir ? [path.join(extensionsDir, "mcp.json")] : []),
    path.join(cwd, ".zenshi", "mcp.json"),
    path.join(cwd, "mcp_config.json"),
  ].filter((p) => fs.existsSync(p));
  if (configCandidates.length === 0) {
    return null;
  }

  const bundleCandidates = resolveBundleEntryCandidates("mcp-client");
  for (const candidate of bundleCandidates) {
    if (fs.existsSync(candidate)) {
      try {
        const mod = (await import(pathToFileURL(candidate).href)) as {
          loadMcpConfigFile?: (filePath: string) => {
            mcpServers?: Record<string, Record<string, unknown>>;
          };
          McpClientManager?: new (info?: { name: string; version: string }) => {
            connectAll(cfg: unknown): Promise<void>;
            connectAllSettled?: (cfg: unknown) => Promise<{
              readonly connected: readonly string[];
              readonly errors: Readonly<Record<string, string>>;
            }>;
            listServerNames(): readonly string[];
            getClient(name: string):
              | {
                  listResources(signal?: AbortSignal): Promise<
                    readonly {
                      readonly uri: string;
                      readonly name: string;
                      readonly description?: string;
                      readonly mimeType?: string;
                    }[]
                  >;
                  readResource(
                    uri: string,
                    signal?: AbortSignal,
                  ): Promise<{
                    readonly contents: readonly {
                      readonly uri: string;
                      readonly mimeType?: string;
                      readonly text?: string;
                      readonly blob?: string;
                    }[];
                  }>;
                }
              | undefined;
            toCoreTools(): Promise<readonly CoreTool[]>;
            discoverTools?(names?: readonly string[], signal?: AbortSignal): Promise<readonly CoreTool[]>;
            getServerErrors?(): Readonly<Record<string, string>>;
            watchToolChanges?(listener: (names: readonly string[]) => void): void;
            dispose(): Promise<void>;
          };
        };
        if (
          typeof mod.loadMcpConfigFile === "function" &&
          typeof mod.McpClientManager === "function"
        ) {
          const mergedServers: Record<string, Record<string, unknown>> = Object.create(null);
          const parseErrors: Record<string, string> = {};
          for (const cfgPath of configCandidates) {
            try {
              const parsed = mod.loadMcpConfigFile(cfgPath);
              for (const [srvName, srvSpec] of Object.entries(parsed?.mcpServers ?? {})) {
                if (disabledSet?.has(`local.mcp.${srvName}`)) continue;
                mergedServers[srvName] = srvSpec["transport"] === "stdio"
                  ? { ...srvSpec, cwd: path.resolve(cwd, typeof srvSpec["cwd"] === "string" ? srvSpec["cwd"] : ".") }
                  : srvSpec;
              }
            } catch (err) {
              parseErrors[path.basename(cfgPath)] =
                err instanceof Error ? err.message : String(err);
            }
          }
          if (Object.keys(mergedServers).length === 0 && Object.keys(parseErrors).length === 0) {
            return null;
          }
          const manager = new mod.McpClientManager({
            name: "zenshi-cli",
            version: CLI_VERSION,
          });
          let connectErrors: Record<string, string> = { ...parseErrors };
          if (Object.keys(mergedServers).length > 0) {
            if (typeof manager.connectAllSettled === "function") {
              const settled = await manager.connectAllSettled({ mcpServers: mergedServers });
              connectErrors = { ...connectErrors, ...settled.errors };
            } else {
              try {
                await manager.connectAll({ mcpServers: mergedServers });
              } catch (err) {
                connectErrors["mcp"] = err instanceof Error ? err.message : String(err);
              }
            }
          }
          let tools: readonly CoreTool[] = [];
          const rediscover = async (names?: readonly string[], signal?: AbortSignal) => {
            try {
              tools = await (manager.discoverTools?.(names, signal) ?? manager.toCoreTools());
              if (manager.getServerErrors) connectErrors = { ...parseErrors, ...manager.getServerErrors() };
            } catch {
              signal?.throwIfAborted();
              connectErrors = { ...connectErrors, mcp: "tools/list failed" };
            }
          };
          await rediscover();
          return {
            get tools() { return tools; },
            get errors() { return connectErrors; },
            serverNames: manager.listServerNames(),
            watchToolChanges: (listener) => manager.watchToolChanges?.(listener),
            rediscover,
            listResources: async (serverName?: string, signal?: AbortSignal) => {
              const targets = serverName ? [serverName] : manager.listServerNames();
              const out: LoadedMcpResourceItem[] = [];
              for (const sName of targets) {
                const client = manager.getClient(sName);
                if (!client) continue;
                const list = await client.listResources(signal).catch(() => []);
                for (const item of list) {
                  out.push({
                    server: sName,
                    uri: item.uri,
                    name: item.name,
                    ...(item.description ? { description: item.description } : {}),
                    ...(item.mimeType ? { mimeType: item.mimeType } : {}),
                  });
                }
              }
              return out;
            },
            readResource: async (serverName: string, uri: string, signal?: AbortSignal) => {
              const client = manager.getClient(serverName);
              if (!client) {
                throw new Error(
                  `MCP server "${serverName}" is not connected (connected: ${manager.listServerNames().join(", ") || "none"}).`,
                );
              }
              const res = await client.readResource(uri, signal);
              return res.contents
                .map((c) =>
                  typeof c.text === "string"
                    ? c.text
                    : `[binary resource ${c.uri} (${c.mimeType ?? "application/octet-stream"})]`,
                )
                .join("\n");
            },
            readResourceDetail: async (
              serverName: string,
              uri: string,
              signal?: AbortSignal,
            ): Promise<SessionMcpResourceContent> => {
              const client = manager.getClient(serverName);
              if (!client) {
                throw new Error(
                  `MCP server "${serverName}" is not connected (connected: ${manager.listServerNames().join(", ") || "none"}).`,
                );
              }
              const res = await client.readResource(uri, signal);
              const firstMimeType = res.contents.find(
                (c) => typeof c.mimeType === "string" && c.mimeType.length > 0,
              )?.mimeType;
              const content = res.contents
                .map((c) =>
                  typeof c.text === "string"
                    ? c.text
                    : `[binary resource ${c.uri} (${c.mimeType ?? "application/octet-stream"})]`,
                )
                .join("\n");
              return {
                server: serverName,
                uri,
                content,
                ...(firstMimeType ? { mimeType: firstMimeType } : {}),
              };
            },
            dispose: () => manager.dispose(),
          };
        }
      } catch (err) {
        return {
          tools: [],
          serverNames: [],
          errors: { bundle: err instanceof Error ? err.message : String(err) },
          listResources: async () => [],
          readResource: async () => {
            throw new Error("MCP bundle unavailable.");
          },
          readResourceDetail: async () => {
            throw new Error("MCP bundle unavailable.");
          },
          dispose: async () => {},
        };
      }
    }
  }
  return null;
}

async function loadOptionalWorkspaceHooks(
  cwd: string,
  homeDir = os.homedir(),
): Promise<LazyHookRunnerAdapter | null> {
  const wsHooksFile = path.join(cwd, ".zenshi", "hooks.json");
  const userHooksFile = path.join(homeDir, ".zenshi", "hooks.json");
  const hasWs = fs.existsSync(wsHooksFile);
  const hasUser = fs.existsSync(userHooksFile);
  if (!hasWs && !hasUser) {
    return null;
  }

  const candidates = resolveSidecarPackageCandidates("skills");
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        const mod = (await import(pathToFileURL(candidate).href)) as {
          HookRunner?: new () => {
            registerSource(src: {
              id: string;
              trustLevel: "user" | "workspace";
              pluginRoot: string;
              pluginData: string;
              config: unknown;
            }): void;
            dispatch: LazyHookRunnerAdapter["dispatch"];
          };
          loadHooksConfigFile?: (p: string) => unknown;
        };
        if (typeof mod.HookRunner === "function" && typeof mod.loadHooksConfigFile === "function") {
          const runner = new mod.HookRunner();
          if (hasUser) {
            runner.registerSource({
              id: "user-hooks",
              trustLevel: "user",
              pluginRoot: path.dirname(userHooksFile),
              pluginData: path.join(homeDir, ".zenshi", "data"),
              config: mod.loadHooksConfigFile(userHooksFile),
            });
          }
          if (hasWs) {
            runner.registerSource({
              id: "workspace-hooks",
              trustLevel: "workspace",
              pluginRoot: path.dirname(wsHooksFile),
              pluginData: path.join(cwd, ".zenshi", "data"),
              config: mod.loadHooksConfigFile(wsHooksFile),
            });
          }
          return runner;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function hasAnyFilesInDirs(dirs: readonly string[]): boolean {
  for (const d of dirs) {
    if (!fs.existsSync(d)) continue;
    try {
      if (fs.readdirSync(d).length > 0) return true;
    } catch {
      // Ignore unreadable dir
    }
  }
  return false;
}

/** A UI-only host without an agent, session bindings, workspace trust or model calls. */
export function loadGlobalSidebarPlugins(options: Pick<CreateAgentSessionOptions,
  "homeDir" | "extensionsDir" | "localPluginDirs" | "disabledCapabilities">) {
  return loadOptionalLocalPlugins(undefined, options.homeDir, options.extensionsDir,
    options.localPluginDirs?.filter((dir) => path.isAbsolute(dir.trim())), new Set(options.disabledCapabilities));
}

async function loadOptionalLocalPlugins(
  cwd: string | undefined,
  homeDir = os.homedir(),
  extensionsDir?: string,
  localPluginDirs?: readonly string[],
  disabledSet?: ReadonlySet<string>,
  initialEndpoints?: readonly ModelEndpoint[],
  initialGroups?: readonly RoutingGroup[],
): Promise<LoadedPluginHostAdapter | null> {
  const installedDirs = (): string[] => {
    try {
      const registry: unknown = JSON.parse(fs.readFileSync(path.join(homeDir, ".zenshi", "cli-plugins.json"), "utf8"));
      if (!Array.isArray(registry)) return [];
      return registry.flatMap((item) => item?.category === "plugin" && typeof item.path === "string" && path.isAbsolute(item.path)
        && fs.statSync(item.path, { throwIfNoEntry: false })?.isDirectory() ? [item.path as string] : []);
    } catch {
      return [];
    }
  };
  const installed = installedDirs();
  const extraDirs = (localPluginDirs ?? [])
    .map((d) => d.trim())
    .filter((d) => d.length > 0)
    .map((d) => (path.isAbsolute(d) ? d : path.resolve(cwd ?? homeDir, d)));
  const pluginDirs = [
    ...(cwd ? [path.join(cwd, ".zenshi", "plugins"), path.join(cwd, ".zenshi", "extensions")] : []),
    path.join(homeDir, ".zenshi", "plugins"),
    path.join(homeDir, ".zenshi", "extensions"),
    ...(extensionsDir ? [path.join(extensionsDir, "plugins")] : []),
    ...extraDirs,
    ...installed,
  ];
  if (!hasAnyFilesInDirs(pluginDirs)) {
    return null;
  }

  const candidates = resolveSidecarPackageCandidates("plugin-host");
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      try {
        const mod = (await import(pathToFileURL(candidate).href)) as {
          ZenshiPluginHost?: new (opts: {
            storageDir?: string;
            initialProviders?: readonly Record<string, unknown>[];
            initialGroups?: readonly Record<string, unknown>[];
            discovery: {
              workspaceDir?: string;
              homeDir: string;
              cliPluginDirs?: readonly string[];
              workspaceTrusted: boolean;
            };
          }) => {
            kernel: {
              listTools(): readonly {
                name: string;
                description: string;
                inputSchema?: Record<string, unknown>;
                parameters?: Record<string, unknown>;
              }[];
              invokeTool(
                name: string,
                args: Readonly<Record<string, unknown>>,
                ctx: { cwd: string; signal?: AbortSignal },
              ): Promise<{ content: string; isError?: boolean }>;
              getTool(name: string): unknown;
              getCommand(name: string): unknown;
              invokeCommand(
                name: string,
                args: readonly string[],
                rawInput?: string,
                cwd?: string,
              ): Promise<{ handled?: boolean; output?: string } | void>;
              emitHook(
                event:
                  | "beforeToolCall"
                  | "afterToolCall"
                  | "turn:before"
                  | "turn:after"
                  | "turn:complete"
                  | "step:before"
                  | "subagent:start"
                  | "subagent:end"
                  | "session:idle"
                  | "context:transform"
                  | "request:beforeSend"
                  | "request:afterError",
                data: Readonly<Record<string, unknown>>,
                signal?: AbortSignal,
              ): Promise<{
                cancelled: boolean;
                cancelReason?: string;
                results: readonly {
                  cancel?: boolean;
                  reason?: string;
                  data?: Readonly<Record<string, unknown>>;
                  patch?: Readonly<Record<string, unknown>>;
                  body?: unknown;
                  headers?: Readonly<Record<string, string>>;
                  url?: string;
                  action?: "retry" | "abort" | "continue" | "default";
                  continuePrompt?: string;
                  injectPrompt?: string;
                  delayMs?: number;
                  compactFirst?: boolean;
                }[];
              }>;
              updateProviders?(
                providers: readonly Record<string, unknown>[],
                groups?: readonly Record<string, unknown>[],
              ): Promise<void>;
              listSettingsPages?(): readonly Record<string, unknown>[];
              getPluginConfig?(pluginId: string): Readonly<Record<string, unknown>>;
              setPluginConfig?(
                pluginId: string,
                patch: Readonly<Record<string, unknown>>,
              ): Promise<Readonly<Record<string, unknown>>>;
              setSessionCompactor?(
                compactor: (opts?: {
                  readonly customInstructions?: string;
                  readonly reason?: "manual" | "auto" | "overflow";
                }) => Promise<{
                  readonly compacted: boolean;
                  readonly summary?: string;
                  readonly tokensBefore?: number;
                  readonly tokensAfter?: number;
                  readonly reason?: string;
                }>,
              ): void;
              setSessionMessageSender?(
                sender: (text: string) => Promise<{
                  readonly queued: boolean;
                  readonly reason?: string;
                }>,
              ): void;
              setSessionInfoProvider?(
                provider: (sessionId?: string) => Promise<Record<string, unknown> | undefined>,
              ): void;
              setSessionMessagesProvider?(
                provider: (opts?: {
                  readonly sessionId?: string;
                  readonly limit?: number;
                }) => Promise<readonly Record<string, unknown>[]>,
              ): void;
              setSessionCreator?(
                creator: (opts: Record<string, unknown>) => Promise<{
                  readonly ok: boolean;
                  readonly sessionId?: string;
                  readonly error?: string;
                }>,
              ): void;
              setSubagentsProvider?(
                provider: (sessionId?: string) => Promise<readonly Record<string, unknown>[]>,
              ): void;
              setSessionSteerer?(
                steerer: (
                  text: string,
                  opts?: { readonly sessionId?: string; readonly interrupt?: boolean },
                ) => Promise<{ readonly queued: boolean; readonly reason?: string }>,
              ): void;
              setLlmCompleter?(
                completer: (options: {
                  readonly prompt: string;
                  readonly system?: string;
                  readonly model?: string;
                  readonly tier?: "auxiliary" | "primary";
                  readonly maxTokens?: number;
                  readonly temperature?: number;
                }) => Promise<{
                  readonly ok: boolean;
                  readonly text?: string;
                  readonly model?: string;
                  readonly error?: string;
                }>,
              ): void;
              listComposerActions?(): readonly {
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
              listUiSlots?(): readonly Record<string, unknown>[];
              listMascots?(): readonly Record<string, unknown>[];
              invokeComposerAction?(
                actionId: string,
                draft: {
                  readonly text: string;
                  readonly selectionStart: number;
                  readonly selectionEnd: number;
                  readonly selectedText: string;
                  readonly sessionId?: string;
                  readonly version?: number;
                },
              ): Promise<{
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
                readonly toast?: {
                  readonly id?: string;
                  readonly message: string;
                  readonly status?: "info" | "success" | "warning" | "error" | "loading";
                  readonly durationMs?: number;
                  readonly dismissible?: boolean;
                };
              }>;
              callPluginRpc?(
                pluginId: string,
                method: string,
                payload?: unknown,
              ): Promise<{ readonly ok: boolean; readonly result?: unknown; readonly error?: string }>;
            };
            loadLocalPlugins(
              discovery: { cliPluginDirs: readonly string[] },
              live: { disabled: ReadonlySet<string>; preserveMounted: boolean },
            ): Promise<unknown>;
            dispose(): Promise<void>;
          };
        };
        if (typeof mod.ZenshiPluginHost === "function") {
          const cliPluginDirs = [
            ...(extensionsDir ? [path.join(extensionsDir, "plugins")] : []),
            ...extraDirs,
            ...installed,
          ];
          const disabled = disabledSet ?? new Set<string>();
          const initialSnap = buildPluginProvidersSnapshot(initialEndpoints, initialGroups);
          const host = new mod.ZenshiPluginHost({
            storageDir: resolvePluginStorageDir(homeDir),
            initialProviders: initialSnap.providers,
            initialGroups: initialSnap.groups,
            discovery: {
              ...(cwd ? { workspaceDir: cwd } : {}),
              homeDir,
              ...(cliPluginDirs.length > 0 ? { cliPluginDirs } : {}),
              workspaceTrusted: Boolean(cwd),
            },
          });
          await host.loadLocalPlugins({ cliPluginDirs }, { disabled, preserveMounted: true });

          const wrapTools = (): readonly CoreTool[] =>
            host.kernel.listTools().map((pt) => ({
              schema: {
                name: pt.name,
                description: pt.description,
                parameters: ((pt.inputSchema ?? pt.parameters) as
                  | CoreTool["schema"]["parameters"]
                  | undefined) ?? {
                  type: "object",
                  properties: {},
                },
              },
              concurrency: "sequential" as const,
              execute: async (args, ctx) => {
                if (host.kernel.getTool(pt.name) !== pt) {
                  return { content: "Plugin unavailable.", isError: true };
                }
                const res = await host.kernel.invokeTool(pt.name, args, {
                  cwd: ctx.cwd,
                  ...(ctx.signal ? { signal: ctx.signal } : {}),
                });
                return {
                  content: res.content,
                  isError: Boolean(res.isError),
                };
              },
            }));

          return {
            tools: wrapTools(),
            invokeSlashCommand: async (name, args, rawInput, cmdCwd) => {
              if (!host.kernel.getCommand(name)) return undefined;
              const res = await host.kernel.invokeCommand(name, args, rawInput, cmdCwd);
              if (!res) return { handled: true };
              return {
                handled: res.handled !== false,
                ...(typeof res.output === "string" ? { output: res.output } : {}),
              };
            },
            emitPluginHook: async (event, data, signal) => {
              const report = await host.kernel.emitHook(event, data, signal);
              let modifiedArgs: Record<string, unknown> | undefined;
              let transformedMessages: readonly unknown[] | undefined;
              let maxOutputTokens: number | undefined;
              let nextMaxOutputTokens: number | undefined;
              let body: unknown = undefined;
              let mergedHeaders: Record<string, string> | undefined;
              let url: string | undefined;
              let action: "retry" | "abort" | "continue" | "default" | undefined;
              let continuePrompt: string | undefined;
              let delayMs: number | undefined;
              let compactFirst: boolean | undefined;
              let reason: string | undefined;
              const contextSnippets: string[] = [];
              const injectedPrompts: string[] = [];
              for (const item of report.results) {
                const payloadObj = item.data ?? item.patch;
                if (payloadObj && typeof payloadObj["args"] === "object" && payloadObj["args"] !== null) {
                  modifiedArgs = { ...(payloadObj["args"] as Record<string, unknown>) };
                }
                if (payloadObj && Array.isArray(payloadObj["messages"])) {
                  transformedMessages = payloadObj["messages"] as readonly unknown[];
                }
                if (payloadObj && typeof payloadObj["maxOutputTokens"] === "number" && Number.isFinite(payloadObj["maxOutputTokens"])) {
                  maxOutputTokens = payloadObj["maxOutputTokens"];
                }
                if (payloadObj && typeof payloadObj["nextMaxOutputTokens"] === "number" && Number.isFinite(payloadObj["nextMaxOutputTokens"])) {
                  nextMaxOutputTokens = payloadObj["nextMaxOutputTokens"];
                }
                if (payloadObj && typeof payloadObj["additionalContext"] === "string") {
                  contextSnippets.push(payloadObj["additionalContext"]);
                }
                const nextInject =
                  typeof item.injectPrompt === "string" && item.injectPrompt.trim().length > 0
                    ? item.injectPrompt.trim()
                    : typeof payloadObj?.["injectPrompt"] === "string" &&
                        (payloadObj["injectPrompt"] as string).trim().length > 0
                      ? (payloadObj["injectPrompt"] as string).trim()
                      : undefined;
                if (nextInject !== undefined) {
                  injectedPrompts.push(nextInject);
                }
                const nextBody = item.body !== undefined ? item.body : payloadObj?.["body"];
                if (nextBody !== undefined) {
                  body = nextBody;
                }
                const nextHeaders =
                  item.headers !== undefined
                    ? item.headers
                    : payloadObj?.["headers"] && typeof payloadObj["headers"] === "object"
                      ? (payloadObj["headers"] as Readonly<Record<string, string>>)
                      : undefined;
                if (nextHeaders) {
                  const acc: Record<string, string> = { ...(mergedHeaders ?? {}) };
                  for (const [hk, hv] of Object.entries(nextHeaders)) {
                    const lower = hk.toLowerCase();
                    for (const existingKey of Object.keys(acc)) {
                      if (existingKey.toLowerCase() === lower) {
                        delete acc[existingKey];
                      }
                    }
                    acc[hk] = hv;
                  }
                  mergedHeaders = acc;
                }
                const nextUrl =
                  typeof item.url === "string"
                    ? item.url
                    : typeof payloadObj?.["url"] === "string"
                      ? (payloadObj["url"] as string)
                      : undefined;
                if (nextUrl !== undefined) {
                  url = nextUrl;
                }
                const nextAction =
                  item.action ??
                  (payloadObj?.["action"] === "retry" ||
                  payloadObj?.["action"] === "abort" ||
                  payloadObj?.["action"] === "continue" ||
                  payloadObj?.["action"] === "default"
                    ? (payloadObj["action"] as "retry" | "abort" | "continue" | "default")
                    : undefined);
                if (nextAction !== undefined) {
                  action = nextAction;
                }
                const nextContinuePrompt =
                  typeof item.continuePrompt === "string" && item.continuePrompt.trim().length > 0
                    ? item.continuePrompt.trim()
                    : typeof payloadObj?.["continuePrompt"] === "string" &&
                        (payloadObj["continuePrompt"] as string).trim().length > 0
                      ? (payloadObj["continuePrompt"] as string).trim()
                      : undefined;
                if (nextContinuePrompt !== undefined) {
                  continuePrompt = nextContinuePrompt;
                }
                const nextDelay =
                  typeof item.delayMs === "number"
                    ? item.delayMs
                    : typeof payloadObj?.["delayMs"] === "number"
                      ? (payloadObj["delayMs"] as number)
                      : undefined;
                if (nextDelay !== undefined) {
                  delayMs = nextDelay;
                }
                if (item.compactFirst === true || payloadObj?.["compactFirst"] === true) {
                  compactFirst = true;
                }
                if (typeof item.reason === "string" && item.reason.trim().length > 0) {
                  reason = item.reason.trim();
                }
              }
              return {
                cancelled: report.cancelled,
                ...(report.cancelReason ? { cancelReason: report.cancelReason } : {}),
                ...(modifiedArgs ? { modifiedArgs } : {}),
                ...(transformedMessages ? { transformedMessages } : {}),
                ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
                ...(nextMaxOutputTokens !== undefined ? { nextMaxOutputTokens } : {}),
                ...(body !== undefined ? { body } : {}),
                ...(mergedHeaders ? { headers: mergedHeaders } : {}),
                ...(url !== undefined ? { url } : {}),
                ...(action !== undefined ? { action } : {}),
                ...(continuePrompt !== undefined ? { continuePrompt } : {}),
                ...(delayMs !== undefined ? { delayMs } : {}),
                ...(compactFirst !== undefined ? { compactFirst } : {}),
                ...(reason !== undefined ? { reason } : {}),
                ...(contextSnippets.length > 0
                  ? { additionalContext: contextSnippets.join("\n") }
                  : {}),
                ...(injectedPrompts.length > 0
                  ? { injectPrompt: injectedPrompts.join("\n\n") }
                  : {}),
              };
            },
            setSessionCompactor: (compactor) => {
              host.kernel.setSessionCompactor?.(compactor);
            },
            setSessionMessageSender: (sender) => {
              host.kernel.setSessionMessageSender?.(sender);
            },
            setSessionInfoProvider: (provider) => {
              host.kernel.setSessionInfoProvider?.(
                provider as (sessionId?: string) => Promise<Record<string, unknown> | undefined>,
              );
            },
            setSessionMessagesProvider: (provider) => {
              host.kernel.setSessionMessagesProvider?.(
                provider as (opts?: {
                  readonly sessionId?: string;
                  readonly limit?: number;
                }) => Promise<readonly Record<string, unknown>[]>,
              );
            },
            setSessionCreator: (creator) => {
              host.kernel.setSessionCreator?.(
                creator as (opts: Record<string, unknown>) => Promise<{
                  readonly ok: boolean;
                  readonly sessionId?: string;
                  readonly error?: string;
                }>,
              );
            },
            setSubagentsProvider: (provider) => {
              host.kernel.setSubagentsProvider?.(
                provider as (sessionId?: string) => Promise<readonly Record<string, unknown>[]>,
              );
            },
            setSessionSteerer: (steerer) => {
              host.kernel.setSessionSteerer?.(steerer);
            },
            setLlmCompleter: (completer) => {
              host.kernel.setLlmCompleter?.(completer);
            },
            listComposerActions: () => host.kernel.listComposerActions?.() ?? [],
            listUiSlots: () => host.kernel.listUiSlots?.() ?? [],
            listMascots: () => host.kernel.listMascots?.() ?? [],
            invokeComposerAction: async (actionId, draft) => {
              if (!host.kernel.invokeComposerAction) {
                return { action: "noop", notice: "Composer action host unavailable." };
              }
              return await host.kernel.invokeComposerAction(actionId, draft);
            },
            callPluginRpc: async (pluginId, method, payload) => {
              if (!host.kernel.callPluginRpc) {
                return { ok: false, error: "Plugin RPC host unavailable." };
              }
              return await host.kernel.callPluginRpc(pluginId, method, payload);
            },
            updateProviders: async (endpoints, groups) => {
              const snap = buildPluginProvidersSnapshot(endpoints, groups);
              await host.kernel.updateProviders?.(snap.providers, snap.groups);
            },
            listSettingsPages: () => host.kernel.listSettingsPages?.() ?? [],
            getPluginConfig: (pluginId) =>
              host.kernel.getPluginConfig?.(pluginId) ?? readPersistedPluginConfig(pluginId, homeDir),
            setPluginConfig: async (pluginId, patch) => {
              if (host.kernel.setPluginConfig) {
                return await host.kernel.setPluginConfig(pluginId, patch);
              }
              return writePersistedPluginConfig(pluginId, patch, homeDir);
            },
            reload: async (dirs, preserveMounted) => {
              const roots = [
                ...(extensionsDir ? [path.join(extensionsDir, "plugins")] : []),
                ...dirs.map((dir) => dir.trim()).filter(Boolean).map((dir) => path.resolve(cwd ?? homeDir, dir)),
                ...installedDirs(),
              ];
              await host.loadLocalPlugins({ cliPluginDirs: roots }, { disabled, preserveMounted });
              return wrapTools();
            },
            dispose: () => host.dispose(),
          };
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

interface CachedSkillsPackageModule {
  BUILTIN_SKILL_NAMES?: readonly string[];
  SkillLoader?: new (opts: {
    readonly cwd: string;
    readonly globalDir?: string;
    readonly homeDir?: string;
    readonly disabledSkillIds?: ReadonlySet<string>;
    readonly globalConfigPaths?: readonly string[];
    readonly builtinSkillNames?: readonly string[];
  }) => LazySkillLoaderAdapter;
}

let cachedSkillsModPromise: Promise<CachedSkillsPackageModule | null> | null = null;

function loadSkillsPackageModule(): Promise<CachedSkillsPackageModule | null> {
  if (!cachedSkillsModPromise) {
    cachedSkillsModPromise = (async () => {
      const candidates = resolveSidecarPackageCandidates("skills");
      for (const candidate of candidates) {
        if (fs.existsSync(candidate)) {
          try {
            return (await import(pathToFileURL(candidate).href)) as CachedSkillsPackageModule;
          } catch {
            // Try next candidate
          }
        }
      }
      return null;
    })();
  }
  return cachedSkillsModPromise;
}

// Avoid importing and parsing every built-in just to probe a bare SDK workspace.
function hasSharedWorkspaceSkills(cwd: string): boolean {
  const start = path.resolve(cwd);
  let dir = start;
  let shared = false;
  while (true) {
    shared ||= fs.existsSync(path.join(dir, ".agents", "skills"));
    if (dir === start && shared) return true;
    if (fs.existsSync(path.join(dir, ".git"))) return shared;
    const parent = path.dirname(dir);
    // Outside a repository only the current directory is a workspace root.
    if (parent === dir) return false;
    dir = parent;
  }
}

async function createLazySkillLoader(
  cwd: string,
  homeDir = os.homedir(),
  extensionsDir?: string,
  disabledSet?: ReadonlySet<string>,
): Promise<LazySkillLoaderAdapter | null> {
  const mod = await loadSkillsPackageModule();
  if (!mod || typeof mod.SkillLoader !== "function") {
    return null;
  }
  try {
    const globalDir = path.join(homeDir, ".zenshi");
    const defaultGlobalSkillsJson = path.join(globalDir, "skills.json");
    const extSkillsJson = extensionsDir ? path.join(extensionsDir, "skills.json") : undefined;
    const globalConfigPaths = [
      ...(fs.existsSync(defaultGlobalSkillsJson) ? [defaultGlobalSkillsJson] : []),
      ...(extSkillsJson && fs.existsSync(extSkillsJson) ? [extSkillsJson] : []),
    ];
    const builtinSkillNames =
      Array.isArray(mod.BUILTIN_SKILL_NAMES) && disabledSet && disabledSet.size > 0
        ? mod.BUILTIN_SKILL_NAMES.filter(
            (name) =>
              !disabledSet.has(`zenshi.skill.${name}`) &&
              !(name === "swarm" && disabledSet.has("zenshi.bundle.swarm")),
          )
        : undefined;
    return new mod.SkillLoader({
      cwd,
      homeDir,
      disabledSkillIds: disabledSet,
      globalDir,
      ...(globalConfigPaths.length > 0 ? { globalConfigPaths } : {}),
      ...(builtinSkillNames ? { builtinSkillNames } : {}),
    });
  } catch {
    return null;
  }
}

/**
 * Configuration options for {@link createAgentSession}.
 */
export interface CreateAgentSessionOptions {
  /** Workspace root directory (default: `process.cwd()`). */
  readonly cwd?: string;
  /** Optional home directory override for isolated testing of user memory/skills. */
  readonly homeDir?: string;
  /** Target model identifier or routing group (e.g. `"group/default"` or `"gpt-4o"`). */
  readonly model?: string;
  /** Optional routing group alias overriding `model`. */
  readonly group?: string;
  /** The supplied route is a server default, so a saved session choice takes precedence. */
  readonly inheritGroup?: boolean;
  /** Optional path to a durable `.jsonl` session file (opened if existing, else created). */
  readonly sessionFile?: string;
  /** Pre-constructed `SessionStore` (takes precedence over `sessionFile`). */
  readonly session?: SessionStore;
  /** Reject a conflicting store identity before activating tools or recording a selection. */
  readonly assertSessionIdentity?: (sessionId: string, filePath: string | null) => void;
  /** Optional extra directories searched by `session_search`. */
  readonly sessionSearchDirs?: readonly string[];
  /** Pre-constructed `@zenshi/ai` `SmartRouter`. */
  readonly router?: SmartRouter;
  /** Optional endpoints used to construct a `SmartRouter` automatically. */
  readonly endpoints?: readonly ModelEndpoint[];
  /** Per-account routing activity for SDK-managed routers. */
  readonly onApiKeyActivity?: (event: ApiKeyActivity) => void;
  /** Optional routing groups used alongside `endpoints`. */
  readonly groups?: readonly RoutingGroup[];
  /** Single-endpoint upstream base URL (falls back to env vars). */
  readonly baseUrl?: string;
  /** Single-endpoint upstream API key (falls back to env vars). */
  readonly apiKey?: string;
  /** Wire protocol dialect for single-endpoint configuration. */
  readonly protocol?: ProtocolDialect;
  /** Custom streaming function override (bypasses network when supplied). */
  readonly streamFn?: StreamGeneratorFn;
  /** Mount optional workspace `glob` and `grep` search tools (`@zenshi/bundle-search`). */
  readonly enableSearchTools?: boolean;
  /** Mount built-in multi-provider Web & Code Search tools (`web_search`, `code_search`, `web_fetch`). */
  readonly enableWebTools?: boolean;
  /** Optional Exa API key override (falls back to `EXA_API_KEY` or zero-key failover ring). */
  readonly exaApiKey?: string;
  /** Optional full web provider options override. */
  readonly webOptions?: CreateWebToolsOptions;
  /** Auto-discover and mount workspace `.zenshi/mcp.json` or `mcp_config.json` MCP servers. */
  readonly enableMcpTools?: boolean;
  /** Mount self-improving knowledge & workflow tools (`todo_list`, `session_search`, `memory`, `skill_manage`, `execute_workflow`). */
  readonly enableKnowledgeTools?: boolean;
  /** Enable proactive automatic curation of `USER.md` and `MEMORY.md` without confirmation prompts (default: `true`). */
  readonly autoMemory?: boolean;
  /** Optional preferred auxiliary endpoint ID for lightweight background memory curation. */
  readonly auxiliaryEndpointId?: string;
  /** Optional cooldown (ms) between periodic background memory reviews (default: 45_000). */
  readonly memoryReviewCooldownMs?: number;
  /** Auto-discover and inject budgeted rules (`AGENTS.md`, `.zenshi/rules/`) + Layer 1 skill index into static prefix. */
  readonly enableSkills?: boolean;
  /** Auto-discover and mount local `.ts`/`.mjs` plugins via `@zenshi/plugin-host`. */
  readonly enableLocalPlugins?: boolean;
  /** Additional local plugin directories configured by the user. */
  readonly localPluginDirs?: readonly string[];
  /** Auto-discover and run `.zenshi/hooks.json` lifecycle hooks (`SessionStart`, `PreToolUse`, `PostToolUse`, `Stop`). */
  readonly enableLifecycleHooks?: boolean;
  /** Enforce turn-end verification nudges after unverified code edits on normal turns (always enforced during `/goal`). */
  readonly verifyOnStop?: boolean;
  /** Persist `/goal` state to `.zenshi/goals/<sessionId>.json`. */
  readonly persistGoalState?: boolean;
  /** Mount high-autonomy orchestration tools (Subagents, Swarm, AskQuestion, Background Tasks, Browser). */
  readonly enableOrchestrationTools?: boolean;
  /** Optional trusted desktop bridge, available only on an independent main session. */
  readonly peerMessaging?: PeerBridge;
  /** Live subagent telemetry callback. */
  readonly onSubagentUpdate?: (snapshot: SubagentTelemetrySnapshot) => void;
  /** Bidirectional structured question callback (`ask_question`). */
  readonly onQuestionRequest?: QuestionInteractionCallback;
  /** Live background daemon task callback. */
  readonly onBackgroundTaskUpdate?: (task: BackgroundTaskSnapshot) => void;
  /** Live swarm directory mutation callback. */
  readonly onSwarmUpdate?: (cwd: string, dispatch?: SwarmDispatchState) => void;
  /** Bidirectional built-in browser interaction callback. */
  readonly onBrowserRequest?: BrowserInteractionCallback;
  /** Opt in to managed desktop actions. The host enforces live settings and approvals. */
  readonly onComputerRequest?: ComputerInteractionCallback;
  /** Live `todo_list` checklist mutation callback. */
  readonly onTodoUpdate?: (snapshot: TodoSnapshot) => void;
  /** Live standing `/goal` state mutation callback. */
  readonly onGoalUpdate?: (snapshot: StandingGoalSnapshot) => void;
  /** Live filesystem checkpoint commit callback. */
  readonly onCheckpointUpdate?: (checkpoints: readonly CheckpointSummary[]) => void;
  /** Optional scheduled task bridge powering `cronjob_manage`. */
  readonly cronBridge?: CronjobManagementBridge;
  /** Additional tools registered alongside the 4 core primitives. */
  readonly extraTools?: readonly CoreTool[];
  /** Pluggable `ToolGuard` hook (defaults to `local-trust`). */
  readonly toolGuard?: ToolGuard;
  /** Optional bidirectional approval gate (`"always-proceed"` | `"ask"` | `"read-only"`). */
  readonly approvalPolicy?: "always-proceed" | "ask" | "read-only";
  /** Full runtime sandbox & permission policy (workspace containment, network & command rules). */
  readonly executionPolicy?: ExecutionSandboxPolicy;
  /** Callback invoked when runtime execution policy transitions (e.g. `exit_plan_mode` switching `"plan"` -> `"accept-edits"`). */
  readonly onExecutionPolicyChanged?: (
    policy: ExecutionSandboxPolicy,
    context?: ExecutionPolicyChangedContext,
  ) => void;
  /** Optional capability/bundle IDs disabled by the user in Plugins manager. */
  readonly disabledCapabilities?: readonly string[];
  /** Optional managed extensions root (`skills/`, `plugins/`, `mcp.json`). */
  readonly extensionsDir?: string;
  /** Callback invoked when `approvalPolicy === "ask"` requires human confirmation. */
  readonly onApprovalRequest?: ToolApprovalCallback;
  /** Deterministic output truncation overrides. */
  readonly outputBudget?: OutputBudgetOptions;
  /** Static base system prompt override. */
  readonly basePrompt?: string;
  /** Static session-invariant repository instructions. */
  readonly staticInstructions?: string;
  readonly maxTurns?: number;
  readonly maxParallelWorkers?: number;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort;
  readonly persistentReasoning?: boolean;
  readonly subagentModel?: string;
  readonly swarmModel?: string;
  /** Stable local conversation ID from a trusted host. Defaults to the journal session ID. */
  readonly swarmOwnerId?: string;
  readonly subagentReasoningEffort?: ReasoningEffort;
  readonly contextWindow?: number;
  readonly reserveTokens?: number;
  readonly keepRecentTokens?: number;
  readonly autoCompact?: boolean;
  readonly compactionSummarizer?: CompactionSummarizer;
  readonly secretMasker?: SecretMasker;
  /** Optional retry policy (off / limited custom count / infinite). */
  readonly retryPolicy?: RetryPolicyConfig;
  /** Optional parent session ID when this session was spawned as a child/handoff session. */
  readonly parentSessionId?: string;
  /** Whether this session is running as a subagent. */
  readonly isSubagent?: boolean;
  /** Optional host callback delegating plugin-initiated `ctx.session.create()` calls. */
  readonly onPluginSessionCreate?: (options: {
    readonly cwd?: string;
    readonly groupId?: string;
    readonly model?: string;
    readonly reasoningEffort?: string;
    readonly initialPrompt?: string;
    readonly start?: boolean;
    readonly parentSessionId?: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
  }) => Promise<{ readonly ok: boolean; readonly sessionId?: string; readonly error?: string }>;
  readonly fetch?: typeof globalThis.fetch;
}

/** A host may have already read files and appended context after the authored prompt. */
interface FileMentionContext {
  readonly sourceLength: number;
  readonly handledPaths: readonly string[];
}

/**
 * Ergonomic embedded SDK session handle returned by {@link createAgentSession}.
 */
export interface AgentSessionHandle {
  readonly agent: ZenshiAgent;
  readonly session: SessionStore;
  readonly router?: SmartRouter;
  readonly telemetry?: RouteTelemetryBus;
  readonly sessionId: string;
  readonly cwd: string;
  prompt(
    text: string,
    options?: {
      readonly signal?: AbortSignal;
      readonly images?: readonly PromptImageInput[];
      readonly goalContext?: string;
      readonly queuedTurnIds?: readonly string[];
      readonly fileMentions?: FileMentionContext;
    },
  ): Promise<AgentRunSummary>;
  promptStream(
    text: string,
    options?: { readonly signal?: AbortSignal; readonly images?: readonly PromptImageInput[] },
  ): AsyncGenerator<AgentEvent, AgentRunSummary, void>;
  readonly isPeerTurnActive?: boolean;
  /** Trusted peer delivery bypasses all interactive prompt expansion. */
  promptPeer?(text: string, peer: PeerMessage): Promise<AgentRunSummary & { readonly peerResult?: string }>;
  /** Ask an ephemeral side-question (`/btw`) without mutating session history or interrupting an active turn. */
  askSideQuestion(question: string, options?: { readonly signal?: AbortSignal }): Promise<string>;
  steer(instruction: string, options?: SteerOptions): void;
  followUp(instruction: string, options?: QueuedTurnOptions): void;
  listQueuedTurns(): QueuedTurnsSnapshot;
  cancelQueuedTurn(target: CancelQueuedTurnTarget): boolean;
  replaceQueuedTurns(next: {
    readonly steering?: readonly string[];
    readonly followUp?: readonly string[];
  }): QueuedTurnsSnapshot;
  abort(swarm?: "pause" | "discard"): void;
  resumeSwarm(startCoordinator?: (run: () => Promise<AgentRunSummary>) => void): Promise<void>;
  discardPausedSwarm(): Promise<void>;
  captureSwarmSnapshot(sourceOwnerId: string): Promise<{ readonly ok: true; readonly scope?: string }>;
  waitForIdle(timeoutMs?: number): Promise<boolean>;
  resetTransientCooldowns(): void;
  runGoalCommand(command: string): Promise<{
    readonly ok: boolean;
    readonly handled: boolean;
    readonly message?: string;
    readonly goal: StandingGoalSnapshot;
  }>;
  fork(entryId: string | null): string | null;
  listBranches(): readonly BranchInfo[];
  getTree(): readonly SessionTreeNode[];
  compact(options?: Parameters<ZenshiAgent["compact"]>[0]): Promise<CompactionEntry | null>;
  setModel(
    model: string,
    meta?: { readonly provider?: string; readonly routingGroup?: string; readonly reason?: string },
  ): Promise<void>;
  listGroups(): readonly RoutingGroup[];
  setGroup(groupId: string): Promise<void>;
  setSubagentModel(model: string | undefined): void;
  setSwarmModel(model: string | undefined): void;
  updateSwarmMemberModels(updates: readonly SwarmMemberModelUpdate[]): Promise<void>;
  setSubagentReasoningEffort(effort: ReasoningEffort | undefined): void;
  reconfigureRouter(config: {
    readonly endpoints: readonly ModelEndpoint[];
    readonly groups: readonly RoutingGroup[];
    readonly activeGroupId?: string;
    readonly auxiliaryEndpointId?: string | null;
    readonly maxParallelWorkers?: number;
    readonly retryPolicy?: RetryPolicyConfig | null;
    readonly secretMasker?: SecretMasker | null;
  }): Promise<void>;
  getRouterHealth(): readonly import("@zenshi/ai").EndpointHealthSnapshot[];
  clearEndpointCooldown(endpointId: string): void;
  listSkills(): Promise<readonly SkillSummaryInfo[]>;
  reloadSkills(options?: {
    readonly disabledCapabilities?: readonly string[];
    readonly localPluginDirs?: readonly string[];
    readonly preserveMounted?: boolean;
    readonly refreshMcp?: boolean;
  }): Promise<readonly SkillSummaryInfo[]>;
  listPluginSettingsPages(): readonly Record<string, unknown>[];
  listPluginComposerActions(): readonly {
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
  listPluginUiSlots(): readonly Record<string, unknown>[];
  listPluginMascots(): readonly Record<string, unknown>[];
  invokePluginComposerAction(
    actionId: string,
    draft: {
      readonly text: string;
      readonly selectionStart: number;
      readonly selectionEnd: number;
      readonly selectedText: string;
      readonly sessionId?: string;
      readonly version?: number;
    },
  ): Promise<{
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
    readonly toast?: {
      readonly id?: string;
      readonly message: string;
      readonly status?: "info" | "success" | "warning" | "error" | "loading";
      readonly durationMs?: number;
      readonly dismissible?: boolean;
    };
  }>;
  callPluginRpc(
    pluginId: string,
    method: string,
    payload?: unknown,
  ): Promise<{ readonly ok: boolean; readonly result?: unknown; readonly error?: string }>;
  getPluginConfig(pluginId: string): Readonly<Record<string, unknown>>;
  setPluginConfig(
    pluginId: string,
    patch: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>>;
  expandSlashSkillPrompt(rawPrompt: string): Promise<{
    readonly matchedSkill?: string;
    readonly expandedPrompt: string;
  }>;
  listCheckpoints(): readonly CheckpointSummary[];
  previewRollback(options?: RollbackQueryOptions): RollbackPreviewResult;
  rollback(options?: RollbackQueryOptions): RollbackResult;
  undo(turns?: number): RollbackResult & { readonly leafId: string | null };
  getGoalSnapshot(): StandingGoalSnapshot;
  getTodoSnapshot(): TodoSnapshot;
  getContextBreakdown(): SessionContextBreakdown;
  getMcpStatus(): SessionMcpStatus;
  listMcpResources(
    server?: string,
  ): Promise<
    Array<{
      server: string;
      uri: string;
      name?: string;
      description?: string;
      mimeType?: string;
    }>
  >;
  readMcpResource(
    server: string,
    uri: string,
  ): Promise<{
    server: string;
    uri: string;
    content: string;
    mimeType?: string;
  }>;
  updateExecutionPolicy(policy: ExecutionSandboxPolicy): void;
  setVerifyOnStop(enabled: boolean): void;
  handleLoopCommand(args: string): string;
  listBackgroundTasks(): readonly BackgroundTaskSnapshot[];
  sendBackgroundTaskInput(taskId: string, input: string): boolean;
  killBackgroundTask(taskId: string): Promise<boolean>;
  subscribe(listener: AgentEventListener): () => void;
  getStats(): AgentSessionStats;
  close(): Promise<void>;
}

// Share quotas across independent sessions and hot router replacements in this engine.
const engineDispatch = new DispatchScheduler();

function inferDefaultRouter(
  options: CreateAgentSessionOptions,
  sharedTelemetry?: RouteTelemetryBus,
  onBeforeSendRequest?: BeforeSendRequestHook,
  onAfterRequestError?: AfterRequestErrorHook,
  onCompactBeforeRetry?: () => Promise<boolean>,
): {
  readonly router: SmartRouter;
  readonly pool?: AccountPool;
  readonly telemetry: RouteTelemetryBus;
  readonly defaultModel: string;
} {
  if (options.router) {
    const firstGroup = options.router.listGroups()[0]?.id;
    // Keep a known target when all endpoints are paused so the session can resume.
    const firstEp = options.router.listValidModelReferences().endpointIds[0] ??
      options.router.listEndpoints().find((ep) => ep.enabled !== false)?.id;
    return {
      router: options.router,
      telemetry: options.router.telemetry,
      defaultModel: options.group ?? options.model ?? firstGroup ?? firstEp ?? "default",
    };
  }

  const telemetry = sharedTelemetry ?? new RouteTelemetryBus();

  if (options.endpoints !== undefined || (options.group ?? options.model)?.startsWith("model/")) {
    // An empty catalog or unknown pin must never activate an environment-backed endpoint.
    const endpoints = options.endpoints ?? [];
    const groups: RoutingGroup[] =
      options.groups && options.groups.length > 0
        ? [...options.groups]
        : [
            {
              id: options.group ?? "group/default",
              strategy: "smart",
              endpointIds: endpoints.map((ep) => ep.id),
            },
          ];
    const pool = new AccountPool({
      endpoints, groups, scheduler: engineDispatch,
      onApiKeyActivity: options.onApiKeyActivity,
    });
    const router = new SmartRouter({
      pool,
      telemetry,
      defaultGroupId: groups[0]?.id,
      ...(options.retryPolicy !== undefined ? { retryPolicy: options.retryPolicy } : {}),
      ...(options.secretMasker !== undefined ? { secretMasker: options.secretMasker } : {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(onBeforeSendRequest !== undefined ? { onBeforeSendRequest } : {}),
      ...(onAfterRequestError !== undefined ? { onAfterRequestError } : {}),
      ...(onCompactBeforeRetry !== undefined ? { onCompactBeforeRetry } : {}),
    });
    return {
      router,
      pool,
      telemetry,
      defaultModel: options.group ?? options.model ?? groups[0]!.id,
    };
  }

  const envProtocol = process.env["ZENSHI_PROTOCOL"] as ProtocolDialect | undefined;
  const protocol: ProtocolDialect =
    options.protocol ??
    envProtocol ??
    (process.env["ANTHROPIC_API_KEY"] && !process.env["OPENAI_API_KEY"]
      ? "anthropic-messages"
      : process.env["GEMINI_API_KEY"] && !process.env["OPENAI_API_KEY"]
        ? "gemini"
        : "openai-chat");

  const defaultBaseUrl =
    protocol === "anthropic-messages"
      ? (process.env["ANTHROPIC_BASE_URL"] ?? "https://api.anthropic.com")
      : protocol === "gemini"
        ? (process.env["GEMINI_BASE_URL"] ?? "https://generativelanguage.googleapis.com")
        : (process.env["OPENAI_BASE_URL"] ?? "https://api.openai.com");

  const baseUrl = options.baseUrl ?? process.env["ZENSHI_BASE_URL"] ?? defaultBaseUrl;
  const apiKey =
    options.apiKey ??
    process.env["ZENSHI_API_KEY"] ??
    (protocol === "anthropic-messages"
      ? process.env["ANTHROPIC_API_KEY"]
      : protocol === "gemini"
        ? process.env["GEMINI_API_KEY"]
        : process.env["OPENAI_API_KEY"]);

  const concreteModel =
    options.model ??
    process.env["ZENSHI_MODEL"] ??
    (protocol === "anthropic-messages"
      ? "claude-sonnet-4-5"
      : protocol === "gemini"
        ? "gemini-2.5-pro"
        : "gpt-4o");

  const groupId = options.group ?? "group/default";
  const endpoint: ModelEndpoint = {
    id: "default-primary",
    dialect: protocol,
    baseUrl,
    model: concreteModel,
    ...(apiKey !== undefined ? { apiKey } : {}),
    tier: "flagship",
    priority: 1,
  };

  const pool = new AccountPool({
    scheduler: engineDispatch,
    onApiKeyActivity: options.onApiKeyActivity,
    endpoints: [endpoint],
    groups: [
      {
        id: groupId,
        strategy: "sequential",
        endpointIds: [endpoint.id],
        description: "Default configured model group",
      },
    ],
  });

  const router = new SmartRouter({
    pool,
    telemetry,
    defaultGroupId: groupId,
    ...(options.retryPolicy !== undefined ? { retryPolicy: options.retryPolicy } : {}),
    ...(options.secretMasker !== undefined ? { secretMasker: options.secretMasker } : {}),
    ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
    ...(onBeforeSendRequest !== undefined ? { onBeforeSendRequest } : {}),
    ...(onAfterRequestError !== undefined ? { onAfterRequestError } : {}),
    ...(onCompactBeforeRetry !== undefined ? { onCompactBeforeRetry } : {}),
  });

  return { router, pool, telemetry, defaultModel: options.group ?? groupId };
}

const CATASTROPHIC_SHELL_RE =
  /(?:^|[;&|]\s*)(?:rm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(?:\s|$)|format\s+[a-zA-Z]:|mkfs(?:\.[a-z0-9]+)?\s+|dd\s+if=.*of=\/dev\/(?:sd|nvme|disk)|:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;)/i;

const NETWORK_SHELL_RE =
  /(?:^|[;&|]\s*)(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|ssh|scp|sftp|nc|ncat|telnet)\b/i;

const PROTECTED_WORKSPACE_SUBPATHS = [".git/hooks", ".git\\hooks"];

function extractBashApprovalScope(command: string): string {
  const firstSegment = (command.split(/&&|\|\||[;|]/)[0] ?? command).trim();
  const tokens = firstSegment.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "bash";
  const exe = path.basename(tokens[0]!).replace(/\.(?:exe|cmd|bat|ps1)$/i, "").toLowerCase();
  const multiWordRunners = new Set(["git", "npm", "pnpm", "yarn", "bun", "cargo", "go", "python", "node", "npx", "dotnet"]);
  if (multiWordRunners.has(exe) && tokens[1] && !tokens[1].startsWith("-")) {
    return `${exe} ${tokens[1]}`;
  }
  return exe;
}

function isPathInsideWorkspace(candidatePath: string, workspaceRoot: string): boolean {
  try {
    const canonRoot = fs.existsSync(workspaceRoot)
      ? fs.realpathSync.native(workspaceRoot)
      : path.resolve(workspaceRoot);
    const resolvedTarget = path.resolve(workspaceRoot, candidatePath);
    let probe = resolvedTarget;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const canonExisting = fs.existsSync(probe) ? fs.realpathSync.native(probe) : probe;
    const rel = path.relative(canonRoot, canonExisting);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  } catch {
    return false;
  }
}

function globPatternToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  const wildcarded = escaped.replace(/\*/g, "[\\s\\S]*").replace(/\?/g, "[\\s\\S]");
  return new RegExp(`^${wildcarded}$`, "i");
}

function extractOutsideWorkspaceShellPath(command: string, workspaceRoot: string): string | null {
  // Strip http(s):// URLs first so URL paths are never mistaken for POSIX filesystem paths
  const scrubbed = command.replace(/https?:\/\/[^\s"'`;|&)]+/gi, " ");
  const candidates = new Set<string>();

  // 0. Windows / SMB UNC network paths: \\server\share or //server/share
  const uncRe = /(?:^|[\s"'=(,])(\\\\[^\s"'`;|&<>()]+|\/\/[A-Za-z0-9_.-]+\/[^\s"'`;|&<>()]+)/g;
  for (const m of scrubbed.matchAll(uncRe)) {
    if (m[1]) return m[1];
  }

  // 1. Windows drive-letter paths: C:\foo\bar or D:/foo/bar
  const winDriveRe = /\b[A-Za-z]:[\\/][^\s"'`;|&<>()]+/g;
  for (const m of scrubbed.matchAll(winDriveRe)) {
    if (m[0]) candidates.add(m[0]);
  }

  // 2. Parent directory traversal tokens: .. or ../foo or ..\foo
  const parentTraversalRe = /(?:^|[\s"'=(,])(\.\.(?:[\\/][^\s"'`;|&<>()]*)?)(?=$|[\s"');|&,])/g;
  for (const m of scrubbed.matchAll(parentTraversalRe)) {
    if (m[1]) candidates.add(m[1]);
  }

  // 3. Home-relative paths: ~/foo or ~\foo
  const tildeRe = /(?:^|[\s"'=(,])(~[\\/][^\s"'`;|&<>()]*)/g;
  for (const m of scrubbed.matchAll(tildeRe)) {
    if (m[1]) candidates.add(path.join(os.homedir(), m[1].slice(2)));
  }

  // 4. Multi-segment POSIX absolute paths (/etc/passwd, /tmp/foo, /Users/...) excluding /dev/null
  const posixAbsRe = /(?:^|[\s"'=(,])(\/(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]*)/g;
  for (const m of scrubbed.matchAll(posixAbsRe)) {
    const p = m[1];
    if (p && p !== "/dev/null" && !p.startsWith("/dev/fd/")) {
      candidates.add(p);
    }
  }

  for (const cand of candidates) {
    if (!isPathInsideWorkspace(cand, workspaceRoot)) {
      return cand;
    }
  }
  return null;
}

function matchesCommandPattern(command: string, patterns: readonly string[] | undefined): string | null {
  if (!patterns || patterns.length === 0) return null;
  const trimmed = command.trim();
  const lowered = trimmed.toLowerCase();
  const segments = trimmed
    .split(/&&|\|\||[;|\r\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const raw of patterns) {
    const pat = raw.trim();
    if (!pat) continue;
    if (pat.includes("*") || pat.includes("?")) {
      const rx = globPatternToRegExp(pat);
      if (rx.test(trimmed) || segments.some((seg) => rx.test(seg))) {
        return raw;
      }
      continue;
    }
    const lowPat = pat.toLowerCase();
    if (
      lowered === lowPat ||
      lowered.startsWith(`${lowPat} `) ||
      lowered.includes(lowPat) ||
      segments.some((seg) => {
        const ls = seg.toLowerCase();
        return ls === lowPat || ls.startsWith(`${lowPat} `);
      })
    ) {
      return raw;
    }
  }
  return null;
}

function isMutatingToolInvocation(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): boolean {
  if (
    toolName === "write" ||
    toolName === "edit" ||
    toolName === "notebook_edit" ||
    toolName === "bash"
  ) {
    return true;
  }
  if (toolName === "memory") {
    if (Array.isArray(args["operations"]) && args["operations"].length > 0) {
      return true;
    }
    const act = typeof args["action"] === "string" ? args["action"] : "read";
    return act !== "read" && act !== "list" && act !== "get";
  }
  if (toolName === "skill_manage" || toolName === "cronjob_manage") {
    return args["action"] !== "list" && args["action"] !== "get" && args["action"] !== "view";
  }
  if (toolName === "computer") {
    return !["list_apps", "list_windows", "get_window", "get_window_state"].includes(String(args["action"]));
  }
  if (toolName === "browser") {
    const act = typeof args["action"] === "string" ? args["action"] : "";
    return act === "click" || act === "fill" || act === "press";
  }
  return false;
}

function isInternetToolInvocation(
  toolName: string,
  args: Readonly<Record<string, unknown>>,
): boolean {
  if (toolName === "web_search" || toolName === "code_search" || toolName === "web_fetch") {
    return true;
  }
  if (toolName === "browser" && typeof args["url"] === "string") {
    const u = args["url"].trim().toLowerCase();
    return (
      !u.startsWith("about:") &&
      !u.startsWith("http://localhost") &&
      !u.startsWith("http://127.0.0.1") &&
      !u.startsWith("https://localhost") &&
      !u.startsWith("https://127.0.0.1")
    );
  }
  if (toolName === "bash" && typeof args["command"] === "string") {
    return NETWORK_SHELL_RE.test(args["command"]);
  }
  return false;
}

function matchesPathRule(
  resolvedPath: string,
  rawPath: string,
  patterns: readonly string[] | undefined,
): string | null {
  if (!patterns || patterns.length === 0) {
    return null;
  }
  const resolvedNorm = resolvedPath.replace(/\\/g, "/");
  const rawNorm = rawPath.replace(/\\/g, "/");
  const baseName = path.posix.basename(resolvedNorm);
  for (const rawPat of patterns) {
    const clean = rawPat.trim().replace(/\\/g, "/");
    if (!clean) continue;
    if (clean.includes("*") || clean.includes("?")) {
      const rx = globPatternToRegExp(clean);
      if (rx.test(resolvedNorm) || rx.test(rawNorm) || rx.test(baseName)) {
        return rawPat;
      }
      continue;
    }
    const lowPat = clean.toLowerCase();
    if (
      resolvedNorm.toLowerCase().includes(lowPat) ||
      rawNorm.toLowerCase().includes(lowPat)
    ) {
      return rawPat;
    }
  }
  return null;
}

function createRuntimeExecutionGuard(opts: {
  readonly sessionId: string;
  readonly workspaceRoot: string;
  readonly legacyApprovalPolicy?: "always-proceed" | "ask" | "read-only";
  readonly getExecutionPolicy: () => ExecutionSandboxPolicy | undefined;
  readonly getAutoMemory?: () => boolean;
  readonly hasDesktopInputGuard?: boolean;
  readonly onApprovalRequest?: ToolApprovalCallback;
}): ToolGuard {
  const sessionApprovedScopes = new Set<string>();

  const askHuman = async (
    ctx: Parameters<NonNullable<ToolGuard["beforeToolCall"]>>[0],
    reason: string,
    scopeKey: string,
    scopeLabel: string,
  ): Promise<{ readonly allowed: boolean; readonly reason?: string }> => {
    if (sessionApprovedScopes.has(scopeKey)) {
      return { allowed: true };
    }
    if (!opts.onApprovalRequest) {
      return {
        allowed: false,
        reason: `${reason} (approval required, no approval handler connected).`,
      };
    }
    const previewDiff = buildPreApplyUnifiedDiff(ctx.cwd, ctx.toolName, ctx.args);
    const decision = await opts.onApprovalRequest({
      requestId: `apr_${ctx.toolCallId}`,
      sessionId: opts.sessionId,
      toolCallId: ctx.toolCallId,
      toolName: ctx.toolName,
      args: ctx.args,
      cwd: ctx.cwd,
      reason,
      ...(previewDiff !== undefined ? { previewDiff } : {}),
      approvalScopeLabel: scopeLabel,
    });
    if (decision === "acceptForSession") {
      sessionApprovedScopes.add(scopeKey);
      return { allowed: true };
    }
    if (decision === "accept") {
      return { allowed: true };
    }
    return {
      allowed: false,
      reason: `User declined execution of "${ctx.toolName}".`,
    };
  };

  return {
    name: "runtime-execution-and-sandbox-policy",
    async beforeToolCall(ctx) {
      const execPolicy = opts.getExecutionPolicy();
      const legacy = opts.legacyApprovalPolicy;
      const mode =
        legacy === "read-only"
          ? "read-only"
          : execPolicy?.policy ??
            (legacy === "ask" ? "request-review" : "always-proceed");

      const mutating = isMutatingToolInvocation(ctx.toolName, ctx.args);
      if (mode === "read-only" && mutating) {
        return {
          action: "deny",
          reason: `Tool "${ctx.toolName}" blocked because session policy is read-only.`,
        };
      }

      // 1. Always enforce catastrophic & explicit denylists (commands, paths, URLs, MCP tools)
      if (ctx.toolName === "bash" && typeof ctx.args["command"] === "string") {
        const cmd = ctx.args["command"];
        if (CATASTROPHIC_SHELL_RE.test(cmd)) {
          return {
            action: "deny",
            reason: "Blocked catastrophic destructive shell command by safety guard.",
          };
        }
        const deniedMatch = matchesCommandPattern(cmd, execPolicy?.commandDenylist);
        if (deniedMatch) {
          return {
            action: "deny",
            reason: `Command blocked by execution denylist pattern "${deniedMatch}".`,
          };
        }
      }

      if (ctx.toolName.startsWith("mcp__") || ctx.toolName.includes(":")) {
        const deniedMcp = matchesCommandPattern(ctx.toolName, execPolicy?.mcpDenylist);
        if (deniedMcp) {
          return {
            action: "deny",
            reason: `MCP tool "${ctx.toolName}" blocked by MCP denylist rule "${deniedMcp}".`,
          };
        }
      }

      const urlCandidate =
        typeof ctx.args["url"] === "string"
          ? ctx.args["url"]
          : typeof ctx.args["uri"] === "string"
            ? ctx.args["uri"]
            : undefined;
      if (urlCandidate) {
        const deniedUrl = matchesCommandPattern(urlCandidate, execPolicy?.urlDenylist);
        if (deniedUrl) {
          return {
            action: "deny",
            reason: `URL "${urlCandidate}" blocked by network denylist rule "${deniedUrl}".`,
          };
        }
      }

      const pathKeys = ["path", "filePath", "targetPath", "notebook_path", "dir", "cwd"];
      for (const key of pathKeys) {
        const val = ctx.args[key];
        if (typeof val === "string" && val.trim().length > 0) {
          const resolvedCandidate = path.resolve(ctx.cwd, val);
          const deniedPath = matchesPathRule(resolvedCandidate, val, execPolicy?.pathDenylist);
          if (deniedPath) {
            return {
              action: "deny",
              reason: `Path "${val}" blocked by file access denylist rule "${deniedPath}".`,
            };
          }
        }
      }

      // Turbo (`always-proceed`): unrestricted execution without human approval prompts,
      // while still respecting explicit `"deny"` boundaries if the user explicitly configured deny.
      if (mode === "always-proceed") {
        if (execPolicy?.nonWorkspaceFileAccess === "deny") {
          if (ctx.toolName === "bash" && typeof ctx.args["command"] === "string") {
            const externalShellPath = extractOutsideWorkspaceShellPath(
              ctx.args["command"],
              opts.workspaceRoot,
            );
            if (externalShellPath) {
              return {
                action: "deny",
                reason: `Shell command references path "${externalShellPath}" outside workspace root "${opts.workspaceRoot}" (blocked by non-workspace file policy).`,
              };
            }
          }
          for (const key of pathKeys) {
            const val = ctx.args[key];
            if (typeof val === "string" && val.trim().length > 0) {
              if (!isPathInsideWorkspace(val, opts.workspaceRoot)) {
                return {
                  action: "deny",
                  reason: `Path "${val}" lies outside workspace root "${opts.workspaceRoot}" (blocked by non-workspace file policy).`,
                };
              }
            }
          }
        }
        if (execPolicy?.internetPolicy === "deny" && isInternetToolInvocation(ctx.toolName, ctx.args)) {
          return {
            action: "deny",
            reason: `Outbound network access via "${ctx.toolName}" is blocked by internetPolicy=deny.`,
          };
        }
        return { action: "allow" };
      }

      // 2. Enforce workspace path boundary (`nonWorkspaceFileAccess` & `proceed-in-sandbox`)
      if (ctx.toolName === "bash" && typeof ctx.args["command"] === "string") {
        const fileAccess =
          mode === "proceed-in-sandbox" || mode === "strict"
            ? (execPolicy?.nonWorkspaceFileAccess === "allow"
                ? "ask"
                : (execPolicy?.nonWorkspaceFileAccess ?? "deny"))
            : (execPolicy?.nonWorkspaceFileAccess ?? "allow");
        if (fileAccess === "deny" || fileAccess === "ask") {
          const externalShellPath = extractOutsideWorkspaceShellPath(
            ctx.args["command"],
            opts.workspaceRoot,
          );
          if (
            externalShellPath &&
            !matchesPathRule(
              path.resolve(ctx.cwd, externalShellPath),
              externalShellPath,
              execPolicy?.pathAllowlist,
            )
          ) {
            if (fileAccess === "deny") {
              return {
                action: "deny",
                reason: `Shell command references path "${externalShellPath}" outside workspace root "${opts.workspaceRoot}" (blocked by non-workspace file policy).`,
              };
            }
            const res = await askHuman(
              ctx,
              `Allow shell command accessing path outside workspace (${externalShellPath})`,
              `extshell:${externalShellPath}`,
              `bash outside workspace`,
            );
            if (!res.allowed) {
              return { action: "deny", ...(res.reason ? { reason: res.reason } : {}) };
            }
          }
        }
      }

      for (const key of pathKeys) {
        const val = ctx.args[key];
        if (typeof val === "string" && val.trim().length > 0) {
          const explicitlyAllowedPath = Boolean(
            matchesPathRule(path.resolve(ctx.cwd, val), val, execPolicy?.pathAllowlist),
          );
          const inside = explicitlyAllowedPath || isPathInsideWorkspace(val, opts.workspaceRoot);
          if (!inside) {
            const fileAccess =
              mode === "proceed-in-sandbox" || mode === "strict"
                ? (execPolicy?.nonWorkspaceFileAccess === "allow" ? "ask" : (execPolicy?.nonWorkspaceFileAccess ?? "deny"))
                : (execPolicy?.nonWorkspaceFileAccess ?? "allow");
            if (fileAccess === "deny") {
              return {
                action: "deny",
                reason: `Path "${val}" lies outside workspace root "${opts.workspaceRoot}" (blocked by non-workspace file policy).`,
              };
            }
            if (fileAccess === "ask") {
              const res = await askHuman(
                ctx,
                `Allow ${ctx.toolName} outside workspace (${val})`,
                `extpath:${ctx.toolName}:${path.dirname(path.resolve(ctx.cwd, val))}`,
                `${ctx.toolName} outside workspace`,
              );
              if (!res.allowed) {
                return { action: "deny", ...(res.reason ? { reason: res.reason } : {}) };
              }
            }
          } else if (
            (ctx.toolName === "write" || ctx.toolName === "edit") &&
            (mode === "proceed-in-sandbox" || mode === "strict")
          ) {
            const norm = path.relative(opts.workspaceRoot, path.resolve(opts.workspaceRoot, val));
            if (PROTECTED_WORKSPACE_SUBPATHS.some((sub) => norm.startsWith(sub))) {
              return {
                action: "deny",
                reason: `Modification of protected git hook path "${val}" is blocked in ${mode} mode.`,
              };
            }
          }
        }
      }

      // 3. Enforce outbound internet policy (`internetPolicy` + `urlAllowlist`)
      if (isInternetToolInvocation(ctx.toolName, ctx.args)) {
        const explicitlyAllowedUrl =
          urlCandidate !== undefined &&
          Boolean(matchesCommandPattern(urlCandidate, execPolicy?.urlAllowlist));
        if (!explicitlyAllowedUrl) {
          const netPolicy = execPolicy?.internetPolicy ?? "allow";
          if (netPolicy === "deny") {
            return {
              action: "deny",
              reason: `Outbound network access via "${ctx.toolName}" is blocked by internetPolicy=deny.`,
            };
          }
          if (netPolicy === "ask") {
            const res = await askHuman(
              ctx,
              `Allow network request via ${ctx.toolName}`,
              `net:${ctx.toolName}`,
              `network:${ctx.toolName}`,
            );
            if (!res.allowed) {
              return { action: "deny", ...(res.reason ? { reason: res.reason } : {}) };
            }
          }
        }
      }

      // 4. Sandbox isolation mode (`proceed-in-sandbox`): enforced via process-isolated `toolContextProvider` envOverrides
      // (no brittle shell command-prefix mutation)

      // 5. Interactive review modes (`request-review`, `strict`, and `accept-edits`)
      if (
        ctx.toolName === "memory" &&
        mode !== "strict" &&
        (opts.getAutoMemory ? opts.getAutoMemory() : true)
      ) {
        return { action: "allow" };
      }
      if (
        mode === "accept-edits" &&
        (ctx.toolName === "write" || ctx.toolName === "edit" || ctx.toolName === "notebook_edit")
      ) {
        // Workspace containment & protected .git/hooks were already verified in Step 2 above;
        // `accept-edits` auto-approves file edits while still prompting for mutating shell/MCP commands below.
        return { action: "allow" };
      }
      if ((mode === "request-review" || mode === "strict" || mode === "accept-edits") && mutating) {
        if (ctx.toolName === "bash" && typeof ctx.args["command"] === "string") {
          const cmd = ctx.args["command"];
          // The final desktop guard asks once for the exact command, including any hook edits.
          if (opts.hasDesktopInputGuard && isExternalDesktopInput(cmd)) return { action: "allow" };
          const allowedMatch = matchesCommandPattern(cmd, execPolicy?.commandAllowlist);
          if (allowedMatch) {
            return { action: "allow" };
          }
          const bashScope = extractBashApprovalScope(cmd);
          const res = await askHuman(
            ctx,
            `Approve shell command (${bashScope}) in ${ctx.cwd}`,
            `bash:${bashScope}`,
            `bash:${bashScope}`,
          );
          return res.allowed
            ? { action: "allow" }
            : { action: "deny", ...(res.reason ? { reason: res.reason } : {}) };
        }

        if ((ctx.toolName.startsWith("mcp__") || ctx.toolName.includes(":")) &&
            matchesCommandPattern(ctx.toolName, execPolicy?.mcpAllowlist)) {
          return { action: "allow" };
        }
        const scopeKey = `tool:${ctx.toolName}`;
        const res = await askHuman(
          ctx,
          `Approve ${ctx.toolName} execution in ${ctx.cwd}`,
          scopeKey,
          ctx.toolName,
        );
        return res.allowed
          ? { action: "allow" }
          : { action: "deny", ...(res.reason ? { reason: res.reason } : {}) };
      }

      return { action: "allow" };
    },
  };
}

const MENTION_TOKEN_RE =
  /(?<=^|[\s(\[{"'`,;!?，。；：！？、》」』】）”’\u4e00-\u9fff])@([^\s@，。；：！？、》」』】）”’]+)/gu;
const RESERVED_MENTION_PREFIX_RE = /^(?:terminal|conversation|thread|rule|mcp):/i;
const UNAMBIGUOUS_TRAILING_PUNCT_RE = /[,;!?，。；：！？、》」』】）”’"'`]+$/u;

function stripTrailingMentionPunctuation(raw: string): string {
  let token = raw.trim();
  while (token.length > 0) {
    const prev = token;
    token = token.replace(UNAMBIGUOUS_TRAILING_PUNCT_RE, "");
    if (token.endsWith(")")) {
      const opens = (token.match(/\(/g) ?? []).length;
      const closes = (token.match(/\)/g) ?? []).length;
      if (closes > opens) {
        token = token.slice(0, -1);
      }
    } else if (token.endsWith("]")) {
      const opens = (token.match(/\[/g) ?? []).length;
      const closes = (token.match(/\]/g) ?? []).length;
      if (closes > opens) {
        token = token.slice(0, -1);
      }
    }
    if (token === prev) break;
  }
  return token;
}

const MCP_MENTION_RE = /(?<=^|[\s([{"'])@mcp:([A-Za-z0-9_.-]+)[:/]([^\s)\]}"']+)/g;

function extractMcpResourceMentions(
  rawPrompt: string,
): Array<{ readonly server: string; readonly uri: string }> {
  if (!rawPrompt.includes("@mcp:")) return [];
  const out: Array<{ readonly server: string; readonly uri: string }> = [];
  const seen = new Set<string>();
  MCP_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MCP_MENTION_RE.exec(rawPrompt)) !== null) {
    if (out.length >= 3) break;
    const server = match[1]?.trim() ?? "";
    const uri = (match[2]?.trim() ?? "").replace(/[.,;!?]+$/, "");
    if (!server || !uri) continue;
    const key = `${server}:${uri}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ server, uri });
  }
  return out;
}

export function hydrateWorkspaceMentions(rawPrompt: string, workspaceRoot: string, handledPaths: readonly string[] = []): string {
  if (!rawPrompt.includes("@")) return rawPrompt;
  const blocks: string[] = [];
  const seen = new Set(handledPaths.map((rel) => path.resolve(workspaceRoot, rel)));
  let match: RegExpExecArray | null;
  MENTION_TOKEN_RE.lastIndex = 0;

  while ((match = MENTION_TOKEN_RE.exec(rawPrompt)) !== null) {
    if (handledPaths.length + blocks.length >= 5) break;
    const rawMatched = match[1];
    if (!rawMatched) continue;
    const cleaned = stripTrailingMentionPunctuation(rawMatched);
    if (!cleaned || cleaned.includes("://") || RESERVED_MENTION_PREFIX_RE.test(cleaned)) {
      continue;
    }
    const [rawRelPart, rangePart] = cleaned.split("#");
    if (!rawRelPart) continue;
    const relPart = rawRelPart.replace(/:\d+(?:-\d+)?$/, "");
    let candidate = path.resolve(workspaceRoot, relPart);
    if (seen.has(candidate) || !isPathInsideWorkspace(candidate, workspaceRoot)) continue;
    if (!fs.existsSync(candidate) && relPart.endsWith(".")) {
      const trimmedDot = relPart.replace(/\.+$/, "");
      if (trimmedDot) {
        const dotCandidate = path.resolve(workspaceRoot, trimmedDot);
        if (isPathInsideWorkspace(dotCandidate, workspaceRoot) && fs.existsSync(dotCandidate)) {
          candidate = dotCandidate;
        }
      }
    }
    if (seen.has(candidate) || !fs.existsSync(candidate)) continue;

    try {
      const stat = fs.statSync(candidate);
      seen.add(candidate);
      const displayRel = path.relative(workspaceRoot, candidate).replace(/\\/g, "/") || path.basename(candidate);

      if (stat.isDirectory()) {
        const entries = fs
          .readdirSync(candidate, { withFileTypes: true })
          .slice(0, 60)
          .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
        blocks.push(`[Referenced Directory @${displayRel}/]\n${entries.join(", ")}`);
      } else if (stat.isFile() && stat.size <= 256 * 1024) {
        const text = fs.readFileSync(candidate, "utf8");
        const lines = text.split(/\r?\n/);
        let slice = lines;
        let rangeLabel = "";
        if (rangePart) {
          const rm = /^L(\d+)(?:-L?(\d+))?$/i.exec(rangePart);
          if (rm && rm[1]) {
            const start = Math.max(1, Number.parseInt(rm[1], 10));
            const end = rm[2] ? Math.max(start, Number.parseInt(rm[2], 10)) : start + 80;
            slice = lines.slice(start - 1, end);
            rangeLabel = ` (lines ${start}-${Math.min(lines.length, end)})`;
          }
        }
        const snippet = slice.join("\n").slice(0, 20_000);
        blocks.push(`[Referenced File @${displayRel}${rangeLabel}]\n\`\`\`\n${snippet}\n\`\`\``);
      }
    } catch {
      // Ignore unreadable mention target cleanly
    }
  }

  return blocks.length > 0 ? `${rawPrompt}\n\n${blocks.join("\n\n")}` : rawPrompt;
}

/**
 * Create a fully wired Zenshi agent session ready for programmatic use
 * (Embedded SDK) or as the backing engine for CLI TUI / Print / JSON / App-Server / ACP.
 */
export async function createAgentSession(
  options: CreateAgentSessionOptions = {},
): Promise<AgentSessionHandle> {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const homeDir = options.homeDir ?? os.homedir();

  let session: SessionStore;
  let resolvedSessionDir: string | undefined;
  if (options.session) {
    session = options.session;
  } else if (options.sessionFile) {
    const resolvedFile = path.resolve(cwd, options.sessionFile);
    resolvedSessionDir = path.dirname(resolvedFile);
    if (fs.existsSync(resolvedFile)) {
      session = await SessionStore.open(resolvedFile);
    } else {
      session = await SessionStore.create({ filePath: resolvedFile, cwd });
    }
  } else {
    session = SessionStore.inMemory({ cwd });
  }

  const sessionId = session.getHeader().sessionId;
  options.assertSessionIdentity?.(sessionId, session.getFilePath());
  const peers = options.peerMessaging && !options.isSubagent && !options.parentSessionId && !session.getHeader().parentSessionId
    ? new PeerMessaging(options.peerMessaging)
    : undefined;
  let activeRouter: SmartRouter | undefined;
  let sharedTelemetry: RouteTelemetryBus | undefined;
  let activeModel: string;

  let pluginHostHandle: LoadedPluginHostAdapter | null = null;
  let activeRetryPolicy: RetryPolicyConfig | undefined = options.retryPolicy;
  let totalModelCalls = 0;
  const modelCallsByProvider: Record<string, number> = {};
  let lastResolvedProviderId: string | undefined;
  const subagentSnapshots = new Map<string, SubagentTelemetrySnapshot>();

  const recordModelCall = (providerKey: string): void => {
    const cleanKey = providerKey.trim() || "default";
    lastResolvedProviderId = cleanKey;
    totalModelCalls += 1;
    modelCallsByProvider[cleanKey] = (modelCallsByProvider[cleanKey] ?? 0) + 1;
  };

  let agentCompactorRef:
    | ((opts?: {
        readonly customInstructions?: string;
        readonly allowFullCompaction?: boolean;
      }) => Promise<CompactionEntry | null>)
    | null = null;

  const dispatchBeforeSendRequest: BeforeSendRequestHook = async (ctx) => {
    recordModelCall(ctx.endpointId || ctx.providerId || ctx.model);
    if (!pluginHostHandle) return undefined;
    const res = await pluginHostHandle
      .emitPluginHook(
        "request:beforeSend",
        {
          providerId: ctx.providerId,
          endpointId: ctx.endpointId,
          groupId: ctx.groupId,
          model: ctx.model,
          protocol: ctx.protocol,
          url: ctx.url,
          headers: ctx.headers,
          body: ctx.body,
          sessionId: ctx.sessionId ?? sessionId,
          attempt: ctx.attempt,
        },
        ctx.signal,
      )
      .catch(() => undefined);
    if (!res) return undefined;
    return {
      ...(res.cancelled ? { cancel: true, ...(res.cancelReason ? { reason: res.cancelReason } : {}) } : {}),
      ...(res.body !== undefined ? { body: res.body } : {}),
      ...(res.headers !== undefined ? { headers: res.headers } : {}),
      ...(res.url !== undefined ? { url: res.url } : {}),
    };
  };

  const dispatchAfterRequestError: AfterRequestErrorHook = async (ctx) => {
    if (!pluginHostHandle) return undefined;
    const res = await pluginHostHandle
      .emitPluginHook(
        "request:afterError",
        {
          providerId: ctx.providerId,
          endpointId: ctx.endpointId,
          groupId: ctx.groupId,
          model: ctx.model,
          protocol: ctx.protocol,
          ...(ctx.statusCode !== undefined ? { statusCode: ctx.statusCode } : {}),
          errorCode: ctx.errorCode,
          message: ctx.message,
          retryable: ctx.retryable,
          attempt: ctx.attempt,
          maxRetries: ctx.maxRetries,
          sessionId: ctx.sessionId ?? sessionId,
        },
        ctx.signal,
      )
      .catch(() => undefined);
    if (!res) return undefined;
    const errorAction =
      res.action === "retry" || res.action === "abort" || res.action === "default"
        ? res.action
        : undefined;
    return {
      ...(errorAction !== undefined ? { action: errorAction } : {}),
      ...(res.delayMs !== undefined ? { delayMs: res.delayMs } : {}),
      ...(res.compactFirst !== undefined ? { compactFirst: res.compactFirst } : {}),
      ...(res.reason !== undefined ? { reason: res.reason } : {}),
    };
  };

  const compactBeforeRetry = async (): Promise<boolean> => {
    if (!agentCompactorRef) return false;
    try {
      const entry = await agentCompactorRef({ allowFullCompaction: true });
      return entry !== null;
    } catch {
      return false;
    }
  };

  if (options.streamFn && !options.router && !options.endpoints) {
    activeModel = options.group ?? options.model ?? "custom";
  } else {
    const built = inferDefaultRouter(
      options,
      undefined,
      dispatchBeforeSendRequest,
      dispatchAfterRequestError,
      compactBeforeRetry,
    );
    activeRouter = built.router;
    sharedTelemetry = built.telemetry;
    activeModel = built.defaultModel;
  }

  // Assistant message models are resolved nodes, not choices. Older sessions can
  // contain a global refresh after a user pick, so only restore explicit changes.
  const savedChoice = session.getBranch().findLast(
    (entry) => entry.kind === "model_change" && entry.reason !== "router.configure",
  );
  let inheritsGroup = options.inheritGroup ?? !(options.group || options.model);
  if (inheritsGroup && savedChoice?.kind === "model_change") {
    activeModel = savedChoice.model;
    inheritsGroup = false;
  } else if (
    !inheritsGroup && options.sessionFile &&
    (savedChoice?.kind !== "model_change" || savedChoice.model !== activeModel)
  ) {
    await session.appendModelChange({ model: activeModel, reason: "session.create" });
  }

  let strictSelection = !inheritsGroup && Boolean(
    options.group || activeModel.startsWith("group/") || activeRouter?.pool.getEndpoint(activeModel),
  );
  const routerTracksViaBeforeSend = Boolean(
    activeRouter && !options.router,
  );

  // Dynamic stream indirection so `reconfigureRouter()` hot-swaps endpoints live
  const dynamicStreamFn: StreamGeneratorFn = options.streamFn
    ? (req, opts) => {
        recordModelCall(req.model || currentModelLabel);
        return options.streamFn!(req, opts);
      }
    : (req, opts) => {
        if (!activeRouter) {
          throw new Error("No active SmartRouter configured.");
        }
        if (!routerTracksViaBeforeSend) {
          recordModelCall(req.model || currentModelLabel);
        }
        return activeRouter.stream(req, {
          ...(opts?.signal ? { signal: opts.signal } : {}),
          ...(opts?.onCompactionWatchdog ? { onCompactionWatchdog: opts.onCompactionWatchdog } : {}),
          // Preserve group strategies and their failover, but don't silently
          // replace an explicitly selected group after it has been removed.
          strictModelMatch: Boolean(req.routingRole && req.routingRole !== "main") ||
            (strictSelection && req.model === currentModelLabel),
        });
      };

  let currentModelLabel = activeModel;
  let activeAuxiliaryEndpointId = options.auxiliaryEndpointId?.trim() || undefined;
  let currentSubagentModel = options.subagentModel?.trim() || undefined;
  let currentSwarmModel = options.swarmModel?.trim() || undefined;
  let promptWorkerSelection: DelegationSelection | undefined;
  let currentSubagentReasoningEffort: ReasoningEffort | undefined = options.subagentReasoningEffort;

  // 1. Filesystem Checkpoints + `/plan` physical read-only turn lock + optional Lifecycle Hooks
  const checkpoints = new FileCheckpointManager(cwd, () => new Set(session.getBranch().map((entry) => entry.id)));
  let checkpointLabel: string | undefined;
  const commitCheckpoint = () => {
    if (checkpoints.commitTurn()) options.onCheckpointUpdate?.(checkpoints.listCheckpoints());
  };
  let turnReadOnlyActive = false;
  let modelPlanModeActive = false;
  let latestApprovedOrDraftPlan: string | undefined;
  let latestPlanFilePath: string | undefined;
  const activatedSkillHistory = new Map<string, string | undefined>();

  const PLAN_MUTATING_BASH_RE =
    /(?:(?<![0-9&])>>?(?!=|&)|\b(?:rm|del|erase|rmdir|mv|cp|mkdir|touch|chmod|chown|Remove-Item|Set-Content|Add-Content|Out-File|Clear-Content|Move-Item|Copy-Item|New-Item|Rename-Item|tee)\b|\bsed\s+-i\b|\bperl\s+-[a-zA-Z]*i|\bgit\s+(?:commit|push|reset|checkout|restore|clean|merge|rebase|cherry-pick|apply|stash|tag|branch\s+-[dDmM])\b|\b(?:npm|pnpm|yarn|bun|pip|cargo)\s+(?:install|add|remove|uninstall|publish)\b)/i;

  const isPlanReadOnlyLocked = (): boolean =>
    turnReadOnlyActive || modelPlanModeActive || activeExecutionPolicy?.policy === "plan";

  const planLockGuard: ToolGuard = {
    name: "plan-mode-read-only-lock",
    beforeToolCall(ctx) {
      if (isPlanReadOnlyLocked()) {
        if (
          ctx.toolName === "write" ||
          ctx.toolName === "edit" ||
          ctx.toolName === "notebook_edit" ||
          (ctx.toolName === "computer" && isMutatingToolInvocation(ctx.toolName, ctx.args)) ||
          ctx.toolName === "skill_manage"
        ) {
          return {
            action: "deny",
            reason: `Tool "${ctx.toolName}" is physically blocked during /plan (Plan Mode read-only). Inspect files and finalize the implementation plan (call exit_plan_mode when ready to execute).`,
          };
        }
        if (
          ctx.toolName === "bash" &&
          typeof ctx.args["command"] === "string" &&
          PLAN_MUTATING_BASH_RE.test(ctx.args["command"])
        ) {
          return {
            action: "deny",
            reason: `Mutating bash command is physically blocked during /plan (Plan Mode read-only). Use read-only inspection commands or call exit_plan_mode first.`,
          };
        }
      }
      return { action: "allow" };
    },
  };

  let hookRunner: LazyHookRunnerAdapter | null = null;
  if (options.enableLifecycleHooks !== false) {
    hookRunner = await loadOptionalWorkspaceHooks(cwd, homeDir);
    if (hookRunner) {
      await hookRunner
        .dispatch({
          event: "SessionStart",
          sessionId,
          cwd,
          timestamp: new Date().toISOString(),
        })
        .catch(() => undefined);
    }
  }

  const lifecycleHooksGuard: ToolGuard | undefined = hookRunner
    ? {
        name: "workspace-lifecycle-hooks",
        async beforeToolCall(ctx) {
          const res = await hookRunner!.dispatch({
            event: "PreToolUse",
            sessionId,
            cwd: ctx.cwd,
            timestamp: new Date().toISOString(),
            toolName: ctx.toolName,
            toolInput: ctx.args,
            turnNumber: ctx.turnIndex,
          });
          if (!res.allowed) {
            return {
              action: "deny",
              reason: res.reason ?? `Tool "${ctx.toolName}" blocked by PreToolUse hook.`,
            };
          }
          if (res.updatedToolInput) {
            return { action: "modify", modifiedArgs: res.updatedToolInput };
          }
          return { action: "allow" };
        },
        async afterToolCall(ctx) {
          const res = await hookRunner!
            .dispatch({
              event: "PostToolUse",
              sessionId,
              cwd: ctx.cwd,
              timestamp: new Date().toISOString(),
              toolName: ctx.toolName,
              toolInput: ctx.args,
              ...(ctx.result.isError
                ? { toolError: ctx.result.content }
                : { toolOutput: ctx.result.content }),
              turnNumber: ctx.turnIndex,
            })
            .catch(() => undefined);
          if (res?.additionalContext) {
            const ctxText = Array.isArray(res.additionalContext)
              ? res.additionalContext.join("\n").trim()
              : typeof res.additionalContext === "string"
                ? res.additionalContext.trim()
                : "";
            if (ctxText.length > 0) {
              return {
                ...ctx.result,
                content: `${ctx.result.content}\n\n[Hook Context]\n${ctxText}`,
              };
            }
          }
          return undefined;
        },
      }
    : undefined;

  let activeExecutionPolicy: ExecutionSandboxPolicy | undefined = options.executionPolicy;
  const disabledSet = new Set(options.disabledCapabilities ?? []);

  const activeAutoMemory = options.autoMemory !== false;
  const runtimePolicyOptions = {
    sessionId,
    workspaceRoot: cwd,
    ...(options.approvalPolicy !== undefined ? { legacyApprovalPolicy: options.approvalPolicy } : {}),
    getExecutionPolicy: () => activeExecutionPolicy,
    getAutoMemory: () => activeAutoMemory,
    hasDesktopInputGuard: Boolean(options.onComputerRequest),
    ...(options.onApprovalRequest !== undefined ? { onApprovalRequest: options.onApprovalRequest } : {}),
  };
  const runtimePolicyGuard = createRuntimeExecutionGuard(runtimePolicyOptions);

  const recentFilesLru = new Map<string, number>();
  const recordRecentWorkspaceFile = (rawPath: unknown): void => {
    if (typeof rawPath !== "string" || rawPath.trim().length === 0) return;
    const abs = path.resolve(cwd, rawPath.trim());
    if (!isPathInsideWorkspace(abs, cwd)) return;
    recentFilesLru.delete(abs);
    recentFilesLru.set(abs, Date.now());
    while (recentFilesLru.size > 12) {
      const oldest = recentFilesLru.keys().next().value;
      if (!oldest) break;
      recentFilesLru.delete(oldest);
    }
  };

  const pluginHooksGuard: ToolGuard = {
    name: "plugin-kernel-hooks",
    async beforeToolCall(ctx) {
      if (!pluginHostHandle) return { action: "allow" };
      const res = await pluginHostHandle
        .emitPluginHook(
          "beforeToolCall",
          {
            sessionId,
            toolCallId: ctx.toolCallId,
            toolName: ctx.toolName,
            args: ctx.args,
            cwd: ctx.cwd,
            turnIndex: ctx.turnIndex,
          },
          ctx.signal,
        )
        .catch(() => null);
      if (!res) return { action: "allow" };
      if (res.cancelled) {
        return {
          action: "deny",
          reason: res.cancelReason ?? `Tool "${ctx.toolName}" cancelled by plugin hook.`,
        };
      }
      if (res.modifiedArgs) {
        return { action: "modify", modifiedArgs: res.modifiedArgs };
      }
      return { action: "allow" };
    },
    async afterToolCall(ctx) {
      if (
        !ctx.result.isError &&
        (ctx.toolName === "read" ||
          ctx.toolName === "write" ||
          ctx.toolName === "edit" ||
          ctx.toolName === "notebook_edit")
      ) {
        recordRecentWorkspaceFile(ctx.args["path"] ?? ctx.args["notebook_path"]);
      }
      if (!pluginHostHandle) return undefined;
      const res = await pluginHostHandle
        .emitPluginHook(
          "afterToolCall",
          {
            sessionId,
            toolCallId: ctx.toolCallId,
            toolName: ctx.toolName,
            args: ctx.args,
            cwd: ctx.cwd,
            result: ctx.result,
            durationMs: ctx.durationMs,
          },
          ctx.signal,
        )
        .catch(() => null);
      if (res?.additionalContext && res.additionalContext.trim().length > 0) {
        return {
          ...ctx.result,
          content: `${ctx.result.content}\n\n[Plugin Context]\n${res.additionalContext.trim()}`,
        };
      }
      return undefined;
    },
  };

  const guardsToCompose: ToolGuard[] = [planLockGuard];
  if (options.toolGuard) guardsToCompose.push(options.toolGuard);
  else guardsToCompose.push(createLocalTrustGuard());
  guardsToCompose.push(runtimePolicyGuard);
  if (lifecycleHooksGuard) guardsToCompose.push(lifecycleHooksGuard);
  guardsToCompose.push(pluginHooksGuard);
  if (options.onComputerRequest) {
    guardsToCompose.push(desktopInputGuard(sessionId, options.onApprovalRequest,
      () => isPlanReadOnlyLocked() || options.approvalPolicy === "read-only"));
  }
  guardsToCompose.push(checkpoints.createToolGuard());
  guardsToCompose.push(createPostMutationDiagnosticsGuard());

  const normalGuard = guardsToCompose.reduce((acc, next) => composeToolGuards(acc, next));
  // Receiver policies apply after any hook argument changes. Peer approvals never share
  // session-wide grants, and a declined call never reaches checkpoints or execution.
  const peerGuard = peers && composeToolGuards(
    { beforeToolCall: (ctx) => peers.checkAccess(ctx, isPlanReadOnlyLocked()) },
    planLockGuard, options.toolGuard, lifecycleHooksGuard, pluginHooksGuard,
    // A peer delivery has no interactive desktop turn, even when the user accepted a task.
    desktopInputGuard(sessionId, undefined, () => true),
    {
      beforeToolCall: (ctx) => peers.authorize(ctx, sessionId, isPlanReadOnlyLocked(),
        (onApprovalRequest) => createRuntimeExecutionGuard({ ...runtimePolicyOptions, onApprovalRequest })),
    },
    checkpoints.createToolGuard(), createPostMutationDiagnosticsGuard(),
  );
  const effectiveGuard: ToolGuard = peerGuard ? {
    beforeToolCall: (ctx) => {
      if (ctx.toolName === "computer" && peerMessaging?.preferPeers) {
        return { action: "deny", reason: peerMessaging.routingHint };
      }
      return (peers.current ? peerGuard : normalGuard).beforeToolCall?.(ctx);
    },
    afterToolCall: (ctx) => (peers.current ? peerGuard : normalGuard).afterToolCall?.(ctx),
  } : normalGuard;

  // 2. Assemble Tools (Search, Web, MCP, Knowledge, Workflow, Local Plugins, Orchestration)
  const combinedExtraTools: CoreTool[] = options.extraTools ? [...options.extraTools] : [];
  let loadedSearchTools: readonly CoreTool[] = [];
  if (options.enableSearchTools && !disabledSet.has("zenshi.bundle.search")) {
    loadedSearchTools = await loadOptionalSearchTools();
    for (const st of loadedSearchTools) {
      if (!combinedExtraTools.some((t) => t.schema.name === st.schema.name)) {
        combinedExtraTools.push(st);
      }
    }
  }

  let loadedWebTools: readonly CoreTool[] = [];
  if (options.enableWebTools ?? Boolean(options.enableOrchestrationTools)) {
    loadedWebTools = createWebTools({
      ...(options.webOptions ?? {}),
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      ...(options.exaApiKey !== undefined ? { exaApiKey: options.exaApiKey } : {}),
    });
    for (const wt of loadedWebTools) {
      if (!combinedExtraTools.some((t) => t.schema.name === wt.schema.name)) {
        combinedExtraTools.push(wt);
      }
    }
  }

  let mcpBundleHandle: LoadedMcpBundleHandle | null = null;
  const supportsMcp = options.enableMcpTools ?? Boolean(options.enableOrchestrationTools);
  const mcpEnabled = () => supportsMcp && !disabledSet.has("zenshi.bundle.mcp-client") &&
    !disabledSet.has("zenshi.mcp.filesystem");
  if (mcpEnabled()) {
    mcpBundleHandle = await loadOptionalWorkspaceMcpTools(cwd, options.extensionsDir, disabledSet);
    if (mcpBundleHandle) {
      for (const mt of mcpBundleHandle.tools) {
        if (!combinedExtraTools.some((t) => t.schema.name === mt.schema.name)) {
          combinedExtraTools.push(mt);
        }
      }
    }
  }

  let skillLoaderPromise: Promise<LazySkillLoaderAdapter | null> | null = null;
  const getSkillLoader = (): Promise<LazySkillLoaderAdapter | null> => {
    if (!skillLoaderPromise) {
      skillLoaderPromise = createLazySkillLoader(cwd, homeDir, options.extensionsDir, disabledSet);
    }
    return skillLoaderPromise;
  };

  const todoStore = new SessionTodoStore(options.onTodoUpdate);
  let schedulerTool: CoreTool | undefined;
  let resetMemoryConsolidationFailures: (() => void) | undefined;
  if (options.enableKnowledgeTools ?? Boolean(options.enableOrchestrationTools)) {
    const searchDirs = [
      ...(options.sessionSearchDirs ?? []),
      ...(resolvedSessionDir ? [resolvedSessionDir] : []),
    ];
    const knowledge = createKnowledgeToolset({
      sessionId,
      cwd,
      homeDir,
      sessionSearchDirs: searchDirs,
      todoStore,
      ...(options.onTodoUpdate ? { onTodoUpdate: options.onTodoUpdate } : {}),
      listDiscoveredSkills: async () => (await getSkillLoader())?.skills,
      // The active turn can search newly written skills immediately. Preserve its
      // cached static prefix until an explicit catalog refresh or a new session.
      onSkillsChanged: async () => { (await getSkillLoader())?.reload(); },
      ...(options.cronBridge
        ? { cronBridge: options.cronBridge }
        : {}),
    });
    resetMemoryConsolidationFailures = knowledge.resetConsolidationFailures;
    for (const kt of knowledge.tools) {
      if (kt.schema.name === "cronjob_manage") {
        schedulerTool = kt;
        if (disabledSet.has("zenshi.bundle.scheduler")) continue;
      }
      if (!combinedExtraTools.some((t) => t.schema.name === kt.schema.name)) {
        combinedExtraTools.push(kt);
      }
    }

    const workflowTool = createWorkflowExecutionTool({
      cwd,
      getCallableTools: () => buildCallableWorkflowToolMap(combinedExtraTools),
    });
    if (!combinedExtraTools.some((t) => t.schema.name === workflowTool.schema.name)) {
      combinedExtraTools.push(workflowTool);
    }

    const notebookEditTool: CoreTool = {
      schema: {
        name: "notebook_edit",
        description:
          "Replace, insert, or delete a code/markdown cell inside a Jupyter Notebook (.ipynb) while preserving valid notebook JSON metadata.",
        parameters: {
          type: "object",
          properties: {
            notebook_path: {
              type: "string",
              description: "Path to the target .ipynb file.",
            },
            new_source: {
              type: "string",
              description: "New source content for the cell (required for replace and insert).",
            },
            cell_number: {
              type: "integer",
              description: "0-indexed cell position in the notebook.",
            },
            cell_id: {
              type: "string",
              description: "Optional cell ID string (takes precedence over cell_number when matched).",
            },
            cell_type: {
              type: "string",
              enum: ["code", "markdown"],
              description: "Cell type (required for insert; optional override for replace).",
            },
            edit_mode: {
              type: "string",
              enum: ["replace", "insert", "delete"],
              description: "Notebook cell mutation mode (default: 'replace').",
            },
          },
          required: ["notebook_path"],
          additionalProperties: false,
        },
      },
      concurrency: "sequential",
      isReadOnly: false,
      async execute(args, ctx) {
        const rawPath =
          typeof args["notebook_path"] === "string" ? args["notebook_path"].trim() : "";
        if (!rawPath) {
          return { content: "Invalid argument: 'notebook_path' must be non-empty.", isError: true };
        }
        const editMode =
          args["edit_mode"] === "insert" || args["edit_mode"] === "delete"
            ? args["edit_mode"]
            : "replace";
        const newSource = typeof args["new_source"] === "string" ? args["new_source"] : undefined;
        if ((editMode === "replace" || editMode === "insert") && newSource === undefined) {
          return {
            content: `'new_source' is required when edit_mode="${editMode}".`,
            isError: true,
          };
        }

        const resolvedPath = path.resolve(ctx.cwd, rawPath);
        const displayPath =
          (path.relative(ctx.cwd, resolvedPath) || path.basename(resolvedPath)).replace(
            /\\/g,
            "/",
          );

        return await withFileMutationQueue(resolvedPath, async () => {
          let rawBefore: string;
          try {
            rawBefore = await fs.promises.readFile(resolvedPath, "utf8");
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return { content: `Failed to read notebook "${displayPath}": ${msg}`, isError: true };
          }

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(rawBefore) as Record<string, unknown>;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            return { content: `Invalid JSON in notebook "${displayPath}": ${msg}`, isError: true };
          }

          if (!Array.isArray(parsed["cells"])) {
            return {
              content: `File "${displayPath}" is missing a valid 'cells' array.`,
              isError: true,
            };
          }

          const cells = [...(parsed["cells"] as Record<string, unknown>[])];
          const cellId = typeof args["cell_id"] === "string" ? args["cell_id"].trim() : "";
          const cellNumber =
            typeof args["cell_number"] === "number" && Number.isInteger(args["cell_number"])
              ? args["cell_number"]
              : undefined;

          let targetIdx = -1;
          if (cellId) {
            targetIdx = cells.findIndex((c) => c && c["id"] === cellId);
          }
          if (targetIdx === -1 && cellNumber !== undefined) {
            targetIdx = cellNumber;
          }
          if (targetIdx === -1 && editMode === "insert") {
            targetIdx = cells.length;
          }

          const formatNotebookSourceLines = (src: string): string[] => {
            const norm = src.replace(/\r\n/g, "\n");
            if (norm.length === 0) return [];
            const parts = norm.split("\n");
            return parts.map((line, i) => (i < parts.length - 1 ? `${line}\n` : line));
          };

          if (editMode === "insert") {
            const insertAt = Math.max(0, Math.min(cells.length, targetIdx));
            const cellType = args["cell_type"] === "markdown" ? "markdown" : "code";
            const generatedId =
              cellId || `cell_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
            const newCell: Record<string, unknown> =
              cellType === "code"
                ? {
                    cell_type: "code",
                    id: generatedId,
                    metadata: {},
                    execution_count: null,
                    outputs: [],
                    source: formatNotebookSourceLines(newSource ?? ""),
                  }
                : {
                    cell_type: "markdown",
                    id: generatedId,
                    metadata: {},
                    source: formatNotebookSourceLines(newSource ?? ""),
                  };
            cells.splice(insertAt, 0, newCell);
            targetIdx = insertAt;
          } else {
            if (targetIdx < 0 || targetIdx >= cells.length) {
              return {
                content: `Cell index/id out of range for "${displayPath}" (notebook has ${cells.length} cell(s)).`,
                isError: true,
              };
            }
            if (editMode === "delete") {
              cells.splice(targetIdx, 1);
            } else {
              const existing = cells[targetIdx]!;
              const nextType =
                args["cell_type"] === "code" || args["cell_type"] === "markdown"
                  ? args["cell_type"]
                  : (existing["cell_type"] === "markdown" ? "markdown" : "code");
              cells[targetIdx] = {
                ...existing,
                cell_type: nextType,
                source: formatNotebookSourceLines(newSource ?? ""),
                ...(nextType === "code"
                  ? {
                      execution_count: null,
                      outputs: Array.isArray(existing["outputs"]) ? [] : [],
                    }
                  : {}),
              };
            }
          }

          const nextNotebook = {
            ...parsed,
            cells,
          };
          const rawAfter = `${JSON.stringify(nextNotebook, null, 1)}\n`;
          await atomicWriteUtf8(resolvedPath, rawAfter);
          const diff = buildCompactUnifiedDiff(
            displayPath,
            rawBefore.replace(/\r\n/g, "\n"),
            rawAfter,
          );
          return {
            content: `Notebook "${displayPath}" updated (${editMode} at cell ${targetIdx}, total cells: ${cells.length}).`,
            isError: false,
            metadata: {
              path: resolvedPath,
              editMode,
              cellIndex: targetIdx,
              totalCells: cells.length,
              diff,
            },
          };
        });
      },
    };
    if (!combinedExtraTools.some((t) => t.schema.name === "notebook_edit")) {
      combinedExtraTools.push(notebookEditTool);
    }

    const enterPlanModeTool: CoreTool = {
      schema: {
        name: "enter_plan_mode",
        description:
          "Switch the session into physical read-only planning mode to explore architecture and design an implementation plan before modifying files.",
        parameters: {
          type: "object",
          properties: {
            reason: {
              type: "string",
              description: "Brief explanation of why architectural planning is needed first.",
            },
          },
          additionalProperties: false,
        },
      },
      concurrency: "sequential",
      isReadOnly: true,
      async execute(args) {
        modelPlanModeActive = true;
        const reason = typeof args["reason"] === "string" ? args["reason"].trim() : "";
        return {
          content: `Entered read-only plan mode${reason ? ` (${reason})` : ""}. File mutation tools (write, edit, notebook_edit, skill_manage) are locked until you call exit_plan_mode with your completed plan.`,
          isError: false,
        };
      },
    };

    const exitPlanModeTool: CoreTool = {
      schema: {
        name: "exit_plan_mode",
        description:
          "Present a completed implementation plan and exit read-only planning mode so file edits can proceed.",
        parameters: {
          type: "object",
          properties: {
            planSummary: {
              type: "string",
              description: "Concise summary of the proposed implementation plan and files to modify.",
            },
          },
          required: ["planSummary"],
          additionalProperties: false,
        },
      },
      concurrency: "sequential",
      isReadOnly: true,
      async execute(args, ctx) {
        const planSummary =
          typeof args["planSummary"] === "string" ? args["planSummary"].trim() : "";
        if (!planSummary) {
          return { content: "'planSummary' must be non-empty.", isError: true };
        }
        latestApprovedOrDraftPlan = planSummary;
        let savedPlanFilePath: string | undefined;
        try {
          const plansDir = path.join(ctx.cwd, ".zenshi", "plans");
          fs.mkdirSync(plansDir, { recursive: true });
          const planPath = path.join(plansDir, `plan-${sessionId.slice(0, 12)}.md`);
          fs.writeFileSync(planPath, `# Implementation Plan\n\n${planSummary}\n`, "utf8");
          latestPlanFilePath = planPath;
          savedPlanFilePath = planPath;
        } catch {
          // Non-fatal if workspace is read-only
        }
        // Always prompt human approval when an interactive approval handler is wired,
        // regardless of whether normal policy is sandbox/accept-edits/always-proceed!
        if (options.onApprovalRequest) {
          const decision = await options.onApprovalRequest({
            requestId: `apr_plan_${Date.now().toString(36)}`,
            sessionId,
            toolCallId: `plan_${Date.now().toString(36)}`,
            toolName: "exit_plan_mode",
            args: {
              planSummary,
              ...(savedPlanFilePath ? { planFilePath: savedPlanFilePath } : {}),
            },
            cwd: ctx.cwd,
            reason: "Approve implementation plan and unlock file mutations",
            approvalScopeLabel: "exit_plan_mode",
          });
          if (decision === "decline") {
            return {
              content:
                "User declined to exit plan mode. Remain in read-only planning mode and revise the plan.",
              isError: true,
              metadata: {
                approved: false,
                ...(savedPlanFilePath ? { planFilePath: savedPlanFilePath } : {}),
                planSummary,
              },
            };
          }
        }
        modelPlanModeActive = false;
        turnReadOnlyActive = false;
        if (activeExecutionPolicy?.policy === "plan") {
          activeExecutionPolicy = { ...activeExecutionPolicy, policy: "accept-edits" };
          options.onExecutionPolicyChanged?.(activeExecutionPolicy, {
            ...(savedPlanFilePath ? { planFilePath: savedPlanFilePath } : {}),
            planSummary,
          });
        }
        return {
          content: `Exited plan mode. File mutation tools are now unlocked.\nApproved plan summary:\n${planSummary}`,
          isError: false,
          metadata: {
            approved: true,
            ...(savedPlanFilePath ? { planFilePath: savedPlanFilePath } : {}),
            planSummary,
          },
        };
      },
    };

    if (!combinedExtraTools.some((t) => t.schema.name === "enter_plan_mode")) {
      combinedExtraTools.push(enterPlanModeTool);
    }
    if (!combinedExtraTools.some((t) => t.schema.name === "exit_plan_mode")) {
      combinedExtraTools.push(exitPlanModeTool);
    }

    if (resolveNativeEngineBinaryPath()) {
      const codeSymbolsTool: CoreTool = {
        schema: {
          name: "code_symbols",
          description:
            "Extract structural code symbols (functions, classes, interfaces, structs, traits, enums) across workspace files using the native Rust indexer.",
          parameters: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Optional relative file or directory scope.",
              },
              query: {
                type: "string",
                description: "Optional case-insensitive symbol name substring filter.",
              },
              maxSymbols: {
                type: "integer",
                description: "Maximum symbols to return (default 150).",
              },
            },
            additionalProperties: false,
          },
        },
        concurrency: "parallel",
        isReadOnly: true,
        async execute(args, ctx) {
          const res = await nativeSymbols(
            {
              cwd: ctx.cwd,
              ...(typeof args["path"] === "string" ? { path: args["path"] } : {}),
              ...(typeof args["query"] === "string" ? { query: args["query"] } : {}),
              maxSymbols:
                typeof args["maxSymbols"] === "number" ? Math.max(1, args["maxSymbols"]) : 150,
            },
            ctx.signal,
          );
          if (!res) {
            return { content: "Native symbol indexer unavailable.", isError: true };
          }
          if (res.symbols.length === 0) {
            return {
              content: `No symbols matched (scanned ${res.filesScanned} file(s)).`,
              isError: false,
            };
          }
          const lines = res.symbols.map(
            (s) => `${s.file}:${s.line} [${s.kind}] ${s.name} — ${s.signature}`,
          );
          if (res.truncated) {
            lines.push(`... (truncated at ${res.symbols.length} symbols across ${res.filesScanned} files)`);
          }
          return { content: lines.join("\n"), isError: false, truncated: res.truncated };
        },
      };
      if (!combinedExtraTools.some((t) => t.schema.name === "code_symbols")) {
        combinedExtraTools.push(codeSymbolsTool);
      }
    }
  }

  const localPluginsEnabled = options.enableLocalPlugins ?? Boolean(options.enableOrchestrationTools);
  let localPluginDirs = options.localPluginDirs ?? [];
  const openPluginHost = () => loadOptionalLocalPlugins(
    cwd, homeDir, options.extensionsDir, localPluginDirs, disabledSet,
    activeRouter?.listEndpoints(), activeRouter?.listGroups(),
  );
  if (localPluginsEnabled) {
    pluginHostHandle = await openPluginHost();
    if (pluginHostHandle) {
      for (const pt of pluginHostHandle.tools) {
        if (!combinedExtraTools.some((t) => t.schema.name === pt.schema.name)) {
          combinedExtraTools.push(pt);
        }
      }
    }
  }

  const swarmToolNames = new Set(["swarm", "post_message", "read_board", "swarm_wait"]);
  // Share the live catalog only. Each caller supplies its own route, branch and prefix.
  const resolveStatusWindow = (model: string, endpointId?: string) =>
    resolveContextStatusWindow(activeRouter, model, endpointId);
  const workerTools = [...loadedSearchTools, ...loadedWebTools];
  const activeSubagentIds = new Set<string>();
  let orchestrationHandle: OrchestrationToolsetHandle | null = null;
  if (options.enableOrchestrationTools) {
    orchestrationHandle = createOrchestrationToolset({
      parentSessionId: sessionId,
      swarmOwnerId: options.swarmOwnerId,
      cwd,
      getModel: () => currentModelLabel,
      getSubagentModel: () => currentSubagentModel,
      getSwarmModel: () => currentSwarmModel,
      getPromptWorkerSelection: () => peerMessaging?.blocksInput ? undefined : promptWorkerSelection,
      getReasoningEffort: () => agentRef?.reasoningEffort,
      getSubagentReasoningEffort: () => currentSubagentReasoningEffort,
      getRouter: () => activeRouter,
      ...(options.maxParallelWorkers !== undefined
        ? { maxConcurrentWorkers: options.maxParallelWorkers }
        : {}),
      streamFn: dynamicStreamFn,
      searchTools: workerTools,
      resolveStatusWindow,
      baseGuard: effectiveGuard,
      onSubagentUpdate: (snap) => {
        subagentSnapshots.set(snap.id, snap);
        const wasActive = activeSubagentIds.has(snap.id);
        if (snap.status === "running" || snap.status === "waiting") {
          activeSubagentIds.add(snap.id);
          if (!wasActive) {
            if (hookRunner) {
              void hookRunner
                .dispatch({
                  event: "SubagentStart",
                  sessionId,
                  cwd,
                  timestamp: new Date().toISOString(),
                  extra: { subagentId: snap.id, role: snap.role, model: snap.model },
                })
                .catch(() => undefined);
            }
            if (pluginHostHandle) {
              void pluginHostHandle
                .emitPluginHook("subagent:start", {
                  id: snap.id,
                  runId: snap.id,
                  name: snap.name,
                  parentSessionId: sessionId,
                  model: snap.model,
                })
                .catch(() => undefined);
            }
          }
        } else {
          activeSubagentIds.delete(snap.id);
          if (wasActive) {
            if (hookRunner) {
              void hookRunner
                .dispatch({
                  event: "SubagentStop",
                  sessionId,
                  cwd,
                  timestamp: new Date().toISOString(),
                  stopReason: snap.status,
                  extra: { subagentId: snap.id, role: snap.role, summary: snap.summary },
                })
                .catch(() => undefined);
            }
            if (pluginHostHandle) {
              void pluginHostHandle
                .emitPluginHook("subagent:end", {
                  id: snap.id,
                  runId: snap.id,
                  name: snap.name,
                  parentSessionId: sessionId,
                  stopReason: snap.status === "done" ? "completed" : "error",
                  lastAssistantText: snap.summary,
                })
                .catch(() => undefined);
            }
          }
        }
        options.onSubagentUpdate?.(snap);
      },
      ...(options.onQuestionRequest ? { onQuestionRequest: options.onQuestionRequest } : {}),
      ...(options.onBackgroundTaskUpdate
        ? { onBackgroundTaskUpdate: options.onBackgroundTaskUpdate }
        : {}),
      ...(options.onSwarmUpdate ? { onSwarmUpdate: options.onSwarmUpdate } : {}),
      ...(options.onBrowserRequest ? { onBrowserRequest: options.onBrowserRequest } : {}),
      ...(options.onComputerRequest ? { onComputerRequest: options.onComputerRequest } : {}),
    });
    for (const ot of orchestrationHandle.tools) {
      if (disabledSet.has("zenshi.bundle.swarm") && swarmToolNames.has(ot.schema.name)) {
        continue;
      }
      if (!combinedExtraTools.some((t) => t.schema.name === ot.schema.name)) {
        combinedExtraTools.push(ot);
      }
    }
  }

  const mcpHelpers: CoreTool[] = [];
  let agentRef: ZenshiAgent | null = null;

  if (supportsMcp) {
    const listMcpResourcesTool: CoreTool = {
      schema: {
        name: "list_mcp_resources",
        description: "List available resources exposed by connected MCP servers.",
        parameters: {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "Optional MCP server name filter.",
            },
          },
          additionalProperties: false,
        },
      },
      concurrency: "parallel",
      isReadOnly: true,
      async execute(args, ctx) {
        if (!mcpBundleHandle) {
          return { content: "No MCP servers are currently configured.", isError: false };
        }
        const srv = typeof args["server"] === "string" ? args["server"].trim() : undefined;
        const list = await mcpBundleHandle.listResources(srv || undefined, ctx.signal);
        if (list.length === 0) {
          return {
            content: `No MCP resources exposed${srv ? ` by server "${srv}"` : ""}.`,
            isError: false,
          };
        }
        return {
          content: list
            .map(
              (r) =>
                `- [${r.server}] ${r.uri} (${r.name}${r.mimeType ? `, ${r.mimeType}` : ""})${r.description ? `: ${r.description}` : ""}`,
            )
            .join("\n"),
          isError: false,
        };
      },
    };

    const readMcpResourceTool: CoreTool = {
      schema: {
        name: "read_mcp_resource",
        description: "Read the contents of a resource URI from a connected MCP server.",
        parameters: {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "Name of the connected MCP server.",
            },
            uri: {
              type: "string",
              description: "Exact resource URI returned by list_mcp_resources.",
            },
          },
          required: ["server", "uri"],
          additionalProperties: false,
        },
      },
      concurrency: "parallel",
      isReadOnly: true,
      async execute(args, ctx) {
        if (!mcpBundleHandle) {
          return { content: "No MCP servers are currently connected.", isError: true };
        }
        const srv = typeof args["server"] === "string" ? args["server"].trim() : "";
        const uri = typeof args["uri"] === "string" ? args["uri"].trim() : "";
        if (!srv || !uri) {
          return { content: "Both 'server' and 'uri' are required.", isError: true };
        }
        try {
          const text = await mcpBundleHandle.readResource(srv, uri, ctx.signal);
          return { content: text, isError: false };
        } catch (err) {
          return {
            content: err instanceof Error ? err.message : String(err),
            isError: true,
          };
        }
      },
    };

    const refreshMcpToolsTool: CoreTool = {
      schema: {
        name: "refresh_mcp_tools",
        description: "Reconnect configured MCP servers and refresh dynamically discovered mcp_* tools.",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        },
      },
      concurrency: "sequential",
      async execute() {
        const request = extensionQueue.then(refreshMcp);
        extensionQueue = request.then(() => undefined, () => undefined);
        const newNames = await request;
        agentRef?.activateTools(newNames);
        const errs = Object.entries(mcpBundleHandle?.errors ?? {});
        return {
          content: [
            `Connected MCP servers: ${(mcpBundleHandle?.serverNames ?? []).join(", ") || "(none)"}`,
            `Mounted MCP tools: ${newNames.length}`,
            ...(errs.length > 0
              ? [`Errors:`, ...errs.map(([k, v]) => `  - ${k}: ${v}`)]
              : []),
          ].join("\n"),
          isError: false,
        };
      },
    };

    mcpHelpers.push(listMcpResourcesTool, readMcpResourceTool, refreshMcpToolsTool);
    for (const mcpHelper of mcpHelpers) {
      if (mcpEnabled() && !combinedExtraTools.some((t) => t.schema.name === mcpHelper.schema.name)) {
        combinedExtraTools.push(mcpHelper);
      }
    }
  }

  const explicitCallerToolNames = new Set((options.extraTools ?? []).map((t) => t.schema.name));
  let pluginTools = (pluginHostHandle?.tools ?? []).filter((tool) => combinedExtraTools.includes(tool));
  const localPluginToolNames = new Set(pluginTools.map((t) => t.schema.name));
  const ALWAYS_ACTIVE_NAMES = new Set([
    "glob",
    "grep",
    "todo_list",
    "update_steps",
    "update_focus",
    "ask_question",
    "tool_search",
    // Keep `memory` always visible when auto-memory is enabled so the model can save facts on turns 1-7.
    ...(activeAutoMemory ? ["memory"] : []),
  ]);
  const isCoreActiveExtra = (name: string): boolean =>
    ALWAYS_ACTIVE_NAMES.has(name) ||
    explicitCallerToolNames.has(name) ||
    localPluginToolNames.has(name);

  const hasToolDiscovery = combinedExtraTools.length >= 4 &&
    !combinedExtraTools.some((t) => t.schema.name === "tool_search");
  if (!combinedExtraTools.some((t) => t.schema.name === contextStatusTool.schema.name)) {
    combinedExtraTools.push(contextStatusTool);
    if (!hasToolDiscovery) ALWAYS_ACTIVE_NAMES.add(contextStatusTool.schema.name);
  }

  // Register lightweight `tool_search` schema discovery & on-demand activation tool
  if (hasToolDiscovery) {
    const deferredPreviewNames = combinedExtraTools
      .map((t) => t.schema.name)
      .filter((n) => !isCoreActiveExtra(n));
    const mcpPreview = deferredPreviewNames.filter((n) => n.startsWith("mcp_"));
    const builtinDeferredPreview = deferredPreviewNames.filter((n) => !n.startsWith("mcp_"));
    const catalogHint = [
      ...builtinDeferredPreview,
      ...(mcpPreview.length > 0
        ? mcpPreview.length <= 6
          ? mcpPreview
          : [...mcpPreview.slice(0, 4), `+${mcpPreview.length - 4} mcp_*`]
        : []),
    ].join(", ");

    const toolSearchTool: CoreTool = {
      schema: {
        name: "tool_search",
        description: catalogHint
          ? `Search and activate on-demand tools by keyword (${catalogHint}). Matched tools become immediately callable.`
          : "Search mounted tools by keyword and inspect exact parameter schemas.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Keyword or tool name (e.g. 'swarm', 'browser', 'mcp', 'notebook').",
            },
          },
          required: ["query"],
        },
      },
      concurrency: "parallel",
      isReadOnly: true,
      execute: async (args) => {
        const rawQ = typeof args["query"] === "string" ? args["query"].trim() : "";
        const q = rawQ.replace(/^select:/i, "").trim().toLowerCase();
        const qTokens = q.split(/[^a-z0-9_]+/).filter(Boolean);

        // BM25 ranking (k1 = 1.5, b = 0.75) with 2.5x name-token boost
        const docs = combinedExtraTools.map((tool) => {
          const nameToks = tool.schema.name.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
          const descToks = tool.schema.description.toLowerCase().split(/[^a-z0-9_]+/).filter(Boolean);
          const paramToks = Object.keys(tool.schema.parameters.properties ?? {})
            .join(" ")
            .toLowerCase()
            .split(/[^a-z0-9_]+/)
            .filter(Boolean);
          const weightedToks = [...nameToks, ...nameToks, ...descToks, ...paramToks];
          return { tool, weightedToks, len: Math.max(1, weightedToks.length) };
        });
        const avgLen =
          docs.reduce((acc, d) => acc + d.len, 0) / Math.max(1, docs.length);
        const df = new Map<string, number>();
        for (const tok of qTokens) {
          let count = 0;
          for (const d of docs) {
            if (d.weightedToks.some((wt) => wt.includes(tok))) count += 1;
          }
          df.set(tok, count);
        }

        const k1 = 1.5;
        const b = 0.75;
        const scored = docs
          .map((d) => {
            if (!q) return { tool: d.tool, score: 1 };
            const hay = `${d.tool.schema.name} ${d.tool.schema.description}`.toLowerCase();
            let score = d.tool.schema.name.toLowerCase() === q ? 20 : hay.includes(q) ? 5 : 0;
            for (const tok of qTokens) {
              const tf = d.weightedToks.filter((wt) => wt === tok || wt.includes(tok)).length;
              if (tf === 0) continue;
              const n = df.get(tok) ?? 0;
              const idf = Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
              score += (idf * (tf * (k1 + 1))) / (tf + k1 * (1 - b + (b * d.len) / avgLen));
            }
            return { tool: d.tool, score };
          })
          .filter((item) => item.score > 0)
          .sort((a, bItem) => bItem.score - a.score)
          .slice(0, 16);

        const matchedTools = scored.map((s) => s.tool).filter((t) => t.schema.name !== "computer" || !peerMessaging?.preferPeers);
        if (matchedTools.length > 0 && agentRef) {
          agentRef.activateTools(matchedTools.map((t) => t.schema.name));
        }
        const hits = matchedTools.map(
          (t) =>
            `- ${t.schema.name}: ${t.schema.description}\n  params: ${JSON.stringify(t.schema.parameters)}`,
        );
        return {
          content:
            hits.length > 0
              ? `Activated ${hits.length} tool(s):\n${hits.join("\n")}`
              : `No tools matched "${rawQ}".`,
          isError: false,
        };
      },
    };
    combinedExtraTools.push(toolSearchTool);
  }

  // Register after the frozen tool_search preview is built. Its live search still sees
  // the tools, while enabling messaging alone costs zero stable-prefix tokens.
  // Preserve an existing extension on name conflicts and withhold the capability handshake.
  const peerMessaging = peers && !peers.tools.some((tool) =>
    combinedExtraTools.some((existing) => existing.schema.name === tool.schema.name),
  ) ? peers : undefined;
  if (peerMessaging) combinedExtraTools.push(...peerMessaging.tools);
  const coreActiveExtraTools = combinedExtraTools.filter((t) => isCoreActiveExtra(t.schema.name));
  const deferredExtraTools = combinedExtraTools.filter((t) => !isCoreActiveExtra(t.schema.name));

  // 3. Standing `/goal` Ralph Loop + `verify-on-stop` + `Stop` Lifecycle Hooks + Post-Compaction Survival
  const goalManager = new SessionGoalManager({
    sessionId,
    cwd,
    getModel: () => currentModelLabel,
    streamFn: dynamicStreamFn,
    verifyOnStop: options.verifyOnStop ?? false,
    persistToDisk: options.persistGoalState ?? Boolean(options.sessionFile),
    getRunningBackgroundSummary: () => {
      const lines: string[] = [];
      for (const task of orchestrationHandle?.listBackgroundTasks() ?? []) {
        if (task.status === "running") {
          lines.push(`- Background process ${task.id}: "${task.title}" (${task.command})`);
        }
      }
      if (activeSubagentIds.size > 0) {
        lines.push(`- Active delegated subagents running: ${activeSubagentIds.size}`);
      }
      return lines;
    },
    ...(options.onGoalUpdate ? { onGoalUpdate: options.onGoalUpdate } : {}),
  });

  const formatRecentFilesPostCompaction = (): string | undefined => {
    if (recentFilesLru.size === 0) return undefined;
    const recentPaths = Array.from(recentFilesLru.keys()).reverse().slice(0, 5);
    const sections: string[] = [];
    let totalChars = 0;
    const TOTAL_BUDGET_CHARS = 20_000;
    const PER_FILE_BUDGET_CHARS = 4_000;
    for (const absPath of recentPaths) {
      if (totalChars >= TOTAL_BUDGET_CHARS - 200) break;
      try {
        const st = fs.statSync(absPath);
        if (!st.isFile() || st.size > 256 * 1024) continue;
        const raw = fs.readFileSync(absPath, "utf8");
        if (raw.includes("\u0000")) continue;
        const rel = path.relative(cwd, absPath).replace(/\\/g, "/") || path.basename(absPath);
        const budget = Math.min(PER_FILE_BUDGET_CHARS, TOTAL_BUDGET_CHARS - totalChars);
        const snippet = raw.slice(0, budget).trimEnd();
        const suffix = raw.length > budget ? `\n... (truncated from ${raw.length} chars)` : "";
        const block = `### ${rel}\n\`\`\`\n${snippet}${suffix}\n\`\`\``;
        sections.push(block);
        totalChars += block.length;
      } catch {
        // Skip unreadable or deleted file cleanly
      }
    }
    return sections.length > 0
      ? `[Post-Compaction Active Files Snapshot]\n${sections.join("\n\n")}`
      : undefined;
  };

  const handleBeforeCompaction = async (info: {
    readonly reason: "manual" | "auto" | "overflow";
    readonly customInstructions?: string;
  }): Promise<{ readonly blocked?: boolean; readonly customInstructions?: string } | void> => {
    if (!hookRunner) return undefined;
    const preRes = await hookRunner
      .dispatch({
        event: "PreCompact",
        sessionId,
        cwd,
        timestamp: new Date().toISOString(),
        extra: {
          reason: info.reason,
          ...(info.customInstructions ? { customInstructions: info.customInstructions } : {}),
        },
      })
      .catch(() => null);
    if (!preRes) return undefined;
    if (!preRes.allowed && info.reason !== "overflow") {
      return { blocked: true };
    }
    const hookCtx = Array.isArray(preRes.additionalContext)
      ? preRes.additionalContext.join("\n").trim()
      : typeof preRes.additionalContext === "string"
        ? preRes.additionalContext.trim()
        : "";
    return hookCtx.length > 0 ? { customInstructions: hookCtx } : undefined;
  };

  const handleAfterCompaction = async (
    entry: CompactionEntry,
    info?: {
      readonly reason: "manual" | "auto" | "overflow";
      readonly keptEntryCount: number;
      readonly customInstructions?: string;
    },
  ): Promise<string | undefined> => {
    // 1. Continuity & Full Session Transcript Pointer
    const continuityLines: string[] = [];
    if (info?.keptEntryCount && info.keptEntryCount > 0) {
      continuityLines.push(
        `- ${info.keptEntryCount} recent message(s) immediately following the compaction summary were retained verbatim for continuity — continue seamlessly from them without repeating completed steps.`,
      );
    }
    // The journal covers every branch and may contain private provider replay data.
    if (options.sessionFile && !session.getEntries().some((e) => e.kind === "message" && e.responsesReasoning)) {
      const resolvedTranscript = path.resolve(cwd, options.sessionFile);
      if (fs.existsSync(resolvedTranscript)) {
        continuityLines.push(
          `- Full uncompacted JSONL session transcript on disk: ${resolvedTranscript} (use grep/read only if an exact historical line is needed).`,
        );
      }
    }
    const continuityBlock =
      continuityLines.length > 0
        ? `[Post-Compaction Continuity]\n${continuityLines.join("\n")}`
        : undefined;

    // 2. Plan Mode & Latest Implementation Plan Restoration
    const planLines: string[] = [];
    if (isPlanReadOnlyLocked()) {
      planLines.push(
        "- Status: READ-ONLY PLAN MODE ACTIVE. Mutating file/shell tools remain locked until exit_plan_mode is called and approved.",
      );
    }
    if (latestPlanFilePath && fs.existsSync(latestPlanFilePath)) {
      planLines.push(`- Plan file on disk: ${latestPlanFilePath}`);
    }
    if (latestApprovedOrDraftPlan) {
      planLines.push(`- Latest plan summary:\n${latestApprovedOrDraftPlan.slice(0, 2_400)}`);
    }
    const planBlock =
      planLines.length > 0 ? `[Post-Compaction Plan State]\n${planLines.join("\n")}` : undefined;

    // 3. Activated Skills Inventory
    const skillBlock =
      activatedSkillHistory.size > 0
        ? `[Post-Compaction Activated Skills]\n${[...activatedSkillHistory.entries()]
            .map(([name, fp]) => `- ${name}${fp ? ` (re-read ${fp} if full procedure needed)` : ""}`)
            .join("\n")}`
        : undefined;

    // 4. Unlocked On-Demand & MCP Tools
    const unlockedDeferredNames = agentRef
      ? agentRef
          .getActiveToolSchemas()
          .map((s) => s.name)
          .filter(
            (name) =>
              name !== "read" &&
              name !== "write" &&
              name !== "edit" &&
              name !== "bash" &&
              !isCoreActiveExtra(name),
          )
      : [];
    const unlockedToolsBlock =
      unlockedDeferredNames.length > 0
        ? `[Post-Compaction Unlocked Tools]\nAlready activated and immediately callable without tool_search: ${unlockedDeferredNames.join(", ")}`
        : undefined;

    // 5. Running Background Processes & Active Subagents (even outside /goal)
    const runtimeLines: string[] = [];
    for (const task of orchestrationHandle?.listBackgroundTasks() ?? []) {
      if (task.status === "running") {
        runtimeLines.push(`- Background task ${task.id}: "${task.title}" (${task.command})`);
      }
    }
    if (activeSubagentIds.size > 0) {
      runtimeLines.push(`- Active running subagents: ${[...activeSubagentIds].join(", ")}`);
    }
    const runtimeBlock =
      runtimeLines.length > 0
        ? `[Post-Compaction Running Tasks & Subagents]\n${runtimeLines.join("\n")}`
        : undefined;

    // 6. PostCompact Lifecycle Hook
    let postHookBlock: string | undefined;
    if (hookRunner) {
      const postRes = await hookRunner
        .dispatch({
          event: "PostCompact",
          sessionId,
          cwd,
          timestamp: new Date().toISOString(),
          extra: {
            summaryVersion: entry.summaryVersion,
            tokensBefore: entry.tokensBefore,
            tokensAfter: entry.tokensAfter ?? 0,
            reason: info?.reason ?? "auto",
          },
        })
        .catch(() => null);
      if (postRes?.additionalContext) {
        const ctxStr = Array.isArray(postRes.additionalContext)
          ? postRes.additionalContext.join("\n").trim()
          : typeof postRes.additionalContext === "string"
            ? postRes.additionalContext.trim()
            : "";
        if (ctxStr.length > 0) {
          postHookBlock = `[PostCompact Hook Context]\n${ctxStr}`;
        }
      }
    }

    const blocks = [
      continuityBlock,
      todoStore.formatForPostCompaction(),
      peers?.current ? undefined : goalManager.formatForPostCompaction(),
      planBlock,
      skillBlock,
      unlockedToolsBlock,
      runtimeBlock,
      formatRecentFilesPostCompaction(),
      postHookBlock,
    ].filter((b): b is string => Boolean(b && b.trim().length > 0));
    return blocks.length > 0 ? blocks.join("\n\n") : undefined;
  };

  const handleStopGate = async (ctx: StopGateContext): Promise<StopGateDecision | void> => {
    if (peers?.current) return;
    if (hookRunner) {
      const stopHook = await hookRunner
        .dispatch({
          event: "Stop",
          sessionId,
          cwd,
          timestamp: new Date().toISOString(),
          stopReason: "end_turn",
          turnNumber: ctx.turnIndex,
        })
        .catch(() => null);
      if (stopHook?.shouldContinue && stopHook.continuePrompt) {
        return {
          continueTurn: true,
          continuePrompt: stopHook.continuePrompt,
          ...(stopHook.reason ? { reason: stopHook.reason } : {}),
        };
      }
    }
    const goalDecision = await goalManager.evaluateStopGate(ctx);
    if (goalDecision?.continueTurn) {
      return goalDecision;
    }
    if (pluginHostHandle) {
      const pluginTurn = await pluginHostHandle
        .emitPluginHook("turn:complete", {
          sessionId,
          cwd,
          turnIndex: ctx.turnIndex,
          assistantText: ctx.assistantText,
          ...(ctx.unverifiedMutatedPaths ? { unverifiedMutatedPaths: ctx.unverifiedMutatedPaths } : {}),
        })
        .catch(() => null);
      if (pluginTurn?.action === "continue") {
        return {
          continueTurn: true,
          continuePrompt: pluginTurn.continuePrompt || "Continue.",
          ...(pluginTurn.reason ? { reason: pluginTurn.reason } : {}),
        };
      }
      const pluginIdle = await pluginHostHandle
        .emitPluginHook("session:idle", {
          sessionId,
          cwd,
          turnIndex: ctx.turnIndex,
          assistantText: ctx.assistantText,
        })
        .catch(() => null);
      if (pluginIdle?.action === "continue") {
        return {
          continueTurn: true,
          continuePrompt: pluginIdle.continuePrompt || "Continue.",
          ...(pluginIdle.reason ? { reason: pluginIdle.reason } : {}),
        };
      }
    }
    return goalDecision;
  };

  // Merge workspace/global rules (`AGENTS.md`, `ZENSHI.md`, `CLAUDE.md`, `.zenshi/rules/*.md`),
  // Layer 1 compact skill catalog, and persistent MEMORY.md / USER.md into staticInstructions.
  const shouldLoadStartupSkillsAndRules =
    options.enableSkills !== false &&
    (options.enableSkills === true ||
      Boolean(options.enableKnowledgeTools) ||
      Boolean(options.enableOrchestrationTools) ||
      Boolean(options.enableSearchTools) ||
      fs.existsSync(path.join(cwd, "AGENTS.md")) ||
      fs.existsSync(path.join(cwd, "ZENSHI.md")) ||
      fs.existsSync(path.join(cwd, "CLAUDE.md")) ||
      fs.existsSync(path.join(cwd, ".zenshi")) ||
      (options.homeDir !== undefined && fs.existsSync(path.join(homeDir, ".agents", "skills"))) ||
      hasSharedWorkspaceSkills(cwd));

  let discoveredRulesSection: string | undefined;
  let skillCatalogSection: string | undefined;
  if (shouldLoadStartupSkillsAndRules) {
    const startupLoader = await getSkillLoader();
    if (startupLoader) {
      try {
        const budgetedRules = startupLoader.loadBudgetedRules();
        if (budgetedRules.entries.length > 0) {
          const ruleParts: string[] = [];
          for (const entry of budgetedRules.entries) {
            if (entry.mode === "inline" && entry.content.trim().length > 0) {
              ruleParts.push(`[Rule: ${entry.id}]\n${entry.content.trim()}`);
            } else if (entry.mode === "pointer") {
              ruleParts.push(entry.pointerLine);
            }
          }
          if (ruleParts.length > 0) {
            discoveredRulesSection = ruleParts.join("\n\n");
          }
        }
      } catch {
        // Skip unreadable rules cleanly
      }
      try {
        const renderedIndex = startupLoader.renderIndex();
        if (renderedIndex.text.trim().length > 0) {
          skillCatalogSection = renderedIndex.text.trim();
        }
      } catch {
        // Skip index render failure cleanly
      }
    }
  }

  const knowledgeToolsActive = Boolean(
    options.enableKnowledgeTools || options.enableOrchestrationTools,
  );
  const multiStepExecutionBlock = knowledgeToolsActive
    ? [
        "## Multi-Step Execution Tracking (`update_steps` & `update_focus`)",
        "- On tasks with 3+ distinct steps, prefer `update_steps` (and `update_focus`) in parallel with the first tool call of step 1 (zero extra turns), with step 1 `\"in_progress\"` and remaining steps `\"pending\"` (aim for 3-8 short imperative titles of 2-6 plain words, no numbering).",
        "- Advance each finished step to `\"done\"` (or `\"skipped\"`/`\"failed\"`) and the next step to `\"in_progress\"` in parallel with its first tool call; call `update_steps` once more with all steps `\"done\"` before your final reply.",
        "- When running shell commands via `bash`, include a concise `toolSummary` (2-5 words) describing the task.",
        "- Skip `update_steps` for simple 1-2 step replies or pure questions.",
      ].join("\n")
    : undefined;
  const persistentMemoryBlock = knowledgeToolsActive
    ? loadPersistentMemoryInstructions(cwd, homeDir, 6_000, activeAutoMemory)
    : undefined;
  const renderStaticInstructions = () => [
    options.staticInstructions,
    discoveredRulesSection,
    skillCatalogSection,
    options.enableOrchestrationTools && options.onComputerRequest
      ? "For requested native desktop work, use `computer` via `tool_search`. Never substitute shell input after a denial or stop. Before any external UI automation, explain that managed Stop/Esc cannot reliably halt it and obtain explicit consent."
      : undefined,
    multiStepExecutionBlock,
    persistentMemoryBlock,
  ]
    .filter((s): s is string => Boolean(s && s.trim().length > 0))
    .join("\n\n");

  let mergedStaticInstructions = renderStaticInstructions();

  let activeSecretMasker: SecretMasker | undefined = options.secretMasker;

  const SCRUBBED_SECRET_ENV_KEYS = [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "ZENSHI_API_KEY",
    "EXA_API_KEY",
    "AWS_SECRET_ACCESS_KEY",
    "GITHUB_TOKEN",
  ] as const;

  const buildSandboxEnvOverrides = (): Record<string, string | undefined> | undefined => {
    const mode =
      options.approvalPolicy === "read-only"
        ? "read-only"
        : (activeExecutionPolicy?.policy ?? "always-proceed");
    if (mode !== "proceed-in-sandbox") return undefined;
    const sandboxHome = path.join(cwd, ".zenshi", "sandbox-home");
    const sandboxTmp = path.join(sandboxHome, "tmp");
    const sandboxCache = path.join(sandboxHome, "cache");
    const sandboxConfig = path.join(sandboxHome, "config");
    try {
      fs.mkdirSync(sandboxTmp, { recursive: true });
      fs.mkdirSync(sandboxCache, { recursive: true });
      fs.mkdirSync(sandboxConfig, { recursive: true });
    } catch {
      // Ignore mkdir race
    }
    const envOverrides: Record<string, string | undefined> = {
      HOME: sandboxHome,
      USERPROFILE: sandboxHome,
      TEMP: sandboxTmp,
      TMP: sandboxTmp,
      TMPDIR: sandboxTmp,
      NPM_CONFIG_CACHE: sandboxCache,
      XDG_CACHE_HOME: sandboxCache,
      XDG_CONFIG_HOME: sandboxConfig,
    };
    for (const secretKey of SCRUBBED_SECRET_ENV_KEYS) {
      envOverrides[secretKey] = undefined;
    }
    return envOverrides;
  };

  const defaultCompactionSummarizer =
    options.compactionSummarizer ??
    (activeRouter
      ? createLlmCompactionSummarizer(dynamicStreamFn, () => currentModelLabel)
      : undefined);

  const resolveActiveContextWindow = (groupOrModelId = currentModelLabel): number => {
    if (options.contextWindow !== undefined) {
      return options.contextWindow;
    }
    if (activeRouter) {
      const { pool } = activeRouter;
      const endpoints = activeRouter.listEndpoints().filter((e) => pool.isRoutable(e.id));
      const groups = activeRouter.listGroups();
      if (groupOrModelId.startsWith("model/")) {
        const pinned = activeRouter.pool.getEndpoint(groupOrModelId.slice("model/".length));
        return pinned
          ? pinned.contextWindow ?? inferModelCapabilities(pinned.model, pinned.baseUrl, pinned.dialect).contextWindow
          : inferModelCapabilities(groupOrModelId).contextWindow;
      }
      let candidate = endpoints.find((e) => e.id === groupOrModelId);
      if (!candidate) {
        const matchedGroup = groups.find((g) => g.id === groupOrModelId) ?? groups[0];
        if (matchedGroup) {
          const groupEps = matchedGroup.endpointIds
            .map((id) => endpoints.find((e) => e.id === id))
            .filter((e): e is NonNullable<typeof e> => e !== undefined);
          candidate = [...groupEps].sort(
            (a, b) => (a.priority ?? 100) - (b.priority ?? 100),
          )[0];
        }
      }
      candidate ??= endpoints[0];
      if (candidate) {
        return (
          candidate.contextWindow ??
          inferModelCapabilities(candidate.model, candidate.baseUrl, candidate.dialect)
            .contextWindow
        );
      }
    }
    return inferModelCapabilities(groupOrModelId).contextWindow;
  };

  const agent = new ZenshiAgent({
    cwd,
    model: activeModel,
    session,
    ...(activeRouter !== undefined ? { router: activeRouter } : {}),
    streamFn: async function* (req, opts) {
      // Manual summaries use the same session selection and tool-free request as auto-compaction.
      if (req.metadata?.["isCompaction"] === "true") {
        yield* dynamicStreamFn(req, opts);
        return;
      }
      let main = peers ? peers.modelRequest(req) : req;
      if (resumedCoordinator && !resumedCoordinator.signal.aborted && !peerMessaging?.blocksInput) {
        // Transient runtime context, never a new user message or an approval.
        const note = "The swarm was resumed. Continue the interrupted assignment as @coordinator. Check the board and active work before dispatch. Workers resume automatically. Do not duplicate their tasks or redo completed actions. Report models as provider · model and keep internal route IDs private unless requested. Respect existing permissions.";
        main = { ...main, system: typeof main.system === "string" ? `${main.system}\n${note}`
          : [...(main.system ?? []), { type: "text", text: note }] };
      }
      const coordinator = await orchestrationHandle?.coordinatorRoute();
      yield* dynamicStreamFn(coordinator
        ? { ...main, ...coordinator, routingRole: "coordinator" }
        : main, opts);
    },
    ...(coreActiveExtraTools.length > 0 ? { extraTools: coreActiveExtraTools } : {}),
    ...(deferredExtraTools.length > 0 ? { deferredTools: deferredExtraTools } : {}),
    toolGuard: effectiveGuard,
    toolContextProvider: () => {
      const sandboxEnv = buildSandboxEnvOverrides();
      const mode =
        options.approvalPolicy === "read-only" || isPlanReadOnlyLocked()
          ? "read-only"
          : (activeExecutionPolicy?.policy ?? "always-proceed");
      const kernelSandbox =
        mode === "read-only" && resolveNativeEngineBinaryPath()
          ? ({ mode: "read-only", workspaceDir: cwd } as const)
          : mode === "proceed-in-sandbox" && resolveNativeEngineBinaryPath()
            ? ({ mode: "workspace-write", workspaceDir: cwd } as const)
            : undefined;
      return {
        ...(sandboxEnv ? { isolateProcess: true, envOverrides: sandboxEnv } : {}),
        ...(kernelSandbox ? { isolateProcess: true, kernelSandbox } : {}),
        ...(orchestrationHandle
          ? {
              spawnBackgroundTask: (bgParams) =>
                orchestrationHandle!.spawnTask({
                  command: bgParams.command,
                  cwd: bgParams.cwd,
                  ...(bgParams.title ? { title: bgParams.title } : {}),
                  ...(sandboxEnv ? { envOverrides: sandboxEnv } : {}),
                }),
            }
          : {}),
      };
    },
    ...(options.outputBudget !== undefined ? { outputBudget: options.outputBudget } : {}),
    ...(options.basePrompt !== undefined ? { basePrompt: options.basePrompt } : {}),
    ...(mergedStaticInstructions.length > 0
      ? { staticInstructions: mergedStaticInstructions }
      : {}),
    ...(options.maxTurns !== undefined ? { maxTurns: options.maxTurns } : {}),
    ...(options.maxParallelWorkers !== undefined
      ? { maxParallelToolConcurrency: options.maxParallelWorkers }
      : {}),
    ...(options.maxOutputTokens !== undefined ? { maxOutputTokens: options.maxOutputTokens } : {}),
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.reasoningEffort !== undefined ? { reasoningEffort: options.reasoningEffort } : {}),
    ...(options.persistentReasoning ? { persistentReasoning: true } : {}),
    contextWindow: resolveActiveContextWindow(activeModel),
    resolveStatusWindow: (model, endpointId) => options.contextWindow ?? resolveStatusWindow(model, endpointId),
    ...(options.reserveTokens !== undefined ? { reserveTokens: options.reserveTokens } : {}),
    ...(options.keepRecentTokens !== undefined
      ? { keepRecentTokens: options.keepRecentTokens }
      : {}),
    ...(options.autoCompact !== undefined ? { autoCompact: options.autoCompact } : {}),
    ...(defaultCompactionSummarizer !== undefined
      ? { compactionSummarizer: defaultCompactionSummarizer }
      : {}),
    onBeforeCompaction: handleBeforeCompaction,
    onAfterCompaction: handleAfterCompaction,
    onTransformContext: async (info) => {
      if (!pluginHostHandle) return undefined;
      const res = await pluginHostHandle
        .emitPluginHook("context:transform", {
          sessionId: info.sessionId,
          cwd: info.cwd,
          turnIndex: info.turnIndex,
          model: info.model,
          systemPrompt: info.systemPrompt,
          messages: info.messages,
        })
        .catch(() => undefined);
      if (!res) return undefined;
      return {
        ...(res.transformedMessages
          ? { messages: res.transformedMessages as typeof info.messages }
          : {}),
        ...(res.additionalContext ? { additionalContext: res.additionalContext } : {}),
      };
    },
    onBeforeTurn: async (info) => {
      if (!pluginHostHandle) return undefined;
      const res = await pluginHostHandle
        .emitPluginHook("turn:before", {
          sessionId: info.sessionId,
          cwd: info.cwd,
          turnIndex: info.turnIndex,
          model: info.model,
          prefixHash: info.prefixHash,
          messages: info.messages,
          ...(info.maxOutputTokens !== undefined ? { maxOutputTokens: info.maxOutputTokens } : {}),
        })
        .catch(() => undefined);
      if (!res) return undefined;
      return {
        ...(res.cancelled ? { cancel: true, ...(res.cancelReason ? { reason: res.cancelReason } : {}) } : {}),
        ...(res.maxOutputTokens !== undefined ? { maxOutputTokens: res.maxOutputTokens } : {}),
        ...(res.additionalContext ? { additionalContext: res.additionalContext } : {}),
      };
    },
    onBeforeStep: async (info) => {
      if (!pluginHostHandle) return undefined;
      const res = await pluginHostHandle
        .emitPluginHook("step:before", {
          sessionId: info.sessionId,
          turn: info.turnIndex,
          step: info.stepIndex,
          providerId: lastResolvedProviderId ?? currentModelLabel,
          model: info.model,
          callCount: totalModelCalls,
          callsByProvider: { ...modelCallsByProvider },
          isSubagent: Boolean(options.isSubagent),
          ...(options.parentSessionId !== undefined
            ? { parentSessionId: options.parentSessionId }
            : {}),
        })
        .catch(() => undefined);
      if (!res) return undefined;
      return {
        ...(res.cancelled
          ? { cancel: true, ...(res.cancelReason ? { reason: res.cancelReason } : {}) }
          : {}),
        ...(res.injectPrompt ? { injectPrompt: res.injectPrompt } : {}),
      };
    },
    onAfterTurn: async (info) => {
      if (!pluginHostHandle) return undefined;
      const res = await pluginHostHandle
        .emitPluginHook("turn:after", {
          sessionId: info.sessionId,
          cwd: info.cwd,
          turnIndex: info.turnIndex,
          model: info.model,
          stopReason: info.stopReason,
          outputTokens: info.outputTokens,
          hadError: info.hadError,
          ...(info.maxOutputTokens !== undefined ? { maxOutputTokens: info.maxOutputTokens } : {}),
        })
        .catch(() => undefined);
      if (!res || res.nextMaxOutputTokens === undefined) return undefined;
      return { nextMaxOutputTokens: res.nextMaxOutputTokens };
    },
    onStopGate: handleStopGate,
  });
  agentRef = agent;
  agentCompactorRef = (opts) => agent.compact(opts);
  // Each committed input owns a snapshot window. Tool rounds, retries and internal
  // continuations stay with the input that caused them, including queue wake-ups.
  agent.subscribe((event) => {
    if (event.type === "agent_end") {
      commitCheckpoint();
    } else if (event.type === "agent_start" || event.type === "steering_injected" ||
        (event.type === "followup_started" && !event.internal)) {
      commitCheckpoint();
      if (event.type !== "agent_start") promptWorkerSelection = undefined;
      const label = event.type === "agent_start" ? checkpointLabel ?? "Queued turn" : event.text;
      checkpointLabel = undefined;
      checkpoints.beginTurn(label, event.leafIdBefore ?? null, event.userEntryId);
    }
  });
  agent.subscribe(async (event) => {
    if (event.type === "error" && event.error.code === "MCP_REPEATED_FAILURE" &&
        goalManager.getSnapshot().status === "active") {
      await goalManager.handleSlashCommand("/goal pause");
    }
  });
  const bindPluginSession = (pluginHostHandle: LoadedPluginHostAdapter) => {
    pluginHostHandle.setSessionCompactor(async (opts) => {
      const entry = await agent.compact({
        ...(opts?.customInstructions ? { customInstructions: opts.customInstructions } : {}),
        ...(opts?.reason === "overflow" ? { allowFullCompaction: true } : {}),
      });
      if (!entry) {
        return { compacted: false, reason: "Nothing eligible to compact." };
      }
      return {
        compacted: true,
        summary: entry.summary,
        tokensBefore: entry.tokensBefore,
        ...(entry.tokensAfter !== undefined ? { tokensAfter: entry.tokensAfter } : {}),
      };
    });
    pluginHostHandle.setSessionMessageSender(async (text) => {
      if (peerMessaging?.blocksInput) return { queued: false, reason: PEER_BUSY };
      agent.followUp(text);
      return { queued: true };
    });
    pluginHostHandle.setSessionInfoProvider(async (requestedId) => {
      if (requestedId !== undefined && requestedId !== sessionId) return undefined;
      const stats = agent.getStats();
      return {
        id: sessionId,
        cwd,
        groupId: currentModelLabel,
        providerId: lastResolvedProviderId ?? currentModelLabel,
        model: agent.model,
        ...(agent.reasoningEffort !== undefined ? { reasoningEffort: agent.reasoningEffort } : {}),
        status: agent.isRunning ? "running" : "idle",
        callCount: totalModelCalls,
        callsByProvider: { ...modelCallsByProvider },
        turnCount: stats.turns,
        queuedCount: agent.pendingSteeringCount + agent.pendingFollowUpCount,
        isSubagent: Boolean(options.isSubagent),
        ...(options.parentSessionId !== undefined
          ? { parentSessionId: options.parentSessionId }
          : {}),
      };
    });
    pluginHostHandle.setSessionMessagesProvider(async (msgOpts) => {
      if (msgOpts?.sessionId !== undefined && msgOpts.sessionId !== sessionId) return [];
      const limit = Math.max(1, Math.min(500, Math.floor(msgOpts?.limit ?? 50)));
      const branch = session.getBranch();
      const messageEntries = branch.filter(
        (e): e is Extract<typeof e, { kind: "message" }> => e.kind === "message",
      );
      return messageEntries.slice(-limit).map((e) => {
        const text = e.content
          .filter((p): p is { readonly type: "text"; readonly text: string } => p.type === "text")
          .map((p) => p.text)
          .join("\n");
        return {
          id: e.id,
          role: e.role,
          text,
          ...(lastResolvedProviderId ? { providerId: lastResolvedProviderId } : {}),
          ...(e.model !== undefined ? { model: e.model } : {}),
          ...(e.stopReason === "cancelled" ? { interrupted: true } : {}),
          timestamp: e.timestamp,
        };
      });
    });
    pluginHostHandle.setSubagentsProvider(async () => {
      return [...subagentSnapshots.values()].map((s) => ({
        id: s.id,
        runId: s.id,
        name: s.name,
        status: s.status === "done" ? "completed" : s.status,
        parentSessionId: s.parentSessionId,
        model: s.model,
      }));
    });
    pluginHostHandle.setSessionSteerer(async (text, steerOpts) => {
      if (peerMessaging?.blocksInput) return { queued: false, reason: PEER_BUSY };
      agent.steer(text, {
        ...(steerOpts?.interrupt !== undefined ? { interrupt: steerOpts.interrupt } : {}),
        wakeIfIdle: true,
      });
      return { queued: true };
    });
    pluginHostHandle.setSessionCreator(async (createOpts) => {
      if (options.onPluginSessionCreate) {
        return await options.onPluginSessionCreate({
          ...createOpts,
          parentSessionId: createOpts.parentSessionId ?? sessionId,
        });
      }
      try {
        const childHandle = await createAgentSession({
          cwd: createOpts.cwd ?? cwd,
          homeDir,
          ...(createOpts.groupId ? { group: createOpts.groupId } : {}),
          ...(createOpts.model ? { model: createOpts.model } : {}),
          ...(createOpts.reasoningEffort
            ? { reasoningEffort: createOpts.reasoningEffort as ReasoningEffort }
            : {}),
          ...(activeRouter ? { router: activeRouter } : {}),
          ...(options.streamFn ? { streamFn: options.streamFn } : {}),
          parentSessionId: createOpts.parentSessionId ?? sessionId,
          enableLocalPlugins: false,
        });
        if (createOpts.initialPrompt && createOpts.initialPrompt.trim().length > 0 && createOpts.start !== false) {
          void childHandle.prompt(createOpts.initialPrompt).catch(() => undefined);
        }
        return { ok: true, sessionId: childHandle.sessionId };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
    pluginHostHandle.setLlmCompleter(async (llmOpts) => {
      if (!activeRouter) {
        return { ok: false, error: "No configured model router available." };
      }
      const targetModel =
        llmOpts.model?.trim() ||
        (llmOpts.tier === "auxiliary" && activeAuxiliaryEndpointId
          ? `model/${activeAuxiliaryEndpointId}`
          : agent.model);
      try {
        const res = await activeRouter.complete({
          model: targetModel,
          ...(llmOpts.system ? { system: llmOpts.system } : {}),
          messages: [{ role: "user", content: [{ type: "text", text: llmOpts.prompt }] }],
          ...(llmOpts.maxTokens !== undefined ? { maxOutputTokens: llmOpts.maxTokens } : {}),
          ...(llmOpts.temperature !== undefined ? { temperature: llmOpts.temperature } : {}),
          metadata: { sessionId, source: "plugin-llm-facade" },
        });
        return {
          ok: true,
          text: res.text,
          ...(res.model ? { model: res.model } : {}),
        };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    });
  };
  if (pluginHostHandle) bindPluginSession(pluginHostHandle);

  const replaceBundleTools = (previous: readonly CoreTool[], next: readonly CoreTool[]) => {
    const retained = combinedExtraTools.filter((tool) => !previous.includes(tool));
    const additions = next.filter((tool) => !retained.some((other) => other.schema.name === tool.schema.name));
    combinedExtraTools.splice(0, combinedExtraTools.length, ...retained, ...additions);
    agent.replaceExtensionTools(previous, additions.filter((tool) => isCoreActiveExtra(tool.schema.name)),
      additions.filter((tool) => !isCoreActiveExtra(tool.schema.name)));
  };
  const refreshMcp = async () => {
    const prev = mcpBundleHandle;
    mcpBundleHandle = null;
    replaceBundleTools([...(prev?.tools ?? []), ...mcpHelpers], []);
    await prev?.dispose().catch(() => undefined);
    if (mcpEnabled()) {
      mcpBundleHandle = await loadOptionalWorkspaceMcpTools(cwd, options.extensionsDir, disabledSet);
      replaceBundleTools([], [...(mcpBundleHandle?.tools ?? []), ...mcpHelpers]);
      watchMcpChanges(mcpBundleHandle);
    }
    return (mcpBundleHandle?.tools ?? []).map((tool) => tool.schema.name);
  };
  async function refreshSkillCatalog(): Promise<readonly SkillSummaryInfo[]> {
    const loader = await getSkillLoader();
    loader?.reload();
    if (loader && options.enableSkills !== false) {
      skillCatalogSection = loader.renderIndex().text.trim();
      mergedStaticInstructions = renderStaticInstructions();
      agent.replaceStaticInstructions(mergedStaticInstructions);
    }
    return loader?.skills ?? [];
  }

  let extensionQueue = Promise.resolve();
  let closing = false;
  const mcpDiscovery = new AbortController();
  const rediscoverMcp = (handle: LoadedMcpBundleHandle, names?: readonly string[], signal?: AbortSignal) => {
    const request = extensionQueue.then(async () => {
      if (closing || !mcpEnabled() || mcpBundleHandle !== handle || !handle.rediscover) return;
      const previous = handle.tools;
      const abort = signal ? AbortSignal.any([signal, mcpDiscovery.signal]) : mcpDiscovery.signal;
      abort.throwIfAborted();
      await handle.rediscover(names, abort);
      if (!closing && mcpBundleHandle === handle) replaceBundleTools(previous, handle.tools);
    });
    extensionQueue = request.then(() => undefined, () => undefined);
    return request;
  };
  function watchMcpChanges(handle: LoadedMcpBundleHandle | null) {
    if (!handle) return;
    const pending = new Set<string>();
    let active = false;
    handle.watchToolChanges?.(async (names) => {
      if (closing || mcpBundleHandle !== handle) return;
      for (const name of names) pending.add(name);
      if (active) return;
      active = true;
      try {
        while (pending.size && !closing && mcpBundleHandle === handle) {
          const batch = [...pending];
          pending.clear();
          await rediscoverMcp(handle, batch).catch(() => undefined);
        }
      } finally {
        active = false;
      }
    });
  }
  watchMcpChanges(mcpBundleHandle);
  const reloadSkills: AgentSessionHandle["reloadSkills"] = (update = {}) => {
    const request = extensionQueue.then(async () => {
      if (closing) return [];
      const previousDisabled = new Set(disabledSet);
      if (update.disabledCapabilities) {
        disabledSet.clear();
        for (const id of update.disabledCapabilities) disabledSet.add(id);
        skillLoaderPromise = null;
      }
      if (update.localPluginDirs) localPluginDirs = update.localPluginDirs;
      if (localPluginsEnabled) {
        let discovered: readonly CoreTool[];
        if (pluginHostHandle) {
          discovered = await pluginHostHandle.reload(localPluginDirs, update.preserveMounted === true);
        } else {
          pluginHostHandle = await openPluginHost();
          if (pluginHostHandle) bindPluginSession(pluginHostHandle);
          discovered = pluginHostHandle?.tools ?? [];
        }
        const retained = combinedExtraTools.filter((tool) => !pluginTools.includes(tool));
        const names = new Set(retained.map((tool) => tool.schema.name));
        const next = discovered.filter((tool) => !names.has(tool.schema.name));
        if (pluginTools.length || next.length) {
          agent.replaceExtensionTools(pluginTools, next);
          combinedExtraTools.splice(0, combinedExtraTools.length, ...retained, ...next);
          pluginTools = next;
          localPluginToolNames.clear();
          for (const tool of next) localPluginToolNames.add(tool.schema.name);
        }
      }
      const changed = (id: string) => previousDisabled.has(id) !== disabledSet.has(id);
      if (changed("zenshi.bundle.swarm") && orchestrationHandle) {
        const tools = orchestrationHandle.tools.filter((tool) => swarmToolNames.has(tool.schema.name));
        replaceBundleTools(tools, disabledSet.has("zenshi.bundle.swarm") ? [] : tools);
      }
      if (changed("zenshi.bundle.scheduler") && schedulerTool) {
        replaceBundleTools([schedulerTool], disabledSet.has("zenshi.bundle.scheduler") ? [] : [schedulerTool]);
      }
      if (changed("zenshi.bundle.search") && options.enableSearchTools) {
        const previous = loadedSearchTools;
        loadedSearchTools = disabledSet.has("zenshi.bundle.search") ? [] : await loadOptionalSearchTools();
        workerTools.splice(0, workerTools.length, ...loadedSearchTools, ...loadedWebTools);
        replaceBundleTools(previous, loadedSearchTools);
      }
      if (supportsMcp && (update.refreshMcp || [...previousDisabled, ...disabledSet].some((id) =>
        changed(id) && (id.startsWith("local.mcp.") || id === "zenshi.bundle.mcp-client" || id === "zenshi.mcp.filesystem")))) {
        await refreshMcp();
      }
      return refreshSkillCatalog();
    });
    extensionQueue = request.then(() => undefined, () => undefined);
    return request;
  };

  if (activeExecutionPolicy?.policy === "plan" || modelPlanModeActive) {
    agent.activateTools(["enter_plan_mode", "exit_plan_mode"]);
  }

  let substantiveTurnsSinceReview = 0;
  let lastMemoryReviewAt = 0;
  let memoryReviewInFlight = false;
  const memoryReviewCooldownMs = Math.max(0, options.memoryReviewCooldownMs ?? 45_000);
  const MEMORY_CUE_RE =
    /(?:我叫|叫我|称呼我|我是|记住|记一下|我的偏好|我的习惯|以后都|默认用|上次对话|之前对话|\bmy name is\b|\bcall me\b|\bi prefer\b|\bremember that\b|\bremember my\b|\bsave to memory\b|\buser\.md\b|\bmemory\.md\b)/i;

  const interactionTools = (text: string): string[] => {
    const desktopCue = Boolean(options.onComputerRequest) && (
      /\b(?:computer(?: use)?|control (?:my |the )?desktop|desktop (?:app|window|automation)|(?:inspect|see|look at|capture) (?:my |the )?screen|mouse|keyboard|list_windows|get_window_state|type_text|press_key)\b|电脑操作|操作电脑|电脑控制|控制电脑|桌面(?:应用|操作|窗口|自动化)|(?:查看|看下|看看|截取|点击)(?:我的|当前)?(?:屏幕|窗口)|鼠标|键盘/i.test(text) ||
      /\b(?:click|type|paste|switch to|screenshot)\b.{0,32}\bwindow\b|(?:点击|切换到|截取).{0,10}窗口|窗口.{0,10}(?:输入|粘贴|截图)/i.test(text)
    );
    const tools = peerMessaging?.routePrompt(text, desktopCue) ? peerMessaging.tools.map((tool) => tool.schema.name) : [];
    if (desktopCue) tools.push("computer");
    return tools;
  };

  const preActivateDeferredForPrompt = (promptText: string, forceMemory = false): void => {
    const toActivate = interactionTools(promptText);
    if (forceMemory || MEMORY_CUE_RE.test(promptText)) {
      toActivate.push("memory", "session_search");
    }
    if (/\bswarm\b|runswarm|蜂群|多智能体/i.test(promptText)) {
      toActivate.push("swarm", "post_message", "read_board", "swarm_wait");
    }
    if (
      activeExecutionPolicy?.policy === "plan" ||
      modelPlanModeActive ||
      turnReadOnlyActive ||
      /\/plan\b|\bplan\s*mode\b|enter_plan_mode|exit_plan_mode/i.test(promptText)
    ) {
      toActivate.push("enter_plan_mode", "exit_plan_mode");
    }
    if (/\bbrowser\b|内置浏览器|set-of-mark|@e\d+|https?:\/\/(?:localhost|127\.0\.0\.1)/i.test(promptText)) {
      toActivate.push("browser");
    }
    if (/\.ipynb\b|\bnotebook\b|\bjupyter\b/i.test(promptText)) {
      toActivate.push("notebook_edit");
    }
    if (/\bsubagents?\b|invoke_subagent|define_subagent|list_subagent_models|子智能体|子代理/i.test(promptText)) {
      toActivate.push("define_subagent", "invoke_subagent", "list_subagent_models");
    }
    if (/\bweb_search\b|\bweb_fetch\b|\bcode_search\b|联网搜索/i.test(promptText)) {
      toActivate.push("web_search", "code_search", "web_fetch");
    }
    const connectedMcpServers = mcpBundleHandle?.serverNames ?? [];
    const mentionsConnectedServer = connectedMcpServers.some((srv) =>
      promptText.toLowerCase().includes(srv.toLowerCase()),
    );
    if (/\bmcp\b|runmcp|@mcp/i.test(promptText) || mentionsConnectedServer) {
      toActivate.push("list_mcp_resources", "read_mcp_resource", "refresh_mcp_tools");
      for (const dt of combinedExtraTools) {
        if (dt.schema.name.startsWith("mcp_")) {
          toActivate.push(dt.schema.name);
        }
      }
    }
    if (toActivate.length > 0) {
      agent.activateTools(toActivate);
    }
  };

  // Steering can change the requested tools without starting a new model loop.
  if (peerMessaging) agent.subscribe((event) => {
    if (event.type === "agent_end") peerMessaging.resetPrompt();
    if (event.type === "steering_injected" || event.type === "followup_started") {
      const tools = interactionTools(event.text);
      if (tools.length) agent.activateTools(tools);
    }
  });

  const proactiveLoop = new SessionProactiveLoopManager({
    isBusy: () => Boolean(peerMessaging?.blocksInput) || agent.isRunning || goalManager.getSnapshot().status === "active",
    onFirePrompt: (wakeupPrompt) => {
      if (peerMessaging?.blocksInput) return;
      if (!agent.isRunning) {
        void agent.prompt(wakeupPrompt).catch(() => undefined);
      } else {
        agent.followUp(wakeupPrompt);
      }
    },
  });

  const expandSlashSkillPrompt = async (
    rawPrompt: string,
  ): Promise<{ readonly matchedSkill?: string; readonly expandedPrompt: string }> => {
    const trimmed = rawPrompt.trim();
    if (!trimmed.startsWith("/")) {
      return { expandedPrompt: rawPrompt };
    }
    const loader = await getSkillLoader();
    if (!loader) {
      return { expandedPrompt: rawPrompt };
    }
    const matched = loader.resolveSlashInvocation(trimmed);
    if (!matched) {
      return { expandedPrompt: rawPrompt };
    }
    if (hookRunner) {
      const preInv = await hookRunner
        .dispatch({
          event: "PreInvocation",
          sessionId,
          cwd,
          timestamp: new Date().toISOString(),
          skillName: matched.skill.name,
        })
        .catch(() => null);
      if (preInv && !preInv.allowed) {
        return { expandedPrompt: rawPrompt };
      }
    }
    try {
      const activated = loader.activateSkill(trimmed, { trigger: "slash" });
      const skillMeta = activated.skill as { readonly name: string; readonly filePath?: string };
      activatedSkillHistory.set(skillMeta.name, skillMeta.filePath);
      if (hookRunner) {
        void hookRunner
          .dispatch({
            event: "PostInvocation",
            sessionId,
            cwd,
            timestamp: new Date().toISOString(),
            skillName: activated.skill.name,
          })
          .catch(() => undefined);
      }
      return {
        matchedSkill: activated.skill.name,
        expandedPrompt: activated.turnMessage.content,
      };
    } catch {
      return { expandedPrompt: rawPrompt };
    }
  };

  const ensureMcpBundleLoaded = async (): Promise<LoadedMcpBundleHandle | null> => {
    if (!mcpBundleHandle && mcpEnabled()) {
      mcpBundleHandle = await loadOptionalWorkspaceMcpTools(
        cwd,
        options.extensionsDir,
        disabledSet,
      );
      watchMcpChanges(mcpBundleHandle);
    }
    return mcpBundleHandle;
  };

  const listMcpResources = async (
    server?: string,
  ): Promise<
    Array<{
      server: string;
      uri: string;
      name?: string;
      description?: string;
      mimeType?: string;
    }>
  > => {
    const bundle = await ensureMcpBundleLoaded();
    if (!bundle) return [];
    const targetServer = server?.trim() ? server.trim() : undefined;
    const list = await bundle.listResources(targetServer);
    return list.map((item) => ({
      server: item.server,
      uri: item.uri,
      ...(item.name ? { name: item.name } : {}),
      ...(item.description ? { description: item.description } : {}),
      ...(item.mimeType ? { mimeType: item.mimeType } : {}),
    }));
  };

  const readMcpResource = async (
    server: string,
    uri: string,
    signal?: AbortSignal,
  ): Promise<{
    server: string;
    uri: string;
    content: string;
    mimeType?: string;
  }> => {
    const cleanServer = server.trim();
    const cleanUri = uri.trim();
    if (!cleanServer || !cleanUri) {
      throw new Error("Both 'server' and 'uri' are required.");
    }
    const bundle = await ensureMcpBundleLoaded();
    if (!bundle) {
      throw new Error("No MCP servers are currently connected.");
    }
    const detail = await bundle.readResourceDetail(cleanServer, cleanUri, signal);
    return {
      server: detail.server,
      uri: detail.uri,
      content: detail.content,
      ...(detail.mimeType ? { mimeType: detail.mimeType } : {}),
    };
  };

  const hydrateMcpResourceMentions = async (
    promptText: string,
    rawSourceText: string,
    signal?: AbortSignal,
  ): Promise<string> => {
    const refs = extractMcpResourceMentions(`${rawSourceText}\n${promptText}`);
    if (refs.length === 0) return promptText;
    const blocks: string[] = [];
    for (const ref of refs) {
      if (blocks.length >= 3) break;
      try {
        const res = await readMcpResource(ref.server, ref.uri, signal);
        const snippet = res.content.slice(0, 20_000);
        blocks.push(`[Referenced MCP Resource @mcp:${ref.server}:${ref.uri}]\n${snippet}`);
      } catch {
        // Ignore unreachable or unknown MCP mention cleanly
      }
    }
    return blocks.length > 0 ? `${promptText}\n\n${blocks.join("\n\n")}` : promptText;
  };

  const getMcpStatus = (): SessionMcpStatus => ({
    connectedServers: mcpBundleHandle?.serverNames ?? [],
    toolCount: mcpBundleHandle?.tools.length ?? 0,
    errors: mcpBundleHandle?.errors ?? {},
  });

  const computeContextBreakdown = (): SessionContextBreakdown => {
    const memoryTokens = mergedStaticInstructions ? estimateTextTokens(mergedStaticInstructions) : 0;
    const activeSchemas = agent.getActiveToolSchemas();
    const deferredSchemas = agent.getDeferredToolSchemas();
    const toolSchemaText = JSON.stringify(activeSchemas);
    const toolTokens = estimateTextTokens(toolSchemaText);
    const systemTokens = Math.max(
      120,
      agent.stablePrefix.estimatedTokens - memoryTokens - Math.min(toolTokens, agent.stablePrefix.estimatedTokens - 120),
    );
    const activatedExtraSchemas = activeSchemas.slice(4 + coreActiveExtraTools.length);
    return {
      sessionId,
      systemTokens,
      toolTokens,
      memoryTokens,
      ...computeBranchContextBreakdown(session, agent.stablePrefix, activatedExtraSchemas),
      windowTokens: resolveActiveContextWindow(),
      toolCount: activeSchemas.length,
      deferredToolCount: deferredSchemas.length,
      prefixHash: agent.stablePrefix.prefixHash,
    };
  };

  const makeLocalSummary = (finalText: string): AgentRunSummary => ({
    sessionId,
    leafId: session.getLeafId(),
    turns: 0,
    toolCalls: 0,
    stopReason: "end_turn",
    finalText,
    usage: createTokenUsage({ input: 0, output: 0 }),
    cacheHitRatio: 0,
    prefixHash: agent.stablePrefix.prefixHash,
    estimatedContextTokens: agent.getEstimatedContextTokens(),
  });

  const performUndo = (turns = 1): RollbackResult & { readonly leafId: string | null } => {
    const count = Math.max(1, Math.floor(turns));
    const inputs = session.getBranch().filter((entry) => checkpoints.hasTurn(entry.id));
    const selected = inputs.at(-count) ?? inputs[0];
    const rb = checkpoints.rollback(selected ? { userEntryId: selected.id } : { count });
    options.onCheckpointUpdate?.(checkpoints.listCheckpoints());
    let targetLeaf: string | null = rb.targetLeafId;
    if (!rb.ok) {
      // Even if no files were edited, walk back `count` user message entries in the session branch
      const branch = session.getBranch();
      const userIndices: number[] = [];
      for (let i = 0; i < branch.length; i += 1) {
        const entry = branch[i]!;
        if (entry.kind === "message" && entry.role === "user") {
          userIndices.push(i);
        }
      }
      if (userIndices.length > 0) {
        const cutIdx = userIndices[Math.max(0, userIndices.length - count)]!;
        targetLeaf = cutIdx > 0 ? branch[cutIdx - 1]!.id : null;
      }
    }
    const nextLeaf = session.forkAt(targetLeaf);
    return { ...rb, leafId: nextLeaf };
  };

  /**
   * Resolve runtime slash commands (`/goal`, `/subgoal`, `/moa`, `/boost`, `/review`,
   * `/btw`, `/rollback`, `/undo`, `/init`, `/refine`, `/loop`, `/verify`, `/plan`)
   * into either a zero-LLM local response or an enriched prompt execution.
   */
  const prepareSlashOrPrompt = async (
    rawText: string,
    signal?: AbortSignal,
    goalContext?: string,
    fileMentions?: FileMentionContext,
  ): Promise<
    | { readonly mode: "local"; readonly output: string }
    | { readonly mode: "agent"; readonly prompt: string; readonly readOnlyTurn?: boolean }
  > => {
    const source = rawText.slice(0, fileMentions?.sourceLength);
    const withFiles = (text: string) =>
      hydrateWorkspaceMentions(text, cwd, fileMentions?.handledPaths) + rawText.slice(source.length);
    const trimmed = rawText.trim();
    if (!trimmed.startsWith("/")) {
      return { mode: "agent", prompt: withFiles(source) };
    }

    const spaceIdx = trimmed.search(/\s/);
    const cmd = (spaceIdx === -1 ? trimmed : trimmed.slice(0, spaceIdx)).toLowerCase();
    const rest = spaceIdx === -1 ? "" : trimmed.slice(spaceIdx).trim();

    if (cmd === "/compact") {
      const entry = await agent.compact({
        useLlm: true,
        ...(signal ? { signal } : {}),
        ...(rest.length > 0 ? { customInstructions: rest } : {}),
      });
      if (!entry) {
        return {
          mode: "local",
          output: "Conversation context is already compact (no historical turns to summarize yet).",
        };
      }
      const saved = Math.max(0, entry.tokensBefore - (entry.tokensAfter ?? 0));
      return {
        mode: "local",
        output: `Context compacted (v${entry.summaryVersion}): ${entry.tokensBefore.toLocaleString()} → ${(entry.tokensAfter ?? 0).toLocaleString()} tokens (saved ${saved.toLocaleString()} tokens)${rest ? ` · focus: "${rest}"` : ""}.`,
      };
    }

    if (cmd === "/context") {
      const bd = computeContextBreakdown();
      const pct = ((bd.totalTokens / Math.max(1, bd.windowTokens)) * 100).toFixed(1);
      const deferredNote =
        bd.deferredToolCount && bd.deferredToolCount > 0
          ? ` (+${bd.deferredToolCount} deferred on-demand via tool_search)`
          : "";
      return {
        mode: "local",
        output: [
          `Context Occupancy: ${bd.totalTokens.toLocaleString()} / ${bd.windowTokens.toLocaleString()} tokens (${pct}%)`,
          `- System Prefix & Core Harness: ${bd.systemTokens.toLocaleString()} tokens (hash: ${bd.prefixHash.slice(0, 12)})`,
          `- Active Tool Schemas (${bd.toolCount} tools${deferredNote}): ~${bd.toolTokens.toLocaleString()} tokens`,
          `- Instructions & Persistent Memory: ${bd.memoryTokens.toLocaleString()} tokens`,
          `- Conversation Branch (${bd.messageCount} messages): ${bd.messageTokens.toLocaleString()} tokens`,
        ].join("\n"),
      };
    }

    if (cmd === "/mcp") {
      if (rest.toLowerCase() === "refresh" && mcpBundleHandle) {
        await rediscoverMcp(mcpBundleHandle, undefined, signal);
      }
      const st = getMcpStatus();
      const errEntries = Object.entries(st.errors);
      const mcpTools = combinedExtraTools
        .filter((t) => t.schema.name.startsWith("mcp_"))
        .map((t) => t.schema.name);
      return {
        mode: "local",
        output: [
          `MCP Runtime Status:`,
          `- Connected Servers (${st.connectedServers.length}): ${st.connectedServers.join(", ") || "(none)"}`,
          `- Mounted MCP Tools (${mcpTools.length}): ${mcpTools.slice(0, 20).join(", ") || "(none)"}${mcpTools.length > 20 ? ` (+${mcpTools.length - 20} more)` : ""}`,
          ...(errEntries.length > 0
            ? [`- Connection Errors (${errEntries.length}):`, ...errEntries.map(([k, v]) => `  * ${k}: ${v}`)]
            : ["- Connection Errors: 0"]),
        ].join("\n"),
      };
    }

    if (cmd === "/hooks") {
      const wsHooksPath = path.join(cwd, ".zenshi", "hooks.json");
      const userHooksPath = path.join(homeDir, ".zenshi", "hooks.json");
      const sources = [
        { label: "Workspace (.zenshi/hooks.json)", file: wsHooksPath },
        { label: "User (~/.zenshi/hooks.json)", file: userHooksPath },
      ];
      const lines = [`Lifecycle Hooks (${hookRunner ? "ACTIVE" : "NONE CONFIGURED"}):`];
      for (const src of sources) {
        if (fs.existsSync(src.file)) {
          try {
            const parsed = JSON.parse(fs.readFileSync(src.file, "utf8")) as Record<string, unknown>;
            const root =
              parsed["hooks"] && typeof parsed["hooks"] === "object"
                ? (parsed["hooks"] as Record<string, unknown>)
                : parsed;
            lines.push(`- ${src.label}: events [${Object.keys(root).join(", ") || "none"}]`);
          } catch (err) {
            lines.push(`- ${src.label}: invalid JSON (${err instanceof Error ? err.message : String(err)})`);
          }
        } else {
          lines.push(`- ${src.label}: not present`);
        }
      }
      return { mode: "local", output: lines.join("\n") };
    }

    if (cmd === "/doctor") {
      const bd = computeContextBreakdown();
      const mcpSt = getMcpStatus();
      const nativeSt = await getNativeEngineStatus();
      const loader = await getSkillLoader();
      const skillCount = loader ? loader.skills.length : 0;
      const epCount = activeRouter ? activeRouter.listEndpoints().length : 0;
      const groupCount = activeRouter ? activeRouter.listGroups().length : 0;
      const mcpErrCount = Object.keys(mcpSt.errors).length;
      return {
        mode: "local",
        output: [
          `Zenshi Diagnostics (/doctor):`,
          `- Workspace: ${cwd} (${fs.existsSync(path.join(cwd, ".git")) ? "git repository" : "non-git directory"})`,
          `- Native Rust Engine: ${nativeSt.available ? `active (v${nativeSt.version ?? "0.1.0"}, ${nativeSt.platform}/${nativeSt.arch}, capabilities: ${(nativeSt.capabilities ?? []).join(", ")})` : "fallback-js"}`,
          `- Active Model / Group: ${agent.model} (${epCount} endpoint(s), ${groupCount} routing group(s))`,
          `- Prompt Prefix Cache: healthy (${bd.prefixHash.slice(0, 12)}, ${bd.toolCount} active tools, ${bd.deferredToolCount ?? 0} deferred tools, ${bd.totalTokens} tokens)`,
          `- Discovered Skills: ${skillCount} | Lifecycle Hooks: ${hookRunner ? "loaded" : "none"}`,
          `- MCP Bridge: ${mcpSt.connectedServers.length} connected, ${mcpSt.toolCount} tools, ${mcpErrCount} error(s)`,
          ...(mcpErrCount > 0
            ? Object.entries(mcpSt.errors).map(([k, v]) => `  ! MCP "${k}": ${v}`)
            : []),
        ].join("\n"),
      };
    }

    // Markdown Slash Prompt Templates (`.zenshi/prompts/<name>.md` or `~/.zenshi/prompts/<name>.md`)
    const promptTemplateName = cmd.slice(1).replace(/[^a-z0-9_-]/gi, "");
    if (promptTemplateName.length > 0 && !(cmd === "/goal" && goalContext !== undefined)) {
      const tplCandidates = [
        path.join(cwd, ".zenshi", "prompts", `${promptTemplateName}.md`),
        path.join(homeDir, ".zenshi", "prompts", `${promptTemplateName}.md`),
      ];
      const tplFile = tplCandidates.find((p) => fs.existsSync(p));
      if (tplFile) {
        try {
          const rawTpl = fs.readFileSync(tplFile, "utf8");
          const args = source.trim().slice(cmd.length).trim();
          const positional = (args.match(/(?:"[^"]*"|'[^']*'|\S+)/g) ?? []).map((tok) =>
            tok.replace(/^['"]|['"]$/g, ""),
          );
          const expandedTpl = rawTpl
            .replace(/\$ARGUMENTS|\$@/g, args)
            .replace(/\$([1-9])/g, (_m, d: string) => positional[Number(d) - 1] ?? "");
          return { mode: "agent", prompt: withFiles(expandedTpl.trim()) };
        } catch {
          // Fall through if unreadable
        }
      }
    }

    if (cmd === "/goal" || cmd === "/subgoal") {
      const res = await goalManager.handleSlashCommand(trimmed);
      if (res.kind === "local") {
        return { mode: "local", output: res.output };
      }
      if (res.kind === "prompt") {
        return { mode: "agent", prompt: res.expandedPrompt + (goalContext ?? "") };
      }
    }

    if (cmd === "/swarm") {
      if (disabledSet.has("zenshi.bundle.swarm") || !orchestrationHandle) {
        return {
          mode: "local",
          output: "Swarm capability is currently disabled in Plugins.",
        };
      }
      if (!rest || rest.toLowerCase() === "status") {
        const statusOut = await orchestrationHandle.getSwarmStatus(cwd);
        return { mode: "local", output: statusOut };
      }
      const boot = await orchestrationHandle.bootstrapSwarmGoal(rest, cwd);
      if (!boot.ok) {
        return { mode: "local", output: boot.summary };
      }
      const { expandedPrompt } = await expandSlashSkillPrompt(rawText);
      return {
        mode: "agent",
        prompt: [
          expandedPrompt,
          "",
          `[Swarm Runtime Initialized]`,
          `Active Swarm Goal: ${rest}`,
          `You are @coordinator. Split approved work into disjoint slices. Use swarm action=add for the first wave. Queue other ready, independent tasks immediately with action=queue, name (member or group), and tasks. Workers claim them as they finish.`,
          `Honor explicit user choices first. Check requested routes with swarm action=models and pass provider, model and reasoningEffort to add or continue. Ask before dispatch if ambiguous or unavailable. Otherwise omit overrides to inherit this chat's swarm setting, then the global swarm default, then the main chat model. Use action=model with name=all to change workers only.`,
          `Report models as provider · model, with effort if relevant. Keep internal route IDs and lookup lists out of replies unless the user asks for them.`,
          `Use swarm_wait with the returned since cursor. As dependencies clear, use action=continue with name and a new brief to reuse that worker's context and workspace. Do not wait for an entire wave, repeat assignments, poll, or invent work for idle members. Respect approvals and stop requests.`,
          `Verify results independently and merge/land any share/branch worktrees before concluding.`,
        ].join("\n"),
      };
    }

    if (cmd === "/btw") {
      if (!rest) {
        return { mode: "local", output: "Usage: `/btw <side question>`" };
      }
      const answer = await runEphemeralSideQuestion({
        question: rest,
        session,
        cwd,
        model: currentModelLabel,
        streamFn: dynamicStreamFn,
        ...(signal ? { signal } : {}),
      });
      return { mode: "local", output: `[Side Question (/btw)]\n${answer}` };
    }

    if (cmd === "/rollback") {
      if (rest === "list" || (!rest && checkpoints.listCheckpoints().length === 0)) {
        const list = checkpoints.listCheckpoints();
        if (list.length === 0) {
          return { mode: "local", output: "No file checkpoints recorded in this session yet." };
        }
        return {
          mode: "local",
          output: [
            `Recorded file checkpoints (${list.length}):`,
            ...list.map(
              (c) =>
                `- ${c.id} (${new Date(c.createdAt).toLocaleTimeString()}): "${c.label}" [${c.files.map((f) => f.relativePath).join(", ")}]`,
            ),
          ].join("\n"),
        };
      }
      const forceAll = /\B--all\b/i.test(rest);
      const token = rest.replace(/\B--all\b/gi, "").trim();
      const numeric = /^\d+$/.test(token) ? Number.parseInt(token, 10) : undefined;
      const rb = checkpoints.rollback({
        ...(numeric !== undefined ? { count: numeric } : token ? { checkpointId: token } : { count: 1 }),
        forceAll,
      });
      options.onCheckpointUpdate?.(checkpoints.listCheckpoints());
      if (!rb.ok) {
        return { mode: "local", output: "No matching checkpoint found to roll back." };
      }
      const parts = [
        `Rolled back ${rb.checkpointsRewound} checkpoint(s).`,
        rb.restoredFiles.length > 0 ? `Restored: ${rb.restoredFiles.join(", ")}` : "",
        rb.deletedNewFiles.length > 0 ? `Removed newly-created: ${rb.deletedNewFiles.join(", ")}` : "",
        rb.skippedHandEditedFiles.length > 0
          ? `Preserved manual hand-edits (pass --all to override): ${rb.skippedHandEditedFiles.join(", ")}`
          : "",
      ].filter(Boolean);
      return { mode: "local", output: parts.join("\n") };
    }

    if (cmd === "/undo") {
      const count = /^\d+$/.test(rest) ? Number.parseInt(rest, 10) : 1;
      const undone = performUndo(count);
      return {
        mode: "local",
        output: `Rewound ${count} turn(s) (active leaf: ${undone.leafId ?? "root"}, restored files: ${undone.restoredFiles.length + undone.deletedNewFiles.length}).`,
      };
    }

    if (cmd === "/loop") {
      return { mode: "local", output: proactiveLoop.handleCommand(rest) };
    }

    if (cmd === "/verify") {
      const sub = rest.toLowerCase();
      if (sub === "on" || sub === "true") {
        goalManager.setVerifyOnStop(true);
        return { mode: "local", output: "Turn-end verify-on-stop guard: ENABLED." };
      }
      if (sub === "off" || sub === "false") {
        goalManager.setVerifyOnStop(false);
        return { mode: "local", output: "Turn-end verify-on-stop guard: DISABLED." };
      }
      return {
        mode: "local",
        output: `Turn-end verify-on-stop guard is ${goalManager.isVerifyOnStopEnabled() ? "ENABLED" : "DISABLED"}. Usage: \`/verify [on|off]\`.`,
      };
    }

    if (cmd === "/tree") {
      const branches = agent.listBranches();
      const activeLeaf = session.getLeafId();
      if (branches.length === 0) {
        return { mode: "local", output: "Session conversation tree is currently empty." };
      }
      return {
        mode: "local",
        output: [
          `Conversation Tree (${branches.length} branch${branches.length === 1 ? "" : "es"}, active leaf: ${activeLeaf ?? "root"}):`,
          ...branches.map(
            (b, i) =>
              `${b.isActive ? "* " : "  "}[${i + 1}] leaf=${b.leafId} (${b.messageCount} messages, depth=${b.depth})${b.label ? ` — "${b.label}"` : ""}`,
          ),
        ].join("\n"),
      };
    }

    if (cmd === "/reload") {
      const count = (await reloadSkills()).length;
      return {
        mode: "local",
        output: `Reloaded ${count} discovered skill(s) and local workspace extensions.`,
      };
    }

    if (cmd === "/moa" || cmd === "/boost") {
      if (!rest) {
        return { mode: "local", output: `Usage: \`${cmd} <complex objective or architecture question>\`` };
      }
      const fanout = await runMoaAdvisoryFanout({
        prompt: rest,
        session,
        ...(activeRouter ? { router: activeRouter } : {}),
        fallbackModel: currentModelLabel,
        streamFn: dynamicStreamFn,
        ...(signal ? { signal } : {}),
      });
      return { mode: "agent", prompt: fanout.augmentedPrompt };
    }

    if (cmd === "/review") {
      const reviewPrompt = await buildCodeReviewPrompt(cwd, rest);
      return { mode: "agent", prompt: reviewPrompt, readOnlyTurn: true };
    }

    if (cmd === "/init") {
      return { mode: "agent", prompt: buildRepoInitPrompt(cwd, rest) };
    }

    if (cmd === "/refine") {
      return { mode: "agent", prompt: buildRefineSessionPrompt(rest) };
    }

    if (pluginHostHandle) {
      const cmdName = cmd.slice(1);
      const restArgs = rest ? rest.split(/\s+/).filter(Boolean) : [];
      const pluginCmdRes = await pluginHostHandle
        .invokeSlashCommand(cmdName, restArgs, trimmed, cwd)
        .catch(() => undefined);
      if (pluginCmdRes?.handled) {
        return {
          mode: "local",
          output: pluginCmdRes.output ?? `Executed plugin command /${cmdName}.`,
        };
      }
    }

    const { matchedSkill, expandedPrompt } = await expandSlashSkillPrompt(rawText);
    return {
      mode: "agent",
      prompt: expandedPrompt,
      readOnlyTurn: matchedSkill === "plan" || cmd === "/plan",
    };
  };

  const localListeners = new Set<AgentEventListener>();
  let abortedSinceLastPrompt = false;
  let swarmStopRevision = 0;
  let activePromptLeaf: Promise<string | null> | undefined;
  let pausedCoordinator: Promise<string | null> | undefined;
  let resumedCoordinator: AbortController | undefined;
  let resumingSwarm = false;
  const emitLocalEvent = async (ev: AgentEvent): Promise<void> => {
    for (const listener of [...localListeners]) {
      await listener(ev);
    }
  };

  const interactiveAgent = (): ZenshiAgent => {
    if (peerMessaging?.blocksInput) throw new Error(PEER_BUSY);
    return agent;
  };

  let desktopGoalAbort: AbortController | undefined;
  async function runPromptToCompletion(
    text: string,
    opts?: Parameters<AgentSessionHandle["prompt"]>[1],
  ): Promise<AgentRunSummary> {
    const desktopGoal = opts?.goalContext !== undefined && /^\/goal\s/i.test(text.trim());
    if (desktopGoal && (desktopGoalAbort || agent.isRunning || peerMessaging?.blocksInput)) {
      throw new Error("Session is busy.");
    }
    const controller = desktopGoal ? new AbortController() : undefined;
    if (controller) desktopGoalAbort = controller;
    const signal = controller && opts?.signal ? AbortSignal.any([controller.signal, opts.signal]) : controller?.signal;
    const gen = runSessionPromptStream(text, signal ? { ...opts, signal } : opts);
    try {
      while (true) {
        const next = await gen.next();
        if (next.done) return next.value;
      }
    } finally {
      if (controller) {
        desktopGoalAbort = undefined;
        // A rejected submit hook, failed startup or stop can bypass the goal's stop gate.
        if (goalManager.getSnapshot().status === "active") await goalManager.handleSlashCommand("/goal pause");
      }
    }
  }

  async function* runSessionPromptStream(
    text: string,
    opts?: Parameters<AgentSessionHandle["prompt"]>[1],
  ): AsyncGenerator<AgentEvent, AgentRunSummary, void> {
    if (peerMessaging?.blocksInput) throw new Error(PEER_BUSY);
    if (resumingSwarm && (!resumedCoordinator || opts?.signal !== resumedCoordinator.signal)) throw new Error("Swarm is resuming.");
    pausedCoordinator = undefined;
    resetMemoryConsolidationFailures?.();
    const prepared = await prepareSlashOrPrompt(text, opts?.signal, opts?.goalContext, opts?.fileMentions);
    const queuedOrigin = opts?.queuedTurnIds?.length ? { queuedTurnIds: opts.queuedTurnIds } : {};
    if (prepared.mode === "local") {
      if (opts?.queuedTurnIds?.length) opts.signal?.throwIfAborted();
      const summary = makeLocalSummary(prepared.output);
      const startEv: AgentEvent = { type: "agent_start", sessionId, model: agent.model, ...queuedOrigin };
      const deltaEv: AgentEvent = { type: "text_delta", text: prepared.output };
      const endEv: AgentEvent = { type: "agent_end", summary, ...queuedOrigin };
      await emitLocalEvent(startEv);
      yield startEv;
      await emitLocalEvent(deltaEv);
      yield deltaEv;
      await emitLocalEvent(endEv);
      yield endEv;
      return summary;
    }

    let effectiveAgentPrompt = await hydrateMcpResourceMentions(
      prepared.prompt,
      text,
      opts?.signal,
    );
    if (hookRunner) {
      const submitHook = await hookRunner
        .dispatch({
          event: "UserPromptSubmit",
          sessionId,
          cwd,
          timestamp: new Date().toISOString(),
          extra: { prompt: text.slice(0, 4000) },
        })
        .catch(() => null);
      if (submitHook && !submitHook.allowed) {
        const denyMsg = submitHook.reason ?? "Prompt submission blocked by UserPromptSubmit hook.";
        if (opts?.queuedTurnIds?.length) throw new Error(denyMsg);
        const summary = makeLocalSummary(denyMsg);
        const startEv: AgentEvent = { type: "agent_start", sessionId, model: agent.model };
        const deltaEv: AgentEvent = { type: "text_delta", text: denyMsg };
        const endEv: AgentEvent = { type: "agent_end", summary };
        await emitLocalEvent(startEv);
        yield startEv;
        await emitLocalEvent(deltaEv);
        yield deltaEv;
        await emitLocalEvent(endEv);
        yield endEv;
        return summary;
      }
      if (submitHook?.additionalContext) {
        const extraCtx = Array.isArray(submitHook.additionalContext)
          ? submitHook.additionalContext.join("\n").trim()
          : typeof submitHook.additionalContext === "string"
            ? submitHook.additionalContext.trim()
            : "";
        if (extraCtx.length > 0) {
          effectiveAgentPrompt = `${effectiveAgentPrompt}\n\n[Hook Context]\n${extraCtx}`;
        }
      }
    }

    const branchLenBeforeTurn = session.getBranch().length;
    const cueHit = MEMORY_CUE_RE.test(text);
    const substantiveTurn = isSubstantiveMemoryTurn(text, MEMORY_CUE_RE);
    const duePeriodicMemoryCheck =
      activeAutoMemory &&
      Boolean(options.enableKnowledgeTools || options.enableOrchestrationTools) &&
      (cueHit ||
        (substantiveTurn &&
          substantiveTurnsSinceReview + 1 >= 2 &&
          Date.now() - lastMemoryReviewAt >= memoryReviewCooldownMs));

    if (prepared.readOnlyTurn) {
      turnReadOnlyActive = true;
    }
    if (agent.isRunning) {
      await agent.waitForIdle(2500);
    }
    if (abortedSinceLastPrompt) {
      abortedSinceLastPrompt = false;
      activeRouter?.pool.resetTransientCooldowns();
    }
    if (!agent.isRunning) {
      peerMessaging?.resetPrompt();
      preActivateDeferredForPrompt(text, duePeriodicMemoryCheck);
    }
    goalManager.resetPerPromptCounters();
    checkpointLabel = text;
    let turnCompletedCleanly = false;
    let finishPrompt!: (leaf: string | null) => void;
    const currentPrompt = new Promise<string | null>((resolve) => { finishPrompt = resolve; });
    activePromptLeaf = currentPrompt;
    // The raw authored prefix excludes file/attachment contents, prompt expansion, hooks and board messages.
    const selection = !agent.isRunning && !opts?.queuedTurnIds?.length && !options.isSubagent
      ? authoredSwarmSelection(text.slice(0, opts?.fileMentions?.sourceLength), activeRouter) : undefined;
    if (selection) promptWorkerSelection = selection;
    let interruptedLeaf: string | null = null;
    try {
      const stopRevision = swarmStopRevision;
      if (opts?.queuedTurnIds?.length) opts.signal?.throwIfAborted();
      const result = yield* agent.promptStream(effectiveAgentPrompt, opts);
      if (result.stopReason === "cancelled") interruptedLeaf = session.getLeafId();
      // An explicit stop has already applied its queue policy. Independent
      // cancellations (safety limits, external signals) remain hard stops.
      if (result.stopReason === "cancelled" && stopRevision === swarmStopRevision) {
        orchestrationHandle?.cancelSwarmWorkers();
      }
      turnCompletedCleanly = result.stopReason !== "cancelled" && result.stopReason !== "error";
      return result;
    } finally {
      if (promptWorkerSelection === selection) promptWorkerSelection = undefined;
      turnReadOnlyActive = false;
      checkpointLabel = undefined;
      // Also close a partial window if the stream throws before agent_end.
      commitCheckpoint();
      orchestrationHandle?.endCoordinatorTurn();
      // Finish the roster write before a host can copy the just-completed turn.
      if (orchestrationHandle) {
        await orchestrationHandle.setCoordinatorState("waiting", cwd).catch(() => undefined);
      }
      if (activePromptLeaf === currentPrompt) activePromptLeaf = undefined;
      finishPrompt(interruptedLeaf);
      // Detached post-turn background memory review (never mutates user prompt or blocks replies).
      if (
        turnCompletedCleanly &&
        activeAutoMemory &&
        Boolean(options.enableKnowledgeTools || options.enableOrchestrationTools)
      ) {
        const turnEntries = session.getBranch().slice(branchLenBeforeTurn);
        const turnMutatedMemory = turnEntries.some(
          (e) =>
            e.kind === "message" &&
            e.role === "assistant" &&
            e.content.some((p) => {
              if (p.type !== "tool_call" || p.name !== "memory") return false;
              let parsedArgs: Record<string, unknown> | undefined;
              if (typeof p.arguments === "string") {
                try {
                  parsedArgs = JSON.parse(p.arguments) as Record<string, unknown>;
                } catch {
                  return true;
                }
              } else if (p.arguments && typeof p.arguments === "object") {
                parsedArgs = p.arguments;
              }
              const act = parsedArgs?.["action"];
              return act !== "read" && act !== "history";
            }),
        );

        if (turnMutatedMemory) {
          substantiveTurnsSinceReview = 0;
          lastMemoryReviewAt = Date.now();
        } else if (substantiveTurn) {
          substantiveTurnsSinceReview += 1;
          const nowMs = Date.now();
          const shouldLaunchReview =
            !memoryReviewInFlight &&
            (cueHit ||
              (substantiveTurnsSinceReview >= 2 &&
                nowMs - lastMemoryReviewAt >= memoryReviewCooldownMs));

          if (shouldLaunchReview) {
            const memTool = combinedExtraTools.find((t) => t.schema.name === "memory");
            if (memTool) {
              const recentTranscript = personalTranscript(session.getBranch())
                .slice(-6)
                .map((e) => {
                  const txt = e.content
                    .filter((p): p is { readonly type: "text"; readonly text: string } => p.type === "text")
                    .map((p) => p.text)
                    .join("\n")
                    .slice(0, 800);
                  return `${e.role.toUpperCase()}: ${txt}`;
                })
                .join("\n\n");

              if (recentTranscript.trim().length > 0) {
                memoryReviewInFlight = true;
                substantiveTurnsSinceReview = 0;
                lastMemoryReviewAt = nowMs;

                const resolvedAux = resolveAuxiliaryModelId({
                  endpoints: activeRouter?.listEndpoints(),
                  ...(activeAuxiliaryEndpointId !== undefined
                    ? { auxiliaryEndpointId: activeAuxiliaryEndpointId }
                    : {}),
                  fallbackModel: currentModelLabel,
                  ...(activeRouter
                    ? { isEndpointHealthy: (id: string) => activeRouter!.pool.isHealthy(id) }
                    : {}),
                });

                const auxiliaryStreamFn: StreamGeneratorFn = (req, streamOpts) =>
                  dynamicStreamFn(
                    {
                      ...req,
                      reasoningEffort: "none",
                      persistentReasoning: false,
                      maxOutputTokens: Math.min(req.maxOutputTokens ?? 400, 400),
                      metadata: {
                        ...req.metadata,
                        isBackgroundMemoryReview: "true",
                        auxiliaryTier: resolvedAux.tier,
                      },
                    },
                    streamOpts,
                  );

                const backgroundMemTool: CoreTool = {
                  ...memTool,
                  async execute(args, ctx) {
                    const enrichedArgs: Record<string, unknown> = {
                      ...args,
                      autoConsolidate:
                        args["autoConsolidate"] === undefined ? true : args["autoConsolidate"],
                      source: "background-curator",
                    };
                    return await memTool.execute(enrichedArgs, ctx);
                  },
                };

                const memPaths = resolveMemoryFilePaths(cwd, homeDir);
                const liveUserMem = fs.existsSync(memPaths.userProfilePath)
                  ? fs.readFileSync(memPaths.userProfilePath, "utf8").trim()
                  : "";
                const liveProjMem = fs.existsSync(memPaths.projectMemoryPath)
                  ? fs.readFileSync(memPaths.projectMemoryPath, "utf8").trim()
                  : "";

                const reviewInput = [
                  `[Current USER.md — ${liveUserMem.length}/${USER_MEMORY_CHAR_LIMIT} chars]`,
                  liveUserMem || "(empty)",
                  "",
                  `[Current MEMORY.md — ${liveProjMem.length}/${PROJECT_MEMORY_CHAR_LIMIT} chars]`,
                  liveProjMem || "(empty)",
                  "",
                  "[Recent Transcript]",
                  recentTranscript,
                ].join("\n");

                void (async () => {
                  try {
                    const reviewSession = SessionStore.inMemory({ cwd });
                    const reviewer = new ZenshiAgent({
                      cwd,
                      model: resolvedAux.model,
                      session: reviewSession,
                      streamFn: auxiliaryStreamFn,
                      extraTools: [backgroundMemTool],
                      maxTurns: 2,
                      maxOutputTokens: 400,
                      reasoningEffort: "none",
                      staticInstructions:
                        "You are a silent background memory curator. Compare the recent conversation transcript against the current USER.md and MEMORY.md snapshots. Only when the user stated new or updated durable personal preferences, identity/name, coding style, or reusable workspace facts/conventions not already captured, call `memory` (target='user' for personal facts, target='project' for workspace conventions; prefer concise key-value bullets and batch `operations` to consolidate if near budget). Never save temporary task details or secrets. If nothing durable changed, reply exactly: Nothing to save.",
                    });
                    await reviewer.prompt(reviewInput);
                  } catch {
                    // Silent background curator failure never disrupts primary session.
                  } finally {
                    memoryReviewInFlight = false;
                  }
                })();
              }
            }
          }
        }
      }
    }
  }

  return {
    agent,
    session,
    get router() {
      return activeRouter;
    },
    ...(sharedTelemetry !== undefined ? { telemetry: sharedTelemetry } : {}),
    sessionId,
    cwd,
    promptStream: (text, opts) => runSessionPromptStream(text, opts),
    prompt: (text, opts) => runPromptToCompletion(text, opts),
    get isPeerTurnActive() { return peerMessaging?.blocksInput ?? false; },
    ...(peerMessaging ? {
      promptPeer: async (text: string, peer: PeerMessage) => {
        if (agent.isRunning || agent.pendingSteeringCount || agent.pendingFollowUpCount) {
          throw new Error("Receiving session is busy.");
        }
        return peerMessaging.run(peer, text, async (frame) => {
          checkpointLabel = `Peer ${peer.id}`;
          try {
            const summary = await agent.prompt(frame);
            const peerResult = peerMessaging.taskResult(summary);
            return peerResult ? { ...summary, peerResult } : summary;
          } finally {
            checkpointLabel = undefined;
            commitCheckpoint();
          }
        });
      },
    } : {}),
    askSideQuestion: (question, opts) =>
      runEphemeralSideQuestion({
        question,
        session,
        cwd,
        model: currentModelLabel,
        streamFn: dynamicStreamFn,
        ...(opts?.signal ? { signal: opts.signal } : {}),
      }),
    steer: (instruction, steerOpts) => interactiveAgent().steer(instruction, steerOpts),
    followUp: (instruction, opts) => interactiveAgent().followUp(instruction, opts),
    listQueuedTurns: () => agent.listQueuedTurns(),
    cancelQueuedTurn: (target) => agent.cancelQueuedTurn(target),
    replaceQueuedTurns: (next) => interactiveAgent().replaceQueuedTurns(next),
    abort: (swarm = "discard") => {
      swarmStopRevision++;
      if (swarm === "discard") pausedCoordinator = undefined;
      else if (agent.isRunning && orchestrationHandle?.isCoordinating() && !turnReadOnlyActive &&
          !peerMessaging?.blocksInput && !desktopGoalAbort && goalManager.getSnapshot().status !== "active") {
        // Rejoin only this interrupted interactive turn. Never infer authority from a board or a copied snapshot.
        pausedCoordinator = activePromptLeaf;
      }
      resumedCoordinator?.abort();
      if (swarm === "pause") {
        void orchestrationHandle?.pauseSwarmWorkers().catch(() => undefined);
      } else {
        orchestrationHandle?.cancelSwarmWorkers();
      }
      desktopGoalAbort?.abort();
      abortedSinceLastPrompt = true;
      agent.abort();
      activeRouter?.pool.resetTransientCooldowns();
    },
    waitForIdle: (timeoutMs) => agent.waitForIdle(timeoutMs),
    resetTransientCooldowns: () => {
      activeRouter?.pool.resetTransientCooldowns();
    },
    runGoalCommand: async (command: string) => {
      const trimmed = command.trim();
      if (!trimmed) {
        return {
          ok: false,
          handled: false,
          message: "Goal command cannot be empty.",
          goal: goalManager.getSnapshot(),
        };
      }
      const normalized = trimmed.startsWith("/") ? trimmed : `/goal ${trimmed}`;
      const res = await goalManager.handleSlashCommand(normalized);
      if (res.kind === "not-goal") {
        return {
          ok: false,
          handled: false,
          message: `Unrecognized goal command: ${command}`,
          goal: goalManager.getSnapshot(),
        };
      }
      if (res.kind === "prompt") {
        if (!agent.isRunning) {
          void runPromptToCompletion(res.expandedPrompt).catch(() => undefined);
        }
        return {
          ok: true,
          handled: true,
          message: `Goal updated (${res.snapshot.status}): ${res.snapshot.goalText}`,
          goal: res.snapshot,
        };
      }
      return {
        ok: true,
        handled: true,
        message: res.output,
        goal: res.snapshot,
      };
    },
    fork: (entryId) => {
      const leafId = agent.fork(entryId);
      options.onCheckpointUpdate?.(checkpoints.listCheckpoints());
      return leafId;
    },
    listBranches: () => agent.listBranches(),
    getTree: () => agent.getTree(),
    compact: async (opts) => await agent.compact(opts),
    setModel: async (model, meta) => {
      inheritsGroup = false;
      strictSelection = Boolean(meta?.routingGroup || model.startsWith("group/") || activeRouter?.hasModelReference(model));
      currentModelLabel = model;
      agent.setContextWindow(resolveActiveContextWindow(model));
      await agent.setModel(model, meta);
    },
    listGroups: () => (activeRouter ? activeRouter.listGroups() : agent.listRoutingGroups()),
    setGroup: async (groupId: string) => {
      inheritsGroup = false;
      strictSelection = true;
      currentModelLabel = groupId;
      agent.setContextWindow(resolveActiveContextWindow(groupId));
      await agent.setModel(groupId, { routingGroup: groupId, reason: "router.setGroup" });
    },
    reconfigureRouter: async ({
      endpoints,
      groups,
      activeGroupId,
      auxiliaryEndpointId,
      maxParallelWorkers,
      retryPolicy,
      secretMasker,
    }) => {
      if (auxiliaryEndpointId !== undefined) {
        activeAuxiliaryEndpointId = auxiliaryEndpointId?.trim() || undefined;
      }
      if (retryPolicy !== undefined) {
        activeRetryPolicy = retryPolicy ?? undefined;
      }
      if (secretMasker !== undefined) {
        activeSecretMasker = secretMasker ?? undefined;
      }
      const telemetry = sharedTelemetry ?? new RouteTelemetryBus();
      sharedTelemetry = telemetry;
      // Existing dispatch queues and in-flight accounting must see the same catalog.
      const pool = activeRouter?.pool ?? new AccountPool({
        scheduler: engineDispatch, onApiKeyActivity: options.onApiKeyActivity,
      });
      pool.reconfigure(endpoints, groups);
      const targetGroup = activeGroupId ?? groups[0]?.id ?? agent.model;
      activeRouter = new SmartRouter({
        pool,
        telemetry,
        defaultGroupId: targetGroup,
        ...(activeRetryPolicy !== undefined ? { retryPolicy: activeRetryPolicy } : {}),
        ...(activeSecretMasker !== undefined ? { secretMasker: activeSecretMasker } : {}),
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        onBeforeSendRequest: dispatchBeforeSendRequest,
        onAfterRequestError: dispatchAfterRequestError,
        onCompactBeforeRetry: compactBeforeRetry,
      });
      if (maxParallelWorkers !== undefined) {
        orchestrationHandle?.setMaxConcurrentWorkers(maxParallelWorkers);
      }
      if (inheritsGroup && activeGroupId && activeGroupId !== agent.model) {
        currentModelLabel = activeGroupId;
        await agent.setModel(activeGroupId, {
          routingGroup: activeGroupId,
          reason: "router.configure",
        });
      }
      agent.setContextWindow(resolveActiveContextWindow(currentModelLabel));
      if (pluginHostHandle) {
        await pluginHostHandle.updateProviders(endpoints, groups).catch(() => undefined);
      }
    },
    getRouterHealth: () => (activeRouter ? activeRouter.pool.getAllHealth() : []),
    clearEndpointCooldown: (endpointId: string) => {
      activeRouter?.pool.clearCooldown(endpointId);
    },
    listPluginSettingsPages: () => pluginHostHandle?.listSettingsPages() ?? [],
    listPluginComposerActions: () => pluginHostHandle?.listComposerActions() ?? [],
    listPluginUiSlots: () => pluginHostHandle?.listUiSlots() ?? [],
    listPluginMascots: () => pluginHostHandle?.listMascots() ?? [],
    invokePluginComposerAction: async (actionId, draft) => {
      if (!pluginHostHandle) {
        return { action: "noop", notice: "Plugin host not loaded." };
      }
      if (draft.sessionId !== undefined && draft.sessionId !== sessionId) {
        return { action: "noop", notice: "Draft belongs to another session." };
      }
      return await pluginHostHandle.invokeComposerAction(actionId, { ...draft, sessionId });
    },
    callPluginRpc: async (pluginId, method, payload) => {
      if (!pluginHostHandle) {
        return { ok: false, error: "Plugin host not loaded." };
      }
      return await pluginHostHandle.callPluginRpc(pluginId, method, payload);
    },
    getPluginConfig: (pluginId: string) =>
      pluginHostHandle?.getPluginConfig(pluginId) ?? readPersistedPluginConfig(pluginId, homeDir),
    setPluginConfig: async (pluginId: string, patch: Readonly<Record<string, unknown>>) => {
      if (pluginHostHandle) {
        return await pluginHostHandle.setPluginConfig(pluginId, patch);
      }
      return writePersistedPluginConfig(pluginId, patch, homeDir);
    },
    listSkills: async () => {
      const loader = await getSkillLoader();
      return loader ? loader.skills : [];
    },
    reloadSkills,
    expandSlashSkillPrompt,
    listCheckpoints: () => checkpoints.listCheckpoints(),
    previewRollback: (rbOpts) => checkpoints.previewRollback(rbOpts),
    rollback: (rbOpts) => {
      const res = checkpoints.rollback(rbOpts);
      options.onCheckpointUpdate?.(checkpoints.listCheckpoints());
      return res;
    },
    undo: (turns) => performUndo(turns),
    getGoalSnapshot: () => goalManager.getSnapshot(),
    getTodoSnapshot: () => todoStore.getSnapshot(),
    getContextBreakdown: () => computeContextBreakdown(),
    getMcpStatus,
    listMcpResources: (server) => listMcpResources(server),
    readMcpResource: (server, uri) => readMcpResource(server, uri),
    updateExecutionPolicy: (nextPolicy) => {
      activeExecutionPolicy = nextPolicy;
      if (nextPolicy.policy === "plan") {
        agent.activateTools(["enter_plan_mode", "exit_plan_mode"]);
      }
    },
    setVerifyOnStop: (enabled) => goalManager.setVerifyOnStop(enabled),
    setSubagentModel: (model) => {
      currentSubagentModel = model?.trim() || undefined;
    },
    captureSwarmSnapshot: async (sourceOwnerId) => {
      if (closing || sourceOwnerId !== (options.swarmOwnerId || sessionId)) {
        throw new Error("Swarm snapshot owner does not match the active session.");
      }
      const scope = await orchestrationHandle?.captureSwarmSnapshot();
      return { ok: true, ...(scope ? { scope } : {}) };
    },
    discardPausedSwarm: async () => {
      if (closing || !orchestrationHandle || disabledSet.has("zenshi.bundle.swarm")) {
        throw new Error("Swarm unavailable.");
      }
      swarmStopRevision++;
      pausedCoordinator = undefined;
      await orchestrationHandle.discardPausedSwarm();
    },
    resumeSwarm: async (startCoordinator) => {
      if (closing || !orchestrationHandle || disabledSet.has("zenshi.bundle.swarm")) {
        throw new Error("Swarm unavailable.");
      }
      if (resumingSwarm || peerMessaging?.blocksInput || desktopGoalAbort ||
          (agent.isRunning && !pausedCoordinator)) throw new Error("Session is busy.");
      const revision = swarmStopRevision;
      resumingSwarm = true;
      try {
        const paused = pausedCoordinator;
        const leaf = await paused;
        const current = () => !closing && revision === swarmStopRevision && !agent.isRunning &&
          !peerMessaging?.blocksInput && !desktopGoalAbort && !disabledSet.has("zenshi.bundle.swarm");
        if (!current()) throw new Error("Swarm resume was interrupted.");
        const wake = !!leaf && leaf === session.getLeafId() && paused === pausedCoordinator &&
          !agent.pendingSteeringCount && !agent.pendingFollowUpCount && goalManager.getSnapshot().status !== "active";
        await orchestrationHandle.resumeSwarmWorkers(wake);
        if (!wake) return;
        if (!current() || paused !== pausedCoordinator || session.getLeafId() !== leaf) {
          orchestrationHandle.endCoordinatorTurn();
          await orchestrationHandle.setCoordinatorState("waiting", cwd);
          throw new Error("Swarm resume was interrupted.");
        }
        pausedCoordinator = undefined;
        const controller = resumedCoordinator = new AbortController();
        agent.activateTools([...swarmToolNames]);
        const run = () => runPromptToCompletion("", { signal: controller.signal }).finally(() => {
          if (resumedCoordinator === controller) resumedCoordinator = undefined;
        });
        if (startCoordinator) startCoordinator(run);
        else void run().catch(() => undefined);
      } finally {
        resumingSwarm = false;
      }
    },
    updateSwarmMemberModels: async (updates) => {
      if (closing || !orchestrationHandle || disabledSet.has("zenshi.bundle.swarm")) {
        throw new Error("Swarm unavailable.");
      }
      await orchestrationHandle.updateMemberModels(updates);
    },
    setSwarmModel: (model) => {
      currentSwarmModel = model?.trim() || undefined;
    },
    setSubagentReasoningEffort: (effort) => {
      currentSubagentReasoningEffort = effort;
    },
    handleLoopCommand: (args) => proactiveLoop.handleCommand(args),
    listBackgroundTasks: () => (orchestrationHandle ? orchestrationHandle.listBackgroundTasks() : []),
    sendBackgroundTaskInput: (taskId, input) =>
      orchestrationHandle ? orchestrationHandle.sendTaskInput(taskId, input) : false,
    killBackgroundTask: async (taskId) =>
      orchestrationHandle ? await orchestrationHandle.killTask(taskId) : false,
    subscribe: (listener) => {
      const unsubAgent = agent.subscribe(listener);
      localListeners.add(listener);
      return () => {
        unsubAgent();
        localListeners.delete(listener);
      };
    },
    getStats: () => agent.getStats(),
    close: async () => {
      closing = true;
      // Closing a host freezes its swarm. Only an explicit stop discards queued work.
      swarmStopRevision++;
      pausedCoordinator = undefined;
      resumedCoordinator?.abort();
      desktopGoalAbort?.abort();
      agent.abort();
      mcpDiscovery.abort();
      await extensionQueue;
      proactiveLoop.stop();
      if (orchestrationHandle) {
        await orchestrationHandle.dispose();
      }
      if (pluginHostHandle) {
        await pluginHostHandle.dispose();
      }
      if (mcpBundleHandle) {
        await mcpBundleHandle.dispose();
      }
      await session.close();
    },
  };
}
