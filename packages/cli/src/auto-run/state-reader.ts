import { existsSync } from "node:fs";
import Database from "better-sqlite3";
import { getSharedSqlitePath } from "../runtime/state-root.js";
import type { WorkflowSnapshot } from "./run-state.js";

export interface StateReader {
	readCollabForWorkspace(workspaceRoot: string): { collabId: string; status: string } | null;
	readBoundAgents(collabId: string): string[];
	readWorkflow(workflowId: string): WorkflowSnapshot | null;
}

const BUSY_RETRY_MS = 200;

function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isBusy(error: unknown): boolean {
	return (error as { code?: unknown } | null)?.code === "SQLITE_BUSY";
}

export function createStateReader(sqlitePath: string = getSharedSqlitePath()): StateReader {
	function attempt<T>(fn: (db: Database.Database) => T): T {
		const db = new Database(sqlitePath, { readonly: true, fileMustExist: true });
		try {
			db.pragma("busy_timeout = 2000");
			return fn(db);
		} finally {
			db.close();
		}
	}

	function read<T>(fallback: T, fn: (db: Database.Database) => T): T {
		if (!existsSync(sqlitePath)) return fallback;
		try {
			return attempt(fn);
		} catch (error) {
			if (!isBusy(error)) throw error;
		}
		sleepSync(BUSY_RETRY_MS);
		try {
			return attempt(fn);
		} catch (error) {
			if (isBusy(error)) return fallback;
			throw error;
		}
	}

	return {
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

		readWorkflow(workflowId) {
			return read<WorkflowSnapshot | null>(null, (db) => {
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
	};
}
