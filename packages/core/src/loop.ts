import { isDeepStrictEqual } from "node:util";
import type {
  ContentPart as AiContentPart,
  GenerationRequest,
  Message as AiMessage,
  PersistentReasoningMode,
  ReasoningEffort,
  ResponsesReasoningState,
  RouteSelectedEvent,
  StopReason,
  StreamErrorInfo,
  StreamEvent,
  TokenUsage as AiTokenUsage,
  ToolDefinition,
} from "@zenshi/ai";
import {
  clampMaxTokensToContextWindow,
  CLIENT_CLOCK_SLEEP_TOOL_NAME,
  COMPACTION_DEADLINE_MS,
  compactionFirstResponseMs,
  createTokenUsage,
  EMPTY_USAGE,
  inferModelCapabilities,
  isProviderContextOverflowError,
  lookupCatalogContextWindow,
  mergeResponsesReasoning,
  parsePersistentDeadlineMs,
} from "@zenshi/ai";
import {
  buildSessionContext,
  computeCompactionPolicy,
  createExtractiveSummary,
  DEFAULT_RESERVE_TOKENS,
  estimateTextTokens,
  runCompaction,
  shouldCompact,
  slimStaleToolResults,
  stripCompactionAnalysisScratchpad,
  type CompactionEntry,
  type CompactionSummarizer,
  type ContextMessage,
  type MessageContentPart as SessionContentPart,
  type SessionStore,
  type TokenUsage as SessionTokenUsage,
  type ToolCallRecord,
} from "@zenshi/session";
import { McpFailureStreak } from "./mcp-failure-streak.js";
import type { OutputBudgetOptions } from "./output-budget.js";
import { createLocalTrustGuard, type ToolGuard } from "./policy.js";
import { buildStablePromptPrefix, type StablePromptPrefix } from "./prompt.js";
import { computeContextBreakdown, contextStatusTool } from "./tools/context-status.js";
import {
  createToolRegistry,
  type CoreTool,
  type ToolExecutionContext,
  type ToolResult,
} from "./tools/index.js";

/**
 * Streaming LLM function accepted by the core loop (satisfied directly by
 * `SmartRouter.stream` or custom/mock providers in tests and SDK hosts).
 */
export type StreamGeneratorFn = (
  request: GenerationRequest,
  options?: { readonly signal?: AbortSignal; readonly onCompactionWatchdog?: () => void },
) => AsyncIterable<StreamEvent>;

/** Exact session boundary of a committed user message. Local-only events omit it. */
interface UserTurnBoundary {
  readonly userEntryId?: string;
  readonly leafIdBefore?: string | null;
}

/**
 * Structured events yielded by {@link runAgentLoop}.
 */
export type AgentEvent =
  | (UserTurnBoundary & { readonly type: "agent_start"; readonly sessionId: string; readonly model: string; readonly queuedTurnIds?: readonly string[] })
  | { readonly type: "turn_start"; readonly turnIndex: number; readonly prefixHash: string }
  | { readonly type: "route_selected"; readonly route: RouteSelectedEvent }
  | {
      readonly type: "turn_retry_reset";
      readonly attempt: number;
      readonly maxAttempts: number;
      readonly reason: string;
    }
  | { readonly type: "text_delta"; readonly text: string }
  | { readonly type: "thinking_delta"; readonly thinking: string; readonly signature?: string }
  | { readonly type: "tool_call_start"; readonly id: string; readonly name: string }
  | {
      readonly type: "tool_execution_start";
      readonly id: string;
      readonly name: string;
      readonly args: Readonly<Record<string, unknown>>;
    }
  | {
      readonly type: "tool_output_delta";
      readonly id: string;
      readonly name: string;
      readonly chunk: string;
      readonly stream: "stdout" | "stderr";
    }
  | {
      readonly type: "tool_execution_end";
      readonly id: string;
      readonly name: string;
      readonly result: ToolResult;
      readonly durationMs: number;
    }
  | {
      readonly type: "tool_skipped";
      readonly id: string;
      readonly name: string;
      readonly reason: string;
    }
  | (UserTurnBoundary & { readonly type: "steering_injected"; readonly text: string; readonly texts?: readonly string[]; readonly turnIds?: readonly string[] })
  | (UserTurnBoundary & { readonly type: "followup_started"; readonly text: string; readonly turnId?: string; readonly internal?: boolean })
  | {
      readonly type: "compaction_start";
      readonly reason: "manual" | "auto" | "overflow";
      readonly customInstructions?: string;
    }
  | {
      readonly type: "compaction";
      readonly entry: CompactionEntry;
      readonly tokensBefore: number;
      readonly tokensAfter: number;
      readonly reason?: "manual" | "auto" | "overflow";
      readonly keptEntryCount?: number;
    }
  | { readonly type: "usage"; readonly usage: AiTokenUsage; readonly ttftMs?: number }
  | {
      readonly type: "turn_end";
      readonly turnIndex: number;
      readonly stopReason: StopReason;
      readonly text: string;
      readonly toolCallCount: number;
      readonly usage: AiTokenUsage;
      readonly ttftMs?: number;
    }
  | { readonly type: "error"; readonly error: StreamErrorInfo }
  | { readonly type: "agent_end"; readonly summary: AgentRunSummary; readonly queuedTurnIds?: readonly string[] };

/**
 * Final summary emitted on `agent_end`.
 */
export interface AgentRunSummary {
  readonly sessionId: string;
  /** Initial user entry, even when the run later consumes follow-ups. */
  readonly userEntryId?: string;
  readonly leafId: string | null;
  readonly turns: number;
  readonly toolCalls: number;
  readonly stopReason: StopReason;
  readonly finalText: string;
  readonly usage: AiTokenUsage;
  readonly lastTtftMs?: number;
  readonly cacheHitRatio: number;
  readonly prefixHash: string;
  /** True post-run context window occupancy (system prefix + active branch tokens). */
  readonly estimatedContextTokens?: number;
}

/**
 * Multimodal image attachment passed alongside a user prompt.
 */
export interface PromptImageInput {
  readonly mimeType: string;
  readonly base64: string;
}

export interface QueuedTurnOptions {
  readonly turnId?: string;
  readonly images?: readonly PromptImageInput[];
}

export interface QueuedTurn extends QueuedTurnOptions {
  readonly turnId: string;
  readonly text: string;
}

function userParts(text: string, images?: readonly PromptImageInput[]): SessionContentPart[] {
  const parts: SessionContentPart[] = text ? [{ type: "text", text }] : [];
  for (const img of images ?? []) {
    if (img.base64 && img.mimeType) parts.push({ type: "image", mimeType: img.mimeType, data: img.base64 });
  }
  return parts;
}

/**
 * Turn-settlement snapshot passed to {@link AgentLoopConfig.onStopGate} when the
 * model emits a plain-text completion with no further tool calls.
 */
export interface StopGateContext {
  readonly sessionId: string;
  readonly cwd: string;
  readonly turnIndex: number;
  readonly totalTurns: number;
  readonly assistantText: string;
  /** Workspace file paths mutated by `write` or `edit` that have not yet been followed by a passing `bash` run. */
  readonly unverifiedMutatedPaths: readonly string[];
  /** All file paths mutated by `write` or `edit` during this `runAgentLoop` invocation. */
  readonly allMutatedPaths: readonly string[];
  /** Whether at least one `bash` command exited cleanly (`isError === false`) after the latest file mutation. */
  readonly verifiedSinceLastMutation: boolean;
  readonly signal?: AbortSignal;
}

/**
 * Verdict returned by {@link AgentLoopConfig.onStopGate}.
 */
export interface StopGateDecision {
  readonly continueTurn: boolean;
  readonly continuePrompt?: string;
  readonly reason?: string;
}

/**
 * Configuration for {@link runAgentLoop}.
 */
