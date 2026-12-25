import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import Database from "better-sqlite3";
import { getSharedSqlitePath } from "../runtime/state-root.js";
import type { WorkflowSnapshot } from "./run-state.js";
import type { AutoRunAgent, RunEvent } from "./run-store.js";
import { withCommittedWal } from "./wal-overlay.js";

/** One agent's `session_binding` row: a new mount that binds replaces its session id and time. */
export interface BindingIdentity {
	state: string;
	sessionId: string | null;
	updatedAt: string;
}

export interface StateReader {
	readCollabForWorkspace(workspaceRoot: string): { collabId: string; status: string } | null;
	readBoundAgents(collabId: string): string[];
	readBinding(collabId: string, agent: AutoRunAgent): BindingIdentity | null;
	readWorkflow(workflowId: string): WorkflowSnapshot | null;
}

/**
 * Wraps a reader so a failed read reports the error and yields the "no data" value instead of
 * throwing: a poll loop then simply tries again on its next pass.
 */
export function tolerantReader(reader: StateReader, onError: (error: unknown) => void): StateReader {
	const guard = <T>(fallback: T, read: () => T): T => {
		try {
			return read();
		} catch (error) {
			onError(error);
			return fallback;
		}
	};
	return {
		readCollabForWorkspace: (workspaceRoot) =>
			guard(null, () => reader.readCollabForWorkspace(workspaceRoot)),
		readBoundAgents: (collabId) => guard([], () => reader.readBoundAgents(collabId)),
		readBinding: (collabId, agent) => guard(null, () => reader.readBinding(collabId, agent)),
		readWorkflow: (workflowId) => guard(null, () => reader.readWorkflow(workflowId)),
	};
}

export interface HandoffRow {
	handoffId: string;
	phaseName: string;
	round: number;
	step: string;
	sender: AutoRunAgent;
	target: AutoRunAgent;
	requestText: string;
	createdAt: string;
	handbackText: string | null;
	handedBackAt: string | null;
	verdict: string | null;
	verdictAt: string | null;
	phaseRunId: string | null;
	status: string;
	resolvedAt: string | null;
	lastActivityAt: string;
}

export interface PhaseRunRow {
	phaseRunId: string;
	phaseIndex: number;
	phaseName: string;
	startedAt: string;
	endedAt: string | null;
	outcome: string | null;
}

export type LifecycleName = "created" | "paused" | "resumed" | "halted" | "done" | "canceled";

export interface LifecycleRow {
	at: string;
	name: LifecycleName;
	reason: string | null;
	/** The identity of a halt (`run:<phaseRunId>` or `at:<time>`); null for every other row. */
	key: string | null;
	/** Only on a `resumed` row, and only when the resume was given one. */
	message?: string;
}

export interface WorkflowHistory {
	workflow: {
		createdAt: string;
		updatedAt: string;
		status: WorkflowSnapshot["status"];
		haltReason: string | null;
	};
	phaseRuns: PhaseRunRow[];
	lifecycle: LifecycleRow[];
	handoffs: HandoffRow[];
}

/** The time of the workflow's latest handback, or null when it has none; throws when the database stays busy. */
export interface HandbackReader {
	readLastHandbackAt(workflowId: string): string | null;
}

export interface TurnChangeReader {
	/** When the workflow's turn last changed: its newest handoff was created, or its newest handback arrived. */
	readLastTurnChangeAt(workflowId: string): string | null;
}

/** Kept apart from StateReader so callers that only poll status need not provide it. */
export interface WorkflowHistoryReader {
	readWorkflowHistory(workflowId: string, runEvents: RunEvent[]): WorkflowHistory | null;
}

export interface RecordedResume {
	at: string;
	/** When the pause it ended began; null when it ended a halt, as far as the database shows. */
	pausedAt: string | null;
}

export interface WorkflowFacts {
	openTurn: { agent: AutoRunAgent; round: number; since: string } | null;
	lastHandbackAt: Partial<Record<AutoRunAgent, string>>;
	/** Every resume the broker recorded, oldest first. */
	resumes: RecordedResume[];
}

/** Every method throws when the database stays busy after one retry, and returns null for a missing row or file. */
export interface RunFactsReader {
	readWorkflowStrict(workflowId: string): WorkflowSnapshot | null;
	readWorkflowFacts(workflowId: string): WorkflowFacts | null;
	readWorkflowHistoryStrict(workflowId: string, runEvents: RunEvent[]): WorkflowHistory | null;
}

