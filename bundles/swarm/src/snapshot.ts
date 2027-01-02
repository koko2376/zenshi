import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteUtf8, withPathQueue } from "./fs-utils.js";
import { MemberRosterStore, validateWorkerName, type SwarmMemberRecord } from "./members.js";
import { PlanStateStore } from "./plan-state.js";

export interface Assignment {
  readonly order: number;
  readonly target: string;
  readonly brief: string;
  readonly caller: string;
  readonly candidates: readonly string[];
  readonly continuation?: boolean;
}

export interface SavedWorker {
  readonly name: string;
  readonly brief: string;
  /** Absent when the brief has already been posted to the board. */
  readonly assignment?: Assignment;
  /** A previously frozen brief waiting to reacquire a worker slot. */
  readonly resuming?: boolean;
}

/** Dispatch state only. The roster, plan, board and worker histories remain separate files. */
export interface SwarmRuntimeSnapshot {
  readonly schemaVersion: 1;
  readonly sessionId: string;
  readonly paused: boolean;
  /** The queue was explicitly abandoned. Keep the roster for history and new assignments. */
  readonly discarded?: boolean;
  readonly pausedWorkers: readonly string[];
  readonly blocked: readonly string[];
  /** Pre-dispatch failures only. Never infer this from worker-authored board text. */
  readonly routeFailures?: readonly { readonly name: string; readonly model: string }[];
  readonly frozen: readonly SavedWorker[];
  readonly reservations: readonly SavedWorker[];
  readonly pending: readonly Assignment[];
  readonly pendingCount: number;
  readonly nextAssignmentOrder: number;
  readonly seenAssignments: readonly string[];
}

export interface ForkSwarmSnapshotOptions {
  readonly sourceDir: string;
  readonly targetDir: string;
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
  readonly targetCwd?: string;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function validTask(task: Assignment): boolean {
  return !!task && Number.isSafeInteger(task.order) && task.order >= 0 &&
    typeof task.target === "string" && typeof task.caller === "string" &&
    typeof task.brief === "string" && !!task.brief.trim() && strings(task.candidates) &&
    task.candidates.length > 0 && (task.continuation === undefined || typeof task.continuation === "boolean");
}

function validWorker(worker: SavedWorker): boolean {
  return !!worker && typeof worker.name === "string" && typeof worker.brief === "string" &&
    (worker.resuming === undefined || typeof worker.resuming === "boolean") &&
    (worker.assignment === undefined || (validTask(worker.assignment) && worker.assignment.brief === worker.brief &&
      worker.assignment.candidates.includes(worker.name)));
}

function checkSnapshot(raw: SwarmRuntimeSnapshot, sessionId: string): void {
  if (!raw || raw.schemaVersion !== 1 || raw.sessionId !== sessionId || typeof raw.paused !== "boolean" ||
      !strings(raw.pausedWorkers) || !strings(raw.blocked) || !strings(raw.seenAssignments) ||
      (raw.routeFailures !== undefined && (!Array.isArray(raw.routeFailures) || raw.routeFailures.some((failure) =>
        !failure || typeof failure.name !== "string" || typeof failure.model !== "string"))) ||
      !Number.isSafeInteger(raw.nextAssignmentOrder) || raw.nextAssignmentOrder < 0 ||
      !Array.isArray(raw.pending) || !raw.pending.every(validTask) ||
      !Array.isArray(raw.reservations) || !raw.reservations.every(validWorker) ||
      !Array.isArray(raw.frozen) || !raw.frozen.every(validWorker) ||
      new Set([...raw.frozen, ...raw.reservations].map((run) => run.name)).size !== raw.frozen.length + raw.reservations.length) {
    throw new Error("Invalid swarm runtime snapshot or mismatched session owner.");
  }
}

export function saveRuntimeSnapshot(dir: string, snapshot: SwarmRuntimeSnapshot): Promise<void> {
  const file = path.join(dir, "runtime.json");
  const data = `${JSON.stringify(snapshot)}\n`;
  return withPathQueue(file, () => atomicWriteUtf8(file, data));
}

async function statIfPresent(file: string) {
  return fs.lstat(file).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "ENOENT") throw err;
    return undefined;
  });
}

/** Recover without dispatch. In-flight work can only acquire a new executor on explicit resume. */
export async function loadRuntimeSnapshot(
  dir: string, sessionId: string, members: readonly SwarmMemberRecord[],
): Promise<SwarmRuntimeSnapshot> {
  const file = path.join(dir, "runtime.json");
  const saved = await withPathQueue(file, async () => {
    const stat = await statIfPresent(file);
    if (!stat) return undefined;
    if (!stat.isFile()) throw new Error("Invalid swarm runtime file.");
    const raw: SwarmRuntimeSnapshot = JSON.parse(await fs.readFile(file, "utf8"));
    checkSnapshot(raw, sessionId);
    return raw;
  });
  const workers = members.filter((m) => m.name !== "coordinator" && m.state !== "killed");
  const names = new Set(workers.map((m) => m.name));
  const live = (name: string) => names.has(name);
  const frozen = saved ? saved.frozen.filter((run) => live(run.name)) : workers
    .filter((m) => (m.state === "working" || m.state === "frozen") && m.brief)
    .map((m) => ({ name: m.name, brief: m.brief! }));
  const reservations = saved?.reservations.filter((run) => live(run.name)) ?? [];
  const pending = saved?.pending.filter((task) => task.candidates.some(live)) ?? [];
  const pendingCount = reservations.length + pending.length;
  return {
    schemaVersion: 1, sessionId, frozen, reservations, pending, pendingCount,
    paused: !!saved?.paused || frozen.length > 0 || pendingCount > 0,
    ...(saved?.discarded === true && !saved.paused && !frozen.length && !pendingCount ? { discarded: true } : {}),
    pausedWorkers: saved?.pausedWorkers.filter(live) ?? [],
    blocked: saved?.blocked.filter(live) ?? [],
    ...(saved?.routeFailures?.length && !saved.discarded ? {
      routeFailures: saved.routeFailures.filter(({ name }) => live(name) && saved.blocked.includes(name)),
    } : {}),
    nextAssignmentOrder: saved?.nextAssignmentOrder ?? 0,
    seenAssignments: saved?.seenAssignments ?? [],
  };
}

