import { closeSync, constants, fdatasyncSync, openSync, writeFileSync } from "node:fs";
import { type FileHandle, mkdir, open, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  type BranchLabelEntry,
  type CompactionEntry,
  type CustomEntry,
  type MessageEntry,
  type ModelChangeEntry,
  type NewBranchLabelEntry,
  type NewCompactionEntry,
  type NewCustomEntry,
  type NewMessageEntry,
  type NewModelChangeEntry,
  type NewSessionEntry,
  type SessionEntry,
  type SessionHeader,
  SessionError,
  SessionSchemaError,
  createSessionHeader,
  generateEntryId,
  validateSessionEntry,
  validateSessionHeader,
} from "./schema.js";
import { ACTIVE_LEAF_RECORD, type BranchInfo, SessionTree, type SessionTreeNode } from "./tree.js";

/**
 * Structured warning emitted when crash recovery quarantines or skips corrupt JSONL data.
 */
export interface SessionRecoveryWarning {
  readonly code:
    | "TRUNCATED_TRAILING_LINE"
    | "MALFORMED_TRAILING_ENTRY"
    | "MALFORMED_MIDFILE_LINE"
    | "ORPHANED_ENTRY";
  /** 1-based line number in the JSONL file. */
  readonly lineNumber: number;
  /** Starting byte offset of the corrupt line in the file. */
  readonly byteOffset: number;
  /** Byte length of the corrupt line slice. */
  readonly byteLength: number;
  /** Short sanitized preview of the corrupt content (max 160 chars). */
  readonly rawSnippet: string;
  /** Human-readable explanation of the parse/validation error. */
  readonly reason: string;
  /** Path to the quarantine sidecar file if trailing corrupt bytes were quarantined on disk. */
  readonly quarantinedFilePath?: string;
}

/**
 * Callback invoked whenever crash-safe recovery detects corrupt or orphaned JSONL records.
 */
export type RecoveryWarningCallback = (warning: SessionRecoveryWarning) => void;

/**
 * Options for creating a new durable `SessionStore` on disk.
 */
export interface CreateSessionStoreOptions {
  /** Absolute or relative path to the `.jsonl` file. */
  readonly filePath: string;
  /** Working directory recorded in the session header. */
  readonly cwd: string;
  /** Optional explicit session ID (auto-generated if omitted). */
  readonly sessionId?: string;
  /** Optional ISO-8601 UTC creation timestamp. */
  readonly createdAt?: string;
  /** Optional human-readable session title. */
  readonly title?: string;
  /** Optional parent session ID when branching into a new file. */
  readonly parentSessionId?: string;
  /** Optional custom header metadata. */
  readonly metadata?: Record<string, unknown>;
  /** Whether to `fsync`/`datasync` every appended line to disk (default: `true`). */
  readonly fsync?: boolean;
  /** Allow overwriting an existing file at `filePath` (default: `false`). */
  readonly overwrite?: boolean;
}

/**
 * Options for creating an in-memory `SessionStore` (no disk writes).
 */
export interface InMemorySessionStoreOptions {
  readonly cwd: string;
  readonly sessionId?: string;
  readonly createdAt?: string;
  readonly title?: string;
  readonly parentSessionId?: string;
  readonly metadata?: Record<string, unknown>;
}

/**
 * Options for opening an existing `.jsonl` session file with crash-safe recovery.
 */
export interface OpenSessionStoreOptions {
  /** Whether to `fsync`/`datasync` subsequent appends (default: `true`). */
  readonly fsync?: boolean;
  /** Open without modifying disk (disables trailing repair & subsequent appends; default: `false`). */
  readonly readOnly?: boolean;
  /**
   * When a truncated/corrupt trailing line is detected on a writable store, truncate the file
   * back to the clean valid prefix so future appends remain valid JSONL (default: `true`).
   */
  readonly repairCorruptTail?: boolean;
  /**
   * When repairing a corrupt trailing line, preserve the quarantined bytes in a sidecar file
   * (`<filePath>.corrupt-<timestamp>.jsonl`) for forensic inspection (default: `true`).
   */
  readonly quarantineSidecar?: boolean;
  /** Structured warning callback invoked for each recovered corruption event. */
  readonly onRecoveryWarning?: RecoveryWarningCallback;
}