export interface LifecycleSources {
	workflow: WorkflowHistory["workflow"];
	/** Source 1: the workflow's outbox rows, oldest first. */
	outbox: Array<{ eventName: string; at: string; message?: string; previousStatus?: string }>;
	/** Source 2: the run's events; only `workflow_status` events are used. */
	runEvents: RunEvent[];
	/** Source 3: phase runs that ended escalated, with their chain's terminal reason. */
	escalatedRuns: Array<{ phaseRunId: string; endedAt: string; reason: string | null }>;
}

const OUTBOX_NAMES: Record<string, LifecycleName> = {
	"workflow.created": "created",
	"workflow.paused": "paused",
	"workflow.resumed": "resumed",
	"workflow.canceled": "canceled",
	"workflow.done": "done",
};

const timeOf = (iso: string): number => Date.parse(iso);

/**
 * Merges the four lifecycle sources. Halts are de-duplicated by the identity of the transition
 * (their key), never by closeness in time: the outbox carries no halts and no natural completion,
 * and a resume clears the halt reason from the workflow row.
 */
export function buildLifecycle(sources: LifecycleSources): LifecycleRow[] {
	const { workflow } = sources;
	const fromOutbox: LifecycleRow[] = [];
	for (const row of sources.outbox) {
		const name = OUTBOX_NAMES[row.eventName];
		if (!name) continue;
		const message = name === "resumed" && row.message ? { message: row.message } : {};
		fromOutbox.push({ at: row.at, name, reason: null, key: null, ...message });
	}

	const halts = new Map<string, LifecycleRow>();
	const addHalt = (row: LifecycleRow & { key: string }): void => {
		const known = halts.get(row.key);
		if (!known) halts.set(row.key, row);
		else if (known.reason === null) known.reason = row.reason;
	};
	const fromEvents: LifecycleRow[] = [];
	for (const event of sources.runEvents) {
		if (event.type !== "workflow_status" || typeof event.statusAt !== "string") continue;
		const reason = typeof event.haltReason === "string" ? event.haltReason : null;
		if (event.status === "halted") {
			const phaseRunId = typeof event.phaseRunId === "string" ? event.phaseRunId : null;
			addHalt({
				at: event.statusAt,
				name: "halted",
				reason,
				key: phaseRunId ? `run:${phaseRunId}` : `at:${event.statusAt}`,
			});
		} else if (event.status === "done" || event.status === "canceled") {
			fromEvents.push({ at: event.statusAt, name: event.status, reason, key: null });
		}
	}
	for (const run of sources.escalatedRuns) {
		addHalt({ at: run.endedAt, name: "halted", reason: run.reason, key: `run:${run.phaseRunId}` });
	}

	const rows: LifecycleRow[] = [...fromOutbox, ...halts.values()];
	if (!fromOutbox.some((row) => row.name === "created")) {
		rows.push({ at: workflow.createdAt, name: "created", reason: null, key: null });
	}

	if (workflow.status === "halted") {
		const lastResume = Math.max(
			-Infinity,
			...fromOutbox.filter((row) => row.name === "resumed").map((row) => timeOf(row.at)),
		);
		const represented = [...halts.values()].some((row) => timeOf(row.at) > lastResume);
		if (!represented) {
			rows.push({
				at: workflow.updatedAt,
				name: "halted",
				reason: workflow.haltReason,
				key: `at:${workflow.updatedAt}`,
			});
		}
	}

	for (const name of ["done", "canceled"] as const) {
		const current: LifecycleRow[] =
			workflow.status === name
				? [{ at: workflow.updatedAt, name, reason: workflow.haltReason, key: null }]
				: [];
		const chosen = [...fromOutbox, ...fromEvents, ...current].find((row) => row.name === name);
		if (chosen && !rows.includes(chosen)) rows.push(chosen);
	}

	return rows
		.map((row, index) => ({ row, index }))
		.sort((a, b) => timeOf(a.row.at) - timeOf(b.row.at) || a.index - b.index)
		.map(({ row }) => row);
}

