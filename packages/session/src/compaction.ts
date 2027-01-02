import {
  type CompactionEntry,
  type MessageContentPart,
  type MessageEntry,
  type MessageRole,
  type NewCompactionEntry,
  type SessionEntry,
  type ToolCallRecord,
  type ToolResultNestedPart,
  SessionError,
  computePrefixHash,
  extractToolCallIds,
  extractToolResultIds,
  isToolResultMessage,
} from "./schema.js";

/**
 * Default token headroom reserved for model output and prompt safety margin.
 */
export const DEFAULT_RESERVE_TOKENS = 16_384;

/**
 * Default minimum token count of recent conversation turns kept verbatim during compaction.
 */
export const DEFAULT_KEEP_RECENT_TOKENS = 20_000;

/**
 * Default character budget for the deterministic post-compaction Anchor Index section.
 */
export const ANCHOR_INDEX_BUDGET_CHARS = 4_000;

/**
 * Canonical Markdown heading used for the deterministic Anchor Index section.
 */
export const ANCHOR_INDEX_HEADING = "## Anchor Index (exact identifiers)";

/**
 * Identifier category harvested deterministically into the Anchor Index.
 */
export type AnchorCategory =
  | "pr"
  | "commit"
  | "branch"
  | "file"
  | "error"
  | "handle"
  | "url";

/**
 * Ranked identifier entry stored inside the deterministic Anchor Index.
 */
export interface AnchorEntry {
  readonly category: AnchorCategory;
  readonly value: string;
  readonly count: number;
}

/**
 * Options for `buildAnchorIndex()`.
 */
export interface BuildAnchorIndexOptions {
  /** Maximum characters allocated to the formatted Anchor Index section (default: `4000`). */
  readonly budgetChars?: number;
  /** Prior anchor entries carried forward from the previous compaction summary. */
  readonly carried?: readonly AnchorEntry[];
}

/**
 * Options for `computeCompactionPolicy()`.
 */
export interface CompactionPolicyOptions {
  /** Model maximum context window in tokens. */
  readonly contextWindow: number;
  /** Request output token reservation (`maxOutputTokens`), or `0` when omitted. */
  readonly outputReserve?: number;
  /** Configured headroom reserve beyond output reservation (default: `DEFAULT_RESERVE_TOKENS`). */
  readonly reserveTokens?: number;
  /** Optional proactive trigger ratio against `effectiveWindow` (default: `0.8`). */
  readonly thresholdRatio?: number;
}

/**
 * Output-reservation-aware compaction thresholds derived for a model request.
 */
export interface CompactionPolicy {
  readonly contextWindow: number;
  readonly outputReserve: number;
  readonly effectiveWindow: number;
  readonly headroom: number;
  readonly triggerTokens: number;
  readonly reserveTokens: number;
  readonly tailBudget: number;
}

/**
 * Structural message shape accepted by `estimateTokens` (satisfied by both `MessageEntry` and `ContextMessage`).
 */
export interface TokenEstimableMessage {
  readonly role: MessageRole;
  readonly content: readonly MessageContentPart[];
  readonly toolCalls?: readonly ToolCallRecord[];
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
}

/**
 * Input union accepted by `estimateTokens()`.
 */
export type TokenEstimateInput =
  | string
  | MessageContentPart
  | TokenEstimableMessage
  | readonly (string | MessageContentPart | TokenEstimableMessage)[];

/**
 * Options for `shouldCompact()`.
 */
export interface ShouldCompactOptions {
  /** Current active context token count (estimated or provider-reported). */
  readonly contextTokens: number;
  /** Model maximum context window in tokens. */
  readonly contextWindow: number;
  /** Tokens reserved for generation + safety margin (default: `16384`). */
  readonly reserveTokens?: number;
  /** Optional fractional threshold ceiling in `(0, 1]` (e.g. `0.85`). */
  readonly thresholdRatio?: number;
}

/**
 * Options for `findCompactionCutPoint()`.
 */
export interface FindCompactionCutPointOptions {
  /** Minimum recent tokens to preserve verbatim (default: `20000`). */
  readonly keepRecentTokens?: number;
  /** Optional custom token estimator per message entry. */
  readonly estimateMessageTokens?: (entry: MessageEntry) => number;
  /**
   * When `true`, snaps the cut point backward to the nearest safe `user` message boundary
   * if one exists after index `0` (default: `false`, allowing safe assistant boundaries inside long tool loops).
   */
  readonly preferUserBoundary?: boolean;
  /**
   * When `true`, allows compacting the entire active window (`firstKeptEntryId: null`)
   * if no safe partial cut exists or `keepRecentTokens <= 0` (default: `false`).
   */
  readonly allowFullCompaction?: boolean;
}

/**
 * Result of `findCompactionCutPoint()`.
 */
export interface CompactionCutPoint {
  /** True if at least one active message can be summarized safely without splitting tool pairs. */
  readonly canCompact: boolean;
  /** Entry ID of the first kept message after compaction, or `null` if compacting all entries / cannot compact. */
  readonly firstKeptEntryId: string | null;
  /** Index inside the active message list where kept entries begin. */
  readonly cutIndex: number;
  /** Historical messages selected for summarization. */
  readonly entriesToSummarize: readonly MessageEntry[];
  /** Recent messages kept verbatim after compaction. */
  readonly keptEntries: readonly MessageEntry[];
  /** Preceding `CompactionEntry` on the branch if iterative compaction applies. */
  readonly previousCompaction: CompactionEntry | null;
  /** Estimated tokens covered by `entriesToSummarize` plus any `previousCompaction.summary`. */
  readonly summarizedTokens: number;
  /** Estimated tokens retained verbatim in `keptEntries`. */
  readonly keptTokens: number;
  /** Total active context tokens before compaction (`summarizedTokens + keptTokens`). */
  readonly tokensBefore: number;
  /** Machine-readable explanation when `canCompact` is `false`. */
  readonly reason?: "insufficient_entries" | "within_keep_budget" | "no_safe_cut_point";
}

/**
 * Options for `prepareCompaction()`.
 */
export interface PrepareCompactionOptions extends FindCompactionCutPointOptions {
  /** Stable system prompt / tool schema prefix whose SHA-256 hash is recorded on the compaction entry. */
  readonly systemPrefix?: string;
  /** Pre-computed SHA-256 hex digest of the preserved prefix (takes precedence over `systemPrefix`). */
  readonly preservedPrefixHash?: string;
  /** Optional user-supplied `/compact <focus>` instructions appended to the summarization transcript. */
  readonly customInstructions?: string;
}

/**
 * Full preparation bundle passed to a summarizer to synthesize an iterative `CompactionEntry`.
 */
export interface CompactionPreparation extends CompactionCutPoint {
  /** Summary from the immediately preceding `CompactionEntry` on this branch, or `null`. */
  readonly previousSummary: string | null;
  /** Entry ID of the preceding `CompactionEntry`, or `null`. */
  readonly previousCompactionId: string | null;
  /** Next monotonic summary version (`(previousCompaction?.summaryVersion ?? 0) + 1`). */
  readonly summaryVersion: number;
  /** SHA-256 hex digest of the preserved stable prefix (empty string if none supplied). */
  readonly preservedPrefixHash: string;
  /** Deterministic transcript of `previousSummary` + `entriesToSummarize` ready for summarization. */
  readonly compactionInputText: string;
  /** Normalized custom compaction focus instructions, if supplied. */
  readonly customInstructions?: string;
}