export interface AgentLoopConfig {
  readonly session: SessionStore;
  readonly cwd: string;
  readonly model: string;
  readonly streamFn: StreamGeneratorFn;
  readonly prompt?: string;
  readonly promptImages?: readonly PromptImageInput[];
  readonly queuedTurnIds?: readonly string[];
  readonly stablePrefix?: StablePromptPrefix;
  readonly getLivePrefix?: () => StablePromptPrefix;
  readonly extraTools?: readonly CoreTool[];
  /**
   * Callable tools whose full JSON schemas stay out of the LLM prompt until
   * activated via `getActiveDeferredToolNames()` (preserving the core KV cache prefix).
   */
  readonly deferredTools?: readonly CoreTool[];
  readonly getActiveDeferredToolNames?: () => ReadonlySet<string>;
  readonly toolGuard?: ToolGuard;
  readonly outputBudget?: OutputBudgetOptions;
  readonly maxTurns?: number;
  readonly maxParallelToolConcurrency?: number;
  readonly maxTokenContinuations?: number;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly reasoningEffort?: ReasoningEffort;
  readonly persistentReasoning?: boolean;
  readonly persistentReasoningMode?: PersistentReasoningMode;
  readonly persistentReasoningDeadline?: string;
  readonly contextWindow?: number;
  /** Resolve the caller's selected route for reporting only. The policy budget may be a fallback. */
  readonly resolveStatusWindow?: (model: string, endpointId?: string) => number | undefined;
  readonly reserveTokens?: number;
  readonly keepRecentTokens?: number;
  readonly autoCompact?: boolean;
  readonly compactionSummarizer?: CompactionSummarizer;
  readonly signal?: AbortSignal;
  readonly hasSteering?: () => boolean;
  readonly drainSteering?: () => readonly (string | QueuedTurn)[];
  readonly dequeueFollowUp?: () => string | QueuedTurn | undefined;
  /**
   * Optional callback invoked whenever the loop enters/leaves an interruptible
   * step (LLM stream or tool batch) so explicit steer-with-interrupt can abort
   * only the active step without cancelling the full session.
   */
  readonly onStepInterruptController?: (controller: AbortController | null) => void;
  /**
   * Optional per-step pre-flight hook (`step:before`) invoked immediately before
   * each LLM generation call. Supports injecting a prompt or cleanly cancelling
   * the step.
   */
  readonly onBeforeStep?: (info: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly turnIndex: number;
    readonly stepIndex: number;
    readonly model: string;
    readonly messages: readonly AiMessage[];
  }) =>
    | Promise<{
        readonly injectPrompt?: string;
        readonly cancel?: boolean;
        readonly reason?: string;
      } | void>
    | {
        readonly injectPrompt?: string;
        readonly cancel?: boolean;
        readonly reason?: string;
      }
    | void;
  /**
   * Optional pre-compaction hook (`PreCompact`). May veto proactive compaction
   * (`blocked: true`) or inject custom focus instructions.
   */
  readonly onBeforeCompaction?: (info: {
    readonly reason: "manual" | "auto" | "overflow";
    readonly customInstructions?: string;
  }) =>
    | Promise<{ readonly blocked?: boolean; readonly customInstructions?: string } | void>
    | { readonly blocked?: boolean; readonly customInstructions?: string }
    | void;
  /**
   * Optional hook invoked right after context compaction commits so active task
   * lists, recent files, skills, plan mode, or standing goal contracts can be
   * re-injected as a user message without mutating the cached system prompt prefix.
   */
  readonly onAfterCompaction?: (
    entry: CompactionEntry,
    info?: {
      readonly reason: "manual" | "auto" | "overflow";
      readonly keptEntryCount: number;
      readonly customInstructions?: string;
    },
  ) => Promise<string | undefined> | string | undefined;
  /**
   * Optional request-level hook invoked right before building the LLM wire
   * payload. Plugins may rewrite transient wire messages or inject trailing
   * context while keeping the frozen system prompt KV-cache prefix untouched.
   */
  readonly onTransformContext?: (info: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly turnIndex: number;
    readonly model: string;
    readonly systemPrompt: string;
    readonly messages: readonly AiMessage[];
  }) =>
    | Promise<{
        readonly messages?: readonly AiMessage[];
        readonly additionalContext?: string;
      } | void>
    | {
        readonly messages?: readonly AiMessage[];
        readonly additionalContext?: string;
      }
    | void;
  /**
   * Optional request-level pre-flight hook (`turn:before`). May cancel the turn
   * or adjust `maxOutputTokens` (clamped safely to the active context window).
   */
  readonly onBeforeTurn?: (info: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly turnIndex: number;
    readonly model: string;
    readonly prefixHash: string;
    readonly messages: readonly AiMessage[];
    readonly maxOutputTokens?: number;
  }) =>
    | Promise<{
        readonly cancel?: boolean;
        readonly reason?: string;
        readonly maxOutputTokens?: number;
        readonly additionalContext?: string;
      } | void>
    | {
        readonly cancel?: boolean;
        readonly reason?: string;
        readonly maxOutputTokens?: number;
        readonly additionalContext?: string;
      }
    | void;
  /**
   * Optional post-turn hook (`turn:after`). Invoked once streaming completes
   * (including `max_tokens` truncation) so plugins can adapt output budgets.
   */
  readonly onAfterTurn?: (info: {
    readonly sessionId: string;
    readonly cwd: string;
    readonly turnIndex: number;
    readonly model: string;
    readonly stopReason: StopReason;
    readonly outputTokens: number;
    readonly hadError: boolean;
    readonly maxOutputTokens?: number;
  }) =>
    | Promise<{ readonly nextMaxOutputTokens?: number } | void>
    | { readonly nextMaxOutputTokens?: number }
    | void;
  /**
   * Optional turn-end stop gate (backing `/goal` quality gates, judge loops,
   * lifecycle `Stop` hooks, and `verify-on-stop` checks).
   */
  readonly onStopGate?: (ctx: StopGateContext) => Promise<StopGateDecision | void>;
  /**
   * Optional request-level metadata forwarded to `@zenshi/ai` `SmartRouter`
   * (e.g. `isSubagent`, `role`, `parentSessionId`) for condition rules and
   * dual-model Orchestrator dispatch.
   */
  readonly requestMetadata?: Readonly<Record<string, string>>;
  readonly onToolOutputDelta?: (event: {
    readonly type: "tool_output_delta";
    readonly id: string;
    readonly name: string;
    readonly chunk: string;
    readonly stream: "stdout" | "stderr";
  }) => void;
  /**
   * Optional per-tool execution context provider (used for sandbox process isolation,
   * secret env scrubbing, and `bash({ run_in_background: true })` delegation).
   */
  readonly toolContextProvider?: (tc: {
    readonly id: string;
    readonly name: string;
    readonly args: Readonly<Record<string, unknown>>;
  }) =>
    | Partial<
        Pick<
          ToolExecutionContext,
          "envOverrides" | "isolateProcess" | "kernelSandbox" | "spawnBackgroundTask"
        >
      >
    | undefined;
}

const DEFAULT_MAX_PARALLEL_TOOL_CONCURRENCY = 10;
const DEFAULT_MAX_TOKEN_CONTINUATIONS = 3;
const MAX_RETAINED_OUTBOUND_TOOL_IMAGES = 3;
const MAX_CLIENT_CLOCK_SLEEP_SECONDS = 300;

/**
 * Create an abortable client-side `clock_sleep` tool scoped to a persistent
 * reasoning deadline. Attached dynamically only when persistent reasoning is
 * active in `"auto"` or `"client-clock"` mode (never part of the default 4 core tools).
 */
export function createPersistentClockSleepTool(deadlineMs: number): CoreTool {
  return {
    schema: {
      name: CLIENT_CLOCK_SLEEP_TOOL_NAME,
      description:
        "Pause briefly between checks while waiting toward the persistent reasoning deadline. Returns current time and remaining seconds.",
      parameters: {
        type: "object",
        properties: {
          seconds: {
            type: "number",
            description: "Seconds to sleep (capped at 300s per call and at the remaining deadline).",
          },
          reason: {
            type: "string",
            description: "Brief reason for waiting.",
          },
        },
        required: ["seconds"],
        additionalProperties: false,
      },
    },
    concurrency: "sequential",
    async execute(
      args: Readonly<Record<string, unknown>>,
      ctx: ToolExecutionContext,
    ): Promise<ToolResult> {
      const startedMs = Date.now();
      const rawSeconds =
        typeof args["seconds"] === "number" ? args["seconds"] : Number(args["seconds"]);
      const requestedSeconds = Number.isFinite(rawSeconds) && rawSeconds > 0 ? rawSeconds : 0;
      const remainingBeforeMs = Math.max(0, deadlineMs - startedMs);
      const maxCallMs = MAX_CLIENT_CLOCK_SLEEP_SECONDS * 1000;
      const targetSleepMs = Math.min(
        Math.round(requestedSeconds * 1000),
        remainingBeforeMs,
        maxCallMs,
      );

      let aborted = false;
      if (targetSleepMs > 0) {
        if (ctx.signal?.aborted) {
          aborted = true;
        } else {
          aborted = await new Promise<boolean>((resolve) => {
            const onAbort = (): void => {
              clearTimeout(timer);
              resolve(true);
            };
            const timer = setTimeout(() => {
              ctx.signal?.removeEventListener("abort", onAbort);
              resolve(false);
            }, targetSleepMs);
            ctx.signal?.addEventListener("abort", onAbort, { once: true });
          });
        }
      }

      const nowMs = Date.now();
      const sleptSeconds = Number(((nowMs - startedMs) / 1000).toFixed(3));
      const remainingAfterMs = Math.max(0, deadlineMs - nowMs);
      const remainingSeconds = Number((remainingAfterMs / 1000).toFixed(3));
      const deadlineReached = remainingAfterMs <= 0;
      return {
        content: JSON.stringify({
          sleptSeconds,
          now: new Date(nowMs).toISOString(),
          deadline: new Date(deadlineMs).toISOString(),
          remainingSeconds,
          deadlineReached,
          ...(aborted ? { aborted: true } : {}),
          ...(requestedSeconds > MAX_CLIENT_CLOCK_SLEEP_SECONDS && !deadlineReached
            ? { cappedAtSeconds: MAX_CLIENT_CLOCK_SLEEP_SECONDS }
            : {}),
        }),
        isError: false,
      };
    },
  };
}

const CONTEXT_OVERFLOW_ERROR_RE =
  /(?:context_length_exceeded|prompt is too long|maximum context length|context window|input (?:is )?too long|exceeds the maximum number of tokens|request too large|payload too large|413\b.*too large|token limit exceeded|reduce the length of the messages)/i;

/**
 * Keep only the newest `keepNewest` inline base64 images inside historical `role: "tool"`
 * wire messages so multi-step browser/screenshot sessions never accumulate 100K+ image tokens
 * or trigger HTTP 413 payload errors, while leaving the durable JSONL store untouched.
 */
function evictStaleOutboundToolImages(
  messages: readonly AiMessage[],
  keepNewest = MAX_RETAINED_OUTBOUND_TOOL_IMAGES,
): readonly AiMessage[] {
  let totalToolImages = 0;
  for (const msg of messages) {
    if (msg.role !== "tool") continue;
    for (const part of msg.content) {
      if (part.type === "tool_result" && Array.isArray(part.content)) {
        for (const sub of part.content) {
          if (sub.type === "image") totalToolImages += 1;
        }
      }
    }
  }
  if (totalToolImages <= keepNewest) return messages;

  let toDrop = totalToolImages - keepNewest;
  return messages.map((msg) => {
    if (toDrop <= 0 || msg.role !== "tool") return msg;
    let mutated = false;
    const nextParts = msg.content.map((part) => {
      if (toDrop <= 0 || part.type !== "tool_result" || !Array.isArray(part.content)) {
        return part;
      }
      const nextNested: Array<
        | { readonly type: "text"; readonly text: string }
        | {
            readonly type: "image";
            readonly source:
              | { readonly type: "base64"; readonly mediaType: string; readonly data: string }
              | { readonly type: "url"; readonly url: string };
          }
      > = [];
      let droppedHere = 0;
      for (const sub of part.content) {
        if (sub.type === "image" && toDrop > 0) {
          toDrop -= 1;
          droppedHere += 1;
          mutated = true;
        } else {
          nextNested.push(sub);
        }
      }
      if (droppedHere > 0) {
        nextNested.push({
          type: "text",
          text: `[${droppedHere} earlier tool image(s) omitted from active wire context to preserve token budget]`,
        });
      }
      return { ...part, content: nextNested };
    });
    return mutated ? { ...msg, content: nextParts } : msg;
  });
}

/**
 * Convert a deterministic `@zenshi/session` {@link ContextMessage} into an
 * `@zenshi/ai` {@link AiMessage} without injecting volatile metadata.
 */
