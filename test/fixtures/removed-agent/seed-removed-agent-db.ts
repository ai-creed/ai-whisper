import { mkdirSync } from "node:fs";
import path from "node:path";
import { createBrokerRuntime, getWorkflowDefinition, openDatabase } from "@ai-whisper/broker";
import { runWorkflowStart } from "../../../packages/cli/src/commands/workflow/start.ts";

export const LETTERS = ["a", "b", "c", "d", "e", "f"] as const;
export type Letter = (typeof LETTERS)[number];

export const SEED_T0 = "2026-04-21T00:00:00.000Z";

export interface SeededRemovedAgentDb {
	/** Workflow id per fixture letter. */
	ids: Record<Letter, string>;
	/** Collab id per fixture letter (one workflow per collab). */
	collabs: Record<Letter, string>;
	/** Rows the v9 migration must delete. */
	removed: { sessionIds: string[]; claimIds: string[] };
	/** Valid rows seeded next to the removed ones in collab (a). */
	kept: { sessionId: string; claimId: string };
}

const EZIO_IMPLEMENTER = JSON.stringify({ implementer: "ezio", reviewer: "codex" });
const EZIO_REVIEWER = JSON.stringify({ implementer: "claude", reviewer: "ezio" });

/**
 * A v8 broker database as an ezio-era install would leave it: six SDD
 * workflows built through a real broker runtime, then rewritten with raw SQL
 * so (a)–(e) bind a role to ezio, plus ezio session, binding and claim rows.
 *
 * (a) running, ezio implementer, open phase run + pending handoff
 * (b) running, ezio reviewer, current phase = plan-execution (no reviewer role)
 * (c) paused, ezio role
 * (d) halted "old reason", ezio role
 * (e) done, ezio role
 * (f) running, claude/codex (control)
 */
export async function seedRemovedAgentDb(sqlitePath: string): Promise<SeededRemovedAgentDb> {
	const root = path.dirname(sqlitePath);
	const ids = {} as Record<Letter, string>;
	const collabs = {} as Record<Letter, string>;

	const broker = createBrokerRuntime({ sqlitePath, port: 4321, runWorkflowDriver: true });
	try {
		for (const letter of LETTERS) {
			const collabId = `collab_rm_${letter}`;
			const workspaceRoot = path.join(root, `ws_${letter}`);
			mkdirSync(workspaceRoot, { recursive: true });
			broker.control.startCollab({
				collabId,
				workspaceRoot,
				displayName: collabId,
				orchestratorEnabled: true,
				orchestratorMaxRounds: 3,
				now: SEED_T0,
			});
			for (const agent of ["claude", "codex"] as const) {
				broker.control.setSessionBinding({
					collabId,
					agentType: agent,
					sessionId: `session_${agent}_${letter}`,
					bindingSource: "adopted",
					now: SEED_T0,
				});
			}
			const { workflowId } = await runWorkflowStart({
				broker,
				collabId,
				workflowType: "spec-driven-development",
				specPath: "docs/spec.md",
				implementer: "claude",
				reviewer: "codex",
				now: SEED_T0,
			});
			// Let the driver's setImmediate kickoff open phase 0 and its handoff.
			await new Promise((r) => setImmediate(r));
			const pending = broker.control
				.listRelayHandoffs(collabId)
				.some((h) => h.workflowId === workflowId && h.status === "pending");
			if (!pending) throw new Error(`seed: driver did not open workflow ${letter}`);
			collabs[letter] = collabId;
			ids[letter] = workflowId;
		}

		const later = "2026-04-21T00:05:00.000Z";
		broker.control.pauseWorkflow({ workflowId: ids.c, now: later });
		broker.control.haltWorkflow({ workflowId: ids.d, reason: "old reason", now: later });
		broker.control.haltWorkflow({ workflowId: ids.e, reason: "finished", now: later });
		broker.control.markWorkflowDone({ workflowId: ids.e, now: later });
	} finally {
		await broker.stop();
	}

	const planExecutionIndex = getWorkflowDefinition("spec-driven-development")!.phases.findIndex(
		(p) => p.name === "plan-execution",
	);
	if (planExecutionIndex < 0) throw new Error("seed: SDD has no plan-execution phase");

	const removed = { sessionIds: [] as string[], claimIds: [] as string[] };
	const kept = { sessionId: "session_claude_keep", claimId: "claim_codex_keep" };

	const db = openDatabase(sqlitePath);
	try {
		const setRoles = db.prepare("UPDATE workflows SET role_bindings = ? WHERE workflow_id = ?");
		for (const letter of ["a", "c", "d", "e"] as const) setRoles.run(EZIO_IMPLEMENTER, ids[letter]);
		setRoles.run(EZIO_REVIEWER, ids.b);
		db.prepare("UPDATE workflows SET current_phase_index = ? WHERE workflow_id = ?").run(
			planExecutionIndex,
			ids.b,
		);

		const insertSession = db.prepare(
			`INSERT INTO session (session_id, collab_id, agent_type, registration_state, health_state,
				capabilities_json, registered_at, last_seen_at)
			VALUES (?, ?, ?, 'registered', 'healthy', '{}', ?, ?)`,
		);
		const insertBinding = db.prepare(
			`INSERT INTO session_binding (collab_id, agent_type, binding_state, active_session_id,
				binding_source, pending_claim_id, pending_claim_expires_at, updated_at)
			VALUES (?, 'ezio', 'bound', ?, 'mounted', NULL, NULL, ?)`,
		);
		const insertClaim = db.prepare(
			`INSERT INTO attach_claim (claim_id, collab_id, agent_type, mode, secret, status,
				created_at, expires_at, consumed_at)
			VALUES (?, ?, ?, 'attach', 'secret', 'pending', ?, '2099-01-01T00:00:00.000Z', NULL)`,
		);
		for (const letter of LETTERS) {
			const sessionId = `session_ezio_${letter}`;
			const claimId = `claim_ezio_${letter}`;
			insertSession.run(sessionId, collabs[letter], "ezio", SEED_T0, SEED_T0);
			insertBinding.run(collabs[letter], sessionId, SEED_T0);
			insertClaim.run(claimId, collabs[letter], "ezio", SEED_T0);
			removed.sessionIds.push(sessionId);
			removed.claimIds.push(claimId);
		}
		insertSession.run(kept.sessionId, collabs.a, "claude", SEED_T0, SEED_T0);
		insertClaim.run(kept.claimId, collabs.a, "codex", SEED_T0);

		db.pragma("user_version = 8");
	} finally {
		db.close();
	}

	return { ids, collabs, removed, kept };
}