/**
 * Optional metadata passed to `createCompactionEntry()`.
 */
export interface CreateCompactionEntryOptions {
  readonly id?: string;
  readonly parentId?: string | null;
  readonly timestamp?: number;
  readonly details?: Record<string, unknown>;
}

/**
 * Pluggable summarizer callback (implemented by `@zenshi/core` LLM call or custom summarizer).
 */
export type CompactionSummarizer = (
  preparation: CompactionPreparation,
  signal?: AbortSignal,
) => Promise<string> | string;

/**
 * Options for `runCompaction()`.
 */
export interface RunCompactionOptions
  extends PrepareCompactionOptions,
    CreateCompactionEntryOptions {
  /** Optional abort signal propagated to the summarizer and used to unblock immediately. */
  readonly signal?: AbortSignal;
}

/**
 * Result of `runCompaction()`.
 */
export interface RunCompactionResult {
  readonly preparation: CompactionPreparation;
  readonly entry: NewCompactionEntry;
}

/**
 * Active post-compaction message window extracted from a root-to-leaf branch.
 */
export interface ActiveBranchWindow {
  readonly latestCompaction: CompactionEntry | null;
  readonly latestCompactionIndex: number;
  readonly activeMessages: readonly MessageEntry[];
  readonly missingFirstKeptEntry: boolean;
}

const IMAGE_TOKENS_LOW = 256;
const IMAGE_TOKENS_HIGH = 1024;
const MESSAGE_FRAMING_TOKENS = 4;
const TOOL_FRAMING_TOKENS = 8;

/**
 * Fast, deterministic, zero-WASM local token estimator calibrated for ASCII prose,
 * source code / JSON syntax, CJK scripts, and multimodal parts.
 */
export function estimateTokens(input: TokenEstimateInput): number {
  if (typeof input === "string") {
    return estimateTextTokens(input);
  }
  if (Array.isArray(input)) {
    let total = 0;
    for (const item of input) {
      total += estimateTokens(item);
    }
    return total;
  }
  if (isTokenEstimableMessage(input)) {
    return estimateMessageTokens(input);
  }
  return estimateContentPartTokens(input as MessageContentPart);
}

/**
 * Estimates token count for a UTF-8 string across prose, code punctuation, and CJK scripts.
 */
export function estimateTextTokens(text: string): number {
  if (text.length === 0) {
    return 0;
  }

  let units = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);

    // Handle UTF-16 surrogate pairs (emoji / supplementary planes).
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        units += 1.5;
        i += 1;
        continue;
      }
    }

    if (code <= 0x7f) {
      if (
        (code >= 0x30 && code <= 0x39) || // 0-9
        (code >= 0x41 && code <= 0x5a) || // A-Z
        (code >= 0x61 && code <= 0x7a) // a-z
      ) {
        units += 0.25;
      } else if (code === 0x0a) {
        // Newlines frequently terminate BPE tokens in code and logs.
        units += 0.5;
      } else if (code === 0x20 || code === 0x09 || code === 0x0d) {
        units += 0.2;
      } else {
        // ASCII code punctuation, operators, brackets, quotes.
        units += 0.55;
      }
    } else if (isCjkOrEastAsianCode(code)) {
      units += 0.85;
    } else {
      // Other non-ASCII BMP scripts (Cyrillic, Arabic, accented Latin, symbols).
      units += 0.65;
    }
  }

  return Math.max(1, Math.ceil(units));
}

/**
 * Computes an output-reservation-aware compaction policy from the model context window,
 * optional request `maxOutputTokens` reservation, and configured headroom reserve.
 */
export function computeCompactionPolicy(
  options: CompactionPolicyOptions,
): CompactionPolicy {
  const contextWindow =
    Number.isFinite(options.contextWindow) && options.contextWindow > 0
      ? Math.floor(options.contextWindow)
      : 0;
  if (contextWindow === 0) {
    return {
      contextWindow: 0,
      outputReserve: 0,
      effectiveWindow: 0,
      headroom: 0,
      triggerTokens: 0,
      reserveTokens: 0,
      tailBudget: 0,
    };
  }

  const rawOutputReserve =
    options.outputReserve !== undefined && Number.isFinite(options.outputReserve)
      ? Math.floor(options.outputReserve)
      : 0;
  const outputReserve =
    rawOutputReserve > 0 && rawOutputReserve < contextWindow ? rawOutputReserve : 0;
  const effectiveWindow = contextWindow - outputReserve;

  const configuredReserve =
    options.reserveTokens !== undefined && Number.isFinite(options.reserveTokens)
      ? Math.floor(options.reserveTokens)
      : DEFAULT_RESERVE_TOKENS;
  const headroom = Math.min(65_536, Math.max(0, configuredReserve));

  const ratio =
    options.thresholdRatio !== undefined &&
    Number.isFinite(options.thresholdRatio) &&
    options.thresholdRatio > 0 &&
    options.thresholdRatio <= 1
      ? options.thresholdRatio
      : 0.8;

  const triggerTokens =
    effectiveWindow > headroom
      ? Math.max(1, Math.min(Math.floor(effectiveWindow * ratio), effectiveWindow - headroom))
      : Math.max(1, Math.floor(effectiveWindow * 0.85));

  const reserveTokens = Math.max(0, contextWindow - triggerTokens);
  const tailBudget = Math.max(
    Math.min(10_000, Math.floor(triggerTokens * 0.5)),
    Math.min(25_000, Math.floor(contextWindow * 0.025), Math.floor(triggerTokens * 0.5)),
  );

  return {
    contextWindow,
    outputReserve,
    effectiveWindow,
    headroom,
    triggerTokens,
    reserveTokens,
    tailBudget,
  };
}

/**
 * Checks whether context usage has crossed the compaction trigger threshold.
 */
export function shouldCompact(options: ShouldCompactOptions): boolean {
  const { contextTokens, contextWindow } = options;
  if (
    !Number.isFinite(contextTokens) ||
    !Number.isFinite(contextWindow) ||
    contextWindow <= 0 ||
    contextTokens <= 0
  ) {
    return false;
  }

  const reserveTokens = options.reserveTokens ?? DEFAULT_RESERVE_TOKENS;
  let effectiveLimit = Math.max(0, contextWindow - Math.max(0, reserveTokens));

  if (options.thresholdRatio !== undefined) {
    if (
      !Number.isFinite(options.thresholdRatio) ||
      options.thresholdRatio <= 0 ||
      options.thresholdRatio > 1
    ) {
      throw new SessionError(
        "INVALID_THRESHOLD_RATIO",
        `thresholdRatio must be within (0, 1], received ${String(options.thresholdRatio)}.`,
      );
    }
    effectiveLimit = Math.min(
      effectiveLimit,
      Math.floor(contextWindow * options.thresholdRatio),
    );
  }

  if (effectiveLimit === 0) {
    return contextTokens > 0;
  }
  return contextTokens >= effectiveLimit;
}

