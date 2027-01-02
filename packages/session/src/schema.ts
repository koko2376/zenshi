import { createHash, randomBytes } from "node:crypto";

/**
 * Current append-only JSONL session file schema version.
 */
export const SESSION_SCHEMA_VERSION = 1 as const;

/**
 * Supported session schema versions.
 */
export type SessionSchemaVersion = typeof SESSION_SCHEMA_VERSION;

/**
 * Base error class for `@zenshi/session`.
 */
export class SessionError extends Error {
  readonly code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SessionError";
    this.code = code;
  }
}

/**
 * Raised when a session header or entry violates the v1 schema contract.
 */
export class SessionSchemaError extends SessionError {
  constructor(message: string, options?: ErrorOptions) {
    super("SESSION_SCHEMA_ERROR", message, options);
    this.name = "SessionSchemaError";
  }
}

/**
 * Raised when a referenced entry ID cannot be found in the session tree.
 */
export class SessionEntryNotFoundError extends SessionError {
  readonly entryId: string;

  constructor(entryId: string) {
    super("SESSION_ENTRY_NOT_FOUND", `Session entry not found: ${entryId}`);
    this.name = "SessionEntryNotFoundError";
    this.entryId = entryId;
  }
}

/**
 * Text content block inside a message or tool result.
 */
export interface TextContentPart {
  readonly type: "text";
  readonly text: string;
}

/**
 * Image content block (base64 payload or URI reference).
 */
export interface ImageContentPart {
  readonly type: "image";
  readonly mimeType: string;
  readonly data: string;
  readonly detail?: "low" | "high" | "auto";
}

/**
 * Reasoning / thinking content block with optional provider integrity signature.
 */
export interface ThinkingContentPart {
  readonly type: "thinking";
  readonly thinking: string;
  readonly signature?: string;
}

/** Provider replay metadata kept separate from visible thinking and message content. */
export interface ResponsesReasoningItem {
  readonly encryptedContent: string;
  readonly summary: readonly string[];
  readonly outputIndex: number;
  readonly id?: string;
}

export type ResponsesOutputSlot =
  | { readonly type: "message"; readonly textLength: number }
  | { readonly type: "function_call"; readonly callId: string }
  | { readonly type: "reasoning"; readonly outputIndex: number };

export interface ResponsesReasoningState {
  readonly scope: string;
  readonly items: readonly ResponsesReasoningItem[];
  readonly outputOrder?: readonly ResponsesOutputSlot[];
}

/**
 * Structured tool invocation record.
 */
export interface ToolCallRecord {
  readonly id: string;
  readonly name: string;
  readonly arguments: Record<string, unknown> | string;
  /** Opaque Gemini part metadata to replay with this function call. */
  readonly thoughtSignature?: string;
}

/**
 * Inline tool call content part.
 */
export interface ToolCallContentPart extends ToolCallRecord {
  readonly type: "tool_call";
}

/**
 * Allowed nested content parts inside a structured tool result part.
 */
export type ToolResultNestedPart = TextContentPart | ImageContentPart;

/**
 * Inline tool result content part.
 */
export interface ToolResultContentPart {
  readonly type: "tool_result";
  readonly toolCallId: string;
  readonly toolName?: string;
  readonly content: string | readonly ToolResultNestedPart[];
  readonly isError?: boolean;
}

/**
 * Discriminated union of all message content parts.
 */
export type MessageContentPart =
  | TextContentPart
  | ImageContentPart
  | ThinkingContentPart
  | ToolCallContentPart
  | ToolResultContentPart;

/**
 * Token accounting and cost telemetry attached to assistant message entries.
 */
export interface TokenUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
  readonly totalTokens?: number;
  readonly estimatedCostUsd?: number;
}

/**
 * First line of every `.jsonl` session file.
 */