/**
 * Lightweight session file metadata returned by `listSessionFiles()`.
 */
export interface SessionFileSummary {
  readonly filePath: string;
  readonly sessionId: string;
  readonly cwd: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sizeBytes: number;
  readonly title?: string;
}

interface RawLineSlice {
  readonly lineNumber: number;
  readonly byteStart: number;
  readonly byteEnd: number;
  readonly text: string;
  readonly endedWithNewline: boolean;
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const LF_BYTE = 0x0a;
const CR_BYTE = 0x0d;
const MAX_SNIPPET_LEN = 160;
const IDLE_HANDLE_RELEASE_MS = 20;

/**
 * Crash-safe append-only JSONL session store backed by an in-memory `SessionTree`.
 *
 * Guarantees:
 * - UTF-8 LF (`\n`) atomic single-line appends with burst-coalesced `FileHandle` reuse
 *   and turn/flush/idle `datasync` durability.
 * - Serialized async write queue preventing interleaved bytes under concurrent appends.
 * - Crash-safe reload that quarantines truncated/corrupt trailing lines and recovers the
 *   entire valid prefix cleanly with structured warning callbacks.
 * - Automatic idle handle release and deterministic `flush()`/`close()` cleanup (Windows-safe).
 */
export class SessionStore {
  readonly #filePath: string | null;
  readonly #tree: SessionTree;
  readonly #fsync: boolean;
  readonly #readOnly: boolean;
  readonly #recoveryWarnings: SessionRecoveryWarning[];
  #needsLeadingNewline: boolean;
  #writeChain: Promise<void> = Promise.resolve();
  #pendingAppends = 0;
  #activeHandle: FileHandle | null = null;
  #pendingDatasync = false;
  #idleReleaseTimer: ReturnType<typeof setTimeout> | null = null;

  private constructor(params: {
    readonly filePath: string | null;
    readonly tree: SessionTree;
    readonly fsync: boolean;
    readonly readOnly: boolean;
    readonly recoveryWarnings: SessionRecoveryWarning[];
    readonly needsLeadingNewline: boolean;
  }) {
    this.#filePath = params.filePath;
    this.#tree = params.tree;
    this.#fsync = params.fsync;
    this.#readOnly = params.readOnly;
    this.#recoveryWarnings = params.recoveryWarnings;
    this.#needsLeadingNewline = params.needsLeadingNewline;
  }

  /**
   * Creates a new append-only JSONL session file on disk and writes the v1 header line.
   */
  static async create(options: CreateSessionStoreOptions): Promise<SessionStore> {
    const resolvedPath = path.resolve(options.filePath);
    const fsync = options.fsync ?? true;
    const header = createSessionHeader({
      cwd: options.cwd,
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      ...(options.createdAt !== undefined ? { createdAt: options.createdAt } : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.parentSessionId !== undefined
        ? { parentSessionId: options.parentSessionId }
        : {}),
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
    });

    await mkdir(path.dirname(resolvedPath), { recursive: true });
    const flag = options.overwrite === true ? "w" : "wx";
    const lineBuffer = encodeJsonLine(header);
    const handle = await open(resolvedPath, flag);
    try {
      await handle.write(lineBuffer, 0, lineBuffer.length);
      if (fsync) {
        await handle.datasync();
      }
    } finally {
      await handle.close();
    }

    return new SessionStore({
      filePath: resolvedPath,
      tree: new SessionTree({ header }),
      fsync,
      readOnly: false,
      recoveryWarnings: [],
      needsLeadingNewline: false,
    });
  }