/**
 * Extracts the active post-compaction message window from a root-to-leaf branch.
 * Respects the latest `CompactionEntry` and its `firstKeptEntryId` boundary.
 */
export function extractActiveBranchWindow(
  branchEntries: readonly SessionEntry[],
): ActiveBranchWindow {
  let latestCompactionIndex = -1;
  let latestCompaction: CompactionEntry | null = null;

  for (let i = branchEntries.length - 1; i >= 0; i -= 1) {
    const entry = branchEntries[i];
    if (entry !== undefined && entry.kind === "compaction") {
      latestCompactionIndex = i;
      latestCompaction = entry;
      break;
    }
  }

  if (latestCompaction === null) {
    const activeMessages: MessageEntry[] = [];
    for (const entry of branchEntries) {
      if (entry.kind === "message") {
        activeMessages.push(entry);
      }
    }
    return {
      latestCompaction: null,
      latestCompactionIndex: -1,
      activeMessages,
      missingFirstKeptEntry: false,
    };
  }

  const activeMessages: MessageEntry[] = [];
  let missingFirstKeptEntry = false;

  if (latestCompaction.firstKeptEntryId !== null) {
    let firstKeptIndex = -1;
    for (let i = 0; i < latestCompactionIndex; i += 1) {
      const entry = branchEntries[i];
      if (entry !== undefined && entry.id === latestCompaction.firstKeptEntryId) {
        firstKeptIndex = i;
        break;
      }
    }

    if (firstKeptIndex !== -1) {
      for (let i = firstKeptIndex; i < latestCompactionIndex; i += 1) {
        const entry = branchEntries[i];
        if (entry !== undefined && entry.kind === "message") {
          activeMessages.push(entry);
        }
      }
    } else {
      missingFirstKeptEntry = true;
    }
  }

  for (let i = latestCompactionIndex + 1; i < branchEntries.length; i += 1) {
    const entry = branchEntries[i];
    if (entry !== undefined && entry.kind === "message") {
      activeMessages.push(entry);
    }
  }

  return {
    latestCompaction,
    latestCompactionIndex,
    activeMessages,
    missingFirstKeptEntry,
  };
}

/**
 * Walks backward along the active branch window to select a safe compaction cut point
 * that keeps at least `keepRecentTokens` of recent context while NEVER splitting an
 * assistant `tool_call` from its corresponding `tool_result`(s).
 */
export function findCompactionCutPoint(
  branchEntries: readonly SessionEntry[],
  keepRecentTokensOrOptions: number | FindCompactionCutPointOptions = DEFAULT_KEEP_RECENT_TOKENS,
): CompactionCutPoint {
  const options: FindCompactionCutPointOptions =
    typeof keepRecentTokensOrOptions === "number"
      ? { keepRecentTokens: keepRecentTokensOrOptions }
      : keepRecentTokensOrOptions;

  const keepRecentTokens = Math.max(
    0,
    options.keepRecentTokens ?? DEFAULT_KEEP_RECENT_TOKENS,
  );
  const measureEntry =
    options.estimateMessageTokens ?? ((entry: MessageEntry) => estimateMessageTokens(entry));
  const preferUserBoundary = options.preferUserBoundary ?? false;
  const allowFullCompaction = options.allowFullCompaction ?? false;

  // Custom token estimators and summarizers can inspect both sides of the cut.
  // Preserve the journal entries for replay, but keep their opaque state private.
  const { latestCompaction, activeMessages: journal } = extractActiveBranchWindow(branchEntries);
  const activeMessages = journal.map((entry) => {
    if (!entry.responsesReasoning) return entry;
    const { responsesReasoning: _, ...visible } = entry;
    return visible;
  });
  const prevSummaryTokens =
    latestCompaction !== null ? estimateTextTokens(latestCompaction.summary) : 0;

  const count = activeMessages.length;
  const msgTokens: number[] = new Array<number>(count);
  let totalMsgTokens = 0;
  for (let i = 0; i < count; i += 1) {
    const msg = activeMessages[i];
    const tok = msg !== undefined ? measureEntry(msg) : 0;
    msgTokens[i] = tok;
    totalMsgTokens += tok;
  }

  const tokensBefore = prevSummaryTokens + totalMsgTokens;

  if (count === 0) {
    return {
      canCompact: false,
      firstKeptEntryId: null,
      cutIndex: 0,
      entriesToSummarize: [],
      keptEntries: [],
      previousCompaction: latestCompaction,
      summarizedTokens: prevSummaryTokens,
      keptTokens: 0,
      tokensBefore,
      reason: "insufficient_entries",
    };
  }

  if (count === 1) {
    if (allowFullCompaction && keepRecentTokens === 0) {
      return {
        canCompact: true,
        firstKeptEntryId: null,
        cutIndex: 1,
        entriesToSummarize: activeMessages.slice(),
        keptEntries: [],
        previousCompaction: latestCompaction,
        summarizedTokens: tokensBefore,
        keptTokens: 0,
        tokensBefore,
      };
    }
    return {
      canCompact: false,
      firstKeptEntryId: activeMessages[0]?.id ?? null,
      cutIndex: 0,
      entriesToSummarize: [],
      keptEntries: activeMessages.slice(),
      previousCompaction: latestCompaction,
      summarizedTokens: prevSummaryTokens,
      keptTokens: totalMsgTokens,
      tokensBefore,
      reason: "insufficient_entries",
    };
  }

  // If total messages genuinely fit within the keep budget, skip compaction unless forced to 0.
  if (keepRecentTokens > 0 && totalMsgTokens <= keepRecentTokens) {
    return {
      canCompact: false,
      firstKeptEntryId: activeMessages[0]?.id ?? null,
      cutIndex: 0,
      entriesToSummarize: [],
      keptEntries: activeMessages.slice(),
      previousCompaction: latestCompaction,
      summarizedTokens: prevSummaryTokens,
      keptTokens: totalMsgTokens,
      tokensBefore,
      reason: "within_keep_budget",
    };
  }

  // Compute O(N) safety mask: unsafeCut[c] === 1 means we CANNOT cut immediately before index `c`.
  const unsafeCut = computeUnsafeCutMask(activeMessages);

  if (keepRecentTokens === 0) {
    if (allowFullCompaction) {
      return {
        canCompact: true,
        firstKeptEntryId: null,
        cutIndex: count,
        entriesToSummarize: activeMessages.slice(),
        keptEntries: [],
        previousCompaction: latestCompaction,
        summarizedTokens: tokensBefore,
        keptTokens: 0,
        tokensBefore,
      };
    }
    const lastSafe = findNearestSafeBackward(unsafeCut, count - 1);
    if (lastSafe !== -1) {
      return buildCutPointResult(
        activeMessages,
        msgTokens,
        lastSafe,
        latestCompaction,
        prevSummaryTokens,
        tokensBefore,
      );
    }
    return {
      canCompact: false,
      firstKeptEntryId: activeMessages[0]?.id ?? null,
      cutIndex: 0,
      entriesToSummarize: [],
      keptEntries: activeMessages.slice(),
      previousCompaction: latestCompaction,
      summarizedTokens: prevSummaryTokens,
      keptTokens: totalMsgTokens,
      tokensBefore,
      reason: "no_safe_cut_point",
    };
  }

  // Walk backward from the tip until kept tokens >= keepRecentTokens.
  let accTokens = 0;
  let targetIdx = 0;
  for (let i = count - 1; i >= 0; i -= 1) {
    accTokens += msgTokens[i] ?? 0;
    if (accTokens >= keepRecentTokens) {
      targetIdx = i;
      break;
    }
  }

  // First search backward from targetIdx down to 1 so we keep >= keepRecentTokens while staying safe.
  let chosenCut = targetIdx >= 1 ? findNearestSafeBackward(unsafeCut, targetIdx) : -1;

  if (chosenCut !== -1 && preferUserBoundary) {
    const userCut = findNearestSafeUserBackward(activeMessages, unsafeCut, chosenCut);
    if (userCut !== -1) {
      chosenCut = userCut;
    }
  }

  // Fallback: if backward search reached index 0 (e.g. a giant message or tool loop started at 0),
  // search forward for the earliest safe cut point so compaction never deadlocks.
  if (chosenCut === -1) {
    const startForward = Math.max(1, targetIdx + 1);
    chosenCut = findNearestSafeForward(unsafeCut, startForward, count - 1);
    if (chosenCut !== -1 && preferUserBoundary) {
      const forwardUser = findNearestSafeUserForward(
        activeMessages,
        unsafeCut,
        chosenCut,
        count - 1,
      );
      if (forwardUser !== -1) {
        chosenCut = forwardUser;
      }
    }
  }

  if (chosenCut === -1) {
    if (allowFullCompaction) {
      return {
        canCompact: true,
        firstKeptEntryId: null,
        cutIndex: count,
        entriesToSummarize: activeMessages.slice(),
        keptEntries: [],
        previousCompaction: latestCompaction,
        summarizedTokens: tokensBefore,
        keptTokens: 0,
        tokensBefore,
      };
    }
    return {
      canCompact: false,
      firstKeptEntryId: activeMessages[0]?.id ?? null,
      cutIndex: 0,
      entriesToSummarize: [],
      keptEntries: activeMessages.slice(),
      previousCompaction: latestCompaction,
      summarizedTokens: prevSummaryTokens,
      keptTokens: totalMsgTokens,
      tokensBefore,
      reason: "no_safe_cut_point",
    };
  }

  return buildCutPointResult(
    activeMessages,
    msgTokens,
    chosenCut,
    latestCompaction,
    prevSummaryTokens,
    tokensBefore,
  );
}