export function contextMessageToAiMessage(msg: ContextMessage): AiMessage {
  if (msg.role === "tool_result") {
    const toolCallId = msg.toolCallId ?? "unknown";
    const textContent = msg.content
      .map((p) => (p.type === "text" ? p.text : p.type === "tool_result" ? String(p.content) : ""))
      .join("");
    const nestedImages = msg.content.filter((p) => p.type === "image");
    const contentPayload: string | readonly ({ type: "text"; text: string } | { type: "image"; source: { type: "base64"; mediaType: string; data: string } })[] =
      nestedImages.length > 0
        ? [
            { type: "text", text: textContent },
            ...nestedImages.map((img) => ({
              type: "image" as const,
              source: { type: "base64" as const, mediaType: img.mimeType, data: img.data },
            })),
          ]
        : textContent;

    return {
      role: "tool",
      content: [
        {
          type: "tool_result",
          toolCallId,
          ...(msg.toolName !== undefined ? { name: msg.toolName } : {}),
          content: contentPayload,
          ...(msg.isError !== undefined ? { isError: msg.isError } : {}),
        },
      ],
    };
  }

  const parts: AiContentPart[] = [];
  const seenToolCallIds = new Set<string>();

  for (const part of msg.content) {
    if (part.type === "text") {
      parts.push({ type: "text", text: part.text });
    } else if (part.type === "image") {
      parts.push({
        type: "image",
        source: { type: "base64", mediaType: part.mimeType, data: part.data },
        ...(part.detail !== undefined ? { detail: part.detail } : {}),
      });
    } else if (part.type === "thinking") {
      parts.push({
        type: "thinking",
        thinking: part.thinking,
        ...(part.signature !== undefined ? { signature: part.signature } : {}),
      });
    } else if (part.type === "tool_call") {
      seenToolCallIds.add(part.id);
      const argsObj =
        typeof part.arguments === "string" ? undefined : (part.arguments as Readonly<Record<string, unknown>>);
      parts.push({
        type: "tool_call",
        id: part.id,
        name: part.name,
        argumentsJson: typeof part.arguments === "string" ? part.arguments : JSON.stringify(part.arguments),
        ...(argsObj !== undefined ? { arguments: argsObj } : {}),
        ...(part.thoughtSignature !== undefined ? { thoughtSignature: part.thoughtSignature } : {}),
      });
    }
  }

  if (msg.toolCalls) {
    for (const tc of msg.toolCalls) {
      if (seenToolCallIds.has(tc.id)) continue;
      const argsObj =
        typeof tc.arguments === "string" ? undefined : (tc.arguments as Readonly<Record<string, unknown>>);
      parts.push({
        type: "tool_call",
        id: tc.id,
        name: tc.name,
        argumentsJson: typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments),
        ...(argsObj !== undefined ? { arguments: argsObj } : {}),
        ...(tc.thoughtSignature !== undefined ? { thoughtSignature: tc.thoughtSignature } : {}),
      });
    }
  }

  if (msg.role === "assistant" && msg.responsesReasoning) {
    return { role: "assistant", content: parts, responsesReasoning: msg.responsesReasoning };
  }
  return {
    role: msg.role === "assistant" ? "assistant" : "user",
    content: parts.length > 0 ? parts : [{ type: "text", text: "" }],
  };
}

function withoutReplayState(message: AiMessage): AiMessage {
  if (message.responsesReasoning === undefined) return message;
  const { responsesReasoning: _, ...visible } = message;
  return visible;
}

function replaySafeDiagnostic(
  text: string,
  history: readonly AiMessage[],
  pending?: ResponsesReasoningState,
): string {
  // Custom transports can quote an item or even the request in their error.
  if (/"(?:responsesReasoning|encryptedContent|encrypted_content)"\s*:/.test(text)) {
    return "Provider diagnostic omitted because it contains private replay data.";
  }
  const scrub = (state?: ResponsesReasoningState) => {
    for (const item of state?.items ?? []) {
      const opaque = item.encryptedContent.trim();
      if (opaque) text = text.replaceAll(opaque, "[redacted]");
    }
  };
  scrub(pending);
  for (const message of history) scrub(message.responsesReasoning);
  return text;
}

function toSessionUsage(usage: AiTokenUsage): SessionTokenUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    reasoningTokens: usage.reasoningTokens,
    totalTokens: usage.input + usage.output,
    estimatedCostUsd: usage.estimatedCostUsd,
  };
}

function addUsage(a: AiTokenUsage, b: AiTokenUsage): AiTokenUsage {
  return createTokenUsage({
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    estimatedCostUsd: Number((a.estimatedCostUsd + b.estimatedCostUsd).toFixed(8)),
  });
}

export const STRUCTURED_COMPACTION_SYSTEM_PROMPT = [
  "You are summarizing an active software engineering session into a zero-amnesia technical handoff.",
  "Respond with text only — NEVER call or emit any tools.",
  "",
  "First, draft a concise chronological review inside <analysis>...</analysis> tags (this scratchpad will be stripped before entering context).",
  "Then emit the complete technical handoff inside <summary>...</summary> tags using ALL NINE exact Markdown sections below:",
  "",
  "## 1. Primary Request and Intent",
  "Capture the user's overarching objective, acceptance criteria, and any explicit style or architectural constraints.",
  "",
  "## 2. Key Technical Concepts",
  "List frameworks, protocols, runtime invariants, design tokens, and domain rules governing the codebase.",
  "",
  "## 3. Files and Code Sections",
  "Enumerate every inspected, created, or modified file with exact paths, key symbol names, why each file matters, and critical code/diff details.",
  "",
  "## 4. Errors and Fixes",
  "Record exact compiler/test/runtime errors encountered, their root causes, how they were resolved, and any direct user corrections.",
  "",
  "## 5. Problem Solving",
  "Summarize verified architectural decisions, rejected approaches (so they are not repeated), and remaining technical constraints.",
  "",
  "## 6. All User Messages",
  "Provide a chronological ledger of every non-tool-result user message and refinement so no earlier user requirement or preference is forgotten.",
  "",
  "## 7. Pending Tasks",
  "List every unfinished deliverable or verification step.",
  "",
  "## 8. Current Work",
  "Detail precisely what was being worked on immediately prior to compaction, including verbatim quotes from the most recent request/work and the latest test/build pass-fail ledger.",
  "",
  "## 9. Next Immediate Step",
  "State the single concrete next action to execute immediately upon resuming, directly aligned with the latest user request.",
  "",
  "Quote any explicit user-stated safety, architecture, or \"never/always\" rules verbatim in the relevant section rather than paraphrasing them.",
  "If <previous_summary> is provided, merge its still-relevant facts with the newly compacted turns without losing earlier user messages or modified file paths.",
  "If <compact_instructions> is provided, give extra weight and detail to the requested focus area.",
].join("\n");

function trimCompactionTranscriptHead(input: string, keepRatio: number): string {
  const openTag = "<conversation_to_summarize>\n";
  const closeTag = "\n</conversation_to_summarize>";
  const start = input.indexOf(openTag);
  const end = input.lastIndexOf(closeTag);
  if (start === -1 || end === -1 || end <= start + openTag.length) {
    const keepChars = Math.max(4_000, Math.floor(input.length * keepRatio));
    return input.slice(-keepChars);
  }
  const body = input.slice(start + openTag.length, end);
  const keepChars = Math.max(4_000, Math.floor(body.length * keepRatio));
  if (body.length <= keepChars) return input;
  const tailSlice = body.slice(-keepChars);
  const newlineSnap = tailSlice.indexOf("\n[");
  const cleanTail = newlineSnap >= 0 ? tailSlice.slice(newlineSnap + 1) : tailSlice;
  return `${input.slice(0, start + openTag.length)}[... oldest turns omitted to fit compaction window ...]\n${cleanTail}${input.slice(end)}`;
}

/**
 * Create an LLM-backed compaction summarizer that explicitly sets
 * `enablePromptCache: false` so one-off compaction calls never pollute or
 * evict the active session's hot KV prefix cache.
 *
 * Includes `<analysis>` scratchpad stripping and a 2-step retry ladder for
 * context-overflow head trimming. Only completed drafts can replace history.
 */
function createLoopAbortError(signal?: AbortSignal): Error {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error && reason.name === "AbortError") {
    return reason;
  }
  const message =
    typeof reason === "string" && reason.trim().length > 0
      ? reason
      : reason instanceof Error && reason.message.trim().length > 0
        ? reason.message
        : "Compaction aborted.";
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

export function createLlmCompactionSummarizer(
  streamFn: StreamGeneratorFn,
  modelOrGetter: string | (() => string),
  getMetadata?: () => Readonly<Record<string, string>> | undefined,
): CompactionSummarizer {
  return async (preparation, signal) => {
    if (signal?.aborted) {
      throw createLoopAbortError(signal);
    }
    const targetModel = typeof modelOrGetter === "function" ? modelOrGetter() : modelOrGetter;
    const deadline = Date.now() + COMPACTION_DEADLINE_MS;
    type Attempt = { kind: "ok"; summary: string } | { kind: "overflow" | "failed" };

    const runAttempt = async (
      promptText: string,
      maxOutputTokens: number,
    ): Promise<Attempt> => {
      if (signal?.aborted) {
        throw createLoopAbortError(signal);
      }
      const request: GenerationRequest = {
        model: targetModel,
        system: STRUCTURED_COMPACTION_SYSTEM_PROMPT,
        messages: [
          {
            role: "user",
            content: [{ type: "text", text: promptText }],
          },
        ],
        maxOutputTokens,
        reasoningEffort: "low",
        enablePromptCache: false,
        metadata: {
          ...(getMetadata?.() ?? {}),
          isCompaction: "true",
          purpose: "compaction",
        },
      };

      const remaining = deadline - Date.now();
      if (remaining <= 0) return { kind: "failed" };
      const child = new AbortController();
      const cancel = () => child.abort(signal?.reason);
      const timeout = () => child.abort(new Error("Compaction timed out"));
      const totalTimer = setTimeout(timeout, remaining);
      // Custom providers may never emit an event or honor cancellation. A router
      // takes over the first-response timer when its endpoint watchdog starts.
      let firstTimer: ReturnType<typeof setTimeout> | undefined = setTimeout(timeout, compactionFirstResponseMs(request));
      const clearFirst = () => {
        if (firstTimer !== undefined) clearTimeout(firstTimer);
        firstTimer = undefined;
      };
      const interrupted = new Promise<Attempt>((resolve) => {
        child.signal.addEventListener("abort", () => resolve({ kind: "failed" }), { once: true });
      });
      signal?.addEventListener("abort", cancel, { once: true });
      const consume = async (): Promise<Attempt> => {
        const chunks: string[] = [];
        const iterable = streamFn(request, { signal: child.signal, onCompactionWatchdog: clearFirst });
        for await (const event of iterable) {
          if (child.signal.aborted) return { kind: "failed" };
          if (event.type === "retry_reset") chunks.length = 0;
          else if (event.type === "text_delta") {
            if (firstTimer !== undefined && event.text.trim()) clearFirst();
            chunks.push(event.text);
          } else if (event.type === "thinking_delta" && firstTimer !== undefined && event.thinking.trim()) {
            clearFirst();
          } else if (event.type === "done") {
            if (event.stopReason !== "end_turn" && event.stopReason !== "stop_sequence") return { kind: "failed" };
            const summary = stripCompactionAnalysisScratchpad(chunks.join(""));
            return summary ? { kind: "ok", summary } : { kind: "failed" };
          } else if (event.type === "error") {
            return isProviderContextOverflowError(`${event.error.code} ${event.error.message}`)
              ? { kind: "overflow" } : { kind: "failed" };
          }
        }
        return { kind: "failed" };
      };
      try {
        return await Promise.race([consume(), interrupted]);
      } catch (err) {
        if (signal?.aborted) throw createLoopAbortError(signal);
        if (isAbortError(err) && !child.signal.aborted) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        return isProviderContextOverflowError(msg) ? { kind: "overflow" } : { kind: "failed" };
      } finally {
        clearFirst();
        clearTimeout(totalTimer);
        signal?.removeEventListener("abort", cancel);
      }
    };

    const first = await runAttempt(preparation.compactionInputText, 8_192);
    if (signal?.aborted) {
      throw createLoopAbortError(signal);
    }
    if (first.kind === "ok") return first.summary;

    if (first.kind === "overflow" && preparation.compactionInputText.length > 8_000) {
      if (signal?.aborted) {
        throw createLoopAbortError(signal);
      }
      const trimmedInput = trimCompactionTranscriptHead(preparation.compactionInputText, 0.6);
      const second = await runAttempt(trimmedInput, 6_144);
      if (signal?.aborted) {
        throw createLoopAbortError(signal);
      }
      if (second.kind === "ok") return second.summary;
    }

    if (signal?.aborted) {
      throw createLoopAbortError(signal);
    }
    return createExtractiveSummary(preparation);
  };
}