  /**
   * Creates an ephemeral in-memory `SessionStore` with no disk I/O (useful for headless runs and tests).
   */
  static inMemory(options: InMemorySessionStoreOptions): SessionStore {
    const header = createSessionHeader({
      cwd: options.cwd,
      ...(options.sessionId !== undefined ? { sessionId: options.sessionId } : {}),
      ...(options.createdAt !== undefined ? { createdAt: options.createdAt } : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.parentSessionId !== undefined
        ? { parentSessionId: options.parentSessionId }
        : {}),
      ...(options.metadata !== undefined ? { metadata: options.metadata } : {}),
    });

    return new SessionStore({
      filePath: null,
      tree: new SessionTree({ header }),
      fsync: false,
      readOnly: false,
      recoveryWarnings: [],
      needsLeadingNewline: false,
    });
  }

  /**
   * Opens an existing `.jsonl` session file, recovering cleanly from any truncated or
   * corrupt trailing line left behind by an abrupt crash or power loss.
   */
  static async open(
    filePath: string,
    options: OpenSessionStoreOptions = {},
  ): Promise<SessionStore> {
    const resolvedPath = path.resolve(filePath);
    const fsync = options.fsync ?? true;
    const readOnly = options.readOnly ?? false;
    const repairCorruptTail = options.repairCorruptTail ?? true;
    const quarantineSidecar = options.quarantineSidecar ?? true;

    const rawBuffer = await readFile(resolvedPath);
    const slices = scanJsonlLines(rawBuffer);
    const nonEmptySlices = slices.filter((slice) => slice.text.trim().length > 0);

    const firstSlice = nonEmptySlices[0];
    if (firstSlice === undefined) {
      throw new SessionSchemaError(
        `Session file is empty and missing a session_header: ${resolvedPath}`,
      );
    }

    let headerJson: unknown;
    try {
      headerJson = JSON.parse(firstSlice.text);
    } catch (err) {
      throw new SessionSchemaError(
        `Corrupt session header JSON on line ${firstSlice.lineNumber}: ${formatErrorMessage(err)}`,
        { cause: err },
      );
    }
    const header = validateSessionHeader(headerJson);

    const tree = new SessionTree({ header });
    const warnings: SessionRecoveryWarning[] = [];
    let validPrefixByteEnd = firstSlice.byteEnd;
    let tailCorruptSlice: RawLineSlice | null = null;
    let tailCorruptWarningIndex = -1;

    for (let i = 1; i < nonEmptySlices.length; i += 1) {
      const slice = nonEmptySlices[i];
      if (slice === undefined) {
        continue;
      }
      const isLastNonEmpty = i === nonEmptySlices.length - 1;

      let parsed: unknown;
      try {
        parsed = JSON.parse(slice.text);
      } catch (err) {
        const warning: SessionRecoveryWarning = {
          code: isLastNonEmpty ? "TRUNCATED_TRAILING_LINE" : "MALFORMED_MIDFILE_LINE",
          lineNumber: slice.lineNumber,
          byteOffset: slice.byteStart,
          byteLength: slice.byteEnd - slice.byteStart,
          ...recoveryDetails(slice.text, err),
        };
        if (isLastNonEmpty) {
          tailCorruptSlice = slice;
          tailCorruptWarningIndex = warnings.length;
        }
        warnings.push(warning);
        continue;
      }

      let entry: SessionEntry;
      try {
        entry = validateSessionEntry(parsed);
      } catch (err) {
        const warning: SessionRecoveryWarning = {
          code: isLastNonEmpty ? "MALFORMED_TRAILING_ENTRY" : "MALFORMED_MIDFILE_LINE",
          lineNumber: slice.lineNumber,
          byteOffset: slice.byteStart,
          byteLength: slice.byteEnd - slice.byteStart,
          ...recoveryDetails(slice.text, err),
        };
        if (isLastNonEmpty) {
          tailCorruptSlice = slice;
          tailCorruptWarningIndex = warnings.length;
        }
        warnings.push(warning);
        continue;
      }

      try {
        tree.commitPreparedEntry(entry);
        validPrefixByteEnd = slice.byteEnd;
      } catch (err) {
        const warning: SessionRecoveryWarning = {
          code: isLastNonEmpty ? "MALFORMED_TRAILING_ENTRY" : "ORPHANED_ENTRY",
          lineNumber: slice.lineNumber,
          byteOffset: slice.byteStart,
          byteLength: slice.byteEnd - slice.byteStart,
          ...recoveryDetails(slice.text, err),
        };
        if (isLastNonEmpty) {
          tailCorruptSlice = slice;
          tailCorruptWarningIndex = warnings.length;
        }
        warnings.push(warning);
      }
    }

    let needsLeadingNewline = false;
    if (tailCorruptSlice !== null) {
      if (!readOnly && repairCorruptTail) {
        let quarantinedFilePath: string | undefined;
        if (quarantineSidecar) {
          const corruptBytes = rawBuffer.subarray(validPrefixByteEnd);
          quarantinedFilePath = `${resolvedPath}.corrupt-${generateEntryId()}.jsonl`;
          await writeFile(quarantinedFilePath, corruptBytes);
        }

        const handle = await open(resolvedPath, "r+");
        try {
          await handle.truncate(validPrefixByteEnd);
          if (
            validPrefixByteEnd > 0 &&
            rawBuffer[validPrefixByteEnd - 1] !== LF_BYTE
          ) {
            const lf = Buffer.from([LF_BYTE]);
            await handle.write(lf, 0, lf.length, validPrefixByteEnd);
          }
          if (fsync) {
            await handle.datasync();
          }
        } finally {
          await handle.close();
        }

        const existingWarning = warnings[tailCorruptWarningIndex];
        if (existingWarning !== undefined && quarantinedFilePath !== undefined) {
          warnings[tailCorruptWarningIndex] = {
            ...existingWarning,
            quarantinedFilePath,
          };
        }
      } else {
        // File was not repaired on disk; ensure any later write starts on a fresh line.
        needsLeadingNewline =
          rawBuffer.length > 0 && rawBuffer[rawBuffer.length - 1] !== LF_BYTE;
      }
    } else if (rawBuffer.length > 0 && rawBuffer[rawBuffer.length - 1] !== LF_BYTE) {
      // Valid final record lacked trailing LF (e.g. edited externally); prepend LF on next append.
      needsLeadingNewline = true;
    }

    if (options.onRecoveryWarning !== undefined) {
      for (const warning of warnings) {
        options.onRecoveryWarning(warning);
      }
    }

    return new SessionStore({
      filePath: resolvedPath,
      tree,
      fsync,
      readOnly,
      recoveryWarnings: warnings,
      needsLeadingNewline,
    });
  }