/**
 * Prepares the exact historical span, prior summary, version counter, prefix hash, and
 * formatted summarization input so `@zenshi/core` or a custom summarizer can produce an
 * iterative `CompactionEntry`.
 */
export function prepareCompaction(
  branchEntries: readonly SessionEntry[],
  options: PrepareCompactionOptions = {},
): CompactionPreparation {
  const cut = findCompactionCutPoint(branchEntries, options);
  const previousSummary = cut.previousCompaction?.summary ?? null;
  const previousCompactionId = cut.previousCompaction?.id ?? null;
  const summaryVersion = (cut.previousCompaction?.summaryVersion ?? 0) + 1;

  let preservedPrefixHash = "";
  if (options.preservedPrefixHash !== undefined) {
    preservedPrefixHash = options.preservedPrefixHash;
  } else if (options.systemPrefix !== undefined) {
    preservedPrefixHash = computePrefixHash(options.systemPrefix);
  } else if (cut.previousCompaction !== null) {
    preservedPrefixHash = cut.previousCompaction.preservedPrefixHash;
  }

  const customInstructions =
    typeof options.customInstructions === "string" && options.customInstructions.trim().length > 0
      ? options.customInstructions.trim()
      : undefined;

  const compactionInputText = cut.canCompact
    ? formatCompactionTranscript(previousSummary, cut.entriesToSummarize, customInstructions)
    : "";

  return {
    ...cut,
    previousSummary,
    previousCompactionId,
    summaryVersion,
    preservedPrefixHash,
    compactionInputText,
    ...(customInstructions !== undefined ? { customInstructions } : {}),
  };
}

/**
 * Constructs a validated `NewCompactionEntry` from a `CompactionPreparation` and synthesized summary.
 */
export function createCompactionEntry(
  preparation: CompactionPreparation,
  summary: string,
  options: CreateCompactionEntryOptions = {},
): NewCompactionEntry {
  if (!preparation.canCompact) {
    throw new SessionError(
      "COMPACTION_NOT_POSSIBLE",
      `Cannot create compaction entry: ${preparation.reason ?? "nothing to compact"}.`,
    );
  }

  const normalizedSummary = summary.trim();
  if (normalizedSummary.length === 0) {
    throw new SessionError(
      "EMPTY_COMPACTION_SUMMARY",
      "Compaction summary must be a non-empty string.",
    );
  }

  const tokensAfter = estimateTextTokens(normalizedSummary) + preparation.keptTokens;

  return {
    kind: "compaction",
    summary: normalizedSummary,
    firstKeptEntryId: preparation.firstKeptEntryId,
    tokensBefore: preparation.tokensBefore,
    tokensAfter,
    summaryVersion: preparation.summaryVersion,
    preservedPrefixHash: preparation.preservedPrefixHash,
    compactedEntryCount: preparation.entriesToSummarize.length,
    previousCompactionId: preparation.previousCompactionId,
    ...(options.id !== undefined ? { id: options.id } : {}),
    ...(options.parentId !== undefined ? { parentId: options.parentId } : {}),
    ...(options.timestamp !== undefined ? { timestamp: options.timestamp } : {}),
    ...(options.details !== undefined ? { details: options.details } : {}),
  };
}

function createCompactionAbortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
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

/**
 * End-to-end compaction orchestrator using a pluggable summarizer callback.
 * Returns `null` when compaction is unnecessary or no safe cut point exists.
 */
export async function runCompaction(
  branchEntries: readonly SessionEntry[],
  summarizer: CompactionSummarizer,
  options: RunCompactionOptions = {},
): Promise<RunCompactionResult | null> {
  const { signal } = options;
  if (signal?.aborted) {
    throw createCompactionAbortError(signal);
  }
  const preparation = prepareCompaction(branchEntries, options);
  if (!preparation.canCompact) {
    return null;
  }
  if (signal?.aborted) {
    throw createCompactionAbortError(signal);
  }
  const summarizerPromise = Promise.resolve().then(() => summarizer(preparation, signal));
  let summary: string;
  if (signal) {
    // Prevent unhandled rejection if a slow summarizer rejects after abort wins the race.
    summarizerPromise.catch(() => undefined);
    let onAbort: (() => void) | undefined;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      if (signal.aborted) {
        reject(createCompactionAbortError(signal));
        return;
      }
      onAbort = () => reject(createCompactionAbortError(signal));
      signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      summary = await Promise.race([summarizerPromise, abortPromise]);
    } finally {
      if (onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    }
  } else {
    summary = await summarizerPromise;
  }
  if (signal?.aborted) {
    throw createCompactionAbortError(signal);
  }
  const carriedAnchors =
    preparation.previousSummary !== null
      ? parseAnchorIndexEntries(extractAnchorIndexSection(preparation.previousSummary))
      : [];
  const compactedSourceText = preparation.entriesToSummarize
    .map((e) => renderMessageForCompaction(e, false))
    .join("\n");
  const anchorIndex = buildAnchorIndex(compactedSourceText, { carried: carriedAnchors });
  const cleanedSummary = stripAnchorIndexSection(summary).trim();
  const finalSummary =
    anchorIndex.length > 0
      ? cleanedSummary.length > 0
        ? `${cleanedSummary}\n\n${anchorIndex}`
        : anchorIndex
      : cleanedSummary;
  const entry = createCompactionEntry(preparation, finalSummary, options);
  return { preparation, entry };
}

