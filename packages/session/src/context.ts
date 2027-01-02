import {
  type CompactionEntry,
  type CustomEntry,
  type MessageContentPart,
  type MessageEntry,
  type MessageRole,
  type SessionEntry,
  type ToolCallRecord,
  SessionEntryNotFoundError,
  SessionError,
  canonicalJsonStringify,
  computePrefixHash,
} from "./schema.js";
import { estimateTokens, extractActiveBranchWindow } from "./compaction.js";

/**
 * Structural source accepted by `buildSessionContext()` (satisfied by both `SessionTree` and `SessionStore`).
 */
export interface SessionBranchSource {
  getLeafId(): string | null;
  getBranch(leafId?: string | null): readonly SessionEntry[];
}

/**
 * Deterministic, KV-cache-friendly message representation emitted by `buildSessionContext()`.
 * Contains strictly stable prompt fields — never volatile timestamps, entry IDs, or usage stats.
 */
export interface ContextMessage {
  readonly role: MessageRole;
  readonly content: readonly MessageContentPart[];
  readonly responsesReasoning?: MessageEntry["responsesReasoning"];
  readonly toolCalls?: readonly ToolCallRecord[];
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
  /** Present and `true` only on the synthetic compaction summary message. */
  readonly isCompactionSummary?: true;
}

/**
 * Options for `buildSessionContext()`.
 */
export interface BuildSessionContextOptions {
  /**
   * Optional stable system prompt / tool schema prefix. Used strictly to compute
   * `preservedPrefixHash` and verify cache stability (never mutated).
   */
  readonly systemPrefix?: string;
  /**
   * Whether to preserve `thinking` content parts in reconstructed assistant messages (default: `true`).
   */
  readonly includeThinking?: boolean;
  /** Opt in only when preparing a model request. RPC and transcript consumers use the default. */
  readonly includeResponsesReasoning?: boolean;
  /**
   * Optional deterministic formatter for rendering a `CompactionEntry` into message text.
   * Must remain pure and timestamp-free to preserve upstream KV prompt caching.
   */
  readonly formatCompactionSummary?: (entry: CompactionEntry) => string;
}

/**
 * Structured output of `buildSessionContext()`.
 */
export interface SessionContext {
  /** Leaf entry ID for which this context was built (`null` for an empty branch). */
  readonly leafId: string | null;
  /** Exact ordered deterministic message sequence ready for prompt serialization. */
  readonly messages: readonly ContextMessage[];
  /** Latest `CompactionEntry` active on this branch, or `null`. */
  readonly activeCompaction: CompactionEntry | null;
  /** Most recent active model recorded on this branch via `model_change` or assistant `message`, or `null`. */
  readonly activeModel: string | null;
  /** Most recent active provider recorded via `model_change`, or `null`. */
  readonly activeProvider: string | null;
  /** Most recent active routing group recorded via `model_change`, or `null`. */
  readonly activeRoutingGroup: string | null;
  /** Deterministic local token estimate across `messages`. */
  readonly estimatedTokens: number;
  /** Total entries walked from root to `leafId`. */
  readonly branchLength: number;
  /** Deterministic SHA-256 hex digest of `systemPrefix` (or active compaction's prefix hash). */
  readonly preservedPrefixHash: string;
  /** Deterministic SHA-256 hex digest of canonically serialized `messages`. */
  readonly contextHash: string;
  /** Custom extension entries along the branch in chronological order. */
  readonly customEntries: readonly CustomEntry[];
  /** Diagnostic flag set if a compaction referenced a `firstKeptEntryId` absent from the branch. */
  readonly missingFirstKeptEntry: boolean;
}

/**
 * Default deterministic formatter for compaction summaries.
 * Emits zero volatile metadata (no current time, no random IDs) so upstream KV caches stay 100% intact.
 */
const INTERRUPTED_TOOL_RESULT_TEXT =
  "[interrupted] Tool execution did not complete before the previous run ended.";

/**
 * Repairs unclosed `tool_call` blocks (from process crashes, SIGKILL, or unapproved stops)
 * and filters orphaned `tool_result` messages that lack a matching preceding `tool_call`.
 *
 * Byte-identity guarantee:
 * - For any clean branch where every `assistant` `tool_call` is already followed by its
 *   `tool_result`, the output array is 100% identical to the input — preserving upstream
 *   KV prompt-cache hashes without a single byte changed.
 */
