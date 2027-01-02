import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import {
  SecretMasker,
  type ModelEndpoint,
  type ReasoningEffort,
  type RetryPolicyConfig,
  type RoutingGroup,
} from "@zenshi/ai";
import { buildSessionContext } from "@zenshi/session";
import { PEER_BUSY, parsePeerMessage } from "./peer-messaging.js";
import {
  createAgentSession,
  loadGlobalSidebarPlugins,
  readPersistedPluginConfig,
  writePersistedPluginConfig,
  type AgentSessionHandle,
  type ApprovalDecision,
  type BrowserToolActionRequest,
  type BrowserToolActionResponse,
  type ComputerToolActionRequest,
  type ComputerToolActionResponse,
  type CreateAgentSessionOptions,
  type CreateWebToolsOptions,
  type ExecutionSandboxPolicy,
  type PromptImageInput,
  type QuestionInteractionRequest,
  type ToolApprovalRequest,
} from "./sdk.js";

/**
 * JSON-RPC 2.0 request frame (used in both Client->Server and Server->Client directions).
 */
export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/**
 * JSON-RPC 2.0 response frame.
 */
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: unknown;
  readonly error?: {
    readonly code: number;
    readonly message: string;
    readonly data?: unknown;
  };
}

/**
 * JSON-RPC 2.0 push notification frame.
 */
export interface JsonRpcNotification {
  readonly jsonrpc: "2.0";
  readonly method: string;
  readonly params?: unknown;
}

export interface RpcServerOptions {
  readonly input?: Readable;
  readonly output?: Writable;
  readonly defaultSessionOptions?: CreateAgentSessionOptions;
  /** Optional custom factory (useful for deterministic testing or custom host bindings). */
  readonly sessionFactory?: (opts: CreateAgentSessionOptions) => Promise<AgentSessionHandle>;
  /** Timeout for bidirectional server-initiated requests such as tool approvals (default 120s). */
  readonly clientRequestTimeoutMs?: number;
}

export interface RpcServerHandle {
  /** Resolves once the input stream ends and all in-flight RPC requests complete. */
  readonly closed: Promise<void>;
  /** Stop the server and close all managed sessions. */
  stop(): Promise<void>;
}

const ERR_PARSE = -32700;
const ERR_INVALID_REQUEST = -32600;
const ERR_METHOD_NOT_FOUND = -32601;
const ERR_INVALID_PARAMS = -32602;
const ERR_INTERNAL = -32603;

interface DelegationDefaults {
  readonly hostSubagentModel?: string;
  readonly hostSwarmModel?: string;
  defaultSubagentModel?: string;
  defaultSwarmModel?: string;
  delegationEndpointId?: string;
  groups?: readonly RoutingGroup[];
}

function delegationDefaultsPatch(params: Record<string, unknown>): DelegationDefaults {
  const patch: DelegationDefaults = {};
  for (const key of ["defaultSubagentModel", "defaultSwarmModel", "delegationEndpointId"] as const) {
    const value = params[key];
    if (typeof value === "string" || value === null) patch[key] = value?.trim() || undefined;
  }
  return patch;
}

interface ManagedSession {
  readonly handle: AgentSessionHandle;
  readonly delegation: DelegationDefaults;
  readonly peerMessaging: boolean;
  readonly scheduledRunId?: string;
  scheduledPrompt?: AbortController;
  readonly unsubscribeEvents: () => void;
  unsubscribeTelemetry?: () => void;
  explicitSubagentModel?: boolean;
  explicitSwarmModel?: boolean;
}