  /**
   * Returns the absolute file path of this store, or `null` for in-memory stores.
   */
  getFilePath(): string | null {
    return this.#filePath;
  }

  /**
   * Returns whether this store was opened read-only.
   */
  isReadOnly(): boolean {
    return this.#readOnly;
  }

  /**
   * Returns the underlying `SessionTree` (read/query access).
   * Note: Prefer `store.append(...)` over mutating the tree directly so disk stays in sync.
   */
  getSessionTree(): SessionTree {
    return this.#tree;
  }

  /**
   * Returns all structured recovery warnings collected when opening the file.
   */
  getRecoveryWarnings(): readonly SessionRecoveryWarning[] {
    return this.#recoveryWarnings.slice();
  }

  /**
   * Returns the session header.
   */
  getHeader(): SessionHeader {
    return this.#tree.getHeader();
  }

  /**
   * Returns the active leaf entry ID (`null` when empty or forked to root).
   */
  getLeafId(): string | null {
    return this.#tree.getLeafId();
  }

  /**
   * Looks up any entry by ID.
   */
  getEntry(entryId: string): SessionEntry | undefined {
    return this.#tree.getEntry(entryId);
  }

  /**
   * Returns all entries in append order across all branches.
   */
  getEntries(): readonly SessionEntry[] {
    return this.#tree.getEntries();
  }