const ANCHOR_CATEGORY_ORDER: readonly AnchorCategory[] = [
  "pr",
  "commit",
  "branch",
  "file",
  "error",
  "handle",
  "url",
];

const ANCHOR_PATTERNS: readonly { readonly category: AnchorCategory; readonly regex: RegExp }[] = [
  { category: "pr", regex: /#\d{3,6}\b/g },
  { category: "commit", regex: /\b[0-9a-f]{9,40}\b/g },
  {
    category: "branch",
    regex: /\b(?:fix|feat|docs|refactor|chore|salvage|ent)\/[A-Za-z0-9._/-]{3,60}/g,
  },
  {
    category: "file",
    regex: /\b[\w./-]+\/[\w.-]+\.(?:py|ts|tsx|js|jsx|mjs|rs|go|md|yaml|yml|json|toml|sh)\b/g,
  },
  {
    category: "error",
    regex: /\b(?:[A-Z][a-zA-Z]*Error|Exception|ENOSPC|EACCES|SIGKILL|Traceback)\b[^\n]{0,90}/g,
  },
  { category: "handle", regex: /@[A-Za-z0-9-]{3,30}\b/g },
  { category: "url", regex: /https?:\/\/[^\s)"']{10,110}/g },
];

const ANCHOR_LABEL_TO_CATEGORY: Readonly<Record<string, AnchorCategory>> = {
  pr: "pr",
  prs: "pr",
  commit: "commit",
  commits: "commit",
  branch: "branch",
  branches: "branch",
  file: "file",
  files: "file",
  error: "error",
  errors: "error",
  handle: "handle",
  handles: "handle",
  url: "url",
  urls: "url",
};

const ANCHOR_HEADING_RE = /^## Anchor Index \(exact identifiers\)[ \t]*$/m;

function formatAnchorValue(entry: AnchorEntry): string {
  return entry.count > 1 ? `${entry.value}(x${entry.count})` : entry.value;
}

function formatAnchorSection(buckets: ReadonlyMap<AnchorCategory, readonly AnchorEntry[]>): string {
  const lines: string[] = [];
  for (const category of ANCHOR_CATEGORY_ORDER) {
    const items = buckets.get(category);
    if (!items || items.length === 0) continue;
    if (category === "error") {
      for (const item of items) {
        lines.push(`error: ${formatAnchorValue(item)}`);
      }
    } else {
      lines.push(`${category}: ${items.map(formatAnchorValue).join(", ")}`);
    }
  }
  if (lines.length === 0) return "";
  return `${ANCHOR_INDEX_HEADING}\n${lines.join("\n")}`;
}

/**
 * Extracts the `## Anchor Index (exact identifiers)` section body (if present) from a summary.
 */
function extractAnchorIndexSection(text: string): string {
  const match = ANCHOR_HEADING_RE.exec(text);
  if (!match) return "";
  const afterHeading = text.slice(match.index);
  const bodyStart = afterHeading.indexOf("\n");
  if (bodyStart === -1) return "";
  const rest = afterHeading.slice(bodyStart + 1);
  const nextHeadingMatch = /^##\s+/m.exec(rest);
  const body = nextHeadingMatch ? rest.slice(0, nextHeadingMatch.index) : rest;
  return `${ANCHOR_INDEX_HEADING}\n${body.trim()}`;
}

/**
 * Removes any existing `## Anchor Index (exact identifiers)` section from a summary body.
 */
function stripAnchorIndexSection(text: string): string {
  let result = text;
  while (true) {
    const match = ANCHOR_HEADING_RE.exec(result);
    if (!match) break;
    const start = match.index;
    const afterHeading = result.slice(start + match[0].length);
    const nextHeadingMatch = /^##\s+/m.exec(afterHeading);
    const end = nextHeadingMatch
      ? start + match[0].length + nextHeadingMatch.index
      : result.length;
    result = `${result.slice(0, start).trimEnd()}\n\n${result.slice(end).trimStart()}`;
  }
  return result.replace(/\n{3,}/g, "\n\n").trim();
}

function parseAnchorToken(raw: string): { readonly value: string; readonly count: number } | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const countMatch = /\(x(\d+)\)$/.exec(trimmed);
  if (countMatch?.[1] !== undefined) {
    const parsedCount = Number.parseInt(countMatch[1], 10);
    const value = trimmed.slice(0, countMatch.index).trim();
    if (value.length > 0 && Number.isFinite(parsedCount) && parsedCount > 0) {
      return { value, count: parsedCount };
    }
  }
  return { value: trimmed, count: 1 };
}

/**
 * Parses serialized Anchor Index entries from a formatted `## Anchor Index (exact identifiers)` section.
 */
export function parseAnchorIndexEntries(section: string): AnchorEntry[] {
  if (!section || section.trim().length === 0) return [];
  const source = ANCHOR_HEADING_RE.test(section) ? extractAnchorIndexSection(section) : section;
  const entries: AnchorEntry[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line === ANCHOR_INDEX_HEADING) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const label = line.slice(0, colonIdx).trim().toLowerCase();
    const category = ANCHOR_LABEL_TO_CATEGORY[label];
    if (!category) continue;
    const payload = line.slice(colonIdx + 1).trim();
    if (!payload) continue;
    if (category === "error") {
      const parsed = parseAnchorToken(payload);
      if (parsed) {
        entries.push({ category, value: parsed.value, count: parsed.count });
      }
    } else {
      for (const token of payload.split(/,\s+/)) {
        const parsed = parseAnchorToken(token);
        if (parsed) {
          entries.push({ category, value: parsed.value, count: parsed.count });
        }
      }
    }
  }
  return entries;
}

/**
 * Deterministically harvests exact technical identifiers from `text` (and optional
 * `carried` entries from a prior summary), ranks them by frequency then recency, and
 * allocates the character budget round-robin across categories.
 */