// The live writer can be in another process. Reject a copy that straddles a
// replacement or append instead of combining two different dispatch revisions.
async function revision(files: readonly string[]): Promise<string> {
  return JSON.stringify(await Promise.all(files.map(async (file) => {
    const stat = await statIfPresent(file);
    return stat && [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs];
  })));
}

async function copyHistories(sourceDir: string, targetDir: string, members: readonly SwarmMemberRecord[]) {
  const workers = path.join(sourceDir, "workers");
  if (!(await statIfPresent(workers))?.isDirectory()) return;
  const to = path.join(targetDir, "workers");
  for (const member of members) {
    if (member.name === "coordinator" || member.state === "killed") continue;
    const file = `${createHash("sha256").update(member.name).digest("hex")}.json`;
    const from = path.join(workers, file);
    if ((await statIfPresent(from))?.isFile()) {
      await fs.mkdir(to, { recursive: true });
      await fs.copyFile(from, path.join(to, file));
    }
  }
}

/** Publish only a complete session. Never copy a live checkout, process or unrelated project files. */
export async function forkSwarmSnapshot(options: ForkSwarmSnapshotOptions): Promise<boolean> {
  const { sourceDir, targetDir, sourceSessionId, targetSessionId } = options;
  if (!sourceSessionId.trim() || !targetSessionId.trim() || !path.relative(sourceDir, targetDir)) {
    throw new Error("Swarm snapshot requires session owners and distinct directories.");
  }
  if (!(await statIfPresent(sourceDir))?.isDirectory()) return false;
  const sourceFiles = ["members.json", "plan.json", "board.jsonl", "runtime.json", "workers"]
    .map((file) => path.join(sourceDir, file));
  const before = await revision(sourceFiles);
  const rosterStore = new MemberRosterStore(path.join(sourceDir, "members.json"));
  if (!(await statIfPresent(rosterStore.filePath))?.isFile()) return false;
  const roster = await rosterStore.load();
  if (!roster.sessionId) return false;
  if (roster.sessionId !== sourceSessionId) throw new Error("Swarm roster belongs to a different session.");
  const planStore = new PlanStateStore(path.join(sourceDir, "plan.json"));
  const board = path.join(sourceDir, "board.jsonl");
  for (const file of [planStore.filePath, board]) {
    const stat = await statIfPresent(file);
    if (stat && !stat.isFile()) throw new Error("Invalid swarm snapshot source file.");
  }
  const plan = await planStore.load();
  if (plan.sessionId && plan.sessionId !== sourceSessionId) throw new Error("Swarm plan belongs to a different session.");
  const records = Object.values(roster.members);
  const runtime = await loadRuntimeSnapshot(sourceDir, sourceSessionId, records);
  const frozen = new Map(runtime.frozen.map((run) => [run.name, run.brief]));
  const members = records.map((record) => {
    if (record.name !== "coordinator") validateWorkerName(record.name);
    const { branchName: _branch, waitSince: _wait, ...member } = record;
    const brief = frozen.get(member.name);
    return {
      ...member,
      workspacePath: member.workspaceMode !== "inherit" ? "" :
        options.targetCwd ? path.resolve(options.targetCwd) : member.workspacePath,
      ...(brief !== undefined ? { state: "frozen", brief } :
        member.state === "working" || member.state === "frozen" ? { state: "waiting" } : {}),
    };
  });
  return withPathQueue(targetDir, async () => {
    if (await statIfPresent(targetDir)) throw new Error("Swarm snapshot destination already exists.");
    if ((await statIfPresent(path.dirname(targetDir)))?.isSymbolicLink()) throw new Error("Invalid swarm snapshot destination.");
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    const staging = await fs.mkdtemp(path.join(path.dirname(targetDir), ".swarm-fork-"));
    try {
      const sessionId = targetSessionId;
      const updatedAt = new Date().toISOString();
      await fs.writeFile(path.join(staging, "members.json"), `${JSON.stringify({
        ...roster, sessionId, updatedAt, members: Object.fromEntries(members.map((m) => [m.name, m])),
      }, null, 2)}\n`);
      await fs.writeFile(path.join(staging, "plan.json"), `${JSON.stringify({ ...plan, sessionId, updatedAt }, null, 2)}\n`);
      await saveRuntimeSnapshot(staging, { ...runtime, sessionId });
      await withPathQueue(board, async () => {
        const dest = path.join(staging, "board.jsonl");
        if (await statIfPresent(board)) await fs.copyFile(board, dest);
        else await fs.writeFile(dest, "");
      });
      await copyHistories(sourceDir, staging, records);
      if (before !== await revision(sourceFiles)) {
        throw new Error("Swarm changed while copying the snapshot. Try again.");
      }
      await fs.rename(staging, targetDir);
      return true;
    } catch (err) {
      await fs.rm(staging, { recursive: true, force: true });
      throw err;
    }
  });
}