export interface SessionHeader {
  readonly kind: "session_header";
  readonly schemaVersion: SessionSchemaVersion;
  readonly sessionId: string;
  readonly cwd: string;
  readonly createdAt: string;
  readonly title?: string;
  readonly parentSessionId?: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Common fields shared by every node in the append-only session tree.
 */
export interface SessionEntryBase {
  /** Short lexicographically sortable unique identifier. */
  readonly id: string;
  /** Parent entry ID, or `null` for direct root children under the session header. */
  readonly parentId: string | null;
  /** Creation epoch timestamp in milliseconds (metadata only; never injected into prompt prefixes). */
  readonly timestamp: number;
}

/**
 * Conversation message roles persisted in the session tree.
 */
export type MessageRole = "user" | "assistant" | "tool_result";

/**
 * Conversation turn entry (`user`, `assistant`, or `tool_result`).
 */
export interface MessageEntry extends SessionEntryBase {
  readonly kind: "message";
  readonly role: MessageRole;
  readonly content: readonly MessageContentPart[];
  /** IDs consumed together by this user message, for idempotent queue replay. */
  readonly queuedTurnIds?: readonly string[];
  /** Assistant-only. Omit from transcripts, summaries and display events. */
  readonly responsesReasoning?: ResponsesReasoningState;
  readonly toolCalls?: readonly ToolCallRecord[];
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly isError?: boolean;
  readonly usage?: TokenUsage;
  readonly model?: string;
  readonly stopReason?: string;
}

/**
 * Durable context compaction checkpoint appended to the session tree.
 */
export interface CompactionEntry extends SessionEntryBase {
  readonly kind: "compaction";
  readonly summary: string;
  /** Earliest entry on the active branch kept verbatim after compaction, or `null` if none kept prior to this node. */
  readonly firstKeptEntryId: string | null;
  /** Estimated active context tokens immediately prior to compaction. */
  readonly tokensBefore: number;
  /** Monotonic version counter for iterative summaries on a branch (1, 2, 3, ...). */
  readonly summaryVersion: number;
  /** SHA-256 hex digest of the preserved stable system/tool prefix (empty string if omitted). */
  readonly preservedPrefixHash: string;
  /** Optional estimated tokens remaining after compaction (summary + kept entries). */
  readonly tokensAfter?: number;
  /** Optional number of message entries summarized into this compaction. */
  readonly compactedEntryCount?: number;
  /** Optional ID of the preceding compaction folded into this iterative summary. */
  readonly previousCompactionId?: string | null;
  /** Optional structured summary metadata (e.g. modified files, open tasks). */
  readonly details?: Record<string, unknown>;
}

/**
 * Bookmark/label entry targeting any node in the session tree.
 */
export interface BranchLabelEntry extends SessionEntryBase {
  readonly kind: "branch_label";
  /** Entry ID receiving this bookmark label. */
  readonly targetId: string;
  /** Bookmark name, or `null` / empty string to clear an existing label. */
  readonly label: string | null;
}

/**
 * Records an active model or routing group transition on a branch.
 */
export interface ModelChangeEntry extends SessionEntryBase {
  readonly kind: "model_change";
  readonly model: string;
  readonly provider?: string;
  readonly routingGroup?: string;
  readonly reason?: string;
}

/**
 * Forward-compatible extension entry for plugins and skills without mutating core schema.
 */
export interface CustomEntry extends SessionEntryBase {
  readonly kind: "custom";
  readonly customType: string;
  readonly data: Record<string, unknown>;
}

/**
 * Discriminated union of all tree node entries.
 */
export type SessionEntry =
  | MessageEntry
  | CompactionEntry
  | BranchLabelEntry
  | ModelChangeEntry
  | CustomEntry;

/**
 * Union of every valid JSONL record (header or tree entry).
 */
export type SessionRecord = SessionHeader | SessionEntry;

/**
 * Entry kinds supported in the session tree.
 */
export type SessionEntryKind = SessionEntry["kind"];

/**
 * Helper type making `id`, `parentId`, and `timestamp` optional when appending new entries.
 */
export type EntryAppendInput<T extends SessionEntry> = Omit<
  T,
  "id" | "parentId" | "timestamp"
> & {
  readonly id?: string;
  readonly parentId?: string | null;
  readonly timestamp?: number;
};

export type NewMessageEntry = EntryAppendInput<MessageEntry>;
export type NewCompactionEntry = EntryAppendInput<CompactionEntry>;
export type NewBranchLabelEntry = EntryAppendInput<BranchLabelEntry>;
export type NewModelChangeEntry = EntryAppendInput<ModelChangeEntry>;
export type NewCustomEntry = EntryAppendInput<CustomEntry>;

/**
 * Input union accepted by `SessionTree.append` and `SessionStore.append`.
 */
export type NewSessionEntry =
  | NewMessageEntry
  | NewCompactionEntry
  | NewBranchLabelEntry
  | NewModelChangeEntry
  | NewCustomEntry;

const BASE36_TIME_LEN = 9;
const BASE36_SEQ_LEN = 2;
const BASE36_RAND_LEN = 4;
const MAX_SEQ_PER_MS = 36 * 36 - 1;
const RAND_SPACE = 36 ** BASE36_RAND_LEN; // 1,679,616

let lastIdTimestampMs = 0;
let sameMsSeq = 0;

/**
 * Generates a short (15-char), URL-safe, lexicographically time-sortable unique entry ID.
 * Monotonically ordered even across bursts within the same millisecond.
 */
export function generateEntryId(): string {
  let now = Date.now();
  if (now < lastIdTimestampMs) {
    now = lastIdTimestampMs;
  }
  if (now === lastIdTimestampMs) {
    sameMsSeq += 1;
    if (sameMsSeq > MAX_SEQ_PER_MS) {
      lastIdTimestampMs += 1;
      now = lastIdTimestampMs;
      sameMsSeq = 0;
    }
  } else {
    lastIdTimestampMs = now;
    sameMsSeq = 0;
  }

  const timePart = now.toString(36).padStart(BASE36_TIME_LEN, "0");
  const seqPart = sameMsSeq.toString(36).padStart(BASE36_SEQ_LEN, "0");
  const randVal = randomBytes(4).readUInt32BE(0) % RAND_SPACE;
  const randPart = randVal.toString(36).padStart(BASE36_RAND_LEN, "0");
  return `${timePart}${seqPart}${randPart}`;
}

/**
 * Generates a short sortable session identifier prefixed with `ses_`.
 */
export function generateSessionId(): string {
  return `ses_${generateEntryId()}`;
}

/**
 * Computes a deterministic SHA-256 hex hash over a UTF-8 prefix string
 * (or structured data canonically serialized).
 */
export function computePrefixHash(input: string | Record<string, unknown>): string {
  const payload = typeof input === "string" ? input : canonicalJsonStringify(input);
  return createHash("sha256").update(payload, "utf8").digest("hex");
}

/**
 * Produces a deterministic JSON string with sorted object keys so identical
 * structures always yield byte-identical output and identical hashes.
 */
export function canonicalJsonStringify(value: unknown): string {
  return JSON.stringify(sortValueForCanonicalJson(value));
}

function sortValueForCanonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sortValueForCanonicalJson(item));
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      const prop = value[key];
      if (prop !== undefined) {
        sorted[key] = sortValueForCanonicalJson(prop);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Extracts all unique tool call IDs emitted by a message entry
 * (from both `entry.toolCalls` and inline `tool_call` content parts).
 */
export function extractToolCallIds(entry: MessageEntry): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  if (entry.toolCalls !== undefined) {
    for (const tc of entry.toolCalls) {
      if (tc.id.length > 0 && !seen.has(tc.id)) {
        seen.add(tc.id);
        ids.push(tc.id);
      }
    }
  }

  for (const part of entry.content) {
    if (part.type === "tool_call" && part.id.length > 0 && !seen.has(part.id)) {
      seen.add(part.id);
      ids.push(part.id);
    }
  }

  return ids;
}