export function buildAnchorIndex(
  text: string,
  options: BuildAnchorIndexOptions = {},
): string {
  const budgetChars = Math.max(
    0,
    Math.floor(options.budgetChars ?? ANCHOR_INDEX_BUDGET_CHARS),
  );
  if (budgetChars <= ANCHOR_INDEX_HEADING.length) return "";

  interface RankedAnchor {
    readonly category: AnchorCategory;
    readonly value: string;
    count: number;
    recency: number;
  }

  const byKey = new Map<string, RankedAnchor>();
  const carried = options.carried ?? [];
  for (let i = 0; i < carried.length; i += 1) {
    const item = carried[i];
    if (!item || !item.value) continue;
    const value = item.category === "error" ? item.value.replace(/\s+/g, " ").trim() : item.value.trim();
    if (!value) continue;
    const count = Math.max(1, Math.floor(item.count || 1));
    const key = `${item.category}\0${value}`;
    const existing = byKey.get(key);
    if (existing) {
      existing.count += count;
      existing.recency = Math.max(existing.recency, -carried.length + i);
    } else {
      byKey.set(key, {
        category: item.category,
        value,
        count,
        recency: -carried.length + i,
      });
    }
  }

  if (text.length > 0) {
    for (const { category, regex } of ANCHOR_PATTERNS) {
      const re = new RegExp(regex.source, regex.flags);
      for (const match of text.matchAll(re)) {
        const raw = match[0];
        const value =
          category === "error"
            ? raw.replace(/\s+/g, " ").trim()
            : category === "branch" || category === "url"
              ? raw.trim().replace(/[.,;:]+$/, "")
              : raw.trim();
        if (!value) continue;
        const pos = match.index ?? 0;
        const key = `${category}\0${value}`;
        const existing = byKey.get(key);
        if (existing) {
          existing.count += 1;
          existing.recency = Math.max(existing.recency, pos);
        } else {
          byKey.set(key, { category, value, count: 1, recency: pos });
        }
      }
    }
  }

  if (byKey.size === 0) return "";

  const rankedBuckets = new Map<AnchorCategory, RankedAnchor[]>();
  for (const cat of ANCHOR_CATEGORY_ORDER) {
    rankedBuckets.set(cat, []);
  }
  for (const item of byKey.values()) {
    rankedBuckets.get(item.category)?.push(item);
  }
  for (const list of rankedBuckets.values()) {
    list.sort(
      (a, b) =>
        b.count - a.count ||
        b.recency - a.recency ||
        a.value.localeCompare(b.value),
    );
  }

  const selected = new Map<AnchorCategory, AnchorEntry[]>();
  for (const cat of ANCHOR_CATEGORY_ORDER) {
    selected.set(cat, []);
  }

  let bestFormatted = "";
  let round = 0;
  while (true) {
    let sawCandidate = false;
    let addedInRound = false;
    for (const cat of ANCHOR_CATEGORY_ORDER) {
      const list = rankedBuckets.get(cat);
      if (!list || round >= list.length) continue;
      sawCandidate = true;
      const candidate = list[round]!;
      const target = selected.get(cat)!;
      target.push({ category: candidate.category, value: candidate.value, count: candidate.count });
      const formatted = formatAnchorSection(selected);
      if (formatted.length <= budgetChars) {
        bestFormatted = formatted;
        addedInRound = true;
      } else {
        target.pop();
      }
    }
    if (!sawCandidate || !addedInRound) break;
    round += 1;
  }

  return bestFormatted;
}

/**
 * Strips any `<analysis>...</analysis>` drafting scratchpad and unwraps
 * `<summary>...</summary>` from an LLM compaction response so only the clean
 * structured handoff enters session context.
 */
export function stripCompactionAnalysisScratchpad(raw: string): string {
  if (!raw) return "";
  let cleaned = raw.replace(/<analysis\b[^>]*>[\s\S]*?<\/analysis>/gi, "");
  // Handle truncated unclosed `<analysis>` only if `<summary>` hasn't started after it.
  if (/<analysis\b[^>]*>/i.test(cleaned) && !/<summary\b[^>]*>/i.test(cleaned)) {
    cleaned = cleaned.replace(/<analysis\b[^>]*>[\s\S]*$/i, "");
  }
  const closedSummaryMatch = /<summary\b[^>]*>([\s\S]*?)<\/summary>/i.exec(cleaned);
  if (closedSummaryMatch?.[1] !== undefined && closedSummaryMatch[1].trim().length > 0) {
    cleaned = closedSummaryMatch[1];
  } else {
    const openSummaryMatch = /<summary\b[^>]*>([\s\S]*)$/i.exec(cleaned);
    if (openSummaryMatch?.[1] !== undefined && openSummaryMatch[1].trim().length > 0) {
      cleaned = openSummaryMatch[1];
    }
  }
  return cleaned.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Options for Tier-1 wire micro-compaction (`slimStaleToolResults`).
 */
export interface SlimStaleToolResultsOptions {
  /** Number of most-recent tool results to keep 100% verbatim (default: `6`). */
  readonly keepRecentToolResults?: number;
  /** Minimum character length before an older tool result is micro-compacted (default: `2400`). */
  readonly minCharsToSlim?: number;
}

/**
 * Result of `slimStaleToolResults()`.
 */
export interface SlimStaleToolResultsResult<T extends TokenEstimableMessage> {
  readonly messages: readonly T[];
  readonly slimmedCount: number;
  readonly savedChars: number;
}

function buildMicroCompactedToolDigest(text: string, toolLabel?: string): string {
  const head = text.slice(0, 360).trimEnd();
  const tail = text.slice(-220).trimStart();
  const tag = toolLabel ? ` (${toolLabel})` : "";
  return `${head}\n… [stale tool output${tag} micro-compacted from ${text.length} chars; re-read target if exact middle lines are needed] …\n${tail}`;
}

/**
 * Tier-1 Micro-Compaction: slims bulky stale tool results on transient outbound
 * wire messages while keeping the newest `keepRecentToolResults` intact and
 * leaving the durable JSONL session tree untouched.
 */
export function slimStaleToolResults<T extends TokenEstimableMessage>(
  messages: readonly T[],
  options: SlimStaleToolResultsOptions = {},
): SlimStaleToolResultsResult<T> {
  const keepRecent = Math.max(0, options.keepRecentToolResults ?? 6);
  const minChars = Math.max(640, options.minCharsToSlim ?? 2_400);

  const toolMsgIndices: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    if (!msg) continue;
    if (msg.role === "tool_result" || msg.content.some((p) => p.type === "tool_result")) {
      toolMsgIndices.push(i);
    }
  }

  if (toolMsgIndices.length <= keepRecent) {
    return { messages, slimmedCount: 0, savedChars: 0 };
  }

  const protectedSet = new Set(
    keepRecent > 0 ? toolMsgIndices.slice(-keepRecent) : [],
  );

  let slimmedCount = 0;
  let savedChars = 0;
  const nextMessages = messages.map((msg, idx) => {
    if (protectedSet.has(idx)) return msg;
    const isToolMsg =
      msg.role === "tool_result" || msg.content.some((p) => p.type === "tool_result");
    if (!isToolMsg) return msg;

    let msgChanged = false;
    const nextParts: MessageContentPart[] = msg.content.map((part) => {
      if (part.type === "text" && msg.role === "tool_result" && part.text.length >= minChars) {
        const digest = buildMicroCompactedToolDigest(part.text, msg.toolName);
        if (digest.length + 120 < part.text.length) {
          msgChanged = true;
          slimmedCount += 1;
          savedChars += part.text.length - digest.length;
          return { ...part, text: digest };
        }
      } else if (part.type === "tool_result") {
        if (typeof part.content === "string" && part.content.length >= minChars) {
          const digest = buildMicroCompactedToolDigest(part.content, part.toolName ?? msg.toolName);
          if (digest.length + 120 < part.content.length) {
            msgChanged = true;
            slimmedCount += 1;
            savedChars += part.content.length - digest.length;
            return { ...part, content: digest };
          }
        } else if (Array.isArray(part.content)) {
          let nestedChanged = false;
          const nextNested = part.content.map((sub) => {
            if (sub.type === "text" && sub.text.length >= minChars) {
              const digest = buildMicroCompactedToolDigest(
                sub.text,
                part.toolName ?? msg.toolName,
              );
              if (digest.length + 120 < sub.text.length) {
                nestedChanged = true;
                slimmedCount += 1;
                savedChars += sub.text.length - digest.length;
                return { ...sub, text: digest };
              }
            }
            return sub;
          });
          if (nestedChanged) {
            msgChanged = true;
            return { ...part, content: nextNested };
          }
        }
      }
      return part;
    });

    return msgChanged ? ({ ...msg, content: nextParts } as T) : msg;
  });

  return slimmedCount > 0
    ? { messages: nextMessages, slimmedCount, savedChars }
    : { messages, slimmedCount: 0, savedChars: 0 };
}