function resolveDelegationModelRef(
  override: string | undefined, defaults: DelegationDefaults, key: "defaultSubagentModel" | "defaultSwarmModel",
): string | undefined {
  // An explicit follow-main selection bypasses even a configured legacy endpoint.
  if (override) return override === "inherit" ? undefined : override;
  const selected = defaults[key];
  const ref = selected ?? defaults.delegationEndpointId;
  if (!ref) {
    // SDK defaults can be raw model names, not endpoint IDs.
    const host = key === "defaultSwarmModel" ? defaults.hostSwarmModel : defaults.hostSubagentModel;
    return host === "inherit" ? undefined : host;
  }
  if (ref === "inherit") return undefined;
  if (/^(?:model|group|auto)\//i.test(ref) || (selected && defaults.groups?.some((g) => g.id === ref))) return ref;
  return `model/${ref}`;
}

interface PendingClientCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * Start a bidirectional JSON-RPC 2.0 App-Server (`zenshi app-server` / `zenshi --mode rpc`).
 *
 * Supports:
 * - Client -> Server requests:
 *   `session.create`, `session.getDetail`, `session.list`, `session.prompt`,
 *   `session.steer`, `session.followUp`, `session.abort`, `session.fork`,
 *   `session.tree`, `session.compact`, `session.setModel`,
 *   `router.listGroups`, `router.setGroup`, `router.configure`,
 *   `skills.list`, `skills.reload`
 * - Server -> Client push notifications:
 *   `session.event` (stream deltas, tool calls, diffs, compaction, usage, lifecycle)
 *   `route:dispatch`, `route:hop`, `route:failover`, `route:complete`, `route:error`, `route:key-activity`
 * - Server -> Client bidirectional requests:
 *   `approval.request` (pauses tool execution until client responds with `{ decision }`)
 */
export function startRpcServer(options: RpcServerOptions = {}): RpcServerHandle {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const createSession = options.sessionFactory ?? createAgentSession;
  const clientRequestTimeoutMs = options.clientRequestTimeoutMs ?? 120_000;

  const sessions = new Map<string, ManagedSession>();
  // Never borrow the foreground session or a newer prompt's identity for a late tool call.
  const computerTurns = new AsyncLocalStorage<{
    sessionId: string;
    turnId: string;
    closed: boolean;
    inputDenied?: boolean;
  }>();
  let activeSessionId: string | null = null;
  let sharedEndpoints: readonly ModelEndpoint[] | undefined = options.defaultSessionOptions?.endpoints;
  let sharedGroups: readonly RoutingGroup[] | undefined = options.defaultSessionOptions?.groups;
  let sharedActiveGroupId: string | undefined = options.defaultSessionOptions?.group;
  let sharedAuxiliaryEndpointId: string | undefined =
    options.defaultSessionOptions?.auxiliaryEndpointId;
  const sharedDelegation: DelegationDefaults = {
    hostSubagentModel: options.defaultSessionOptions?.subagentModel?.trim() || undefined,
    hostSwarmModel: options.defaultSessionOptions?.swarmModel?.trim() || undefined,
  };
  // Include sessions that have not registered a handle yet in live defaults updates.
  const openingDelegations = new Set<DelegationDefaults>();
  const workerBudget = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? { maxParallelWorkers: Math.floor(value) }
      : undefined;
  // Each explicit update has a new identity so a catalog-only refresh during
  // session creation cannot overwrite that session's requested worker cap.
  let sharedWorkerBudget: ReturnType<typeof workerBudget>;
  let sharedRetryPolicy: RetryPolicyConfig | undefined =
    options.defaultSessionOptions?.retryPolicy;
  let sharedSecretMasker: SecretMasker | undefined = options.defaultSessionOptions?.secretMasker;
  let sharedLocalPluginDirs: readonly string[] | undefined =
    options.defaultSessionOptions?.localPluginDirs;
  let sharedDisabled = options.defaultSessionOptions?.disabledCapabilities;
  let pluginRevision = 0;
  let pendingReloads = 0;
  const pluginOptions = () => ({
    ...(sharedDisabled !== undefined ? { disabledCapabilities: sharedDisabled } : {}),
    ...(sharedLocalPluginDirs !== undefined ? { localPluginDirs: sharedLocalPluginDirs } : {}),
  });

  // A sessionless catalog must never fall back to the last chat, or mount a workspace.
  let sidebarHost: ReturnType<typeof loadGlobalSidebarPlugins> | undefined;
  const disposeSidebar = async () => {
    const host = sidebarHost;
    sidebarHost = undefined;
    await (await host)?.dispose();
  };

  const inFlight = new Set<Promise<void>>();
  const pendingClientCalls = new Map<string, PendingClientCall>();
  let nextServerReqSeq = 1;
  let stopped = false;

  const sendFrame = (frame: JsonRpcRequest | JsonRpcResponse | JsonRpcNotification): void => {
    if (!output.writableEnded) {
      output.write(`${JSON.stringify(frame)}\n`);
    }
  };

  const sendResult = (id: string | number | null, result: unknown): void => {
    sendFrame({ jsonrpc: "2.0", id, result });
  };

  const sendError = (
    id: string | number | null,
    code: number,
    message: string,
    data?: unknown,
  ): void => {
    sendFrame({
      jsonrpc: "2.0",
      id,
      error: { code, message, ...(data !== undefined ? { data } : {}) },
    });
  };

  const sendNotification = (method: string, params: unknown): void => {
    sendFrame({ jsonrpc: "2.0", method, params });
  };

  /**
   * Issue a server-initiated JSON-RPC 2.0 request back to the connected client
   * (e.g., human-in-the-loop command/file approval) and await the client's response.
   */
  const sendClientRequest = <T = unknown>(
    method: string,
    params: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> => {
    signal?.throwIfAborted();
    if (output.writableEnded || stopped) {
      return Promise.reject(new Error("RPC client transport closed."));
    }
    const reqId = `srv_${nextServerReqSeq++}`;
    // A desktop approval can itself take five minutes before native dispatch starts.
    const requestTimeoutMs = method.startsWith("approval") ? 24 * 60 * 60 * 1000
      : method === "computer.request" ? (options.clientRequestTimeoutMs ?? 330_000)
      : clientRequestTimeoutMs;
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        const pending = pendingClientCalls.get(reqId);
        if (!pending) return;
        pendingClientCalls.delete(reqId);
        clearTimeout(pending.timer);
        pending.reject(new Error("Client request cancelled."));
      };
      const cleanup = () => signal?.removeEventListener("abort", onAbort);
      const timer = setTimeout(() => {
        pendingClientCalls.delete(reqId);
        cleanup();
        reject(new Error(`Client request "${method}" timed out after ${requestTimeoutMs}ms.`));
      }, requestTimeoutMs);
      timer.unref();

      pendingClientCalls.set(reqId, {
        resolve: (val) => { cleanup(); resolve(val as T); },
        reject: (error) => { cleanup(); reject(error); },
        timer,
      });
      signal?.addEventListener("abort", onAbort, { once: true });

      sendFrame({
        jsonrpc: "2.0",
        id: reqId,
        method,
        params,
      });
    });
  };

  const bindTelemetry = (managed: ManagedSession): void => {
    managed.unsubscribeTelemetry?.();
    const unsub = managed.handle.telemetry?.onAny((record) => {
      sendNotification(record.type, {
        sessionId: managed.handle.sessionId,
        ...record.payload,
      });
    });
    if (unsub !== undefined) {
      managed.unsubscribeTelemetry = unsub;
    }
  };

  const assertSessionIdentity = (id: string, filePath: string | null, scheduledRunId?: string): void => {
    const existing = sessions.get(id);
    const previous = existing?.handle;
    if (previous && (scheduledRunId || existing?.scheduledRunId || !filePath ||
        previous.session.getFilePath?.() !== filePath || previous.agent.isRunning)) {
      throw Object.assign(
        new Error("Session ID already in use. Duplicate the transcript to create an independent copy."),
        { rpcCode: ERR_INVALID_PARAMS },
      );
    }
  };

  const registerSession = (
    handle: AgentSessionHandle,
    delegation: DelegationDefaults,
    flags?: {
      readonly explicitSubagentModel?: boolean;
      readonly explicitSwarmModel?: boolean;
      readonly peerMessaging?: boolean;
      readonly scheduledRunId?: string;
    },
  ): ManagedSession => {
    const unsubscribeEvents = handle.subscribe((event) => {
      sendNotification("session.event", {
        sessionId: handle.sessionId,
        event,
      });
    });

    const managed: ManagedSession = {
      handle,
      delegation,
      ...(flags?.scheduledRunId ? { scheduledRunId: flags.scheduledRunId } : {}),
      peerMessaging: flags?.peerMessaging === true && typeof handle.promptPeer === "function",
      unsubscribeEvents,
      ...(flags?.explicitSubagentModel !== undefined
        ? { explicitSubagentModel: flags.explicitSubagentModel }
        : {}),
      ...(flags?.explicitSwarmModel !== undefined
        ? { explicitSwarmModel: flags.explicitSwarmModel }
        : {}),
    };
    bindTelemetry(managed);
    sessions.set(handle.sessionId, managed);
    if (!managed.scheduledRunId) activeSessionId = handle.sessionId;
    return managed;
  };

  const resolveSession = (params: Record<string, unknown>): AgentSessionHandle => {
    const requestedId =
      typeof params["sessionId"] === "string" ? params["sessionId"] : activeSessionId;
    if (!requestedId) {
      throw Object.assign(new Error("No active session. Call session.create first."), {
        rpcCode: ERR_INVALID_PARAMS,
      });
    }
    const found = sessions.get(requestedId);
    if (!found) {
      throw Object.assign(new Error(`Unknown sessionId "${requestedId}".`), {
        rpcCode: ERR_INVALID_PARAMS,
      });
    }
    return found.handle;
  };

  // Only an omitted ID may target the active session. A stale ID must never select another host.
  const findPluginSession = (sessionId: unknown = activeSessionId): AgentSessionHandle | undefined =>
    typeof sessionId === "string" ? sessions.get(sessionId)?.handle : undefined;

  // Check before queue mutation, especially promoteQueued's removal of the original item.
  const resolveUserInputSession = (params: Record<string, unknown>): AgentSessionHandle => {
    const handle = resolveSession(params);
    if (handle.isPeerTurnActive) throw Object.assign(new Error(PEER_BUSY), { rpcCode: ERR_INVALID_REQUEST });
    return handle;
  };

  const requestClientQuestion = async (
    req: QuestionInteractionRequest,
  ): Promise<Readonly<Record<string, readonly string[]>> | null> => {
    const expiresAt = Date.now() + clientRequestTimeoutMs;
    try {
      const res = await sendClientRequest<{
        readonly answers?: Readonly<Record<string, readonly string[]>>;
      }>("question.request", {
        requestId: req.requestId,
        sessionId: req.sessionId,
        expiresAt,
        questions: req.questions,
      });
      return res?.answers ?? null;
    } catch {
      if (!stopped && !output.writableEnded) {
        sendNotification("question.expired", { sessionId: req.sessionId, requestId: req.requestId, expiresAt });
      }
      return null;
    }
  };

  const requestClientBrowser = async (
    req: BrowserToolActionRequest,
    boundSessionId?: string,
  ): Promise<BrowserToolActionResponse> => {
    return await sendClientRequest<BrowserToolActionResponse>("browser.request", {
      ...(boundSessionId ? { sessionId: boundSessionId } : {}),
      ...req,
    });
  };

  const requestClientComputer = async (
    req: ComputerToolActionRequest,
    boundSessionId: string,
    signal?: AbortSignal,
  ): Promise<ComputerToolActionResponse> => {
    const turn = computerTurns.getStore();
    if (!turn || turn.closed || !boundSessionId || turn.sessionId !== boundSessionId) {
      throw new Error("Computer Use requires a live interactive prompt.");
    }
    const binding = { sessionId: boundSessionId, turnId: turn.turnId };
    try {
      const result = await sendClientRequest<ComputerToolActionResponse>("computer.request", { ...req, ...binding }, signal);
      if (!result.ok && (result.requiresHandoff || result.errorCode === -32001 || result.errorCode === -32002)) {
        turn.inputDenied = true;
      }
      return result;
    } catch (error) {
      turn.closed = true;
      sendNotification("computer.cancel", binding);
      throw error;
    }
  };

  const requestClientApproval = async (req: ToolApprovalRequest, signal?: AbortSignal): Promise<ApprovalDecision> => {
    const turn = computerTurns.getStore();
    if (req.externalDesktopInput && (!turn || turn.closed || turn.inputDenied || turn.sessionId !== req.sessionId)) {
      return "decline";
    }
    try {
      const res = await sendClientRequest<{ readonly decision?: string }>("approval.request", {
        requestId: req.requestId,
        ...(req.sessionId !== undefined ? { sessionId: req.sessionId } : {}),
        ...(req.peerMessageId ? { peerMessageId: req.peerMessageId } : {}),
        ...(req.externalDesktopInput ? { externalDesktopInput: true, computerTurnId: turn?.turnId } : {}),
        toolCallId: req.toolCallId,
        toolName: req.toolName,
        args: req.args,
        cwd: req.cwd,
        reason: req.reason,
        ...(req.previewDiff !== undefined ? { previewDiff: req.previewDiff } : {}),
        ...(req.approvalScopeLabel !== undefined
          ? { approvalScopeLabel: req.approvalScopeLabel }
          : {}),
      }, signal);
      const d = res?.decision;
      if (turn && req.externalDesktopInput && d !== "accept") {
        // A one-time refusal cannot be retried via a different desktop input path.
        turn.closed = true;
        return "decline";
      }
      if (turn && req.toolName === "computer" && d !== "accept" && d !== "acceptForSession") {
        turn.inputDenied = true;
      }
      if (d === "accept" || d === "acceptForSession" || d === "decline") {
        return d;
      }
      return "decline";
    } catch {
      if (turn && req.externalDesktopInput) turn.closed = true;
      return "decline";
    }
  };

  const queuedTurnId = (params: Record<string, unknown>): string | undefined => {
    const id = params["turnId"];
    if (id === undefined) return undefined;
    if (typeof id !== "string" || !id.trim()) {
      throw Object.assign(new Error("Invalid queued turn ID."), { rpcCode: ERR_INVALID_PARAMS });
    }
    return id;
  };

  const queuedInput = (params: Record<string, unknown>) => {
    const rawText = (
      typeof params["instruction"] === "string"
        ? params["instruction"]
        : typeof params["text"] === "string"
          ? params["text"]
          : typeof params["prompt"] === "string"
            ? params["prompt"]
            : ""
    ).trim();
    const images: PromptImageInput[] = [];
    const appendImage = (mimeType: unknown, base64: unknown) => {
      if (typeof mimeType !== "string" || !/^image\/[\w.+-]+$/i.test(mimeType) ||
          typeof base64 !== "string" || !base64.trim()) {
        throw Object.assign(new Error("Invalid queued image."), { rpcCode: ERR_INVALID_PARAMS });
      }
      images.push({ mimeType, base64: base64.trim() });
    };
    if (Array.isArray(params["images"])) {
      for (const image of params["images"]) appendImage(image?.mimeType, image?.base64);
    }
    // Older callers send the original desktop attachment alongside already hydrated text.
    const attachmentParts: string[] = [];
    if (Array.isArray(params["attachments"])) {
      for (const item of params["attachments"]) {
        if (typeof item === "string" && item.trim().length > 0) {
          attachmentParts.push(item.trim());
        } else if (item && typeof item === "object") {
          const rec = item as Record<string, unknown>;
          const preview = typeof rec["previewDataUrl"] === "string"
            ? /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(rec["previewDataUrl"]) : null;
          if (preview || rec["kind"] === "image" || rec["base64"] !== undefined) {
            if (!Array.isArray(params["images"]) || !params["images"].length) {
              appendImage(preview?.[1] ?? rec["mimeType"], preview?.[2] ?? rec["base64"]);
            }
            continue;
          }
          const content = [rec["textContent"], rec["text"], rec["content"]]
            .find((value): value is string => typeof value === "string" && !!value.trim())?.trim();
          const label =
            typeof rec["name"] === "string" && rec["name"].trim().length > 0
              ? rec["name"].trim()
              : typeof rec["path"] === "string" && rec["path"].trim().length > 0
                ? rec["path"].trim()
                : "";
          if (label && (rawText.includes(`[Attached File: ${label}`) || rawText.includes(`[Attached Folder: ${label}`))) continue;
          if (content && label) {
            attachmentParts.push(`[Attachment: ${label}]\n${content}`);
          } else if (content) {
            attachmentParts.push(content);
          } else if (label) {
            attachmentParts.push(`[Attachment: ${label}]`);
          }
        }
      }
    }
    const effectiveText = [rawText, ...attachmentParts].filter(Boolean).join("\n\n").trim();
    return { effectiveText, images };
  };

  const dispatchMethod = async (
    method: string,
    params: Record<string, unknown>,
  ): Promise<unknown> => {
    switch (method) {
      case "session.create": {
        const swarmOwnerId = params["swarmOwnerId"];
        if (swarmOwnerId !== undefined &&
            (typeof swarmOwnerId !== "string" || !/^sess-[\w-]{1,128}$/.test(swarmOwnerId))) {
          throw Object.assign(new Error("Invalid local swarm owner."), { rpcCode: ERR_INVALID_PARAMS });
        }
        const approvalPolicy =
          params["approvalPolicy"] === "ask" ||
          params["approvalPolicy"] === "read-only" ||
          params["approvalPolicy"] === "always-proceed"
            ? params["approvalPolicy"]
            : undefined;
        const parseEffort = (raw: unknown): ReasoningEffort | undefined =>
          raw === "none" ||
          raw === "low" ||
          raw === "medium" ||
          raw === "high" ||
          raw === "xhigh" ||
          raw === "max"
            ? (raw as ReasoningEffort)
            : undefined;
        const reasoningEffort = parseEffort(params["reasoningEffort"]);
        const subagentReasoningEffort = parseEffort(params["subagentReasoningEffort"]);
        const subagentModel =
          typeof params["subagentModel"] === "string" && params["subagentModel"].trim().length > 0
            ? params["subagentModel"].trim()
            : undefined;
        const swarmModel =
          typeof params["swarmModel"] === "string" && params["swarmModel"].trim().length > 0
            ? params["swarmModel"].trim()
            : undefined;
        const initialWorkerBudget = sharedWorkerBudget;
        const maxTurns =
          typeof params["maxTurns"] === "number" &&
          Number.isFinite(params["maxTurns"]) &&
          params["maxTurns"] >= 1
            ? Math.floor(params["maxTurns"])
            : undefined;
        const group = typeof params["group"] === "string" ? params["group"].trim() : "";
        const model = typeof params["model"] === "string" ? params["model"].trim() : "";
        const sessionDefaults = { ...options.defaultSessionOptions };
        if (initialWorkerBudget) {
          // An unlimited swarm should leave the ordinary tool loop's default parallelism intact.
          sessionDefaults.maxParallelWorkers = initialWorkerBudget.maxParallelWorkers || undefined;
        }
        // An explicit model must outrank the server's group, even on initial creation.
        if (model) delete sessionDefaults.group;
        const initialCatalog = sharedEndpoints;
        const paramEndpoints = Array.isArray(params["endpoints"])
          ? (params["endpoints"] as readonly ModelEndpoint[])
          : sharedEndpoints;
        const paramGroups = Array.isArray(params["groups"])
          ? (params["groups"] as readonly RoutingGroup[])
          : sharedGroups;

        const delegation = { ...sharedDelegation, ...delegationDefaultsPatch(params), groups: paramGroups };
        const execPolicyParam =
          typeof params["executionPolicy"] === "object" && params["executionPolicy"] !== null
            ? (params["executionPolicy"] as ExecutionSandboxPolicy)
            : undefined;
        const disabledCapabilities = Array.isArray(params["disabledCapabilities"])
          ? params["disabledCapabilities"].filter((x): x is string => typeof x === "string")
          : sharedDisabled;
        const localPluginDirs = Array.isArray(params["localPluginDirs"])
          ? params["localPluginDirs"].filter((x): x is string => typeof x === "string")
          : sharedLocalPluginDirs;
        const webOptionsParam =
          typeof params["webOptions"] === "object" && params["webOptions"] !== null
            ? (params["webOptions"] as CreateWebToolsOptions)
            : undefined;
        if (typeof params["secretMaskingEnabled"] === "boolean") {
          sharedSecretMasker = params["secretMaskingEnabled"] ? new SecretMasker() : undefined;
        }
        if (Array.isArray(params["localPluginDirs"])) {
          sharedLocalPluginDirs = localPluginDirs;
        }

        // Per-session lexical binding prevents multi-session concurrency cross-talk!
        const sessionBinding = { id: "" };
        const scheduledRunId = typeof params["scheduledRunId"] === "string"
          ? params["scheduledRunId"].trim() || undefined : undefined;

        const merged: CreateAgentSessionOptions = {
          enableSearchTools: params["enableSearchTools"] !== false,
          enableWebTools: params["enableWebTools"] !== false,
          enableMcpTools: params["enableMcpTools"] !== false,
          enableKnowledgeTools: params["enableKnowledgeTools"] !== false,
          autoMemory: params["autoMemory"] !== false,
          enableLocalPlugins: params["enableLocalPlugins"] !== false,
          enableOrchestrationTools: params["enableOrchestrationTools"] !== false,
          onSubagentUpdate: (subagent) => {
            sendNotification("subagent.updated", {
              ...subagent,
              ...(sessionBinding.id ? { parentSessionId: sessionBinding.id } : {}),
            });
          },
          onQuestionRequest: requestClientQuestion,
          onBackgroundTaskUpdate: (task) => {
            sendNotification("task.updated", { ...task, sessionId: sessionBinding.id });
          },
          onSwarmUpdate: (swarmCwd, dispatch) => {
            sendNotification("swarm.updated", {
              cwd: swarmCwd,
              ...dispatch,
              ...(sessionBinding.id ? { sessionId: sessionBinding.id } : {}),
            });
          },
          onTodoUpdate: (todoSnap) => {
            sendNotification("todo.updated", {
              ...(sessionBinding.id ? { sessionId: sessionBinding.id } : {}),
              ...todoSnap,
            });
          },
          onGoalUpdate: (goalSnap) => {
            sendNotification("goal.updated", {
              ...goalSnap,
              ...(sessionBinding.id ? { sessionId: sessionBinding.id } : {}),
            });
          },
          onCheckpointUpdate: (checkpoints) => {
            sendNotification("checkpoint.updated", {
              ...(sessionBinding.id ? { sessionId: sessionBinding.id } : {}),
              checkpoints,
            });
          },
          onExecutionPolicyChanged: (nextPolicy, meta) => {
            sendNotification("execution.policy_changed", {
              ...(sessionBinding.id ? { sessionId: sessionBinding.id } : {}),
              policy: nextPolicy.policy,
              ...(meta?.planFilePath ? { planFilePath: meta.planFilePath } : {}),
              ...(meta?.planSummary ? { planSummary: meta.planSummary } : {}),
            });
          },
          onPluginSessionCreate: async (createOpts) => {
            try {
              const parentId = createOpts.parentSessionId ?? (sessionBinding.id || undefined);
              const parentManaged = parentId ? sessions.get(parentId) : undefined;
              const created = (await dispatchMethod("session.create", {
                ...(createOpts.cwd
                  ? { cwd: createOpts.cwd }
                  : parentManaged
                    ? { cwd: parentManaged.handle.cwd }
                    : {}),
                ...(createOpts.groupId ? { group: createOpts.groupId } : {}),
                ...(createOpts.model ? { model: createOpts.model } : {}),
                ...(createOpts.reasoningEffort
                  ? { reasoningEffort: createOpts.reasoningEffort }
                  : {}),
                ...(parentId ? { parentSessionId: parentId } : {}),
              })) as { readonly sessionId: string; readonly cwd: string; readonly model: string };
              const shouldStart = Boolean(
                createOpts.initialPrompt &&
                  createOpts.initialPrompt.trim().length > 0 &&
                  createOpts.start !== false,
              );
              sendNotification("plugin:session_create", {
                sessionId: created.sessionId,
                ...(parentId ? { parentSessionId: parentId } : {}),
                cwd: created.cwd,
                model: created.model,
                ...(createOpts.groupId ? { groupId: createOpts.groupId } : {}),
                ...(createOpts.initialPrompt ? { initialPrompt: createOpts.initialPrompt } : {}),
                started: shouldStart,
                ...(createOpts.metadata ? { metadata: createOpts.metadata } : {}),
              });
              if (shouldStart) {
                const spawned = sessions.get(created.sessionId);
                if (spawned) {
                  void spawned.handle.prompt(createOpts.initialPrompt!).catch(() => undefined);
                }
              }
              return { ok: true, sessionId: created.sessionId };
            } catch (err) {
              return {
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          },
          ...(typeof params["parentSessionId"] === "string" &&
          params["parentSessionId"].trim().length > 0
            ? { parentSessionId: params["parentSessionId"].trim() }
            : {}),
          ...(params["enableBrowserTool"] === true
            ? {
                onBrowserRequest: (req) => requestClientBrowser(req, sessionBinding.id || undefined),
              }
            : {}),
          ...(params["enableComputerTool"] === true && !params["parentSessionId"] && params["isSubagent"] !== true
            ? {
                onComputerRequest: (req, signal) => requestClientComputer(req, sessionBinding.id, signal),
                onApprovalRequest: requestClientApproval,
              }
            : {}),
          ...sessionDefaults,
          ...(typeof params["autoCompact"] === "boolean" ? { autoCompact: params["autoCompact"] } : {}),
          // A child created by a plugin never inherits the host's local identity.
          swarmOwnerId,
          onApiKeyActivity: (activity) => {
            // Explicit projection: never serialize a provider entry or an upstream error.
            const { endpointId, keyId, inflight, status, cooldownUntil, timestamp, lastErrorCode } = activity;
            const catalog = initialCatalog === sharedEndpoints ? paramEndpoints : sharedEndpoints;
            const endpoint = catalog?.find((ep) => ep.id === endpointId);
            const entry = endpoint?.apiKeyEntries?.find((item) => item.id === keyId);
            if (entry && /^[\w.-]{1,128}$/.test(keyId) && !keyId.includes(entry.key)) {
              sendNotification("route:key-activity", {
                endpointId, keyId, inflight, status, cooldownUntil, timestamp,
                ...(typeof activity.endpointInflight === "number" ? { endpointInflight: activity.endpointInflight } : {}),
                ...(/^[45]\d\d$/.test(String(lastErrorCode)) ? { lastErrorCode: Number(lastErrorCode) } : {}),
              });
            }
            sessionDefaults.onApiKeyActivity?.(activity);
          },
          peerMessaging: params["enablePeerMessaging"] === true && !params["parentSessionId"] && params["isSubagent"] !== true
            ? {
                request: async (req, signal) => {
                  const sessionId = sessionBinding.id;
                  if (!sessionId || sessions.get(sessionId)?.handle !== handle) {
                    return { ok: false, error: "Peer sender is no longer connected." };
                  }
                  return sendClientRequest("peer.request", { ...req, sessionId }, signal);
                },
                approve: async (req, signal) => {
                  const sessionId = sessionBinding.id;
                  if (!sessionId || sessions.get(sessionId)?.handle !== handle) return "decline";
                  return requestClientApproval({ ...req, sessionId }, signal);
                },
              }
            : undefined,
          ...(paramEndpoints !== undefined ? { endpoints: paramEndpoints } : {}),
          ...(paramGroups !== undefined ? { groups: paramGroups } : {}),
          ...(!model && sharedActiveGroupId ? { group: sharedActiveGroupId } : {}),
          inheritGroup: !group && !model,
          assertSessionIdentity: (id, filePath) => assertSessionIdentity(id, filePath, scheduledRunId),
          ...(params["retryPolicy"] && typeof params["retryPolicy"] === "object"
            ? { retryPolicy: params["retryPolicy"] as RetryPolicyConfig }
            : sharedRetryPolicy !== undefined
              ? { retryPolicy: sharedRetryPolicy }
              : {}),
          ...(typeof params["auxiliaryEndpointId"] === "string" &&
          params["auxiliaryEndpointId"].trim().length > 0
            ? { auxiliaryEndpointId: params["auxiliaryEndpointId"].trim() }
            : sharedAuxiliaryEndpointId !== undefined
              ? { auxiliaryEndpointId: sharedAuxiliaryEndpointId }
              : {}),
          ...(typeof params["cwd"] === "string" ? { cwd: params["cwd"] } : {}),
          ...(model ? { model } : {}),
          ...(group ? { group } : {}),
          ...(typeof params["sessionFile"] === "string"
            ? { sessionFile: params["sessionFile"] }
            : {}),
          ...(typeof params["baseUrl"] === "string" ? { baseUrl: params["baseUrl"] } : {}),
          ...(typeof params["apiKey"] === "string" ? { apiKey: params["apiKey"] } : {}),
          ...(typeof params["extensionsDir"] === "string"
            ? { extensionsDir: params["extensionsDir"] }
            : {}),
          ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
          ...(typeof params["persistentReasoning"] === "boolean"
            ? { persistentReasoning: params["persistentReasoning"] }
            : {}),
          subagentModel: resolveDelegationModelRef(subagentModel, delegation, "defaultSubagentModel"),
          swarmModel: resolveDelegationModelRef(swarmModel, delegation, "defaultSwarmModel"),
          ...(subagentReasoningEffort !== undefined ? { subagentReasoningEffort } : {}),
          ...workerBudget(params["maxParallelWorkers"]),
          ...(maxTurns !== undefined ? { maxTurns } : {}),
          ...(disabledCapabilities !== undefined ? { disabledCapabilities } : {}),
          ...(localPluginDirs !== undefined ? { localPluginDirs } : {}),
          ...(webOptionsParam !== undefined ? { webOptions: webOptionsParam } : {}),
          ...(sharedSecretMasker !== undefined ? { secretMasker: sharedSecretMasker } : {}),
          ...(execPolicyParam !== undefined
            ? {
                executionPolicy: execPolicyParam,
                onApprovalRequest: requestClientApproval,
              }
            : {}),
          ...(approvalPolicy !== undefined
            ? {
                approvalPolicy,
                onApprovalRequest: requestClientApproval,
              }
            : {}),
        };
        let catalogAtCreation = sharedEndpoints;
        let pluginsAtCreation = pluginRevision;
        let handle: AgentSessionHandle;
        openingDelegations.add(delegation);
        try {
          handle = await createSession(merged);
          // Either refresh can race the other while the session is still opening.
          for (;;) {
            if (catalogAtCreation !== sharedEndpoints && sharedEndpoints && sharedGroups) {
              catalogAtCreation = sharedEndpoints;
              await handle.reconfigureRouter({
                endpoints: sharedEndpoints,
                groups: sharedGroups,
                activeGroupId: sharedActiveGroupId,
                auxiliaryEndpointId: sharedAuxiliaryEndpointId ?? null,
                ...(sharedWorkerBudget !== initialWorkerBudget ? sharedWorkerBudget : {}),
                retryPolicy: sharedRetryPolicy ?? null,
                secretMasker: sharedSecretMasker ?? null,
              });
              continue;
            }
            if (pluginsAtCreation === pluginRevision) break;
            pluginsAtCreation = pluginRevision;
            await handle.reloadSkills({ ...pluginOptions(), preserveMounted: true });
          }
        } finally {
          openingDelegations.delete(delegation);
        }
        // A legacy copy may have the same header ID in a different file. Check
        // immediately before registration so concurrent opens cannot steal a handle.
        try {
          assertSessionIdentity(handle.sessionId, handle.session.getFilePath?.() ?? null, scheduledRunId);
          const subagent = resolveDelegationModelRef(subagentModel, delegation, "defaultSubagentModel");
          const swarm = resolveDelegationModelRef(swarmModel, delegation, "defaultSwarmModel");
          if (subagent !== merged.subagentModel) handle.setSubagentModel(subagent);
          if (swarm !== merged.swarmModel) handle.setSwarmModel(swarm);
        } catch (err) {
          if (handle !== sessions.get(handle.sessionId)?.handle) await handle.close().catch(() => undefined);
          throw err;
        }
        sessionBinding.id = handle.sessionId;
        const managed = registerSession(handle, delegation, {
          scheduledRunId,
          peerMessaging: Boolean(merged.peerMessaging),
          explicitSubagentModel: subagentModel !== undefined,
          explicitSwarmModel: swarmModel !== undefined,
        });
        return {
          sessionId: handle.sessionId,
          cwd: handle.cwd,
          model: handle.agent.model,
          leafId: handle.session.getLeafId(),
          prefixHash: handle.agent.stablePrefix.prefixHash,
          ...(managed.peerMessaging ? { peerMessaging: true } : {}),
          ...(typeof handle.getMcpStatus === "function"
            ? { mcpStatus: handle.getMcpStatus() }
            : {}),
        };
      }

      case "session.list": {
        return {
          activeSessionId,
          sessions: [...sessions.values()].map(({ handle }) => {
            const stats = handle.getStats();
            return {
              sessionId: handle.sessionId,
              cwd: handle.cwd,
              model: handle.agent.model,
              leafId: handle.session.getLeafId(),
              branchCount: handle.listBranches().length,
              turns: stats.turns,
              toolCalls: stats.toolCalls,
              cacheHitRatio: stats.cacheHitRatio,
              usage: stats.usage,
            };
          }),
        };
      }

      case "session.getDetail": {
        const handle = resolveSession(params);
        const ctx = buildSessionContext(handle.session);
        const stats = handle.getStats();
        return {
          sessionId: handle.sessionId,
          cwd: handle.cwd,
          model: handle.agent.model,
          leafId: handle.session.getLeafId(),
          branches: handle.listBranches(),
          messages: ctx.messages,
          estimatedContextTokens: handle.agent.getEstimatedContextTokens(),
          activeCompaction: ctx.activeCompaction,
          stats,
        };
      }

      case "session.getContextBreakdown": {
        const handle = resolveSession(params);
        return handle.getContextBreakdown();
      }

      case "session.setExecutionPolicy": {
        const handle = resolveSession(params);
        const policyObj = params["executionPolicy"] as ExecutionSandboxPolicy | undefined;
        if (policyObj && typeof policyObj === "object") {
          handle.updateExecutionPolicy(policyObj);
        }
        return { ok: true };
      }

      case "session.prompt": {
        if ("peer" in params) {
          // A delivery must never fall through to the interactive prompt or active session.
          const sessionId = params["sessionId"];
          const target = typeof sessionId === "string" ? sessions.get(sessionId) : undefined;
          const handle = target?.peerMessaging ? target.handle : undefined;
          const text = params["prompt"];
          const peer = parsePeerMessage(params["peer"], text);
          if (!handle?.promptPeer || !peer || typeof text !== "string" || "computerTurnId" in params ||
              "images" in params || "attachments" in params) {
            throw Object.assign(new Error("Invalid or disabled peer delivery. Only plain text without slash commands is allowed."), {
              rpcCode: ERR_INVALID_PARAMS,
            });
          }
          const unsubscribe = handle.subscribe((event) => {
            if (event.type === "agent_start") {
              sendNotification("peer.started", { sessionId, id: peer.id, peerMessageId: peer.id });
              unsubscribe();
            }
          });
          try {
            return await handle.promptPeer(text, peer);
          } finally {
            unsubscribe();
          }
        }
        const promptText =
          typeof params["prompt"] === "string"
            ? params["prompt"]
            : typeof params["text"] === "string"
              ? params["text"]
              : undefined;
        const rawImages = Array.isArray(params["images"]) ? params["images"] : [];
        const images: PromptImageInput[] = rawImages
          .filter(
            (img): img is Record<string, unknown> =>
              typeof img === "object" &&
              img !== null &&
              typeof (img as Record<string, unknown>)["mimeType"] === "string" &&
              typeof (img as Record<string, unknown>)["base64"] === "string",
          )
          .map((img) => ({
            mimeType: String(img["mimeType"]),
            base64: String(img["base64"]),
          }));

        if ((!promptText || promptText.trim().length === 0) && images.length === 0) {
          throw Object.assign(new Error("session.prompt requires a non-empty 'prompt' string or image attachment."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const handle = resolveUserInputSession(params);
        const managed = sessions.get(handle.sessionId)!;
        if (managed.scheduledRunId !== params["scheduledRunId"] || managed.scheduledPrompt) {
          throw Object.assign(new Error("Unknown or busy scheduled run."), { rpcCode: ERR_INVALID_PARAMS });
        }
        const goalContext = typeof params["goalContext"] === "string" && /^\/goal\s/i.test(promptText?.trim() ?? "")
          ? params["goalContext"] : undefined;
        const turn = {
          sessionId: handle.sessionId,
          turnId: typeof params["computerTurnId"] === "string" ? params["computerTurnId"] : randomUUID(),
          closed: false,
        };
        // Abort may arrive during prompt preparation, before the agent has a running turn.
        const controller = managed.scheduledRunId ? new AbortController() : undefined;
        if (controller) managed.scheduledPrompt = controller;
        const mentions = params["fileMentions"] as { sourceLength?: unknown; handledPaths?: unknown } | undefined;
        const fileMentions = typeof mentions?.sourceLength === "number" && Number.isInteger(mentions.sourceLength) &&
          mentions.sourceLength >= 0 && mentions.sourceLength <= (promptText?.length ?? 0) &&
          Array.isArray(mentions.handledPaths) && mentions.handledPaths.length <= 5 &&
          mentions.handledPaths.every((item) => typeof item === "string")
          ? { sourceLength: mentions.sourceLength, handledPaths: mentions.handledPaths } : undefined;
        const promptOptions = goalContext !== undefined ? { goalContext, images }
          : fileMentions ? { fileMentions, images } : images.length > 0 ? { images } : undefined;
        try {
          return await computerTurns.run(turn, () => handle.prompt(
            promptText ?? "",
            controller ? { ...promptOptions, signal: controller.signal } : promptOptions,
          ));
        } finally {
          if (controller) delete managed.scheduledPrompt;
          turn.closed = true;
        }
      }

      case "session.btw": {
        const question = typeof params["question"] === "string" ? params["question"].trim() : "";
        if (!question) {
          throw Object.assign(new Error("session.btw requires a non-empty 'question' string."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const handle = resolveSession(params);
        const answer = await handle.askSideQuestion(question);
        return { sessionId: handle.sessionId, answer };
      }

      case "session.checkpoints": {
        const handle = resolveSession(params);
        return {
          sessionId: handle.sessionId,
          checkpoints: handle.listCheckpoints(),
        };
      }

      case "session.revertPreview": {
        const handle = resolveSession(params);
        const preview = handle.previewRollback({
          ...(typeof params["count"] === "number" ? { count: params["count"] } : {}),
          ...(typeof params["checkpointId"] === "string"
            ? { checkpointId: params["checkpointId"] }
            : {}),
          ...(typeof params["userEntryId"] === "string" ? { userEntryId: params["userEntryId"] } : {}),
          ...(typeof params["sinceTimestamp"] === "number"
            ? { sinceTimestamp: params["sinceTimestamp"] }
            : {}),
          ...(params["leafIdBefore"] === null || typeof params["leafIdBefore"] === "string"
            ? { leafIdBefore: params["leafIdBefore"] as string | null }
            : {}),
        });
        return {
          sessionId: handle.sessionId,
          ...preview,
        };
      }

      case "session.rollback": {
        const handle = resolveSession(params);
        const res = handle.rollback({
          ...(typeof params["count"] === "number" ? { count: params["count"] } : {}),
          ...(typeof params["checkpointId"] === "string"
            ? { checkpointId: params["checkpointId"] }
            : {}),
          ...(typeof params["userEntryId"] === "string" ? { userEntryId: params["userEntryId"] } : {}),
          ...(typeof params["sinceTimestamp"] === "number"
            ? { sinceTimestamp: params["sinceTimestamp"] }
            : {}),
          ...(params["leafIdBefore"] === null || typeof params["leafIdBefore"] === "string"
            ? { leafIdBefore: params["leafIdBefore"] as string | null }
            : {}),
          ...(typeof params["forceAll"] === "boolean" ? { forceAll: params["forceAll"] } : {}),
        });
        return {
          sessionId: handle.sessionId,
          ...res,
          checkpoints: handle.listCheckpoints(),
        };
      }

      case "session.undo": {
        const handle = resolveSession(params);
        const turns = typeof params["turns"] === "number" ? params["turns"] : 1;
        const undone = handle.undo(turns);
        const ctx = buildSessionContext(handle.session);
        return {
          sessionId: handle.sessionId,
          ...undone,
          branches: handle.listBranches(),
          messages: ctx.messages,
          checkpoints: handle.listCheckpoints(),
        };
      }

      case "session.getState": {
        const handle = resolveSession(params);
        return {
          sessionId: handle.sessionId,
          goal: handle.getGoalSnapshot(),
          todo: handle.getTodoSnapshot(),
          checkpoints: handle.listCheckpoints(),
          ...(typeof handle.getMcpStatus === "function"
            ? { mcpStatus: handle.getMcpStatus() }
            : {}),
        };
      }

      case "mcp.status": {
        const handle = resolveSession(params);
        return typeof handle.getMcpStatus === "function"
          ? handle.getMcpStatus()
          : { connectedServers: [], toolCount: 0, errors: {} };
      }

      case "mcp.listResources": {
        const serverFilter =
          typeof params["server"] === "string" && params["server"].trim().length > 0
            ? params["server"].trim()
            : undefined;
        if (typeof params["sessionId"] === "string" || (activeSessionId && sessions.has(activeSessionId))) {
          const handle = resolveSession(params);
          const resources =
            typeof handle.listMcpResources === "function"
              ? await handle.listMcpResources(serverFilter)
              : [];
          return { resources };
        }
        const fallbackCwd =
          typeof params["cwd"] === "string" ? params["cwd"] : options.defaultSessionOptions?.cwd;
        if (!fallbackCwd) {
          return { resources: [] };
        }
        const temp = await createSession({
          ...options.defaultSessionOptions,
          cwd: fallbackCwd,
          enableMcpTools: true,
        });
        try {
          const resources =
            typeof temp.listMcpResources === "function"
              ? await temp.listMcpResources(serverFilter)
              : [];
          return { resources };
        } finally {
          await temp.close();
        }
      }

      case "mcp.readResource": {
        const server = typeof params["server"] === "string" ? params["server"].trim() : "";
        const uri = typeof params["uri"] === "string" ? params["uri"].trim() : "";
        if (!server || !uri) {
          throw Object.assign(
            new Error("mcp.readResource requires non-empty 'server' and 'uri' strings."),
            { rpcCode: ERR_INVALID_PARAMS },
          );
        }
        if (typeof params["sessionId"] === "string" || (activeSessionId && sessions.has(activeSessionId))) {
          const handle = resolveSession(params);
          return await handle.readMcpResource(server, uri);
        }
        const fallbackCwd =
          typeof params["cwd"] === "string" ? params["cwd"] : options.defaultSessionOptions?.cwd;
        if (!fallbackCwd) {
          const handle = resolveSession(params);
          return await handle.readMcpResource(server, uri);
        }
        const temp = await createSession({
          ...options.defaultSessionOptions,
          cwd: fallbackCwd,
          enableMcpTools: true,
        });
        try {
          return await temp.readMcpResource(server, uri);
        } finally {
          await temp.close();
        }
      }

      case "session.steer":
      case "session.followUp": {
        const handle = resolveUserInputSession(params);
        const turnId = queuedTurnId(params);
        const { effectiveText, images } = queuedInput(params);
        if (!effectiveText && !images.length) {
          throw Object.assign(new Error(`${method} requires 'instruction', 'text', or attachments.`), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const input = { ...(turnId ? { turnId } : {}), ...(images.length ? { images } : {}) };
        if (method === "session.steer") {
          handle.steer(effectiveText, {
            ...input,
            ...(params["interrupt"] === true ? { interrupt: true } : {}),
            ...(params["wakeIfIdle"] === true ? { wakeIfIdle: true } : {}),
          });
        } else {
          handle.followUp(effectiveText, input);
        }
        return {
          ok: true,
          sessionId: handle.sessionId,
          ...(turnId ? { turnId, state: handle.agent.queuedTurnState(turnId) } : {}),
          ...(method === "session.steer" ? { pendingSteeringCount: handle.agent.pendingSteeringCount }
            : { pendingFollowUpCount: handle.agent.pendingFollowUpCount }),
        };
      }

      case "session.promoteQueued": {
        const handle = resolveUserInputSession(params);
        const turnId = queuedTurnId(params);
        const { effectiveText, images } = queuedInput(params);
        if (!turnId && !effectiveText && !images.length) {
          throw Object.assign(new Error("session.promoteQueued requires a queued turn."), { rpcCode: ERR_INVALID_PARAMS });
        }
        // Claim one live entry. A stale ID must never fall through to a new prompt.
        const mode = await handle.agent.promoteQueuedTurn(
          { turnId, text: effectiveText }, params["interrupt"] !== false,
          async (turn, signal) => {
            // SDK preparation and submit hooks can reject before the first agent event.
            let started!: () => void;
            const ready = new Promise<void>((resolve) => { started = resolve; });
            const unsubscribe = handle.subscribe((event) => {
              if (event.type === "agent_start" && event.queuedTurnIds?.includes(turn.turnId)) started();
            });
            try {
              const finished = handle.prompt(turn.text, { images: turn.images, queuedTurnIds: [turn.turnId], signal });
              await Promise.race([ready, finished]);
              signal.throwIfAborted();
            } finally {
              unsubscribe();
            }
          },
        );
        if (mode) return { ok: true, sessionId: handle.sessionId, mode, ...(turnId ? { turnId } : {}) };
        // Legacy clients also use this call to submit an unqueued message while idle.
        if (!turnId && !handle.agent.isRunning) {
          void handle.prompt(effectiveText, images.length ? { images } : undefined).catch(() => undefined);
          return { ok: true, sessionId: handle.sessionId, mode: "prompted" as const };
        }
        return { ok: false, sessionId: handle.sessionId, error: "Queued turn is no longer pending." };
      }

      case "session.abort": {
        const handle = resolveSession(params);
        const managed = sessions.get(handle.sessionId)!;
        if (managed.scheduledRunId !== params["scheduledRunId"] ||
            (managed.scheduledRunId && !managed.scheduledPrompt)) {
          return { ok: false, sessionId: handle.sessionId };
        }
        managed.scheduledPrompt?.abort();
        handle.abort(params["swarm"] === "pause" ? "pause" : "discard");
        const idle = (await handle.waitForIdle?.(1500)) ?? true;
        return { ok: true, sessionId: handle.sessionId, idle };
      }

      case "session.goalCommand": {
        const command = typeof params["command"] === "string" ? params["command"].trim() : "";
        if (!command) {
          throw Object.assign(
            new Error("session.goalCommand requires a non-empty 'command' string."),
            { rpcCode: ERR_INVALID_PARAMS },
          );
        }
        const handle = resolveSession(params);
        if (typeof handle.runGoalCommand === "function") {
          return await handle.runGoalCommand(command);
        }
        return {
          ok: false,
          handled: false,
          message: "Goal commands are not supported by this session handle.",
          goal: handle.getGoalSnapshot(),
        };
      }

      case "session.dispose": {
        const requestedId =
          typeof params["sessionId"] === "string" ? params["sessionId"].trim() : "";
        if (!requestedId) {
          throw Object.assign(new Error("session.dispose requires 'sessionId'."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const managed = sessions.get(requestedId);
        if (!managed) {
          return { ok: true, sessionId: requestedId, disposed: false };
        }
        if (managed.scheduledRunId !== params["scheduledRunId"]) {
          return { ok: false, sessionId: requestedId, disposed: false };
        }
        sessions.delete(requestedId);
        managed.scheduledPrompt?.abort();
        managed.unsubscribeEvents();
        managed.unsubscribeTelemetry?.();
        await managed.handle.close();
        if (activeSessionId === requestedId) {
          const remaining = [...sessions.keys()].filter((id) => !sessions.get(id)?.scheduledRunId);
          activeSessionId = remaining.length > 0 ? remaining[remaining.length - 1]! : null;
        }
        return { ok: true, sessionId: requestedId, disposed: true };
      }

      case "session.listQueued": {
        const handle = resolveSession(params);
        return {
          sessionId: handle.sessionId,
          ...handle.listQueuedTurns(),
        };
      }

      case "session.cancelQueued": {
        const handle = resolveSession(params);
        const mode =
          params["mode"] === "steer" || params["mode"] === "queue" ? params["mode"] : undefined;
        const index = typeof params["index"] === "number" ? params["index"] : undefined;
        const turnId = queuedTurnId(params);
        const text = !turnId && Array.isArray(params["attachments"])
          ? queuedInput(params).effectiveText : typeof params["text"] === "string" ? params["text"] : undefined;
        const removed = handle.cancelQueuedTurn({
          ...(turnId ? { turnId } : {}),
          ...(mode !== undefined ? { mode } : {}),
          ...(index !== undefined ? { index } : {}),
          ...(text !== undefined ? { text } : {}),
        });
        return {
          ok: removed,
          sessionId: handle.sessionId,
          ...(turnId ? { turnId } : {}),
          removed,
          ...handle.listQueuedTurns(),
        };
      }

      case "session.reorderQueued": {
        const handle = resolveUserInputSession(params);
        const items = params["items"];
        const itemIds = Array.isArray(items) ? items.map((item) => item?.turnId ?? item?.id) : [];
        if ("orderedIds" in params || itemIds.some((id) => id !== undefined)) {
          const ids = "orderedIds" in params ? params["orderedIds"] : itemIds;
          const reordered = Array.isArray(ids) && ids.every((id) => typeof id === "string" && id.trim()) &&
            handle.agent.reorderQueuedTurns(ids);
          return { ok: reordered, reordered, sessionId: handle.sessionId, ...handle.listQueuedTurns() };
        }
        if (Array.isArray(params["steering"]) || Array.isArray(params["followUp"])) {
          const next = handle.replaceQueuedTurns({
            ...(Array.isArray(params["steering"])
              ? {
                  steering: params["steering"].filter((s): s is string => typeof s === "string"),
                }
              : {}),
            ...(Array.isArray(params["followUp"])
              ? {
                  followUp: params["followUp"].filter((s): s is string => typeof s === "string"),
                }
              : {}),
          });
          return { ok: true, sessionId: handle.sessionId, ...next };
        }
        if (Array.isArray(params["items"])) {
          const nextSteering: string[] = [];
          const nextFollowUp: string[] = [];
          for (const rawItem of params["items"]) {
            if (typeof rawItem === "string") {
              nextFollowUp.push(rawItem);
            } else if (typeof rawItem === "object" && rawItem !== null) {
              const rec = rawItem as Record<string, unknown>;
              const txt = typeof rec["text"] === "string" ? rec["text"] : "";
              if (!txt.trim()) continue;
              if (rec["mode"] === "steer") nextSteering.push(txt);
              else nextFollowUp.push(txt);
            }
          }
          const next = handle.replaceQueuedTurns({
            steering: nextSteering,
            followUp: nextFollowUp,
          });
          return { ok: true, sessionId: handle.sessionId, ...next };
        }
        if (typeof params["fromIndex"] === "number" && typeof params["toIndex"] === "number") {
          const targetMode = params["mode"] === "steer" ? "steer" : "queue";
          const ok = handle.agent.moveQueuedTurn(targetMode, params["fromIndex"], params["toIndex"]);
          return { ok, sessionId: handle.sessionId, ...handle.listQueuedTurns() };
        }
        return {
          ok: true,
          sessionId: handle.sessionId,
          ...handle.listQueuedTurns(),
        };
      }

      case "session.fork": {
        const handle = resolveUserInputSession(params);
        if (handle.agent.isRunning) {
          throw Object.assign(new Error("Cannot fork a running session."), { rpcCode: ERR_INVALID_REQUEST });
        }
        let rawEntryId = params["entryId"];
        // Old desktop snapshots only mapped replies. Resolve the prompt on that exact branch.
        if (rawEntryId === undefined && typeof params["replyId"] === "string" &&
            (typeof params["beforeId"] === "string" || params["beforeId"] === null)) {
          rawEntryId = handle.session.getSessionTree().resolveUserEntry(params["beforeId"], params["replyId"]);
        }
        if (rawEntryId !== null && typeof rawEntryId !== "string") {
          throw Object.assign(new Error("session.fork requires 'entryId' (string or null)."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const leafId = handle.fork(rawEntryId);
        const ctx = buildSessionContext(handle.session);
        return {
          sessionId: handle.sessionId,
          leafId,
          branches: handle.listBranches(),
          messages: ctx.messages,
        };
      }

      case "session.tree": {
        const handle = resolveSession(params);
        return {
          sessionId: handle.sessionId,
          leafId: handle.session.getLeafId(),
          branches: handle.listBranches(),
          tree: handle.getTree(),
        };
      }

      case "session.compact": {
        const handle = resolveSession(params);
        const rawInstructions =
          typeof params["customInstructions"] === "string"
            ? params["customInstructions"].trim()
            : typeof params["instructions"] === "string"
              ? params["instructions"].trim()
              : "";
        const entry = await handle.compact({
          ...(typeof params["keepRecentTokens"] === "number"
            ? { keepRecentTokens: params["keepRecentTokens"] }
            : {}),
          useLlm: typeof params["useLlm"] === "boolean" ? params["useLlm"] : true,
          ...(typeof params["allowFullCompaction"] === "boolean"
            ? { allowFullCompaction: params["allowFullCompaction"] }
            : {}),
          ...(rawInstructions.length > 0 ? { customInstructions: rawInstructions } : {}),
        });
        return {
          sessionId: handle.sessionId,
          compacted: entry !== null,
          entry,
          estimatedContextTokens: handle.agent.getEstimatedContextTokens(),
        };
      }

      case "session.setModel": {
        const nextModel =
          typeof params["model"] === "string"
            ? params["model"]
            : typeof params["groupId"] === "string"
              ? params["groupId"]
              : undefined;
        if (!nextModel || nextModel.trim().length === 0) {
          throw Object.assign(new Error("session.setModel requires 'model'."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const handle = resolveSession(params);
        await handle.setModel(nextModel.trim(), { reason: "rpc:session.setModel" });
        return {
          ok: true,
          sessionId: handle.sessionId,
          activeModel: handle.agent.model,
        };
      }

      case "router.listGroups": {
        const handle = resolveSession(params);
        return {
          sessionId: handle.sessionId,
          activeModel: handle.agent.model,
          groups: handle.listGroups(),
          endpoints: handle.router
            ? handle.router.listEndpoints().map((ep) => ({
                id: ep.id,
                label: ep.label,
                dialect: ep.dialect,
                model: ep.model,
                tier: ep.tier,
                billing: ep.billing,
                enabled: ep.enabled !== false,
                ...(ep.pausedUntil !== undefined ? { pausedUntil: ep.pausedUntil } : {}),
              }))
            : [],
        };
      }

      case "router.setGroup": {
        const groupId =
          typeof params["groupId"] === "string"
            ? params["groupId"]
            : typeof params["group"] === "string"
              ? params["group"]
              : undefined;
        if (!groupId || groupId.trim().length === 0) {
          throw Object.assign(new Error("router.setGroup requires 'groupId'."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        const handle = resolveSession(params);
        await handle.setGroup(groupId.trim());
        return {
          ok: true,
          sessionId: handle.sessionId,
          activeModel: handle.agent.model,
        };
      }

      case "session.setReasoningEffort": {
        const effortRaw = params["reasoningEffort"];
        const effort: ReasoningEffort | undefined =
          effortRaw === "none" ||
          effortRaw === "low" ||
          effortRaw === "medium" ||
          effortRaw === "high" ||
          effortRaw === "xhigh" ||
          effortRaw === "max"
            ? effortRaw
            : undefined;
        if (!effort) {
          throw Object.assign(
            new Error(
              "session.setReasoningEffort requires 'reasoningEffort' (none|low|medium|high|xhigh|max).",
            ),
            { rpcCode: ERR_INVALID_PARAMS },
          );
        }
        const handle = resolveSession(params);
        handle.agent.setReasoningEffort(effort);
        if (typeof params["persistentReasoning"] === "boolean") {
          handle.agent.setPersistentReasoning(params["persistentReasoning"]);
        }
        return {
          ok: true,
          sessionId: handle.sessionId,
          reasoningEffort: handle.agent.reasoningEffort,
          persistentReasoning: handle.agent.persistentReasoning,
        };
      }

      case "swarm.captureSnapshot": {
        const sourceOwnerId = params["sourceOwnerId"];
        if (typeof params["sessionId"] !== "string" || !params["sessionId"].trim() ||
            typeof sourceOwnerId !== "string" || !sourceOwnerId.trim()) {
          throw Object.assign(new Error("Swarm capture requires a sessionId and sourceOwnerId."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        return resolveSession(params).captureSwarmSnapshot(sourceOwnerId);
      }

      case "swarm.discard":
      case "swarm.resume": {
        if (typeof params["sessionId"] !== "string" || !params["sessionId"].trim()) {
          throw Object.assign(new Error(`${method} requires a sessionId.`), { rpcCode: ERR_INVALID_PARAMS });
        }
        const handle = resolveUserInputSession(params);
        const sessionId = handle.sessionId;
        if (sessions.get(sessionId)?.scheduledRunId) throw new Error("Scheduled sessions cannot resume an interactive swarm.");
        if (method === "swarm.discard") await handle.discardPausedSwarm();
        else await handle.resumeSwarm((run) => {
          const turn = { sessionId, turnId: `msg-${randomUUID()}`, closed: false };
          const notify = (event: Record<string, unknown>) => {
            if (sessions.get(sessionId)?.handle === handle) {
              sendNotification("swarm.coordinator", { sessionId, turnId: turn.turnId, ...event });
            }
          };
          notify({ phase: "start" });
          void computerTurns.run(turn, run).then(
            (summary) => notify({ phase: "end", stopReason: summary.stopReason, leafId: summary.leafId, finalText: summary.finalText }),
            (error: unknown) => notify({ phase: "end", stopReason: "error", error: error instanceof Error ? error.message : String(error) }),
          ).finally(() => { turn.closed = true; });
        });
        return { ok: true, sessionId };
      }

      case "swarm.updateMemberModels": {
        const handle = resolveSession(params);
        const raw = params["updates"];
        const invalid = () => Object.assign(new Error("Invalid swarm member model update."), {
          rpcCode: ERR_INVALID_PARAMS,
        });
        if (!Array.isArray(raw) || !raw.length) throw invalid();
        const names = new Set<string>();
        const updates = raw.map((item: unknown) => {
          if (!item || typeof item !== "object" || Array.isArray(item)) throw invalid();
          const { name, model, reasoningEffort } = item as Record<string, unknown>;
          if (typeof name !== "string" || !name.trim() || names.has(name.trim())) throw invalid();
          names.add(name.trim());
          if (model === undefined && reasoningEffort === undefined) throw invalid();
          if (model !== undefined && model !== null && (typeof model !== "string" || !model.trim())) throw invalid();
          if (reasoningEffort !== undefined && reasoningEffort !== null &&
              reasoningEffort !== "none" && reasoningEffort !== "low" && reasoningEffort !== "medium" &&
              reasoningEffort !== "high" && reasoningEffort !== "xhigh" && reasoningEffort !== "max") throw invalid();
          return {
            name: name.trim(),
            ...(model !== undefined ? { model: model === null ? null : model.trim() } : {}),
            ...(reasoningEffort !== undefined ? { reasoningEffort: reasoningEffort as ReasoningEffort | null } : {}),
          };
        });
        await handle.updateSwarmMemberModels(updates);
        return { ok: true, sessionId: handle.sessionId };
      }

      case "session.setAgentModels": {
        for (const key of ["subagentModel", "swarmModel", "subagentReasoningEffort"]) {
          const value = params[key];
          if (value != null && (typeof value !== "string" || (key === "subagentReasoningEffort" &&
              value !== "" && !["none", "low", "medium", "high", "xhigh", "max"].includes(value)))) {
            throw Object.assign(new Error(`Invalid ${key}.`), { rpcCode: ERR_INVALID_PARAMS });
          }
        }
        const handle = resolveSession(params);
        const managed = sessions.get(handle.sessionId)!;
        if ("subagentModel" in params) {
          const val = typeof params["subagentModel"] === "string" ? params["subagentModel"].trim() : "";
          handle.setSubagentModel(resolveDelegationModelRef(val, managed.delegation, "defaultSubagentModel"));
          managed.explicitSubagentModel = Boolean(val);
        }
        if ("swarmModel" in params) {
          const val = typeof params["swarmModel"] === "string" ? params["swarmModel"].trim() : "";
          handle.setSwarmModel(resolveDelegationModelRef(val, managed.delegation, "defaultSwarmModel"));
          managed.explicitSwarmModel = Boolean(val);
        }
        if ("subagentReasoningEffort" in params) {
          const er = params["subagentReasoningEffort"];
          const effort: ReasoningEffort | undefined =
            er === "none" || er === "low" || er === "medium" || er === "high" || er === "xhigh" || er === "max"
              ? er
              : undefined;
          handle.setSubagentReasoningEffort(effort);
        }
        return { ok: true, sessionId: handle.sessionId };
      }

      case "router.configure": {
        if (!Array.isArray(params["endpoints"]) || !Array.isArray(params["groups"])) {
          throw Object.assign(
            new Error("router.configure requires 'endpoints' and 'groups' arrays."),
            { rpcCode: ERR_INVALID_PARAMS },
          );
        }
        const endpoints = params["endpoints"] as readonly ModelEndpoint[];
        const groups = params["groups"] as readonly RoutingGroup[];
        const activeGroupId =
          typeof params["activeGroupId"] === "string" ? params["activeGroupId"] : undefined;
        const budget = workerBudget(params["maxParallelWorkers"]);
        if (budget) sharedWorkerBudget = budget;
        const auxiliaryUpdated = "auxiliaryEndpointId" in params;
        if (auxiliaryUpdated) {
          const rawAux =
            typeof params["auxiliaryEndpointId"] === "string"
              ? params["auxiliaryEndpointId"].trim()
              : "";
          sharedAuxiliaryEndpointId = rawAux || undefined;
        }
        const delegationPatch = { ...delegationDefaultsPatch(params), groups };
        Object.assign(sharedDelegation, delegationPatch);
        for (const opening of openingDelegations) Object.assign(opening, delegationPatch);
        const retryPolicyUpdated = "retryPolicy" in params;
        if (retryPolicyUpdated) {
          sharedRetryPolicy =
            params["retryPolicy"] && typeof params["retryPolicy"] === "object"
              ? (params["retryPolicy"] as RetryPolicyConfig)
              : undefined;
        }

        sharedEndpoints = endpoints;
        sharedGroups = groups;
        if (activeGroupId !== undefined) {
          sharedActiveGroupId = activeGroupId;
        }
        const secretMaskingUpdated = typeof params["secretMaskingEnabled"] === "boolean";
        if (secretMaskingUpdated) {
          sharedSecretMasker = params["secretMaskingEnabled"] ? new SecretMasker() : undefined;
        }

        // Publish defaults to every session before the first asynchronous router refresh.
        // Pins still retain this snapshot so a later reset uses the latest settings.
        for (const managed of sessions.values()) {
          const defaults = managed.delegation;
          const subagent = resolveDelegationModelRef(undefined, defaults, "defaultSubagentModel");
          const swarm = resolveDelegationModelRef(undefined, defaults, "defaultSwarmModel");
          Object.assign(defaults, delegationPatch);
          const nextSubagent = resolveDelegationModelRef(undefined, defaults, "defaultSubagentModel");
          const nextSwarm = resolveDelegationModelRef(undefined, defaults, "defaultSwarmModel");
          if (!managed.explicitSubagentModel && subagent !== nextSubagent) managed.handle.setSubagentModel(nextSubagent);
          if (!managed.explicitSwarmModel && swarm !== nextSwarm) managed.handle.setSwarmModel(nextSwarm);
        }
        for (const managed of sessions.values()) {
          await managed.handle.reconfigureRouter({
            endpoints,
            groups,
            ...(activeGroupId !== undefined ? { activeGroupId } : {}),
            ...(auxiliaryUpdated ? { auxiliaryEndpointId: sharedAuxiliaryEndpointId ?? null } : {}),
            ...(budget ? sharedWorkerBudget : {}),
            ...(retryPolicyUpdated ? { retryPolicy: sharedRetryPolicy ?? null } : {}),
            ...(secretMaskingUpdated ? { secretMasker: sharedSecretMasker ?? null } : {}),
          });
          bindTelemetry(managed);
        }

        return {
          ok: true,
          endpointCount: endpoints.length,
          groupCount: groups.length,
          activeGroupId: sharedActiveGroupId ?? groups[0]?.id,
        };
      }

      case "router.health": {
        const active =
          (activeSessionId ? sessions.get(activeSessionId) : undefined) ??
          sessions.values().next().value;
        return {
          endpoints: active ? active.handle.getRouterHealth() : [],
        };
      }

      case "router.clearCooldown": {
        const endpointId =
          typeof params["endpointId"] === "string" ? params["endpointId"].trim() : "";
        if (!endpointId) {
          throw Object.assign(
            new Error("router.clearCooldown requires 'endpointId'."),
            { rpcCode: ERR_INVALID_PARAMS },
          );
        }
        for (const managed of sessions.values()) {
          managed.handle.clearEndpointCooldown(endpointId);
        }
        return { ok: true, endpointId };
      }

      case "skills.list": {
        const active = activeSessionId ? sessions.get(activeSessionId)?.handle : undefined;
        if (active && (typeof params["cwd"] !== "string" || active.cwd === params["cwd"])) {
          return { skills: await active.listSkills() };
        }
        const temp = await createSession({
          ...options.defaultSessionOptions,
          ...pluginOptions(),
          ...(typeof params["extensionsDir"] === "string" ? { extensionsDir: params["extensionsDir"] } : {}),
          ...(Array.isArray(params["disabledCapabilities"]) ? {
            disabledCapabilities: params["disabledCapabilities"].filter((id): id is string => typeof id === "string"),
          } : {}),
          ...(typeof params["cwd"] === "string" ? { cwd: params["cwd"] } : {}),
        });
        try {
          const skills = await temp.listSkills();
          return { skills };
        } finally {
          await temp.close();
        }
      }

      case "plugins.reload":
      case "skills.reload": {
        if (Array.isArray(params["disabledCapabilities"])) {
          sharedDisabled = params["disabledCapabilities"].filter((id): id is string => typeof id === "string");
        }
        if (Array.isArray(params["localPluginDirs"])) {
          sharedLocalPluginDirs = params["localPluginDirs"].filter((dir): dir is string => typeof dir === "string");
        }
        pluginRevision++;
        if (sessions.size > 0 || method === "plugins.reload") {
          const update = {
            ...pluginOptions(), preserveMounted: params["preserveMounted"] === true,
            refreshMcp: params["refreshMcp"] === true,
          };
          pendingReloads++;
          try {
            await disposeSidebar();
            const results = await Promise.allSettled(Array.from(sessions.values(), ({ handle }) =>
              handle.reloadSkills(update)));
            const failed = results.find((result) => result.status === "rejected");
            if (failed?.status === "rejected") throw failed.reason;
            const latest = results.at(-1);
            const skills = latest?.status === "fulfilled" ? latest.value : [];
            return { ok: true, count: skills.length, skills };
          } finally {
            pendingReloads--;
          }
        }
        const temp = await createSession({
          ...options.defaultSessionOptions,
          enableSkills: true,
          ...(typeof params["cwd"] === "string" ? { cwd: params["cwd"] } : {}),
        });
        try {
          const list = await temp.reloadSkills();
          return { ok: true, count: list.length, skills: list };
        } finally {
          await temp.close();
        }
      }

      case "plugins.listSettingsPages": {
        const revision = pluginRevision;
        if (pendingReloads) return { pages: [] };
        if (activeSessionId && sessions.has(activeSessionId)) {
          const pages = sessions.get(activeSessionId)!.handle.listPluginSettingsPages();
          return { pages };
        }
        const temp = await createSession({
          ...options.defaultSessionOptions,
          enableLocalPlugins: true,
          ...pluginOptions(),
          ...(Array.isArray(params["disabledCapabilities"])
            ? { disabledCapabilities: params["disabledCapabilities"].filter((id): id is string => typeof id === "string") }
            : {}),
          ...(typeof params["cwd"] === "string" ? { cwd: params["cwd"] } : {}),
          ...(typeof params["extensionsDir"] === "string"
            ? { extensionsDir: params["extensionsDir"] }
            : {}),
          ...(Array.isArray(params["localPluginDirs"])
            ? {
                localPluginDirs: (params["localPluginDirs"] as unknown[]).filter(
                  (d): d is string => typeof d === "string" && d.trim().length > 0,
                ),
              }
            : sharedLocalPluginDirs !== undefined
              ? { localPluginDirs: sharedLocalPluginDirs }
              : {}),
          ...(sharedEndpoints !== undefined ? { endpoints: sharedEndpoints } : {}),
          ...(sharedGroups !== undefined ? { groups: sharedGroups } : {}),
        });
        try {
          return { pages: pluginRevision === revision ? temp.listPluginSettingsPages() : [] };
        } finally {
          await temp.close();
        }
      }

      case "plugins.listComposerActions": {
        if (pendingReloads) return { actions: [], slots: [], mascots: [] };
        if (params["globalSidebar"] === true) {
          const revision = pluginRevision;
          const empty = { actions: [], slots: [], mascots: [] };
          if (params["sessionId"] !== undefined) return empty;
          const strings = (value: unknown) => Array.isArray(value)
            ? value.filter((v): v is string => typeof v === "string") : [];
          sidebarHost ??= loadGlobalSidebarPlugins({
            ...options.defaultSessionOptions,
            ...(typeof params["extensionsDir"] === "string" ? { extensionsDir: params["extensionsDir"] } : {}),
            localPluginDirs: sharedLocalPluginDirs ?? strings(params["localPluginDirs"]),
            disabledCapabilities: [...(sharedDisabled ?? []), ...strings(params["disabledCapabilities"])],
          });
          const host = await sidebarHost;
          if (!host || revision !== pluginRevision) return empty;
          const slots = host.listUiSlots().filter(({ slot }) => typeof slot === "string" && slot.startsWith("sidebar."));
          return { ...empty, revision, slots };
        }
        const handle = findPluginSession(params["sessionId"]);
        return {
          ...(pluginRevision ? { revision: pluginRevision } : {}),
          actions: handle?.listPluginComposerActions() ?? [],
          slots: handle?.listPluginUiSlots() ?? [],
          mascots: handle?.listPluginMascots() ?? [],
        };
      }

      case "plugins.invokeSidebarAction": {
        const revision = pluginRevision;
        const noop = { action: "noop" };
        if (pendingReloads) return noop;
        const actionId = params["actionId"];
        const sidebar = params["sidebar"] as Record<string, unknown> | undefined;
        if (typeof actionId !== "string" || !sidebar || typeof sidebar["slotId"] !== "string") return noop;
        const slot = sidebar["slot"];
        const sid = params["sessionId"];
        if (slot === "sidebar.project.actions" || slot === "sidebar.session.actions") {
          if (typeof sidebar["projectId"] !== "string" || typeof sidebar["cwd"] !== "string") return noop;
          if (slot === "sidebar.session.actions" && (typeof sidebar["sessionId"] !== "string" ||
              (sid !== undefined && sidebar["sessionId"] !== sid))) return noop;
        } else if (slot !== "sidebar.navigation" && slot !== "sidebar.footer") return noop;
        const draft = { text: "", selectionStart: 0, selectionEnd: 0, selectedText: "", sidebar };
        const handle = typeof sid === "string" ? findPluginSession(sid) : undefined;
        if (handle && (slot === "sidebar.project.actions" || slot === "sidebar.session.actions") &&
            sidebar["cwd"] !== handle.cwd) return noop;
        const global = sid === undefined ? await sidebarHost : undefined;
        if (revision !== pluginRevision || (!handle && !global)) return noop;
        const result = handle ? await handle.invokePluginComposerAction(actionId, draft)
          : await global!.invokeComposerAction(actionId, draft);
        if (revision !== pluginRevision || (handle && findPluginSession(sid) !== handle)) return noop;
        return result.action === "openPanel" || result.action === "closePanel" || result.action === "noop"
          ? result : noop;
      }

      case "plugins.invokeComposerAction": {
        const revision = pluginRevision;
        if (pendingReloads || (params["revision"] !== undefined && params["revision"] !== revision)) {
          return { action: "noop" };
        }
        const actionId = typeof params["actionId"] === "string" ? params["actionId"].trim() : "";
        const rawDraft =
          params["draft"] && typeof params["draft"] === "object"
            ? (params["draft"] as Record<string, unknown>)
            : {};
        if (!actionId) {
          return { action: "noop", notice: "Missing actionId." };
        }
        const handle = findPluginSession(params["sessionId"]);
        if (!handle) return { action: "noop", notice: "No matching session." };
        if (rawDraft["sessionId"] !== undefined && rawDraft["sessionId"] !== handle.sessionId) {
          return { action: "noop", notice: "Draft belongs to another session." };
        }
        const text = rawDraft["text"];
        if (typeof text !== "string") return { action: "noop", notice: "Missing draft text." };
        const selectionStart =
          typeof rawDraft["selectionStart"] === "number" ? rawDraft["selectionStart"] : text.length;
        const selectionEnd =
          typeof rawDraft["selectionEnd"] === "number" ? rawDraft["selectionEnd"] : text.length;
        const version = rawDraft["version"];
        if (version !== undefined && typeof version !== "number") {
          return { action: "noop", notice: "Invalid draft version." };
        }
        const result = await handle.invokePluginComposerAction(actionId, {
          text,
          selectionStart,
          selectionEnd,
          selectedText: text.slice(selectionStart, selectionEnd),
          sessionId: handle.sessionId,
          ...(version !== undefined ? { version } : {}),
        });
        return revision === pluginRevision && sessions.get(handle.sessionId)?.handle === handle
          ? result : { action: "noop" };
      }

      case "plugin.rpcCall":
      case "plugins.rpcCall": {
        const pluginId = typeof params["pluginId"] === "string" ? params["pluginId"].trim() : "";
        const rpcMethod = typeof params["method"] === "string" ? params["method"].trim() : "";
        if (!pluginId || !rpcMethod) {
          throw Object.assign(
            new Error("plugin.rpcCall requires non-empty 'pluginId' and 'method'."),
            { rpcCode: ERR_INVALID_PARAMS },
          );
        }
        if (params["globalSidebar"] === true) {
          const revision = pluginRevision;
          const host = await sidebarHost;
          if (!host || pendingReloads || revision !== pluginRevision || params["sessionId"] !== undefined ||
              !host.listUiSlots().some((slot) => slot.pluginId === pluginId && String(slot.slot).startsWith("sidebar."))) {
            return { ok: false };
          }
          const result = await host.callPluginRpc(pluginId, rpcMethod, params["payload"]);
          return revision === pluginRevision ? result : { ok: false };
        }
        const handle = findPluginSession(params["sessionId"]);
        if (!handle) return { ok: false, error: "No matching session." };
        const revision = pluginRevision;
        if (pendingReloads) return { ok: false };
        const result = await handle.callPluginRpc(pluginId, rpcMethod, params["payload"]);
        return revision === pluginRevision && sessions.get(handle.sessionId)?.handle === handle
          ? result : { ok: false };
      }

      case "plugins.getConfig": {
        const pluginId = typeof params["pluginId"] === "string" ? params["pluginId"].trim() : "";
        if (!pluginId) {
          throw Object.assign(new Error("plugins.getConfig requires 'pluginId'."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        if (activeSessionId && sessions.has(activeSessionId)) {
          return {
            pluginId,
            config: sessions.get(activeSessionId)!.handle.getPluginConfig(pluginId),
          };
        }
        return {
          pluginId,
          config: readPersistedPluginConfig(pluginId, options.defaultSessionOptions?.homeDir),
        };
      }

      case "plugins.setConfig": {
        const pluginId = typeof params["pluginId"] === "string" ? params["pluginId"].trim() : "";
        const patch =
          params["patch"] && typeof params["patch"] === "object" && !Array.isArray(params["patch"])
            ? (params["patch"] as Record<string, unknown>)
            : null;
        if (!pluginId || !patch) {
          throw Object.assign(new Error("plugins.setConfig requires 'pluginId' and 'patch' object."), {
            rpcCode: ERR_INVALID_PARAMS,
          });
        }
        let nextConfig = writePersistedPluginConfig(
          pluginId,
          patch,
          options.defaultSessionOptions?.homeDir,
        );
        const global = await sidebarHost;
        if (global) nextConfig = await global.setPluginConfig(pluginId, patch);
        for (const managed of sessions.values()) {
          nextConfig = await managed.handle.setPluginConfig(pluginId, patch);
        }
        return { ok: true, pluginId, config: nextConfig };
      }

      case "tasks.list": {
        const allTasks = [...sessions.values()].flatMap(({ handle }) =>
          handle.listBackgroundTasks().map((task) => ({ ...task, sessionId: handle.sessionId })),
        );
        return { tasks: allTasks };
      }

      case "tasks.sendInput":
      case "tasks.kill": {
        const taskId = params["taskId"];
        const sessionId = params["sessionId"];
        if (typeof taskId !== "string" || !taskId ||
            (sessionId !== undefined && typeof sessionId !== "string")) return { ok: false };
        // Older callers supply only an ID. Resolve a unique owner before any side effect.
        const candidates = sessionId === undefined ? sessions.values() : [sessions.get(sessionId)];
        let owner: AgentSessionHandle | undefined;
        for (const candidate of candidates) {
          const task = candidate?.handle.listBackgroundTasks().find((item) => item.id === taskId);
          if (!task) continue;
          if (owner || task.status !== "running") return { ok: false };
          owner = candidate?.handle;
        }
        if (!owner) return { ok: false };
        if (method === "tasks.kill") return { ok: await owner.killBackgroundTask(taskId) };
        const input = params["input"];
        return { ok: typeof input === "string" && owner.sendBackgroundTaskInput(taskId, input) };
      }

      default:
        throw Object.assign(new Error(`Method not found: ${method}`), {
          rpcCode: ERR_METHOD_NOT_FOUND,
        });
    }
  };

  const handleLine = (rawLine: string): void => {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendError(null, ERR_PARSE, `Invalid JSON: ${msg}`);
      return;
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      sendError(null, ERR_INVALID_REQUEST, "JSON-RPC payload must be an object.");
      return;
    }

    const obj = parsed as Record<string, unknown>;

    // Handle Client -> Server JSON-RPC response frames (resolving pending server-initiated requests)
    if (
      obj["jsonrpc"] === "2.0" &&
      typeof obj["id"] === "string" &&
      !("method" in obj) &&
      ("result" in obj || "error" in obj)
    ) {
      const pending = pendingClientCalls.get(obj["id"]);
      if (pending) {
        pendingClientCalls.delete(obj["id"]);
        clearTimeout(pending.timer);
        if (obj["error"] && typeof obj["error"] === "object") {
          const errMsg =
            typeof (obj["error"] as Record<string, unknown>)["message"] === "string"
              ? ((obj["error"] as Record<string, unknown>)["message"] as string)
              : "Client rejected server request";
          pending.reject(new Error(errMsg));
        } else {
          pending.resolve(obj["result"]);
        }
      }
      return;
    }

    const req = parsed as Partial<JsonRpcRequest>;
    const hasId = req.id !== undefined;
    const id = req.id ?? null;

    if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || req.method.length === 0) {
      if (hasId) sendError(id, ERR_INVALID_REQUEST, "Missing jsonrpc '2.0' or valid 'method'.");
      return;
    }

    if (
      Object.prototype.hasOwnProperty.call(req, "params") &&
      (typeof req.params !== "object" || req.params === null || Array.isArray(req.params))
    ) {
      if (hasId) sendError(id, ERR_INVALID_PARAMS, "JSON-RPC params must be an object.");
      return;
    }

    const params: Record<string, unknown> =
      typeof req.params === "object" && req.params !== null && !Array.isArray(req.params)
        ? req.params
        : {};

    const task = (async () => {
      try {
        const result = await dispatchMethod(req.method!, params);
        if (hasId) sendResult(id, result);
      } catch (err) {
        const rpcCode =
          typeof (err as { rpcCode?: unknown }).rpcCode === "number"
            ? ((err as { rpcCode: number }).rpcCode)
            : ERR_INTERNAL;
        const msg = err instanceof Error ? err.message : String(err);
        if (hasId) sendError(id, rpcCode, msg);
      }
    })();

    inFlight.add(task);
    void task.finally(() => {
      inFlight.delete(task);
    });
  };

  const decoder = new StringDecoder("utf8");
  let buffer = "";

  const rejectPendingClientCalls = (reason: string): void => {
    for (const [id, entry] of pendingClientCalls.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      pendingClientCalls.delete(id);
    }
  };

  const cleanupSessions = async (): Promise<void> => {
    const cleanup = [disposeSidebar()];
    for (const managed of sessions.values()) {
      managed.unsubscribeEvents();
      managed.unsubscribeTelemetry?.();
      managed.scheduledPrompt?.abort();
      cleanup.push(managed.handle.close());
    }
    const results = await Promise.allSettled(cleanup);
    sessions.clear();
    const failure = results.find((r) => r.status === "rejected");
    if (failure) throw failure.reason;
  };

  let shutdown!: () => void;
  const closed = new Promise<void>((resolve, reject) => {
    const onData = (chunk: Buffer | string): void => {
      buffer += typeof chunk === "string" ? chunk : decoder.write(chunk);
      let nl = buffer.indexOf("\n");
      while (nl !== -1) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        handleLine(line);
        nl = buffer.indexOf("\n");
      }
    };

    // Streams normally emit both end and close. All shutdown paths must wait
    // for the same pending requests and the final persisted swarm snapshots.
    shutdown = (): void => {
      if (stopped) return;
      stopped = true;
      input.off("data", onData);
      input.off("end", shutdown);
      input.off("close", shutdown);
      buffer += decoder.end();
      if (buffer.trim().length > 0) handleLine(buffer);
      buffer = "";
      rejectPendingClientCalls("RPC server shutting down.");
      void Promise.allSettled([...inFlight]).then(cleanupSessions).then(resolve, reject);
    };

    input.on("data", onData);
    input.once("end", shutdown);
    input.once("close", shutdown);
  });

  return {
    closed,
    stop() {
      shutdown();
      return closed;
    },
  };
}