/**
 * Extracts all unique tool call IDs answered by a tool result message entry
 * (from both `entry.toolCallId` and inline `tool_result` content parts).
 */
export function extractToolResultIds(entry: MessageEntry): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  if (entry.toolCallId !== undefined && entry.toolCallId.length > 0) {
    seen.add(entry.toolCallId);
    ids.push(entry.toolCallId);
  }

  for (const part of entry.content) {
    if (
      part.type === "tool_result" &&
      part.toolCallId.length > 0 &&
      !seen.has(part.toolCallId)
    ) {
      seen.add(part.toolCallId);
      ids.push(part.toolCallId);
    }
  }

  return ids;
}

/**
 * Returns true if the message entry carries any tool result payload.
 */
export function isToolResultMessage(entry: MessageEntry): boolean {
  if (entry.role === "tool_result") {
    return true;
  }
  return entry.content.some((part) => part.type === "tool_result");
}

/**
 * Runtime type guard for plain JSON objects.
 */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeNumber(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0;
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === "string";
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function isOutputSlot(value: unknown): value is ResponsesOutputSlot {
  if (!isPlainObject(value)) return false;
  switch (value.type) {
    case "message": return isNonNegativeNumber(value.textLength) && Number.isSafeInteger(value.textLength);
    case "function_call": return isNonEmptyString(value.callId);
    case "reasoning": return isNonNegativeNumber(value.outputIndex) && Number.isSafeInteger(value.outputIndex);
    default: return false;
  }
}

function isResponsesReasoningState(value: unknown): value is ResponsesReasoningState {
  if (!isPlainObject(value) || !isNonEmptyString(value.scope) || !value.scope.trim()) return false;
  if (value.outputOrder !== undefined &&
      (!Array.isArray(value.outputOrder) || !value.outputOrder.every(isOutputSlot))) return false;
  return Array.isArray(value.items) && value.items.length > 0 && value.items.every((item: unknown) =>
    isPlainObject(item) &&
    isNonEmptyString(item.encryptedContent) && item.encryptedContent.trim().length > 0 &&
    isNonNegativeNumber(item.outputIndex) && Number.isSafeInteger(item.outputIndex) &&
    isOptionalString(item.id) &&
    Array.isArray(item.summary) && item.summary.every((text: unknown) => typeof text === "string"),
  );
}

function isToolCallRecord(value: unknown): value is ToolCallRecord {
  if (!isPlainObject(value)) {
    return false;
  }
  if (!isNonEmptyString(value["id"]) || !isNonEmptyString(value["name"])) {
    return false;
  }
  const args = value["arguments"];
  return isOptionalString(value["thoughtSignature"]) && (typeof args === "string" || isPlainObject(args));
}

function isToolResultNestedPart(value: unknown): value is ToolResultNestedPart {
  if (!isPlainObject(value)) {
    return false;
  }
  if (value["type"] === "text") {
    return typeof value["text"] === "string";
  }
  if (value["type"] === "image") {
    const detail = value["detail"];
    return (
      isNonEmptyString(value["mimeType"]) &&
      typeof value["data"] === "string" &&
      (detail === undefined ||
        detail === "low" ||
        detail === "high" ||
        detail === "auto")
    );
  }
  return false;
}

/**
 * Validates a single message content part at runtime.
 */
export function isMessageContentPart(value: unknown): value is MessageContentPart {
  if (!isPlainObject(value)) {
    return false;
  }
  const type = value["type"];
  switch (type) {
    case "text":
      return typeof value["text"] === "string";
    case "image": {
      const detail = value["detail"];
      return (
        isNonEmptyString(value["mimeType"]) &&
        typeof value["data"] === "string" &&
        (detail === undefined ||
          detail === "low" ||
          detail === "high" ||
          detail === "auto")
      );
    }
    case "thinking":
      return (
        typeof value["thinking"] === "string" &&
        isOptionalString(value["signature"])
      );
    case "tool_call":
      return isToolCallRecord(value);
    case "tool_result": {
      if (!isNonEmptyString(value["toolCallId"])) {
        return false;
      }
      if (!isOptionalString(value["toolName"]) || !isOptionalBoolean(value["isError"])) {
        return false;
      }
      const content = value["content"];
      if (typeof content === "string") {
        return true;
      }
      return Array.isArray(content) && content.every((p) => isToolResultNestedPart(p));
    }
    default:
      return false;
  }
}

function isTokenUsage(value: unknown): value is TokenUsage {
  if (!isPlainObject(value)) {
    return false;
  }
  if (
    !isNonNegativeNumber(value["inputTokens"]) ||
    !isNonNegativeNumber(value["outputTokens"])
  ) {
    return false;
  }
  const optionalNumericFields = [
    "cacheReadTokens",
    "cacheWriteTokens",
    "reasoningTokens",
    "totalTokens",
    "estimatedCostUsd",
  ] as const;
  for (const field of optionalNumericFields) {
    const val = value[field];
    if (val !== undefined && !isNonNegativeNumber(val)) {
      return false;
    }
  }
  return true;
}

/**
 * Validates a parsed JSON object as a v1 `SessionHeader`.
 */
export function validateSessionHeader(value: unknown): SessionHeader {
  if (!isPlainObject(value)) {
    throw new SessionSchemaError("Session header must be a JSON object.");
  }
  if (value["kind"] !== "session_header") {
    throw new SessionSchemaError(
      `Expected first record kind "session_header", received ${String(value["kind"])}.`,
    );
  }
  if (value["schemaVersion"] !== SESSION_SCHEMA_VERSION) {
    throw new SessionSchemaError(
      `Unsupported session schemaVersion: ${String(value["schemaVersion"])} (expected ${SESSION_SCHEMA_VERSION}).`,
    );
  }
  if (!isNonEmptyString(value["sessionId"])) {
    throw new SessionSchemaError("Session header missing non-empty sessionId.");
  }
  if (typeof value["cwd"] !== "string") {
    throw new SessionSchemaError("Session header missing string cwd.");
  }
  if (!isNonEmptyString(value["createdAt"])) {
    throw new SessionSchemaError("Session header missing non-empty createdAt.");
  }
  if (!isOptionalString(value["title"])) {
    throw new SessionSchemaError("Session header title must be a string if provided.");
  }
  if (!isOptionalString(value["parentSessionId"])) {
    throw new SessionSchemaError(
      "Session header parentSessionId must be a string if provided.",
    );
  }
  if (value["metadata"] !== undefined && !isPlainObject(value["metadata"])) {
    throw new SessionSchemaError("Session header metadata must be an object if provided.");
  }

  return value as unknown as SessionHeader;
}

/**
 * Validates a parsed JSON object as a v1 `SessionEntry`.
 */
export function validateSessionEntry(value: unknown): SessionEntry {
  if (!isPlainObject(value)) {
    throw new SessionSchemaError("Session entry must be a JSON object.");
  }
  if (!isNonEmptyString(value["id"])) {
    throw new SessionSchemaError("Session entry missing non-empty id.");
  }
  const parentId = value["parentId"];
  if (parentId !== null && !isNonEmptyString(parentId)) {
    throw new SessionSchemaError("Session entry parentId must be a non-empty string or null.");
  }
  if (!isFiniteNumber(value["timestamp"])) {
    throw new SessionSchemaError("Session entry missing finite numeric timestamp.");
  }

  const kind = value["kind"];
  switch (kind) {
    case "message": {
      const role = value["role"];
      if (role !== "user" && role !== "assistant" && role !== "tool_result") {
        throw new SessionSchemaError(`Invalid message role: ${String(role)}.`);
      }
      const content = value["content"];
      if (!Array.isArray(content) || !content.every((p) => isMessageContentPart(p))) {
        throw new SessionSchemaError("Message entry has invalid content array.");
      }
      if (value.responsesReasoning !== undefined &&
          (role !== "assistant" || !isResponsesReasoningState(value.responsesReasoning))) {
        throw new SessionSchemaError("Message entry has invalid assistant replay metadata.");
      }
      const toolCalls = value["toolCalls"];
      if (
        toolCalls !== undefined &&
        (!Array.isArray(toolCalls) || !toolCalls.every((tc) => isToolCallRecord(tc)))
      ) {
        throw new SessionSchemaError("Message entry has invalid toolCalls array.");
      }
      if (
        !isOptionalString(value["toolCallId"]) ||
        !isOptionalString(value["toolName"]) ||
        !isOptionalBoolean(value["isError"]) ||
        !isOptionalString(value["model"]) ||
        !isOptionalString(value["stopReason"])
      ) {
        throw new SessionSchemaError("Message entry has invalid optional metadata fields.");
      }
      if (value["usage"] !== undefined && !isTokenUsage(value["usage"])) {
        throw new SessionSchemaError("Message entry has invalid usage object.");
      }
      return value as unknown as MessageEntry;
    }

    case "compaction": {
      if (typeof value["summary"] !== "string") {
        throw new SessionSchemaError("Compaction entry missing string summary.");
      }
      const firstKept = value["firstKeptEntryId"];
      if (firstKept !== null && !isNonEmptyString(firstKept)) {
        throw new SessionSchemaError(
          "Compaction entry firstKeptEntryId must be a non-empty string or null.",
        );
      }
      if (!isNonNegativeNumber(value["tokensBefore"])) {
        throw new SessionSchemaError("Compaction entry tokensBefore must be a non-negative number.");
      }
      const version = value["summaryVersion"];
      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        throw new SessionSchemaError("Compaction entry summaryVersion must be a positive integer.");
      }
      if (typeof value["preservedPrefixHash"] !== "string") {
        throw new SessionSchemaError("Compaction entry missing string preservedPrefixHash.");
      }
      if (value["tokensAfter"] !== undefined && !isNonNegativeNumber(value["tokensAfter"])) {
        throw new SessionSchemaError("Compaction entry tokensAfter must be a non-negative number.");
      }
      if (
        value["compactedEntryCount"] !== undefined &&
        (typeof value["compactedEntryCount"] !== "number" ||
          !Number.isInteger(value["compactedEntryCount"]) ||
          value["compactedEntryCount"] < 0)
      ) {
        throw new SessionSchemaError(
          "Compaction entry compactedEntryCount must be a non-negative integer.",
        );
      }
      const prevCompaction = value["previousCompactionId"];
      if (
        prevCompaction !== undefined &&
        prevCompaction !== null &&
        !isNonEmptyString(prevCompaction)
      ) {
        throw new SessionSchemaError(
          "Compaction entry previousCompactionId must be a non-empty string or null.",
        );
      }
      if (value["details"] !== undefined && !isPlainObject(value["details"])) {
        throw new SessionSchemaError("Compaction entry details must be an object if provided.");
      }
      return value as unknown as CompactionEntry;
    }

    case "branch_label": {
      if (!isNonEmptyString(value["targetId"])) {
        throw new SessionSchemaError("Branch label entry missing non-empty targetId.");
      }
      const label = value["label"];
      if (label !== null && typeof label !== "string") {
        throw new SessionSchemaError("Branch label entry label must be a string or null.");
      }
      return value as unknown as BranchLabelEntry;
    }

    case "model_change": {
      if (!isNonEmptyString(value["model"])) {
        throw new SessionSchemaError("Model change entry missing non-empty model.");
      }
      if (
        !isOptionalString(value["provider"]) ||
        !isOptionalString(value["routingGroup"]) ||
        !isOptionalString(value["reason"])
      ) {
        throw new SessionSchemaError("Model change entry has invalid optional string fields.");
      }
      return value as unknown as ModelChangeEntry;
    }

    case "custom": {
      if (!isNonEmptyString(value["customType"])) {
        throw new SessionSchemaError("Custom entry missing non-empty customType.");
      }
      if (!isPlainObject(value["data"])) {
        throw new SessionSchemaError("Custom entry data must be a plain JSON object.");
      }
      return value as unknown as CustomEntry;
    }

    default:
      throw new SessionSchemaError(`Unknown session entry kind: ${String(kind)}.`);
  }
}