/**
 * Deterministic zero-LLM extractive summary builder useful as an offline fallback
 * or deterministic test summarizer. Preserves all user messages and prioritizes
 * the newest turns so iterative compactions never drop recent context.
 */
export function createExtractiveSummary(
  preparation: CompactionPreparation,
  maxChars = 16_000,
): string {
  const sections: string[] = [];

  if (preparation.previousSummary !== null && preparation.previousSummary.trim().length > 0) {
    const priorTrimmed = preparation.previousSummary.trim();
    const priorBudget = Math.max(800, Math.floor(maxChars * 0.45));
    const boundedPrior =
      priorTrimmed.length <= priorBudget
        ? priorTrimmed
        : `${priorTrimmed.slice(0, Math.floor(priorBudget * 0.4))}\n…\n${priorTrimmed.slice(-Math.floor(priorBudget * 0.55))}`;
    sections.push(`Prior summary:\n${boundedPrior}`);
  }

  const userPrompts: string[] = [];
  const lines: string[] = [];
  for (const entry of preparation.entriesToSummarize) {
    const digest = summarizeSingleMessage(entry);
    if (digest.length > 0) {
      lines.push(`- [${entry.role}] ${digest}`);
      if (entry.role === "user" && !isToolResultMessage(entry)) {
        userPrompts.push(`- ${digest}`);
      }
    }
  }

  if (userPrompts.length > 0) {
    sections.push(`User requests (${userPrompts.length}):\n${userPrompts.slice(-12).join("\n")}`);
  }

  if (lines.length > 0) {
    const header = `Compacted turns (${preparation.entriesToSummarize.length}):\n`;
    const usedSoFar = sections.join("\n\n").length + header.length + 16;
    const remainingBudget = Math.max(512, maxChars - usedSoFar);
    const fullTurns = lines.join("\n");
    if (fullTurns.length <= remainingBudget) {
      sections.push(`${header}${fullTurns}`);
    } else {
      const keptNewest: string[] = [];
      let acc = 0;
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        const line = lines[i]!;
        if (acc + line.length + 1 > remainingBudget && keptNewest.length > 0) break;
        keptNewest.push(line);
        acc += line.length + 1;
      }
      keptNewest.reverse();
      const omitted = lines.length - keptNewest.length;
      const prefix = omitted > 0 ? `- … (${omitted} earlier turn(s) condensed above)\n` : "";
      sections.push(`${header}${prefix}${keptNewest.join("\n")}`);
    }
  }

  if (preparation.customInstructions) {
    sections.push(`Compaction focus:\n${preparation.customInstructions}`);
  }

  const combined = sections.join("\n\n").trim();
  if (combined.length <= maxChars) {
    return combined;
  }
  return `${combined.slice(0, Math.max(1, maxChars - 1))}…`;
}

function computeUnsafeCutMask(messages: readonly MessageEntry[]): Uint8Array {
  const count = messages.length;
  const unsafe = new Uint8Array(count);
  const diff = new Int32Array(count + 1);
  const callIndexById = new Map<string, number>();

  for (let i = 0; i < count; i += 1) {
    const msg = messages[i];
    if (msg === undefined) {
      continue;
    }

    if (isToolResultMessage(msg)) {
      unsafe[i] = 1;
    }

    for (const callId of extractToolCallIds(msg)) {
      if (!callIndexById.has(callId)) {
        callIndexById.set(callId, i);
      }
    }

    for (const resultId of extractToolResultIds(msg)) {
      const callIdx = callIndexById.get(resultId);
      if (callIdx !== undefined && callIdx < i) {
        // Forbid every cut index k in (callIdx, i] so call and result stay on the same side.
        const start = callIdx + 1;
        const endExclusive = i + 1;
        diff[start] = (diff[start] ?? 0) + 1;
        diff[endExclusive] = (diff[endExclusive] ?? 0) - 1;
      }
    }
  }

  let activeSpanCount = 0;
  for (let i = 0; i < count; i += 1) {
    activeSpanCount += diff[i] ?? 0;
    if (activeSpanCount > 0) {
      unsafe[i] = 1;
    }
  }

  return unsafe;
}

function findNearestSafeBackward(unsafe: Uint8Array, startIdx: number): number {
  for (let c = startIdx; c >= 1; c -= 1) {
    if (unsafe[c] === 0) {
      return c;
    }
  }
  return -1;
}

function findNearestSafeForward(
  unsafe: Uint8Array,
  startIdx: number,
  maxIdx: number,
): number {
  for (let c = startIdx; c <= maxIdx; c += 1) {
    if (unsafe[c] === 0) {
      return c;
    }
  }
  return -1;
}

function findNearestSafeUserBackward(
  messages: readonly MessageEntry[],
  unsafe: Uint8Array,
  startIdx: number,
): number {
  for (let c = startIdx; c >= 1; c -= 1) {
    if (unsafe[c] === 0 && messages[c]?.role === "user") {
      return c;
    }
  }
  return -1;
}

function findNearestSafeUserForward(
  messages: readonly MessageEntry[],
  unsafe: Uint8Array,
  startIdx: number,
  maxIdx: number,
): number {
  for (let c = startIdx; c <= maxIdx; c += 1) {
    if (unsafe[c] === 0 && messages[c]?.role === "user") {
      return c;
    }
  }
  return -1;
}

function buildCutPointResult(
  activeMessages: readonly MessageEntry[],
  msgTokens: readonly number[],
  cutIndex: number,
  previousCompaction: CompactionEntry | null,
  prevSummaryTokens: number,
  tokensBefore: number,
): CompactionCutPoint {
  const entriesToSummarize = activeMessages.slice(0, cutIndex);
  const keptEntries = activeMessages.slice(cutIndex);
  let summarizedMsgTokens = 0;
  for (let i = 0; i < cutIndex; i += 1) {
    summarizedMsgTokens += msgTokens[i] ?? 0;
  }
  let keptTokens = 0;
  for (let i = cutIndex; i < activeMessages.length; i += 1) {
    keptTokens += msgTokens[i] ?? 0;
  }

  return {
    canCompact: true,
    firstKeptEntryId: keptEntries[0]?.id ?? null,
    cutIndex,
    entriesToSummarize,
    keptEntries,
    previousCompaction,
    summarizedTokens: prevSummaryTokens + summarizedMsgTokens,
    keptTokens,
    tokensBefore,
  };
}