  /**
   * Deterministically walks root-to-leaf for `leafId` (defaults to the active leaf).
   */
  getBranch(leafId?: string | null): SessionEntry[] {
    return this.#tree.getBranch(leafId);
  }

  /**
   * Persist an explicit selection before acknowledging the synchronous fork. The next
   * ordinary append advances the cursor naturally, including after a fork to root.
   */
  forkAt(entryId: string | null): string | null {
    // Read-only callers may still browse the tree privately.
    if (this.#filePath === null || this.#readOnly) return this.#tree.forkAt(entryId);
    if (this.#pendingAppends) {
      throw new SessionError("SESSION_BUSY", "Wait for pending session writes before forking.");
    }
    if (entryId === this.getLeafId()) return entryId;
    const selection = this.#tree.prepareEntry({
      kind: "custom", customType: ACTIVE_LEAF_RECORD, parentId: entryId, data: {},
    });
    // Never recreate a missing journal with only a cursor and no header.
    const fd = openSync(this.#filePath, constants.O_WRONLY | constants.O_APPEND);
    try {
      writeFileSync(fd, encodeJsonLine(selection, this.#needsLeadingNewline));
      this.#needsLeadingNewline = false;
      if (this.#fsync) fdatasyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return this.#tree.forkAt(entryId);
  }

  /**
   * Lists all leaf branches in the session.
   */
  listBranches(): BranchInfo[] {
    return this.#tree.listBranches();
  }

  /**
   * Returns the nested tree hierarchy for CLI `/tree` and Desktop branch explorers.
   */
  getTree(): SessionTreeNode[] {
    return this.#tree.getTree();
  }

  /**
   * Returns the bookmark label for an entry ID, if any.
   */
  getLabel(entryId: string): string | null {
    return this.#tree.getLabel(entryId);
  }

  /**
   * Atomically appends an entry to the JSONL file (UTF-8 LF, optional `fsync`) and
   * commits it to the in-memory `SessionTree`. Concurrent appends are serialized.
   */
  append(input: NewMessageEntry): Promise<MessageEntry>;
  append(input: NewCompactionEntry): Promise<CompactionEntry>;
  append(input: NewBranchLabelEntry): Promise<BranchLabelEntry>;
  append(input: NewModelChangeEntry): Promise<ModelChangeEntry>;
  append(input: NewCustomEntry): Promise<CustomEntry>;
  append(input: NewSessionEntry): Promise<SessionEntry>;
  async append(input: NewSessionEntry): Promise<SessionEntry> {
    if (this.#readOnly) {
      throw new SessionError(
        "SESSION_READ_ONLY",
        "Cannot append to a SessionStore opened in readOnly mode.",
      );
    }

    this.#pendingAppends++;
    const resultPromise = this.#writeChain.then(async (): Promise<SessionEntry> => {
      const prepared = this.#tree.prepareEntry(input);

      if (this.#filePath !== null) {
        this.#clearIdleReleaseTimer();
        const lineBuffer = encodeJsonLine(prepared, this.#needsLeadingNewline);
        let handle = this.#activeHandle;
        if (!handle) {
          handle = await open(this.#filePath, "a");
          this.#activeHandle = handle;
        }
        try {
          await handle.write(lineBuffer, 0, lineBuffer.length);
          if (this.#fsync) {
            this.#pendingDatasync = true;
          }
          this.#needsLeadingNewline = false;
          this.#scheduleIdleRelease();
        } catch (err) {
          this.#activeHandle = null;
          this.#pendingDatasync = false;
          await handle.close().catch(() => undefined);
          throw err;
        }
      }

      return this.#tree.commitPreparedEntry(prepared);
    }).finally(() => { this.#pendingAppends--; });

    // Keep the queue alive even if a single append rejects due to validation/IO error.
    this.#writeChain = resultPromise.then(
      () => undefined,
      () => undefined,
    );

    return resultPromise;
  }

  #clearIdleReleaseTimer(): void {
    if (this.#idleReleaseTimer !== null) {
      clearTimeout(this.#idleReleaseTimer);
      this.#idleReleaseTimer = null;
    }
  }

  #scheduleIdleRelease(): void {
    this.#clearIdleReleaseTimer();
    const timer = setTimeout(() => {
      this.#idleReleaseTimer = null;
      this.#enqueueHandleRelease();
    }, IDLE_HANDLE_RELEASE_MS);
    timer.unref();
    this.#idleReleaseTimer = timer;
  }

  #enqueueHandleRelease(): Promise<void> {
    const next = this.#writeChain.then(async () => {
      this.#clearIdleReleaseTimer();
      const handle = this.#activeHandle;
      this.#activeHandle = null;
      const shouldSync = this.#pendingDatasync;
      this.#pendingDatasync = false;
      if (!handle) return;
      try {
        if (shouldSync) {
          await handle.datasync();
        }
      } finally {
        await handle.close();
      }
    });
    this.#writeChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  /**
   * Convenience typed helper for appending a `message` entry.
   */
  appendMessage(input: Omit<NewMessageEntry, "kind">): Promise<MessageEntry> {
    return this.append({ ...input, kind: "message" });
  }

  /**
   * Convenience typed helper for appending a `compaction` entry.
   */
  appendCompaction(input: Omit<NewCompactionEntry, "kind">): Promise<CompactionEntry> {
    return this.append({ ...input, kind: "compaction" });
  }

  /**
   * Convenience typed helper for appending a `branch_label` entry.
   */
  appendBranchLabel(
    targetId: string,
    label: string | null,
    options?: { readonly parentId?: string | null; readonly timestamp?: number },
  ): Promise<BranchLabelEntry> {
    return this.append({
      kind: "branch_label",
      targetId,
      label,
      ...(options?.parentId !== undefined ? { parentId: options.parentId } : {}),
      ...(options?.timestamp !== undefined ? { timestamp: options.timestamp } : {}),
    });
  }

  /**
   * Convenience typed helper for appending a `model_change` entry.
   */
  appendModelChange(input: Omit<NewModelChangeEntry, "kind">): Promise<ModelChangeEntry> {
    return this.append({ ...input, kind: "model_change" });
  }

  /**
   * Convenience typed helper for appending a `custom` extension entry.
   */
  appendCustom(input: Omit<NewCustomEntry, "kind">): Promise<CustomEntry> {
    return this.append({ ...input, kind: "custom" });
  }

  /**
   * Waits for all queued writes to flush cleanly to disk and releases the pooled handle.
   */
  async flush(): Promise<void> {
    await this.#enqueueHandleRelease();
  }

  /**
   * Flushes pending appends, syncs durability if enabled, and closes any pooled OS handle.
   */
  async close(): Promise<void> {
    await this.#enqueueHandleRelease();
  }
}

/**
 * Lists valid `.jsonl` session files inside a directory, sorted newest-modified first.
 * Skips `.corrupt-*` quarantine sidecars and unreadable/non-session files safely.
 */
export async function listSessionFiles(directory: string): Promise<SessionFileSummary[]> {
  const resolvedDir = path.resolve(directory);
  let entries: string[];
  try {
    entries = await readdir(resolvedDir);
  } catch {
    return [];
  }

  const summaries: SessionFileSummary[] = [];
  for (const name of entries) {
    if (!name.endsWith(".jsonl") || name.includes(".corrupt-")) {
      continue;
    }
    const fullPath = path.join(resolvedDir, name);
    try {
      const info = await stat(fullPath);
      if (!info.isFile()) {
        continue;
      }
      const firstLine = await readFirstLineUtf8(fullPath);
      if (firstLine === null) {
        continue;
      }
      const header = validateSessionHeader(JSON.parse(firstLine));
      summaries.push({
        filePath: fullPath,
        sessionId: header.sessionId,
        cwd: header.cwd,
        createdAt: header.createdAt,
        updatedAt: info.mtime.toISOString(),
        sizeBytes: info.size,
        ...(header.title !== undefined ? { title: header.title } : {}),
      });
    } catch {
      // Skip non-session or unreadable files cleanly.
    }
  }

  summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return summaries;
}

function encodeJsonLine(record: SessionHeader | SessionEntry, leadingNewline = false): Buffer {
  const serialized = JSON.stringify(record);
  const prefix = leadingNewline ? "\n" : "";
  return Buffer.from(`${prefix}${serialized}\n`, "utf8");
}

function scanJsonlLines(buffer: Buffer): RawLineSlice[] {
  const slices: RawLineSlice[] = [];
  let offset = 0;

  // Strip optional UTF-8 BOM at byte 0.
  if (
    buffer.length >= UTF8_BOM.length &&
    buffer.subarray(0, UTF8_BOM.length).equals(UTF8_BOM)
  ) {
    offset = UTF8_BOM.length;
  }

  let lineStart = offset;
  let lineNumber = 1;

  for (let i = offset; i < buffer.length; i += 1) {
    if (buffer[i] === LF_BYTE) {
      const hasCr = i > lineStart && buffer[i - 1] === CR_BYTE;
      const contentEnd = hasCr ? i - 1 : i;
      slices.push({
        lineNumber,
        byteStart: lineStart,
        byteEnd: i + 1,
        text: buffer.subarray(lineStart, contentEnd).toString("utf8"),
        endedWithNewline: true,
      });
      lineStart = i + 1;
      lineNumber += 1;
    }
  }

  if (lineStart < buffer.length) {
    const contentEnd =
      buffer[buffer.length - 1] === CR_BYTE ? buffer.length - 1 : buffer.length;
    slices.push({
      lineNumber,
      byteStart: lineStart,
      byteEnd: buffer.length,
      text: buffer.subarray(lineStart, contentEnd).toString("utf8"),
      endedWithNewline: false,
    });
  }

  return slices;
}

async function readFirstLineUtf8(filePath: string): Promise<string | null> {
  const handle = await open(filePath, "r");
  try {
    const chunks: Buffer[] = [];
    const chunkSize = 4096;
    let position = 0;
    const maxHeaderBytes = 64 * 1024;

    while (position < maxHeaderBytes) {
      const buf = Buffer.allocUnsafe(chunkSize);
      const { bytesRead } = await handle.read(buf, 0, chunkSize, position);
      if (bytesRead === 0) {
        break;
      }
      const slice = buf.subarray(0, bytesRead);
      const lfIndex = slice.indexOf(LF_BYTE);
      if (lfIndex !== -1) {
        chunks.push(slice.subarray(0, lfIndex));
        break;
      }
      chunks.push(slice);
      position += bytesRead;
    }

    if (chunks.length === 0) {
      return null;
    }
    let full = Buffer.concat(chunks);
    if (full.length >= UTF8_BOM.length && full.subarray(0, 3).equals(UTF8_BOM)) {
      full = full.subarray(3);
    }
    if (full.length > 0 && full[full.length - 1] === CR_BYTE) {
      full = full.subarray(0, full.length - 1);
    }
    const text = full.toString("utf8").trim();
    return text.length > 0 ? text : null;
  } finally {
    await handle.close();
  }
}

function recoveryDetails(raw: string, err: unknown): Pick<SessionRecoveryWarning, "rawSnippet" | "reason"> {
  // JSON.parse diagnostics can quote the bad token, even far beyond the preview.
  if (raw.includes('"responsesReasoning"') || raw.includes('"encryptedContent"')) {
    return { rawSnippet: "[replay metadata omitted]", reason: "Invalid session record with replay metadata." };
  }
  return { rawSnippet: sanitizeSnippet(raw), reason: formatErrorMessage(err) };
}

function sanitizeSnippet(raw: string): string {
  const collapsed = raw.replace(/[\r\n]+/g, "\\n");
  if (collapsed.length <= MAX_SNIPPET_LEN) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_SNIPPET_LEN - 1)}…`;
}

function formatErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  return String(err);
}