export function repairToolCallPairing(
  rawMessages: readonly ContextMessage[],
): ContextMessage[] {
  const out: ContextMessage[] = [];
  const pendingCalls = new Map<string, string | undefined>();

  const flushPendingAsInterrupted = (): void => {
    if (pendingCalls.size === 0) return;
    for (const [toolCallId, toolName] of pendingCalls) {
      out.push({
        role: "tool_result",
        toolCallId,
        ...(toolName !== undefined ? { toolName } : {}),
        isError: true,
        content: [{ type: "text", text: INTERRUPTED_TOOL_RESULT_TEXT }],
      });
    }
    pendingCalls.clear();
  };

  for (const msg of rawMessages) {
    if (msg.role === "tool_result") {
      if (msg.toolCallId !== undefined && pendingCalls.has(msg.toolCallId)) {
        pendingCalls.delete(msg.toolCallId);
        out.push(msg);
      } else if (msg.content.some((p) => p.type === "tool_result")) {
        const validParts = msg.content.filter((p) => {
          if (p.type !== "tool_result") return true;
          if (pendingCalls.has(p.toolCallId)) {
            pendingCalls.delete(p.toolCallId);
            return true;
          }
          return false;
        });
        if (validParts.some((p) => p.type === "tool_result")) {
          out.push(validParts.length === msg.content.length ? msg : { ...msg, content: validParts });
        }
      }
      // Orphaned tool_result without matching preceding tool_call is dropped cleanly.
      continue;
    }

    // Before accepting any non-tool_result message (`user` or `assistant`), close dangling tool calls.
    flushPendingAsInterrupted();
    out.push(msg);

    if (msg.role === "assistant") {
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        for (const tc of msg.toolCalls) {
          pendingCalls.set(tc.id, tc.name);
        }
      }
      for (const part of msg.content) {
        if (part.type === "tool_call") {
          pendingCalls.set(part.id, part.name);
        }
      }
    }
  }

  flushPendingAsInterrupted();
  return out;
}

export function formatDefaultCompactionSummary(entry: CompactionEntry): string {
  return `<session_compaction_summary version="${entry.summaryVersion}">\n${entry.summary}\n</session_compaction_summary>`;
}

/**
 * Walks from root to `leafId`, respects the latest `CompactionEntry` on that branch,
 * and deterministically reconstructs the exact ordered message list and branch metadata.
 *
 * Cache-stability guarantee:
 * - Never injects mutable timestamps, wall-clock strings, or volatile entry IDs into earlier messages.
 * - Appending new turns (or metadata entries such as `branch_label`, `model_change`, `custom`)
 *   leaves the serialized prefix of all earlier `ContextMessage` items 100% byte-identical.
 */
export function buildSessionContext(
  entries: SessionBranchSource | readonly SessionEntry[],
  leafId?: string | null,
  options: BuildSessionContextOptions = {},
): SessionContext {
  const { branchEntries, resolvedLeafId } = resolveBranchEntries(entries, leafId);
  const includeThinking = options.includeThinking ?? true;
  const formatSummary =
    options.formatCompactionSummary ?? formatDefaultCompactionSummary;

  let activeModel: string | null = null;
  let activeProvider: string | null = null;
  let activeRoutingGroup: string | null = null;
  const customEntries: CustomEntry[] = [];

  for (const entry of branchEntries) {
    if (entry.kind === "model_change") {
      activeModel = entry.model;
      activeProvider = entry.provider ?? null;
      activeRoutingGroup = entry.routingGroup ?? null;
    } else if (entry.kind === "message" && entry.role === "assistant" && entry.model !== undefined) {
      if (activeModel === null) {
        activeModel = entry.model;
      }
    } else if (entry.kind === "custom") {
      customEntries.push(entry);
    }
  }

  const { latestCompaction, activeMessages, missingFirstKeptEntry } =
    extractActiveBranchWindow(branchEntries);

  const rawMessages: ContextMessage[] = [];

  if (latestCompaction !== null) {
    rawMessages.push({
      role: "user",
      content: [{ type: "text", text: formatSummary(latestCompaction) }],
      isCompactionSummary: true,
    });
  }

  for (const msgEntry of activeMessages) {
    const message = projectMessageEntryToContext(msgEntry, includeThinking);
    if (msgEntry.role === "assistant" && msgEntry.responsesReasoning) {
      if (options.includeResponsesReasoning) {
        rawMessages.push({ ...message, responsesReasoning: structuredClone(msgEntry.responsesReasoning) });
        continue;
      }
      if (!message.content.length && !message.toolCalls?.length) continue;
    }
    rawMessages.push(message);
  }

  const messages = repairToolCallPairing(rawMessages);

  const preservedPrefixHash =
    options.systemPrefix !== undefined
      ? computePrefixHash(options.systemPrefix)
      : (latestCompaction?.preservedPrefixHash ?? "");

  const contextHash = computeContextHash(messages);
  const estimatedTokens = estimateTokens(messages);

  return {
    leafId: resolvedLeafId,
    messages,
    activeCompaction: latestCompaction,
    activeModel,
    activeProvider,
    activeRoutingGroup,
    estimatedTokens,
    branchLength: branchEntries.length,
    preservedPrefixHash,
    contextHash,
    customEntries,
    missingFirstKeptEntry,
  };
}

/**
 * Serializes a context message list (and optional stable system prefix) into a canonical,
 * byte-deterministic UTF-8 string suitable for verifying KV Prompt Cache prefix stability.
 */
export function serializeContextForCacheCheck(
  messages: readonly ContextMessage[],
  systemPrefix?: string,
): string {
  // Cache diagnostics need to detect changes without printing the opaque payload.
  const projected = messages.map((message) => {
    if (!message.responsesReasoning) return message;
    const { responsesReasoning, ...visible } = message;
    return { ...visible, replayHash: computePrefixHash(canonicalJsonStringify(responsesReasoning)) };
  });
  if (systemPrefix !== undefined) {
    return canonicalJsonStringify({ systemPrefix, messages: projected });
  }
  return canonicalJsonStringify(projected);
}