const MAX_COMPACTION_THINKING_CHARS = 360;
const MAX_COMPACTION_TOOL_RESULT_CHARS = 4_000;

function truncateMiddleForTranscript(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const headLen = Math.floor(maxChars * 0.7);
  const tailLen = Math.max(120, maxChars - headLen - 48);
  return `${text.slice(0, headLen)} … [${text.length - headLen - tailLen} chars omitted] … ${text.slice(-tailLen)}`;
}

function formatCompactionTranscript(
  previousSummary: string | null,
  entries: readonly MessageEntry[],
  customInstructions?: string,
): string {
  const blocks: string[] = [];

  if (previousSummary !== null && previousSummary.trim().length > 0) {
    blocks.push(`<previous_summary>\n${previousSummary.trim()}\n</previous_summary>`);
  }

  const turnLines: string[] = [];
  for (const entry of entries) {
    const rendered = renderMessageForCompaction(entry, true);
    turnLines.push(`[${entry.role}] ${rendered}`);
  }

  if (turnLines.length > 0) {
    blocks.push(`<conversation_to_summarize>\n${turnLines.join("\n")}\n</conversation_to_summarize>`);
  }

  if (customInstructions && customInstructions.trim().length > 0) {
    blocks.push(`<compact_instructions>\n${customInstructions.trim()}\n</compact_instructions>`);
  }

  return blocks.join("\n\n");
}

function renderMessageForCompaction(entry: MessageEntry, budgetLargeParts = false): string {
  const pieces: string[] = [];

  for (const part of entry.content) {
    switch (part.type) {
      case "text":
        if (part.text.length > 0) {
          const textBody =
            budgetLargeParts && entry.role === "tool_result"
              ? truncateMiddleForTranscript(part.text, MAX_COMPACTION_TOOL_RESULT_CHARS)
              : part.text;
          pieces.push(textBody);
        }
        break;
      case "thinking":
        if (part.thinking.length > 0) {
          const thoughtBody = budgetLargeParts
            ? truncateMiddleForTranscript(part.thinking, MAX_COMPACTION_THINKING_CHARS)
            : part.thinking;
          pieces.push(`<thinking>${thoughtBody}</thinking>`);
        }
        break;
      case "image":
        pieces.push(`[image:${part.mimeType}]`);
        break;
      case "tool_call": {
        const argStr =
          typeof part.arguments === "string"
            ? part.arguments
            : JSON.stringify(part.arguments);
        pieces.push(`[tool_call ${part.name}(${argStr})]`);
        break;
      }
      case "tool_result": {
        const rawBody =
          typeof part.content === "string"
            ? part.content
            : part.content
                .map((sub) =>
                  sub.type === "text" ? sub.text : `[image:${sub.mimeType}]`,
                )
                .join(" ");
        const body = budgetLargeParts
          ? truncateMiddleForTranscript(rawBody, MAX_COMPACTION_TOOL_RESULT_CHARS)
          : rawBody;
        pieces.push(
          `[tool_result ${part.toolName ?? part.toolCallId}${part.isError ? " ERROR" : ""}: ${body}]`,
        );
        break;
      }
    }
  }

  if (entry.toolCalls !== undefined && entry.toolCalls.length > 0) {
    const inlineIds = new Set(
      entry.content
        .filter((p): p is Extract<MessageContentPart, { type: "tool_call" }> => p.type === "tool_call")
        .map((p) => p.id),
    );
    for (const tc of entry.toolCalls) {
      if (!inlineIds.has(tc.id)) {
        const argStr =
          typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments);
        pieces.push(`[tool_call ${tc.name}(${argStr})]`);
      }
    }
  }

  return pieces.join("\n");
}

function summarizeSingleMessage(entry: MessageEntry): string {
  const text = renderMessageForCompaction(entry).replace(/\s+/g, " ").trim();
  if (text.length <= 240) {
    return text;
  }
  return `${text.slice(0, 239)}…`;
}

function isTokenEstimableMessage(value: unknown): value is TokenEstimableMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "role" in value &&
    "content" in value &&
    Array.isArray((value as { content: unknown }).content)
  );
}

function estimateMessageTokens(message: TokenEstimableMessage): number {
  // An opaque-only assistant turn has no text or tool framing to estimate.
  if (message.role === "assistant" && !message.content.length && !message.toolCalls?.length) return 0;
  let total = MESSAGE_FRAMING_TOKENS;

  const inlineToolCallIds = new Set<string>();
  for (const part of message.content) {
    if (part.type === "tool_call") {
      inlineToolCallIds.add(part.id);
    }
    total += estimateContentPartTokens(part);
  }

  if (message.toolCalls !== undefined) {
    for (const tc of message.toolCalls) {
      if (inlineToolCallIds.has(tc.id)) {
        continue;
      }
      const argStr =
        typeof tc.arguments === "string" ? tc.arguments : JSON.stringify(tc.arguments);
      total += TOOL_FRAMING_TOKENS + estimateTextTokens(tc.name) + estimateTextTokens(argStr);
    }
  }

  if (message.toolName !== undefined && message.toolName.length > 0) {
    total += 2 + estimateTextTokens(message.toolName);
  }

  return total;
}

function estimateContentPartTokens(part: MessageContentPart): number {
  switch (part.type) {
    case "text":
      return estimateTextTokens(part.text);
    case "thinking":
      return 4 + estimateTextTokens(part.thinking);
    case "image":
      return part.detail === "low" ? IMAGE_TOKENS_LOW : IMAGE_TOKENS_HIGH;
    case "tool_call": {
      const argStr =
        typeof part.arguments === "string"
          ? part.arguments
          : JSON.stringify(part.arguments);
      return TOOL_FRAMING_TOKENS + estimateTextTokens(part.name) + estimateTextTokens(argStr);
    }
    case "tool_result": {
      let subtotal = TOOL_FRAMING_TOKENS;
      if (part.toolName !== undefined) {
        subtotal += estimateTextTokens(part.toolName);
      }
      if (typeof part.content === "string") {
        subtotal += estimateTextTokens(part.content);
      } else {
        for (const nested of part.content) {
          subtotal += estimateNestedToolResultPart(nested);
        }
      }
      return subtotal;
    }
  }
}

function estimateNestedToolResultPart(part: ToolResultNestedPart): number {
  if (part.type === "text") {
    return estimateTextTokens(part.text);
  }
  return part.detail === "low" ? IMAGE_TOKENS_LOW : IMAGE_TOKENS_HIGH;
}

function isCjkOrEastAsianCode(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x30ff) || // CJK punctuation, Hiragana, Katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Extension A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xff00 && code <= 0xffef) // Halfwidth and Fullwidth Forms
  );
}