/**
 * Transparent async-generator core agent loop (~350 LOC).
 *
 * Guarantees:
 * - Zero hidden LLM calls.
 * - Byte-identical prompt prefix + explicit KV cache breakpoints on every turn.
 * - `stopReason === "max_tokens"` tool-call refusal (never executes truncated calls).
 * - Steering interrupts at the active tool boundary (skips remaining queued tools
 *   with valid synthetic skipped tool_results) and injects immediately.
 * - Follow-up messages queue cleanly until the active run settles.
 */
export async function* runAgentLoop(
  config: AgentLoopConfig,
): AsyncGenerator<AgentEvent, AgentRunSummary, void> {
  const { session, cwd, model, streamFn } = config;
  // Interactive sessions run without an artificial turn ceiling unless `maxTurns` is explicitly supplied
  // (e.g. scheduled automations pass `maxTurns: 100`, CLI/SDK callers can pass custom caps).
  const maxTurns =
    typeof config.maxTurns === "number" && Number.isFinite(config.maxTurns) && config.maxTurns > 0
      ? Math.max(1, Math.floor(config.maxTurns))
      : Number.POSITIVE_INFINITY;
  const maxTokenContinuations =
    typeof config.maxTokenContinuations === "number" &&
    Number.isFinite(config.maxTokenContinuations) &&
    config.maxTokenContinuations >= 0
      ? Math.floor(config.maxTokenContinuations)
      : DEFAULT_MAX_TOKEN_CONTINUATIONS;
  const coreToolRegistry = createToolRegistry(config.extraTools);
  const coreToolSchemas = Array.from(coreToolRegistry.values()).map((t) => t.schema);
  const deferredList = (config.deferredTools ?? []).filter(
    (t) => !coreToolRegistry.has(t.schema.name),
  );
  const hasCallerSleepTool =
    Array.from(coreToolRegistry.keys()).some(
      (n) => n.toLowerCase() === CLIENT_CLOCK_SLEEP_TOOL_NAME || n.toLowerCase() === "sleep",
    ) ||
    deferredList.some(
      (t) =>
        t.schema.name.toLowerCase() === CLIENT_CLOCK_SLEEP_TOOL_NAME ||
        t.schema.name.toLowerCase() === "sleep",
    );
  // A compatibility fallback lasts through tool steps for this prompt only.
  let usePersistentReasoning = Boolean(config.persistentReasoning);
  const persistentClockTool =
    usePersistentReasoning &&
    config.persistentReasoningMode !== "hosted" &&
    !hasCallerSleepTool
      ? createPersistentClockSleepTool(
          parsePersistentDeadlineMs(config.persistentReasoningDeadline),
        )
      : undefined;
  const toolRegistry = new Map(coreToolRegistry);
  for (const tool of deferredList) toolRegistry.set(tool.schema.name, tool);
  if (persistentClockTool) toolRegistry.set(persistentClockTool.schema.name, persistentClockTool);
  const toolGuard = config.toolGuard ?? createLocalTrustGuard();
  const contextWindow =
    config.contextWindow ?? inferModelCapabilities(model).contextWindow;
  const reserveTokens = config.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
  const initialCompactionPolicy = computeCompactionPolicy({
    contextWindow,
    outputReserve: config.maxOutputTokens ?? 0,
    reserveTokens,
  });
  const keepRecentTokens = config.keepRecentTokens ?? initialCompactionPolicy.tailBudget;

  let stablePrefix =
    config.stablePrefix ??
    buildStablePromptPrefix({
      cwd,
      platform: process.platform,
      tools: coreToolSchemas,
    });

  // Attach explicit cache breakpoint on the final core tool schema for KV cache alignment.
  const buildCoreTools = () => coreToolSchemas.map((schema, idx) => ({
    name: schema.name,
    description: schema.description,
    parameters: schema.parameters,
    ...(idx === coreToolSchemas.length - 1 ? { cacheControl: stablePrefix.cacheControl } : {}),
  }));
  let coreAiTools: ToolDefinition[] = buildCoreTools();
  const refreshTools = () => {
    const current = config.getLivePrefix?.();
    if (!current || current === stablePrefix) return;
    stablePrefix = current;
    const core = createToolRegistry(config.extraTools);
    coreToolSchemas.splice(0, coreToolSchemas.length, ...Array.from(core.values(), (t) => t.schema));
    coreAiTools = buildCoreTools();
    deferredList.splice(0, deferredList.length, ...(config.deferredTools ?? []).filter((t) => !core.has(t.schema.name)));
    toolRegistry.clear();
    for (const [name, tool] of core) toolRegistry.set(name, tool);
    for (const tool of deferredList) toolRegistry.set(tool.schema.name, tool);
    if (persistentClockTool && usePersistentReasoning) {
      toolRegistry.set(persistentClockTool.schema.name, persistentClockTool);
    }
  };
  const activeExtraTools = (): ToolDefinition[] => {
    const extras: ToolDefinition[] = [];
    if (deferredList.length > 0) {
      const activeNames = config.getActiveDeferredToolNames?.();
      if (activeNames && activeNames.size > 0) {
        for (const dt of deferredList) {
          if (activeNames.has(dt.schema.name)) {
            extras.push({
              name: dt.schema.name,
              description: dt.schema.description,
              parameters: dt.schema.parameters,
            });
          }
        }
      }
    }
    if (persistentClockTool && usePersistentReasoning) {
      extras.push({
        name: persistentClockTool.schema.name,
        description: persistentClockTool.schema.description,
        parameters: persistentClockTool.schema.parameters,
      });
    }
    return extras;
  };
  const buildTurnAiTools = (): ToolDefinition[] => {
    refreshTools();
    const extras = activeExtraTools();
    const tools = extras.length > 0 ? [...coreAiTools, ...extras] : coreAiTools;
    return config.persistentReasoning && !usePersistentReasoning
      ? tools.filter((t) => t.name.toLowerCase() !== CLIENT_CLOCK_SLEEP_TOOL_NAME)
      : tools;
  };

  const sessionId = session.getHeader().sessionId;
  const queuedOrigin = config.queuedTurnIds?.length ? { queuedTurnIds: config.queuedTurnIds } : {};
  const initialParts = userParts(config.prompt ?? "", config.promptImages);
  const initial = initialParts.length > 0
    ? await session.appendMessage({ role: "user", content: initialParts, ...queuedOrigin })
    : undefined;
  // Acknowledge only committed entries, including idle queue promotions.
  yield {
    type: "agent_start", sessionId, model, ...queuedOrigin,
    ...(initial ? { userEntryId: initial.id, leafIdBefore: initial.parentId } : {}),
  };

  let totalUsage: AiTokenUsage = EMPTY_USAGE;
  let totalTurns = 0;
  let totalToolCalls = 0;
  const mcpFailures = new McpFailureStreak();
  const injectSteering = async (batch: readonly (string | QueuedTurn)[]): Promise<AgentEvent> => {
    const texts = batch.map((item) => typeof item === "string" ? item : item.text);
    const text = texts.filter(Boolean).join("\n\n");
    const images = batch.flatMap((item) => typeof item === "string" ? [] : item.images ?? []);
    const turnIds = batch.flatMap((item) => typeof item === "string" ? [] : [item.turnId]);
    mcpFailures.reset();
    const entry = await session.appendMessage({
      role: "user", content: userParts(text, images), ...(turnIds.length ? { queuedTurnIds: turnIds } : {}),
    });
    return { type: "steering_injected", userEntryId: entry.id, leafIdBefore: entry.parentId,
      text, texts, ...(turnIds.length ? { turnIds } : {}) };
  };
  const startFollowUp = async (item: string | QueuedTurn): Promise<AgentEvent> => {
    const { text, images, turnId }: QueuedTurnOptions & { text: string } =
      typeof item === "string" ? { text: item } : item;
    mcpFailures.reset();
    const entry = await session.appendMessage({
      role: "user", content: userParts(text, images), ...(turnId ? { queuedTurnIds: [turnId] } : {}),
    });
    return { type: "followup_started", userEntryId: entry.id, leafIdBefore: entry.parentId,
      text, ...(turnId ? { turnId } : {}) };
  };
  let lastStopReason: StopReason = "end_turn";
  let lastAssistantText = "";
  let lastTtftMs: number | undefined;
  let adaptiveMaxOutputTokens: number | undefined = config.maxOutputTokens;
  const allMutatedPaths = new Set<string>();
  const unverifiedMutatedPaths = new Set<string>();
  let verifiedSinceLastMutation = true;
  let overflowCompactionRetried = false;
  let tokenContinuationCount = 0;
  let lastObservedInputTokens = 0;
  let consecutiveAutoCompactFailures = 0;
  const MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES = 3;

  const estimateActiveDeferredToolTokens = (): number => {
    if (deferredList.length === 0) return 0;
    const activeNames = config.getActiveDeferredToolNames?.();
    if (!activeNames || activeNames.size === 0) return 0;
    let total = 0;
    for (const dt of deferredList) {
      if (activeNames.has(dt.schema.name)) {
        total += estimateTextTokens(
          `${dt.schema.name}\n${dt.schema.description}\n${JSON.stringify(dt.schema.parameters)}`,
        );
      }
    }
    return total;
  };

  outerLoop: while (totalTurns < maxTurns) {
    refreshTools();
    if (config.signal?.aborted) {
      lastStopReason = "cancelled";
      break;
    }

    // Auto-compaction check before issuing a new model request (with 3-strike thrashing circuit breaker)
    if (
      config.autoCompact !== false &&
      consecutiveAutoCompactFailures < MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES
    ) {
      const preCtx = buildSessionContext(session, undefined, {
        systemPrefix: stablePrefix.systemPrompt,
      });
      const estimatedOccupancy =
        preCtx.estimatedTokens + stablePrefix.estimatedTokens + estimateActiveDeferredToolTokens();
      const effectiveContextTokens = Math.max(lastObservedInputTokens, estimatedOccupancy);
      const turnCompactionPolicy = computeCompactionPolicy({
        contextWindow,
        outputReserve: adaptiveMaxOutputTokens ?? 0,
        reserveTokens,
      });
      const turnKeepRecentTokens = config.keepRecentTokens ?? turnCompactionPolicy.tailBudget;
      if (
        shouldCompact({
          contextTokens: effectiveContextTokens,
          contextWindow,
          reserveTokens: turnCompactionPolicy.reserveTokens,
        })
      ) {
        const preHook = await config.onBeforeCompaction?.({ reason: "auto" });
        if (!preHook?.blocked) {
          yield {
            type: "compaction_start",
            reason: "auto",
            ...(preHook?.customInstructions
              ? { customInstructions: preHook.customInstructions }
              : {}),
          };
          const summarizer: CompactionSummarizer =
            config.compactionSummarizer ?? ((prep) => createExtractiveSummary(prep));
          let compacted: Awaited<ReturnType<typeof runCompaction>>;
          try {
            compacted = await runCompaction(session.getBranch(), summarizer, {
              keepRecentTokens: turnKeepRecentTokens,
              preservedPrefixHash: stablePrefix.prefixHash,
              ...(preHook?.customInstructions
                ? { customInstructions: preHook.customInstructions }
                : {}),
              ...(config.signal !== undefined ? { signal: config.signal } : {}),
            });
          } catch (err) {
            if (config.signal?.aborted || isAbortError(err)) {
              lastStopReason = "cancelled";
              break outerLoop;
            }
            throw err;
          }
          if (config.signal?.aborted) {
            lastStopReason = "cancelled";
            break outerLoop;
          }
          if (compacted) {
            const tokensAfter =
              compacted.entry.tokensAfter ?? compacted.preparation.keptTokens;
            if (tokensAfter < compacted.preparation.tokensBefore) {
              consecutiveAutoCompactFailures = 0;
            } else {
              consecutiveAutoCompactFailures += 1;
            }
            lastObservedInputTokens = 0;
            const entry = await session.appendCompaction(compacted.entry);
            yield {
              type: "compaction",
              entry,
              tokensBefore: compacted.preparation.tokensBefore,
              tokensAfter,
              reason: "auto",
              keptEntryCount: compacted.preparation.keptEntries.length,
            };
            if (config.onAfterCompaction) {
              const restoredNote = await config.onAfterCompaction(entry, {
                reason: "auto",
                keptEntryCount: compacted.preparation.keptEntries.length,
                ...(preHook?.customInstructions
                  ? { customInstructions: preHook.customInstructions }
                  : {}),
              });
              if (restoredNote && restoredNote.trim().length > 0) {
                await session.appendMessage({
                  role: "user",
                  content: [{ type: "text", text: restoredNote.trim() }],
                });
              }
            }
          } else {
            consecutiveAutoCompactFailures += 1;
          }
        }
      }
    }

    const turnIndex = totalTurns;
    totalTurns += 1;
    yield { type: "turn_start", turnIndex, prefixHash: stablePrefix.prefixHash };

    const sessionCtx = buildSessionContext(session, undefined, {
      systemPrefix: stablePrefix.systemPrompt,
      includeResponsesReasoning: true,
    });

    const stickyCacheKey = `${sessionId.slice(0, 24)}:${stablePrefix.prefixHash.slice(0, 39)}`;
    // Tier-1 Micro-Compaction: slim bulky stale tool outputs on transient wire messages
    // once context passes 55% of the active window, delaying expensive full compaction.
    const wireContextMessages =
      sessionCtx.estimatedTokens + stablePrefix.estimatedTokens > Math.floor(contextWindow * 0.55)
        ? slimStaleToolResults(sessionCtx.messages, {
            keepRecentToolResults: 6,
            minCharsToSlim: 2_400,
          }).messages
        : sessionCtx.messages;
    const originalMessages = evictStaleOutboundToolImages(wireContextMessages.map(contextMessageToAiMessage));
    // Hooks see only visible content. Detach it so an in-place transform cannot
    // silently associate an earlier response's private state with a new message.
    let outboundMessages = originalMessages.map((message) =>
      message.responsesReasoning ? structuredClone(withoutReplayState(message)) : message,
    );
    if (config.onTransformContext) {
      const ctxPatch = await config.onTransformContext({
        sessionId,
        cwd: config.cwd,
        turnIndex,
        model,
        systemPrompt: stablePrefix.systemPrompt,
        messages: outboundMessages,
      });
      if (ctxPatch?.messages && Array.isArray(ctxPatch.messages) && ctxPatch.messages.length > 0) {
        outboundMessages = ctxPatch.messages.map(withoutReplayState);
      }
      if (ctxPatch?.additionalContext && ctxPatch.additionalContext.trim().length > 0) {
        outboundMessages.push({
          role: "user",
          content: [{ type: "text", text: ctxPatch.additionalContext.trim() }],
        });
      }
    }
    let effectiveMaxOutputTokens = adaptiveMaxOutputTokens;
    if (config.onBeforeTurn) {
      const preTurn = await config.onBeforeTurn({
        sessionId,
        cwd: config.cwd,
        turnIndex,
        model,
        prefixHash: stablePrefix.prefixHash,
        messages: outboundMessages,
        ...(effectiveMaxOutputTokens !== undefined ? { maxOutputTokens: effectiveMaxOutputTokens } : {}),
      });
      if (preTurn?.cancel) {
        const cancelMsg = preTurn.reason ?? "Turn cancelled by plugin hook.";
        yield {
          type: "error",
          error: {
            code: "PLUGIN_TURN_CANCELLED",
            message: cancelMsg,
            retryable: false,
          },
        };
        lastStopReason = "cancelled";
        break outerLoop;
      }
      if (preTurn?.additionalContext && preTurn.additionalContext.trim().length > 0) {
        outboundMessages.push({
          role: "user",
          content: [{ type: "text", text: preTurn.additionalContext.trim() }],
        });
      }
      if (
        typeof preTurn?.maxOutputTokens === "number" &&
        Number.isFinite(preTurn.maxOutputTokens) &&
        preTurn.maxOutputTokens > 0
      ) {
        effectiveMaxOutputTokens = Math.max(
          256,
          Math.min(contextWindow, Math.floor(preTurn.maxOutputTokens)),
        );
      }
    }
    if (config.onBeforeStep) {
      const preStep = await config.onBeforeStep({
        sessionId,
        cwd: config.cwd,
        turnIndex,
        stepIndex: turnIndex,
        model,
        messages: outboundMessages,
      });
      if (preStep?.cancel) {
        const cancelMsg = preStep.reason ?? "Step cancelled by plugin hook.";
        yield {
          type: "error",
          error: {
            code: "PLUGIN_STEP_CANCELLED",
            message: cancelMsg,
            retryable: false,
          },
        };
        lastStopReason = "cancelled";
        break outerLoop;
      }
      if (preStep?.injectPrompt && preStep.injectPrompt.trim().length > 0) {
        outboundMessages.push({
          role: "user",
          content: [{ type: "text", text: preStep.injectPrompt.trim() }],
        });
      }
    }
    const clampedMaxOut =
      effectiveMaxOutputTokens !== undefined
        ? clampMaxTokensToContextWindow(
            contextWindow,
            sessionCtx.estimatedTokens,
            effectiveMaxOutputTokens,
          )
        : undefined;
    const request: GenerationRequest = {
      model,
      system: [
        {
          type: "text",
          text: stablePrefix.systemPrompt,
          cacheControl: stablePrefix.cacheControl,
        },
      ],
      // A hook may return a cloned transcript. Restore only unchanged original
      // slots and never accept replay metadata supplied by a hook.
      messages: outboundMessages.map((message, index) => {
        const visible = withoutReplayState(message);
        const original = originalMessages[index];
        return original?.responsesReasoning && isDeepStrictEqual(visible, withoutReplayState(original))
          ? original : visible;
      }),
      tools: buildTurnAiTools(),
      enablePromptCache: true,
      promptCacheKey: stickyCacheKey,
      ...(clampedMaxOut !== undefined ? { maxOutputTokens: clampedMaxOut } : {}),
      ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
      ...(config.reasoningEffort !== undefined ? { reasoningEffort: config.reasoningEffort } : {}),
      ...(usePersistentReasoning ? { persistentReasoning: true } : {}),
      ...(usePersistentReasoning && config.persistentReasoningMode !== undefined
        ? { persistentReasoningMode: config.persistentReasoningMode }
        : {}),
      ...(usePersistentReasoning && config.persistentReasoningDeadline !== undefined
        ? { persistentReasoningDeadline: config.persistentReasoningDeadline }
        : {}),
      metadata: {
        ...(config.requestMetadata ?? {}),
        workspace: config.cwd,
      },
    };

    const turnStartMs = Date.now();
    let turnTtftMs: number | undefined;
    const textChunks: string[] = [];
    const thinkingChunks: string[] = [];
    let thinkingSignature: string | undefined;
    let responsesReasoning: ResponsesReasoningState | undefined;
    const pendingToolCalls: Array<{
      readonly id: string;
      readonly name: string;
      readonly arguments: Readonly<Record<string, unknown>>;
      readonly thoughtSignature?: string;
      readonly parseError?: string;
    }> = [];
    let turnUsage: AiTokenUsage = EMPTY_USAGE;
    let turnStopReason: StopReason = "end_turn";
    let turnError: StreamErrorInfo | undefined;
    let resolvedModel = model;
    let resolvedEndpointId: string | undefined;
    let steeredDuringStream = false;

    const streamStepController = new AbortController();
    const onHardAbortStream = (): void => {
      if (!streamStepController.signal.aborted) {
        streamStepController.abort(config.signal?.reason);
      }
    };
    if (config.signal) {
      if (config.signal.aborted) {
        onHardAbortStream();
      } else {
        config.signal.addEventListener("abort", onHardAbortStream, { once: true });
      }
    }
    config.onStepInterruptController?.(streamStepController);

    let onStreamAbort: (() => void) | undefined;
    try {
      const iterable = streamFn(request, { signal: streamStepController.signal });
      const iterator = iterable[Symbol.asyncIterator]();

      const abortPromise: Promise<IteratorResult<StreamEvent>> = new Promise<
        IteratorResult<StreamEvent>
      >((resolve) => {
        if (streamStepController.signal.aborted) {
          resolve({ done: true, value: undefined });
          return;
        }
        onStreamAbort = () => resolve({ done: true, value: undefined });
        streamStepController.signal.addEventListener("abort", onStreamAbort, { once: true });
      });

      while (true) {
        if (config.signal?.aborted) {
          turnStopReason = "cancelled";
          void iterator.return?.();
          break;
        }
        if (streamStepController.signal.aborted) {
          if (config.hasSteering?.()) {
            steeredDuringStream = true;
          } else {
            turnStopReason = "cancelled";
          }
          void iterator.return?.();
          break;
        }
        const nextResult = await Promise.race([iterator.next(), abortPromise]);
        if (config.signal?.aborted) {
          turnStopReason = "cancelled";
          void iterator.return?.();
          break;
        }
        if (streamStepController.signal.aborted) {
          if (config.hasSteering?.()) {
            steeredDuringStream = true;
          } else {
            turnStopReason = "cancelled";
          }
          void iterator.return?.();
          break;
        }
        if (nextResult.done) break;
        const event = nextResult.value;
        switch (event.type) {
          case "route_selected":
            responsesReasoning = undefined;
            resolvedModel = event.model;
            resolvedEndpointId = event.nodeId;
            if (event.persistentReasoningFallback && usePersistentReasoning) {
              usePersistentReasoning = false;
              for (const name of toolRegistry.keys()) {
                if (name.toLowerCase() === CLIENT_CLOCK_SLEEP_TOOL_NAME) toolRegistry.delete(name);
              }
            }
            yield { type: "route_selected", route: event };
            break;
          case "retry_reset": {
            const reason = replaySafeDiagnostic(event.reason, request.messages, responsesReasoning);
            textChunks.length = 0;
            thinkingChunks.length = 0;
            thinkingSignature = undefined;
            responsesReasoning = undefined;
            pendingToolCalls.length = 0;
            turnUsage = EMPTY_USAGE;
            turnError = undefined;
            turnStopReason = "end_turn";
            yield {
              type: "turn_retry_reset",
              attempt: event.attempt,
              maxAttempts: event.maxAttempts,
              reason,
            };
            break;
          }
          case "text_delta":
            if (turnTtftMs === undefined) turnTtftMs = Date.now() - turnStartMs;
            textChunks.push(event.text);
            yield { type: "text_delta", text: event.text };
            break;
          case "responses_reasoning":
            responsesReasoning = mergeResponsesReasoning(responsesReasoning, event.state);
            break;
          case "thinking_delta":
            if (turnTtftMs === undefined) turnTtftMs = Date.now() - turnStartMs;
            thinkingChunks.push(event.thinking);
            if (event.signature) thinkingSignature = event.signature;
            yield {
              type: "thinking_delta",
              thinking: event.thinking,
              ...(event.signature !== undefined ? { signature: event.signature } : {}),
            };
            break;
          case "tool_call_start":
            if (turnTtftMs === undefined) turnTtftMs = Date.now() - turnStartMs;
            yield { type: "tool_call_start", id: event.id, name: event.name };
            break;
          case "tool_call_delta":
            break;
          case "tool_call_end":
            pendingToolCalls.push({
              id: event.id,
              name: event.name,
              arguments: event.arguments,
              ...(event.thoughtSignature !== undefined ? { thoughtSignature: event.thoughtSignature } : {}),
              ...(event.parseError !== undefined ? { parseError: event.parseError } : {}),
            });
            break;
          case "usage":
            turnUsage = event.usage;
            yield {
              type: "usage",
              usage: event.usage,
              ...(turnTtftMs !== undefined ? { ttftMs: turnTtftMs } : {}),
            };
            break;
          case "done":
            turnStopReason = event.stopReason;
            if (event.usage) turnUsage = event.usage;
            if (event.model) resolvedModel = event.model;
            break;
          case "error":
            turnError = event.error;
            turnStopReason = "error";
            break;
        }
      }
    } catch (err) {
      if (config.signal?.aborted) {
        turnStopReason = "cancelled";
      } else if (streamStepController.signal.aborted && config.hasSteering?.()) {
        steeredDuringStream = true;
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        turnError = { code: "STREAM_EXCEPTION", message: msg, retryable: false, cause: err };
        turnStopReason = "error";
      }
    } finally {
      if (onStreamAbort) {
        streamStepController.signal.removeEventListener("abort", onStreamAbort);
      }
      if (config.signal) {
        config.signal.removeEventListener("abort", onHardAbortStream);
      }
      config.onStepInterruptController?.(null);
    }

    if (steeredDuringStream && !config.signal?.aborted) {
      yield {
        type: "turn_retry_reset",
        attempt: 0,
        maxAttempts: 0,
        reason: "Interrupted active stream for user steering instruction.",
      };
      if (config.hasSteering?.() && config.drainSteering) {
        const steered = config.drainSteering();
        if (steered.length > 0) {
          yield await injectSteering(steered);
        }
      }
      continue outerLoop;
    }

    const assistantText = textChunks.join("");
    const assistantThinking = thinkingChunks.join("");
    totalUsage = addUsage(totalUsage, turnUsage);
    if (turnUsage.input > 0 || turnUsage.cacheRead > 0) {
      lastObservedInputTokens = Math.max(turnUsage.input, turnUsage.cacheRead);
    }
    lastStopReason = turnStopReason;
    if (turnTtftMs !== undefined) lastTtftMs = turnTtftMs;
    if (assistantText.length > 0) lastAssistantText = assistantText;

    // Reactive Context-Overflow Recovery: if provider rejected with token/payload overflow,
    // automatically compact historical context and retry seamlessly without leaking a raw
    // "prompt is too long" error bubble or appending a corrupt partial turn!
    if (
      turnError &&
      !overflowCompactionRetried &&
      config.autoCompact !== false &&
      !config.signal?.aborted &&
      isProviderContextOverflowError(`${turnError.code} ${turnError.message}`)
    ) {
      overflowCompactionRetried = true;
      const preHook = await config.onBeforeCompaction?.({ reason: "overflow" });
      yield {
        type: "compaction_start",
        reason: "overflow",
        ...(preHook?.customInstructions ? { customInstructions: preHook.customInstructions } : {}),
      };
      const summarizer: CompactionSummarizer =
        config.compactionSummarizer ?? ((prep) => createExtractiveSummary(prep));
      const emergencyKeep = Math.min(8_000, Math.max(1, Math.floor(keepRecentTokens / 3)));
      const runOverflowAttempt = async (
        opts: Parameters<typeof runCompaction>[2],
      ): Promise<Awaited<ReturnType<typeof runCompaction>>> => {
        try {
          return await runCompaction(session.getBranch(), summarizer, {
            ...opts,
            ...(config.signal !== undefined ? { signal: config.signal } : {}),
          });
        } catch (err) {
          if (config.signal?.aborted || isAbortError(err)) {
            throw err;
          }
          return null;
        }
      };
      let compacted: Awaited<ReturnType<typeof runCompaction>> = null;
      try {
        compacted = await runOverflowAttempt({
          keepRecentTokens: emergencyKeep,
          preservedPrefixHash: stablePrefix.prefixHash,
          ...(preHook?.customInstructions ? { customInstructions: preHook.customInstructions } : {}),
        });
        if (!compacted && emergencyKeep > 1 && !config.signal?.aborted) {
          compacted = await runOverflowAttempt({
            keepRecentTokens: 1,
            preservedPrefixHash: stablePrefix.prefixHash,
            ...(preHook?.customInstructions
              ? { customInstructions: preHook.customInstructions }
              : {}),
          });
        }
        if (!compacted && !config.signal?.aborted) {
          compacted = await runOverflowAttempt({
            keepRecentTokens: 0,
            allowFullCompaction: true,
            preservedPrefixHash: stablePrefix.prefixHash,
            ...(preHook?.customInstructions
              ? { customInstructions: preHook.customInstructions }
              : {}),
          });
        }
      } catch (err) {
        if (config.signal?.aborted || isAbortError(err)) {
          lastStopReason = "cancelled";
          break outerLoop;
        }
        throw err;
      }
      if (config.signal?.aborted) {
        lastStopReason = "cancelled";
        break outerLoop;
      }
      if (compacted) {
        lastObservedInputTokens = 0;
        const entry = await session.appendCompaction(compacted.entry);
        yield {
          type: "compaction",
          entry,
          tokensBefore: compacted.preparation.tokensBefore,
          tokensAfter: entry.tokensAfter ?? compacted.preparation.keptTokens,
          reason: "overflow",
          keptEntryCount: compacted.preparation.keptEntries.length,
        };
        if (config.onAfterCompaction) {
          const restoredNote = await config.onAfterCompaction(entry, {
            reason: "overflow",
            keptEntryCount: compacted.preparation.keptEntries.length,
            ...(preHook?.customInstructions
              ? { customInstructions: preHook.customInstructions }
              : {}),
          });
          if (restoredNote && restoredNote.trim().length > 0) {
            await session.appendMessage({
              role: "user",
              content: [{ type: "text", text: restoredNote.trim() }],
            });
          }
        }
        continue outerLoop;
      }
    }

    if (turnError) {
      if (responsesReasoning || request.messages.some((message) => message.responsesReasoning)) {
        // An arbitrary transport exception can reference the complete request.
        const { cause: _, ...details } = turnError;
        turnError = { ...details, message: replaySafeDiagnostic(details.message, request.messages, responsesReasoning) };
      }
      yield { type: "error", error: turnError };
    } else {
      overflowCompactionRetried = false;
      consecutiveAutoCompactFailures = 0;
    }
    if (config.onAfterTurn) {
      const postTurn = await config.onAfterTurn({
        sessionId,
        cwd: config.cwd,
        turnIndex,
        model: resolvedModel,
        stopReason: turnStopReason,
        outputTokens: turnUsage.output,
        hadError: Boolean(turnError),
        ...(effectiveMaxOutputTokens !== undefined
          ? { maxOutputTokens: effectiveMaxOutputTokens }
          : {}),
      });
      if (
        typeof postTurn?.nextMaxOutputTokens === "number" &&
        Number.isFinite(postTurn.nextMaxOutputTokens) &&
        postTurn.nextMaxOutputTokens > 0
      ) {
        adaptiveMaxOutputTokens = Math.max(
          256,
          Math.min(contextWindow, Math.floor(postTurn.nextMaxOutputTokens)),
        );
      }
    }
    const assistantParts: SessionContentPart[] = [];
    if (assistantThinking.length > 0) {
      assistantParts.push({
        type: "thinking",
        thinking: assistantThinking,
        ...(thinkingSignature !== undefined ? { signature: thinkingSignature } : {}),
      });
    }
    if (assistantText.length > 0) {
      assistantParts.push({ type: "text", text: assistantText });
    }
    const toolCallRecords: ToolCallRecord[] = pendingToolCalls.map((tc) => ({
      id: tc.id,
      name: tc.name,
      arguments: { ...tc.arguments },
      ...(tc.thoughtSignature !== undefined ? { thoughtSignature: tc.thoughtSignature } : {}),
    }));

    if (turnError || turnStopReason === "error" || turnStopReason === "cancelled") {
      responsesReasoning = undefined;
    }
    if (assistantParts.length > 0 || toolCallRecords.length > 0 || responsesReasoning) {
      await session.appendMessage({
        role: "assistant",
        content: assistantParts.length > 0 || responsesReasoning ? assistantParts : [{ type: "text", text: "" }],
        ...(responsesReasoning ? { responsesReasoning } : {}),
        ...(toolCallRecords.length > 0 ? { toolCalls: toolCallRecords } : {}),
        usage: toSessionUsage(turnUsage),
        model: resolvedModel,
        stopReason: turnStopReason,
      });
    }

    if (turnError || turnStopReason === "error" || turnStopReason === "cancelled") {
      if (!turnError && turnStopReason === "error") {
        yield {
          type: "error",
          error: {
            code: "UPSTREAM_STREAM_ERROR",
            message: "Model turn ended unexpectedly with stopReason=error.",
            retryable: true,
          },
        };
      }
      yield {
        type: "turn_end",
        turnIndex,
        stopReason: turnStopReason,
        text: assistantText,
        toolCallCount: 0,
        usage: turnUsage,
        ...(turnTtftMs !== undefined ? { ttftMs: turnTtftMs } : {}),
      };
      break outerLoop;
    }

    // Refuse potentially truncated tool calls when output hit max_tokens
    if (pendingToolCalls.length > 0 && turnStopReason === "max_tokens") {
      for (const tc of pendingToolCalls) {
        const refusalText =
          "Refused to execute tool call because the assistant response was truncated (stopReason=max_tokens). Retry with a complete tool call.";
        const refusalResult: ToolResult = { content: refusalText, isError: true };
        await session.appendMessage({
          role: "tool_result",
          toolCallId: tc.id,
          toolName: tc.name,
          isError: true,
          content: [{ type: "text", text: refusalText }],
        });
        yield {
          type: "tool_execution_end",
          id: tc.id,
          name: tc.name,
          result: refusalResult,
          durationMs: 0,
        };
      }
      yield {
        type: "turn_end",
        turnIndex,
        stopReason: turnStopReason,
        text: assistantText,
        toolCallCount: pendingToolCalls.length,
        usage: turnUsage,
        ...(turnTtftMs !== undefined ? { ttftMs: turnTtftMs } : {}),
      };
      continue outerLoop;
    }

    // Execute tool calls with parallel batching for concurrency="parallel" tools
    // (sequential pre-check -> concurrent execution -> source-order commit) and
    // Steering boundary interruption support.
    let executedCount = 0;
    let steeredMidBatch = false;
    let cursor = 0;

    while (cursor < pendingToolCalls.length) {
      refreshTools();
      const firstTc = pendingToolCalls[cursor]!;

      if (config.hasSteering?.()) steeredMidBatch = true;
      if (steeredMidBatch || (mcpFailures.stopReason && !config.signal?.aborted)) {
        const skipReason = steeredMidBatch
          ? "Skipped remaining queued tool call due to user steering instruction."
          : "Skipped queued tool call after repeated MCP failures.";
        await session.appendMessage({
          role: "tool_result",
          toolCallId: firstTc.id,
          toolName: firstTc.name,
          isError: true,
          content: [{ type: "text", text: skipReason }],
        });
        yield { type: "tool_skipped", id: firstTc.id, name: firstTc.name, reason: skipReason };
        cursor += 1;
        continue;
      }

      if (config.signal?.aborted) {
        const abortReason = "Tool execution cancelled by abort signal.";
        await session.appendMessage({
          role: "tool_result",
          toolCallId: firstTc.id,
          toolName: firstTc.name,
          isError: true,
          content: [{ type: "text", text: abortReason }],
        });
        yield { type: "tool_skipped", id: firstTc.id, name: firstTc.name, reason: abortReason };
        lastStopReason = "cancelled";
        cursor += 1;
        continue;
      }

      // Collect consecutive parallel-eligible tool calls into one concurrent batch;
      // otherwise run a single sequential slot.
      const isToolParallel = (
        tool: CoreTool | undefined,
        args: Readonly<Record<string, unknown>>,
      ): boolean =>
        tool?.isConcurrencySafe ? tool.isConcurrencySafe(args) : tool?.concurrency === "parallel";

      const firstTool = toolRegistry.get(firstTc.name);
      const isFirstParallel = isToolParallel(firstTool, firstTc.arguments);
      let batchEnd = cursor + 1;
      if (isFirstParallel) {
        while (batchEnd < pendingToolCalls.length) {
          const nextTc = pendingToolCalls[batchEnd]!;
          const nextTool = toolRegistry.get(nextTc.name);
          if (!isToolParallel(nextTool, nextTc.arguments)) break;
          batchEnd += 1;
        }
      }

      const batchSlice = pendingToolCalls.slice(cursor, batchEnd);
      cursor = batchEnd;

      // Phase 1: Sequential pre-validation & ToolGuard.beforeToolCall in strict source order
      interface PreparedToolSlot {
        readonly tc: (typeof pendingToolCalls)[number];
        readonly tool: CoreTool | undefined;
        readonly effectiveArgs: Record<string, unknown>;
        readonly hookCtx: {
          readonly toolCallId: string;
          readonly toolName: string;
          readonly args: Record<string, unknown>;
          readonly cwd: string;
          readonly turnIndex: number;
          readonly signal?: AbortSignal;
        };
        readonly immediateError?: ToolResult;
      }

      const preparedBatch: PreparedToolSlot[] = [];
      for (const tc of batchSlice) {
        const tool = toolRegistry.get(tc.name);
        let effectiveArgs: Record<string, unknown> = { ...tc.arguments };

        yield {
          type: "tool_execution_start",
          id: tc.id,
          name: tc.name,
          args: effectiveArgs,
        };

        const hookCtx = {
          toolCallId: tc.id,
          toolName: tc.name,
          args: effectiveArgs,
          cwd,
          turnIndex,
          ...(config.signal !== undefined ? { signal: config.signal } : {}),
        };

        if (!tool) {
          preparedBatch.push({
            tc,
            tool: undefined,
            effectiveArgs,
            hookCtx,
            immediateError: {
              content: `Unknown tool "${tc.name}". Available tools: ${Array.from(toolRegistry.keys()).join(", ")}.`,
              isError: true,
            },
          });
          continue;
        }

        if (tc.parseError) {
          preparedBatch.push({
            tc,
            tool,
            effectiveArgs,
            hookCtx,
            immediateError: {
              content: `Invalid JSON arguments for tool "${tc.name}": ${tc.parseError}`,
              isError: true,
            },
          });
          continue;
        }

        let deniedReason: string | undefined;
        if (toolGuard.beforeToolCall) {
          try {
            const decision = await toolGuard.beforeToolCall(hookCtx);
            if (decision?.action === "deny") {
              deniedReason = decision.reason ?? `Tool "${tc.name}" denied by policy.`;
            } else if (decision?.action === "modify" && decision.modifiedArgs) {
              effectiveArgs = { ...decision.modifiedArgs };
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            deniedReason = `ToolGuard error (fail-closed): ${msg}`;
          }
        }

        if (deniedReason !== undefined) {
          preparedBatch.push({
            tc,
            tool,
            effectiveArgs,
            hookCtx,
            immediateError: { content: deniedReason, isError: true },
          });
        } else {
          preparedBatch.push({
            tc,
            tool,
            effectiveArgs,
            hookCtx: { ...hookCtx, args: effectiveArgs },
          });
        }
      }

      // Phase 2: Bounded concurrent execution across the prepared batch (caps parallel bursts)
      const toolStepController = new AbortController();
      const onHardAbortTools = (): void => {
        if (!toolStepController.signal.aborted) {
          toolStepController.abort(config.signal?.reason);
        }
      };
      if (config.signal) {
        if (config.signal.aborted) {
          onHardAbortTools();
        } else {
          config.signal.addEventListener("abort", onHardAbortTools, { once: true });
        }
      }
      config.onStepInterruptController?.(toolStepController);

      // Zero and an omitted cap both leave the default batch limit in effect.
      const requestedConcurrency = config.maxParallelToolConcurrency || DEFAULT_MAX_PARALLEL_TOOL_CONCURRENCY;
      const maxParallelConcurrency = Math.max(1, Math.min(64, Math.floor(requestedConcurrency)));
      const outcomes = new Array<{
        readonly slot: PreparedToolSlot;
        readonly result: ToolResult;
        readonly durationMs: number;
      }>(preparedBatch.length);
      let nextSlotIdx = 0;
      const workerCount = Math.min(maxParallelConcurrency, preparedBatch.length);
      try {
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (true) {
              const idx = nextSlotIdx++;
              if (idx >= preparedBatch.length) return;
              const slot = preparedBatch[idx]!;
              const startedAt = Date.now();
              if (slot.immediateError || !slot.tool) {
                outcomes[idx] = {
                  slot,
                  result: slot.immediateError ?? { content: "Tool unavailable.", isError: true },
                  durationMs: 0,
                };
                continue;
              }

              let result: ToolResult;
              let onToolStepAbort: (() => void) | undefined;
              try {
                const extraCtx = config.toolContextProvider?.({
                  id: slot.tc.id,
                  name: slot.tc.name,
                  args: slot.effectiveArgs,
                });
                const contextStatus = slot.tool === contextStatusTool
                  ? {
                      totalTokens: computeContextBreakdown(session, stablePrefix, activeExtraTools()).totalTokens,
                      windowTokens: config.resolveStatusWindow
                        ? config.resolveStatusWindow(resolvedModel, resolvedEndpointId)
                        : config.contextWindow ?? lookupCatalogContextWindow(resolvedModel),
                    }
                  : undefined;
                const execPromise = Promise.resolve(
                  slot.tool.execute(slot.effectiveArgs, {
                    ...(extraCtx ?? {}),
                    ...(contextStatus ? { contextStatus } : {}),
                    cwd,
                    signal: toolStepController.signal,
                    ...(config.outputBudget !== undefined ? { outputBudget: config.outputBudget } : {}),
                    ...(config.onToolOutputDelta !== undefined
                      ? {
                          onOutputDelta: (chunk: string, stream: "stdout" | "stderr") => {
                            config.onToolOutputDelta?.({
                              type: "tool_output_delta",
                              id: slot.tc.id,
                              name: slot.tc.name,
                              chunk,
                              stream,
                            });
                          },
                        }
                      : {}),
                  }),
                );
                void execPromise.catch(() => undefined);
                const abortRace = new Promise<ToolResult>((resolve) => {
                  const makeAbortedResult = (): ToolResult =>
                    config.signal?.aborted
                      ? { content: "Tool execution cancelled by abort signal.", isError: true }
                      : {
                          content:
                            "Tool execution interrupted to handle user steering instruction.",
                          isError: true,
                        };
                  if (toolStepController.signal.aborted) {
                    resolve(makeAbortedResult());
                    return;
                  }
                  onToolStepAbort = () => resolve(makeAbortedResult());
                  toolStepController.signal.addEventListener("abort", onToolStepAbort, {
                    once: true,
                  });
                });
                result = await Promise.race([execPromise, abortRace]);
              } catch (err) {
                if (toolStepController.signal.aborted && !config.signal?.aborted && config.hasSteering?.()) {
                  result = {
                    content: "Tool execution interrupted to handle user steering instruction.",
                    isError: true,
                  };
                } else {
                  const msg = err instanceof Error ? err.message : String(err);
                  result = { content: `Tool "${slot.tc.name}" threw error: ${msg}`, isError: true };
                }
              } finally {
                if (onToolStepAbort) {
                  toolStepController.signal.removeEventListener("abort", onToolStepAbort);
                }
              }

              const durationMs = Date.now() - startedAt;
              if (toolGuard.afterToolCall) {
                try {
                  const modifiedResult = await toolGuard.afterToolCall({
                    ...slot.hookCtx,
                    result,
                    durationMs,
                  });
                  if (modifiedResult) result = modifiedResult;
                } catch {
                  // Preserve tool result if after-hook fails
                }
              }

              outcomes[idx] = { slot, result, durationMs };
            }
          }),
        );
      } finally {
        if (config.signal) {
          config.signal.removeEventListener("abort", onHardAbortTools);
        }
        config.onStepInterruptController?.(null);
      }

      // Phase 3: Commit tool_result entries & emit events in deterministic source order
      for (const { slot, result, durationMs } of outcomes) {
        executedCount += 1;
        totalToolCalls += 1;

        if (!result.isError) {
          if (slot.tc.name === "write" || slot.tc.name === "edit") {
            const targetPath =
              typeof slot.effectiveArgs["path"] === "string"
                ? slot.effectiveArgs["path"].trim()
                : "";
            if (targetPath) {
              allMutatedPaths.add(targetPath);
              unverifiedMutatedPaths.add(targetPath);
              verifiedSinceLastMutation = false;
            }
          } else if (slot.tc.name === "bash") {
            unverifiedMutatedPaths.clear();
            verifiedSinceLastMutation = true;
          }
        }

        // Only count actual executions, never a policy denial, invalid call or interruption.
        if (slot.immediateError || toolStepController.signal.aborted) mcpFailures.reset();
        else mcpFailures.observe(slot.tc.name, result);
        const resultParts: SessionContentPart[] = [{ type: "text", text: result.content }];
        const hint = mcpFailures.hint;
        if (hint) resultParts.push({ type: "text", text: `\n\n${hint}` });
        if (result.images) {
          for (const img of result.images) {
            resultParts.push({
              type: "image",
              mimeType: img.mimeType,
              data: img.base64,
            });
          }
        }

        await session.appendMessage({
          role: "tool_result",
          toolCallId: slot.tc.id,
          toolName: slot.tc.name,
          isError: result.isError,
          content: resultParts,
        });

        yield {
          type: "tool_execution_end",
          id: slot.tc.id,
          name: slot.tc.name,
          result,
          durationMs,
        };
      }

      if (config.hasSteering?.()) {
        steeredMidBatch = true;
      }
    }

    yield {
      type: "turn_end",
      turnIndex,
      stopReason: turnStopReason,
      text: assistantText,
      toolCallCount: executedCount,
      usage: turnUsage,
      ...(turnTtftMs !== undefined ? { ttftMs: turnTtftMs } : {}),
    };

    if (config.signal?.aborted) {
      lastStopReason = "cancelled";
      break outerLoop;
    }

    // Inject steering instructions immediately before the next turn
    if (config.hasSteering?.() && config.drainSteering) {
      const steered = config.drainSteering();
      if (steered.length > 0) {
        yield await injectSteering(steered);
        continue outerLoop;
      }
    }

    // Settle after all tool calls have matching results, before any automatic Goal continuation.
    const repeatedFailure = mcpFailures.stopReason;
    if (repeatedFailure) {
      lastStopReason = "error";
      lastAssistantText = repeatedFailure;
      yield {
        type: "error",
        error: { code: "MCP_REPEATED_FAILURE", message: repeatedFailure, retryable: false },
      };
      break outerLoop;
    }

    // If tools executed this turn, continue inner loop so model sees tool results
    if (pendingToolCalls.length > 0) {
      tokenContinuationCount = 0;
      continue outerLoop;
    }

    // Seamless automatic continuation when an assistant text reply hits `max_tokens` mid-stream
    if (
      turnStopReason === "max_tokens" &&
      !config.signal?.aborted &&
      tokenContinuationCount < maxTokenContinuations &&
      totalTurns < maxTurns
    ) {
      tokenContinuationCount += 1;
      await session.appendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: "Continue directly from where your previous response was cut off without repeating earlier text.",
          },
        ],
      });
      continue outerLoop;
    }
    if (turnStopReason !== "max_tokens") {
      tokenContinuationCount = 0;
    }

    // Current turn settled with no tool calls — check follow-up queue
    const nextFollowUp = config.dequeueFollowUp?.();
    if (nextFollowUp) {
      yield await startFollowUp(nextFollowUp);
      continue outerLoop;
    }

    // Evaluate turn-end stop gate (standing /goal loop, quality gates, Stop hooks, verify-on-stop)
    if (config.onStopGate && !config.signal?.aborted && totalTurns < maxTurns) {
      const gateDecision = await config.onStopGate({
        sessionId,
        cwd,
        turnIndex,
        totalTurns,
        assistantText,
        unverifiedMutatedPaths: [...unverifiedMutatedPaths],
        allMutatedPaths: [...allMutatedPaths],
        verifiedSinceLastMutation,
        ...(config.signal !== undefined ? { signal: config.signal } : {}),
      });
      if (
        gateDecision &&
        gateDecision.continueTurn &&
        gateDecision.continuePrompt &&
        gateDecision.continuePrompt.trim().length > 0 &&
        !config.signal?.aborted
      ) {
        const nudge = gateDecision.continuePrompt.trim();
        await session.appendMessage({
          role: "user",
          content: [{ type: "text", text: nudge }],
        });
        yield { type: "followup_started", text: nudge, internal: true };
        continue outerLoop;
      }
    }

    // Catch any steering instruction that arrived during onStopGate before exiting.
    if (!config.signal?.aborted && config.hasSteering?.() && config.drainSteering) {
      const lateSteered = config.drainSteering();
      if (lateSteered.length > 0) {
        yield await injectSteering(lateSteered);
        continue outerLoop;
      }
    }
    // A user can queue another turn while an asynchronous stop hook is settling.
    if (config.onStopGate && !config.signal?.aborted && totalTurns < maxTurns) {
      const lateFollowUp = config.dequeueFollowUp?.();
      if (lateFollowUp) {
        yield await startFollowUp(lateFollowUp);
        continue outerLoop;
      }
    }

    break outerLoop;
  }

  if (
    totalTurns >= maxTurns &&
    !config.signal?.aborted &&
    lastStopReason === "tool_use"
  ) {
    lastStopReason = "error";
    yield {
      type: "error",
      error: {
        code: "MAX_TURNS_EXCEEDED",
        message: `Stopped after reaching maximum turn limit (${maxTurns} turns). Send a follow-up message to continue.`,
        retryable: false,
      },
    };
  }

  await session.flush();

  const totalInputDenominator = Math.max(totalUsage.input, totalUsage.cacheRead);
  const cacheHitRatio =
    totalInputDenominator > 0 ? Number((totalUsage.cacheRead / totalInputDenominator).toFixed(4)) : 0;
  const finalBranchCtx = buildSessionContext(session);
  const estimatedContextTokens = stablePrefix.estimatedTokens + finalBranchCtx.estimatedTokens;

  const summary: AgentRunSummary = {
    sessionId,
    ...(initial ? { userEntryId: initial.id } : {}),
    leafId: session.getLeafId(),
    turns: totalTurns,
    toolCalls: totalToolCalls,
    stopReason: lastStopReason,
    finalText: lastAssistantText,
    usage: totalUsage,
    ...(lastTtftMs !== undefined ? { lastTtftMs } : {}),
    cacheHitRatio,
    prefixHash: stablePrefix.prefixHash,
    estimatedContextTokens,
  };

  yield { type: "agent_end", summary, ...queuedOrigin };
  return summary;
}