/** The workflow's outbox rows, oldest first. */
function readOutbox(
	db: Database.Database,
	collabId: string,
	workflowId: string,
): LifecycleSources["outbox"] {
	const rows = db
		.prepare(
			"SELECT event_name, payload_json, created_at FROM workflow_event_outbox WHERE collab_id = ? ORDER BY id",
		)
		.all(collabId) as Array<{ event_name: string; payload_json: string; created_at: string }>;
	return rows.flatMap((row) => {
		let payload: { workflowId?: unknown; message?: unknown; previousStatus?: unknown };
		try {
			payload = JSON.parse(row.payload_json) as typeof payload;
		} catch {
			return [];
		}
		const { message, previousStatus } = payload;
		if (payload.workflowId !== workflowId) return [];
		return [
			{
				eventName: row.event_name,
				at: row.created_at,
				...(typeof message === "string" ? { message } : {}),
				...(typeof previousStatus === "string" ? { previousStatus } : {}),
			},
		];
	});
}

/**
 * The outbox carries no halts. A resume says which status it replaced; one recorded before the
 * broker did so shows a halt only by an attempt that ended escalated after the pause.
 */
function recordedResumes(
	outbox: LifecycleSources["outbox"],
	escalatedAt: string[],
): RecordedResume[] {
	return outbox.flatMap((row, index) => {
		if (row.eventName !== "workflow.resumed") return [];
		const previous = outbox[index - 1];
		const pausedAt = previous?.eventName === "workflow.paused" ? previous.at : null;
		if (row.previousStatus !== undefined) {
			return [{ at: row.at, pausedAt: row.previousStatus === "halted" ? null : (pausedAt ?? row.at) }];
		}
		const halted =
			pausedAt !== null &&
			escalatedAt.some((at) => timeOf(at) >= timeOf(pausedAt) && timeOf(at) <= timeOf(row.at));
		return [{ at: row.at, pausedAt: halted ? null : pausedAt }];
	});
}

const BUSY_RETRY_MS = 200;