/**
 * Type guard checking whether a session record is a `SessionHeader`.
 */
export function isSessionHeader(record: SessionRecord): record is SessionHeader {
  return record.kind === "session_header";
}

/**
 * Type guard checking whether a session entry is a `MessageEntry`.
 */
export function isMessageEntry(entry: SessionEntry): entry is MessageEntry {
  return entry.kind === "message";
}

/**
 * Type guard checking whether a session entry is a `CompactionEntry`.
 */
export function isCompactionEntry(entry: SessionEntry): entry is CompactionEntry {
  return entry.kind === "compaction";
}

/**
 * Type guard checking whether a session entry is a `BranchLabelEntry`.
 */
export function isBranchLabelEntry(entry: SessionEntry): entry is BranchLabelEntry {
  return entry.kind === "branch_label";
}

/**
 * Type guard checking whether a session entry is a `ModelChangeEntry`.
 */
export function isModelChangeEntry(entry: SessionEntry): entry is ModelChangeEntry {
  return entry.kind === "model_change";
}

/**
 * Type guard checking whether a session entry is a `CustomEntry`.
 */
export function isCustomEntry(entry: SessionEntry): entry is CustomEntry {
  return entry.kind === "custom";
}

/**
 * Convenience helper to construct a `SessionHeader` with sensible defaults.
 */
export function createSessionHeader(options: {
  readonly cwd: string;
  readonly sessionId?: string;
  readonly createdAt?: string;
  readonly title?: string;
  readonly parentSessionId?: string;
  readonly metadata?: Record<string, unknown>;
}): SessionHeader {
  const header: SessionHeader = {
    kind: "session_header",
    schemaVersion: SESSION_SCHEMA_VERSION,
    sessionId: options.sessionId ?? generateSessionId(),
    cwd: options.cwd,
    createdAt: options.createdAt ?? new Date().toISOString(),
    ...(options.title !== undefined ? { title: options.title } : {}),
    ...(options.parentSessionId !== undefined
      ? { parentSessionId: options.parentSessionId }
      : {}),
    ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
  };
  return validateSessionHeader(header);
}