/**
 * Computes a deterministic SHA-256 hex hash of a reconstructed message prefix.
 */
export function computeContextHash(
  messages: readonly ContextMessage[],
  systemPrefix?: string,
): string {
  return computePrefixHash(serializeContextForCacheCheck(messages, systemPrefix));
}

function isSessionBranchSource(
  source: SessionBranchSource | readonly SessionEntry[],
): source is SessionBranchSource {
  return !Array.isArray(source);
}

function resolveBranchEntries(
  source: SessionBranchSource | readonly SessionEntry[],
  leafId: string | null | undefined,
): { branchEntries: readonly SessionEntry[]; resolvedLeafId: string | null } {
  if (isSessionBranchSource(source)) {
    const targetLeaf = leafId === undefined ? source.getLeafId() : leafId;
    return {
      branchEntries: source.getBranch(targetLeaf),
      resolvedLeafId: targetLeaf,
    };
  }

  if (source.length === 0 || leafId === null) {
    return { branchEntries: [], resolvedLeafId: null };
  }

  const byId = new Map<string, SessionEntry>();
  for (const entry of source) {
    byId.set(entry.id, entry);
  }

  const targetLeaf =
    leafId !== undefined ? leafId : (source[source.length - 1]?.id ?? null);
  if (targetLeaf === null) {
    return { branchEntries: [], resolvedLeafId: null };
  }

  const start = byId.get(targetLeaf);
  if (start === undefined) {
    throw new SessionEntryNotFoundError(targetLeaf);
  }

  const reversed: SessionEntry[] = [];
  const visited = new Set<string>();
  let cursor: SessionEntry | undefined = start;

  while (cursor !== undefined) {
    if (visited.has(cursor.id)) {
      throw new SessionError(
        "CYCLE_DETECTED",
        `Cycle detected while building context at entry ${cursor.id}.`,
      );
    }
    visited.add(cursor.id);
    reversed.push(cursor);
    if (cursor.parentId === null) {
      break;
    }
    cursor = byId.get(cursor.parentId);
    if (cursor === undefined) {
      throw new SessionError(
        "BROKEN_PARENT_LINK",
        `Missing parent entry ${reversed[reversed.length - 1]?.parentId ?? "unknown"} while building context.`,
      );
    }
  }

  reversed.reverse();
  return { branchEntries: reversed, resolvedLeafId: targetLeaf };
}

function projectMessageEntryToContext(
  entry: MessageEntry,
  includeThinking: boolean,
): ContextMessage {
  const parts: MessageContentPart[] = [];
  for (const part of entry.content) {
    if (part.type === "thinking" && !includeThinking) {
      continue;
    }
    parts.push(cloneContentPart(part));
  }

  const toolCalls =
    entry.toolCalls !== undefined && entry.toolCalls.length > 0
      ? entry.toolCalls.map((tc) => cloneToolCall(tc))
      : undefined;

  return {
    role: entry.role,
    content: parts,
    ...(toolCalls !== undefined ? { toolCalls } : {}),
    ...(entry.toolCallId !== undefined ? { toolCallId: entry.toolCallId } : {}),
    ...(entry.toolName !== undefined ? { toolName: entry.toolName } : {}),
    ...(entry.isError !== undefined ? { isError: entry.isError } : {}),
  };
}

function cloneContentPart(part: MessageContentPart): MessageContentPart {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "image":
      return {
        type: "image",
        mimeType: part.mimeType,
        data: part.data,
        ...(part.detail !== undefined ? { detail: part.detail } : {}),
      };
    case "thinking":
      return {
        type: "thinking",
        thinking: part.thinking,
        ...(part.signature !== undefined ? { signature: part.signature } : {}),
      };
    case "tool_call":
      return { type: "tool_call", ...cloneToolCall(part) };
    case "tool_result":
      return {
        type: "tool_result",
        toolCallId: part.toolCallId,
        ...(part.toolName !== undefined ? { toolName: part.toolName } : {}),
        content:
          typeof part.content === "string"
            ? part.content
            : part.content.map((nested) =>
                nested.type === "text"
                  ? { type: "text" as const, text: nested.text }
                  : {
                      type: "image" as const,
                      mimeType: nested.mimeType,
                      data: nested.data,
                      ...(nested.detail !== undefined ? { detail: nested.detail } : {}),
                    },
              ),
        ...(part.isError !== undefined ? { isError: part.isError } : {}),
      };
  }
}

function cloneToolCall(tc: ToolCallRecord): ToolCallRecord {
  return {
    id: tc.id,
    name: tc.name,
    arguments:
      typeof tc.arguments === "string"
        ? tc.arguments
        : structuredClone(tc.arguments),
    ...(tc.thoughtSignature !== undefined ? { thoughtSignature: tc.thoughtSignature } : {}),
  };
}