function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** SQLITE_BUSY, SQLITE_LOCKED and their extended codes (for example SQLITE_BUSY_SNAPSHOT). */
export function isBusy(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return (
		typeof code === "string" && (code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED"))
	);
}

/** Bytes 18 and 19 of the file header: 2 in a WAL database, 1 in one with a rollback journal. */
const JOURNAL_VERSION_AT = [18, 19] as const;

/** Changes with every write to the file; null when there is no such file. */
function fileIdentity(file: string): string | null {
	const stat = statSync(file, { bigint: true, throwIfNoEntry: false });
	return stat ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}` : null;
}

/**
 * True when a process has the database open in exclusive locking mode: it then keeps a `-wal` and no
 * `-shm`, as if the `-wal` had been left behind. The check asks for the same mode, so SQLite wants
 * the lock before anything else and creates no `-shm`. A read-only connection never gets that lock,
 * but the refusal is a busy error only when someone holds it.
 */
function isHeldExclusively(file: string): boolean {
	const db = new Database(file, { readonly: true, fileMustExist: true, timeout: 0 });
	try {
		db.pragma("locking_mode = EXCLUSIVE");
		db.prepare("SELECT name FROM sqlite_master LIMIT 1").get();
		return false;
	} catch (error) {
		return isBusy(error);
	} finally {
		db.close();
	}
}

/**
 * Serves a WAL database that no process has open from memory. SQLite creates `-wal` and `-shm`
 * beside such a file even for a read-only connection, which cannot delete them again. The file and
 * a `-wal` left beside it hold every committed change, so a copy of the two misses nothing.
 */
function createClosedDatabaseCopy(sqlitePath: string): () => Database.Database | null {
	let copy: { identity: string; db: Database.Database } | null = null;

	const load = (): typeof copy => {
		// SQLite keeps the `-wal` beside the file itself, not beside a symbolic link to it.
		const file = realpathSync(sqlitePath);
		const walFile = `${file}-wal`;
		/** Null when both files are there, which may mean that a process has the database open. */
		const identify = (): string | null => {
			const wal = fileIdentity(walFile);
			if (wal !== null && existsSync(`${file}-shm`)) return null;
			return `${fileIdentity(file)} ${wal}`;
		};
		const identity = identify();
		if (identity === null) return null;
		if (copy?.identity === identity) return copy;
		const hasWal = existsSync(walFile);
		if (hasWal && isHeldExclusively(file)) return null;
		const main = readFileSync(file);
		const wal = hasWal ? readFileSync(walFile) : Buffer.alloc(0);
		// A process that opened the database meanwhile may have changed the files under the read. It
		// creates the `-shm` before it writes, and removes both files when it closes the database.
		if (identify() !== identity) return null;
		const bytes = withCommittedWal(main, wal);
		if (!bytes || JOURNAL_VERSION_AT.some((offset) => bytes[offset] !== 2)) return null;
		// A database in memory has no WAL, and SQLite refuses to open one that says it does.
		for (const offset of JOURNAL_VERSION_AT) bytes[offset] = 1;
		return { identity, db: new Database(bytes, { readonly: true }) };
	};

	return () => {
		let next: typeof copy = null;
		try {
			next = load();
		} catch {
			// Opening the file itself reports what is wrong with it.
		}
		if (copy !== next) copy?.db.close();
		copy = next;
		return copy?.db ?? null;
	};
}

export function createStateReader(
	sqlitePath: string = getSharedSqlitePath(),
): StateReader & WorkflowHistoryReader & HandbackReader & TurnChangeReader & RunFactsReader {
	const closedDatabase = createClosedDatabaseCopy(sqlitePath);

	function attempt<T>(fn: (db: Database.Database) => T): T {
		const inMemory = closedDatabase();
		if (inMemory) return fn(inMemory);
		const db = new Database(sqlitePath, { readonly: true, fileMustExist: true });
		try {
			db.pragma("busy_timeout = 2000");
			return fn(db);
		} finally {
			db.close();
		}
	}

	/** Retries a busy database once; a second busy failure throws, so callers can tell it from absence. */
	function readStrict<T>(missing: T, fn: (db: Database.Database) => T): T {
		if (!existsSync(sqlitePath)) return missing;
		try {
			return attempt(fn);
		} catch (error) {
			if (!isBusy(error)) throw error;
		}
		sleepSync(BUSY_RETRY_MS);
		return attempt(fn);
	}

	function fallbackWhenBusy<T>(fallback: T, run: () => T): T {
		try {
			return run();
		} catch (error) {
			if (isBusy(error)) return fallback;
			throw error;
		}
	}

	/** Like `readStrict`, but a database that stays busy reads as `fallback`. */
	function read<T>(fallback: T, fn: (db: Database.Database) => T): T {
		return fallbackWhenBusy(fallback, () => readStrict(fallback, fn));
	}

	const reader: ReturnType<typeof createStateReader> = {
		readCollabForWorkspace(workspaceRoot) {
			return read<{ collabId: string; status: string } | null>(null, (db) => {
				const row = db
					.prepare(
						"SELECT collab_id, status FROM collab WHERE workspace_root = ? AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1",
					)
					.get(workspaceRoot) as { collab_id: string; status: string } | undefined;
				return row ? { collabId: row.collab_id, status: row.status } : null;
			});
		},

		readBoundAgents(collabId) {
			return read<string[]>([], (db) =>
				(
					db
						.prepare(
							"SELECT agent_type FROM session_binding WHERE collab_id = ? AND binding_state = 'bound' ORDER BY agent_type",
						)
						.all(collabId) as Array<{ agent_type: string }>
				).map((row) => row.agent_type),
			);
		},

		readBinding(collabId, agent) {
			return read<BindingIdentity | null>(null, (db) => {
				const row = db
					.prepare(
						"SELECT binding_state, active_session_id, updated_at FROM session_binding WHERE collab_id = ? AND agent_type = ?",
					)
					.get(collabId, agent) as
					| { binding_state: string; active_session_id: string | null; updated_at: string }
					| undefined;
				return row
					? { state: row.binding_state, sessionId: row.active_session_id, updatedAt: row.updated_at }
					: null;
			});
		},

		readWorkflow: (workflowId) =>
			fallbackWhenBusy(null, () => reader.readWorkflowStrict(workflowId)),

		readWorkflowStrict(workflowId) {
			return readStrict<WorkflowSnapshot | null>(null, (db) => {
				const workflow = db
					.prepare(
						"SELECT status, halt_reason, updated_at FROM workflows WHERE workflow_id = ?",
					)
					.get(workflowId) as
					| { status: string; halt_reason: string | null; updated_at: string }
					| undefined;
				if (!workflow) return null;
				const phase = db
					.prepare(
						`SELECT p.phase_run_id, p.phase_name, p.outcome, c.current_round
						 FROM workflow_phases p
						 LEFT JOIN relay_chains c ON c.chain_id = p.chain_id
						 WHERE p.workflow_id = ?
						 ORDER BY p.phase_index DESC, p.started_at DESC
						 LIMIT 1`,
					)
					.get(workflowId) as
					| {
							phase_run_id: string;
							phase_name: string;
							outcome: string | null;
							current_round: number | null;
					  }
					| undefined;
				return {
					status: workflow.status as WorkflowSnapshot["status"],
					haltReason: workflow.halt_reason,
					updatedAt: workflow.updated_at,
					phaseName: phase?.phase_name ?? null,
					round: phase?.current_round ?? null,
					latestPhaseRun: phase
						? { phaseRunId: phase.phase_run_id, outcome: phase.outcome }
						: null,
				};
			});
		},

		readLastHandbackAt(workflowId) {
			// The same handback time the timeline shows: resolution, else the last activity. A busy
			// database throws: the limit controller must not read "unavailable" as "no handback".
			return readStrict<string | null>(null, (db) => {
				const row = db
					.prepare(
						`SELECT MAX(COALESCE(resolved_at, last_activity_at)) AS at
						 FROM relay_handoff WHERE workflow_id = ? AND handback_text IS NOT NULL`,
					)
					.get(workflowId) as { at: string | null } | undefined;
				return row?.at ?? null;
			});
		},

		readLastTurnChangeAt(workflowId) {
			// A busy database throws: the permission controller must not read "unavailable" as "no turn".
			return readStrict<string | null>(null, (db) => {
				const row = db
					.prepare(
						`SELECT MAX(at) AS at FROM (
						   SELECT created_at AS at FROM relay_handoff WHERE workflow_id = ?
						   UNION ALL
						   SELECT COALESCE(resolved_at, last_activity_at) FROM relay_handoff
						   WHERE workflow_id = ? AND handback_text IS NOT NULL)`,
					)
					.get(workflowId, workflowId) as { at: string | null } | undefined;
				return row?.at ?? null;
			});
		},

		readWorkflowFacts(workflowId) {
			return readStrict<WorkflowFacts | null>(null, (db) => {
				const workflow = db
					.prepare("SELECT status, collab_id FROM workflows WHERE workflow_id = ?")
					.get(workflowId) as { status: string; collab_id: string } | undefined;
				if (!workflow) return null;
				const open =
					workflow.status === "done" || workflow.status === "canceled"
						? undefined
						: (db
								.prepare(
									`SELECT h.target_agent, h.round_number, h.created_at
									 FROM relay_handoff h
									 LEFT JOIN workflow_phases p ON p.phase_run_id = h.phase_run_id
									 WHERE h.workflow_id = ? AND h.status IN ('pending', 'deferred', 'accepted')
									   AND p.ended_at IS NULL
									 ORDER BY h.created_at DESC, h.rowid DESC
									 LIMIT 1`,
								)
								.get(workflowId) as
								| { target_agent: string; round_number: number | null; created_at: string }
								| undefined);
				const handbacks = db
					.prepare(
						`SELECT target_agent, MAX(COALESCE(resolved_at, last_activity_at)) AS at
						 FROM relay_handoff WHERE workflow_id = ? AND handback_text IS NOT NULL
						 GROUP BY target_agent`,
					)
					.all(workflowId) as Array<{ target_agent: string; at: string }>;
				const escalated = db
					.prepare(
						"SELECT ended_at FROM workflow_phases WHERE workflow_id = ? AND outcome = 'escalated' AND ended_at IS NOT NULL",
					)
					.all(workflowId) as Array<{ ended_at: string }>;
				return {
					openTurn: open
						? {
								agent: open.target_agent as AutoRunAgent,
								round: open.round_number ?? 1,
								since: open.created_at,
							}
						: null,
					lastHandbackAt: Object.fromEntries(handbacks.map((row) => [row.target_agent, row.at])),
					resumes: recordedResumes(
						readOutbox(db, workflow.collab_id, workflowId),
						escalated.map((row) => row.ended_at),
					),
				};
			});
		},

		readWorkflowHistory: (workflowId, runEvents) =>
			fallbackWhenBusy(null, () => reader.readWorkflowHistoryStrict(workflowId, runEvents)),

		readWorkflowHistoryStrict(workflowId, runEvents) {
			return readStrict<WorkflowHistory | null>(null, (db) => {
				const row = db
					.prepare(
						"SELECT collab_id, status, halt_reason, created_at, updated_at FROM workflows WHERE workflow_id = ?",
					)
					.get(workflowId) as
					| {
							collab_id: string;
							status: string;
							halt_reason: string | null;
							created_at: string;
							updated_at: string;
					  }
					| undefined;
				if (!row) return null;
				const workflow: WorkflowHistory["workflow"] = {
					createdAt: row.created_at,
					updatedAt: row.updated_at,
					status: row.status as WorkflowSnapshot["status"],
					haltReason: row.halt_reason,
				};

				const phases = db
					.prepare(
						`SELECT p.phase_run_id, p.phase_index, p.phase_name, p.started_at, p.ended_at, p.outcome,
						        c.status AS chain_status, c.terminal_reason
						 FROM workflow_phases p
						 LEFT JOIN relay_chains c ON c.chain_id = p.chain_id
						 WHERE p.workflow_id = ?
						 ORDER BY p.started_at, p.phase_index`,
					)
					.all(workflowId) as Array<{
					phase_run_id: string;
					phase_index: number;
					phase_name: string;
					started_at: string;
					ended_at: string | null;
					outcome: string | null;
					chain_status: string | null;
					terminal_reason: string | null;
				}>;

				const outbox = readOutbox(db, row.collab_id, workflowId);
				// The verdict comes from the handoff's own row, which is permanent. The evaluator
				// diagnostics are swept after 30 days, so they are only a fallback for a handoff whose
				// column is empty.
				const handoffs = db
					.prepare(
						`SELECT h.handoff_id, p.phase_name, h.round_number, h.handoff_step, h.sender_agent,
						        h.target_agent, h.request_text, h.created_at, h.handback_text, h.resolved_at,
						        h.last_activity_at, h.phase_run_id, h.status,
						        COALESCE(h.evaluator_verdict, v.verdict) AS verdict,
						        CASE WHEN h.evaluator_verdict IS NOT NULL THEN h.evaluator_evaluated_at
						             ELSE v.created_at END AS verdict_at
						 FROM relay_handoff h
						 LEFT JOIN workflow_phases p ON p.phase_run_id = h.phase_run_id
						 LEFT JOIN relay_evaluator_diagnostics v ON v.evaluator_id = (
						   SELECT d.evaluator_id FROM relay_evaluator_diagnostics d
						   WHERE d.handoff_id = h.handoff_id AND d.verdict IS NOT NULL
						   ORDER BY d.created_at DESC LIMIT 1
						 )
						 WHERE h.workflow_id = ?
						 ORDER BY h.created_at, h.rowid`,
					)
					.all(workflowId) as Array<{
					handoff_id: string;
					phase_name: string | null;
					round_number: number | null;
					handoff_step: string | null;
					sender_agent: string;
					target_agent: string;
					request_text: string;
					created_at: string;
					handback_text: string | null;
					resolved_at: string | null;
					last_activity_at: string;
					phase_run_id: string | null;
					status: string;
					verdict: string | null;
					verdict_at: string | null;
				}>;

				return {
					workflow,
					phaseRuns: phases.map((phase) => ({
						phaseRunId: phase.phase_run_id,
						phaseIndex: phase.phase_index,
						phaseName: phase.phase_name,
						startedAt: phase.started_at,
						endedAt: phase.ended_at,
						outcome: phase.outcome,
					})),
					lifecycle: buildLifecycle({
						workflow,
						outbox,
						runEvents,
						escalatedRuns: phases
							.filter(
								(phase) =>
									phase.outcome === "escalated" &&
									phase.chain_status === "escalated" &&
									phase.ended_at !== null,
							)
							.map((phase) => ({
								phaseRunId: phase.phase_run_id,
								endedAt: phase.ended_at!,
								reason: phase.terminal_reason,
							})),
					}),
					handoffs: handoffs.map((handoff) => ({
						handoffId: handoff.handoff_id,
						phaseName: handoff.phase_name ?? "",
						round: handoff.round_number ?? 1,
						step: handoff.handoff_step ?? "",
						sender: handoff.sender_agent as AutoRunAgent,
						target: handoff.target_agent as AutoRunAgent,
						requestText: handoff.request_text,
						createdAt: handoff.created_at,
						handbackText: handoff.handback_text,
						handedBackAt:
							handoff.handback_text === null
								? null
								: (handoff.resolved_at ?? handoff.last_activity_at),
						verdict: handoff.verdict,
						verdictAt: handoff.verdict_at,
						phaseRunId: handoff.phase_run_id,
						status: handoff.status,
						resolvedAt: handoff.resolved_at,
						lastActivityAt: handoff.last_activity_at,
					})),
				};
			});
		},
	};
	return reader;
}
