import {
	applyMigrations,
	insertBrokerDaemon,
	openDatabase,
	upsertRecoveryState,
	upsertWorkspace,
} from "@ai-whisper/broker";
import type { AgentType } from "@ai-whisper/shared";
import { getSharedSqlitePath } from "../../packages/cli/src/runtime/state-root.ts";
import {
	canonicalWorkspaceRoot,
	workspaceIdFromPath,
} from "../../packages/cli/src/runtime/workspace-id.ts";

/**
 * Seed an active collab + broker_daemon + recovery row directly in the
 * shared DB so runCollabMount's / runCollabReconnect's resolver succeeds
 * without spawning a real broker daemon process.
 */
export function seedActiveCollab(
	workspaceRoot: string,
	opts: { recovery?: "normal" | "recovered" } = {},
): string {
	const recovery = opts.recovery ?? "normal";
	const now = new Date().toISOString();
	const workspaceId = workspaceIdFromPath(workspaceRoot);
	const canonical = canonicalWorkspaceRoot(workspaceRoot);
	const collabId = `collab_${now.replace(/[^0-9]/g, "")}_seed`;
	const db = openDatabase(getSharedSqlitePath());
	try {
		applyMigrations(db);
		upsertWorkspace(db, { id: workspaceId, workspaceRoot: canonical, now });
		db.prepare(
			"INSERT INTO collab (collab_id, workspace_root, display_name, status, workspace_id, launch_mode, tmux_session, created_at, updated_at, orchestrator_enabled, orchestrator_max_rounds) VALUES (?, ?, ?, 'active', ?, 'none', NULL, ?, ?, 1, 3)",
		).run(collabId, canonical, "ws-seed", workspaceId, now, now);
		insertBrokerDaemon(db, {
			collabId,
			host: "127.0.0.1",
			port: 4734,
			startedAt: now,
			lastHeartbeatAt: now,
		});
		// Live pid so the resolver / heartbeat checks don't mark it stale.
		db.prepare("UPDATE broker_daemon SET pid = ? WHERE collab_id = ?").run(
			process.pid,
			collabId,
		);
		upsertRecoveryState(db, {
			collabId,
			state: recovery,
			idleAfterRecovery: false,
			recoveredAt: recovery === "recovered" ? now : null,
		});
	} finally {
		db.close();
	}
	return collabId;
}

/**
 * Seed a "bound" session_binding directly (mirrors what completeAttachClaim
 * would leave behind after a mount). Its active session is
 * `session_<agentType>_seed`.
 */
export function seedBoundBinding(
	collabId: string,
	agentType: AgentType = "codex",
): void {
	const now = new Date().toISOString();
	const db = openDatabase(getSharedSqlitePath());
	try {
		db.prepare(
			`INSERT INTO session_binding
				(collab_id, agent_type, binding_state, active_session_id, binding_source,
				 target_tty_path, pending_claim_id, pending_claim_expires_at, updated_at)
			VALUES (?, ?, 'bound', ?, 'mounted', NULL, NULL, NULL, ?)`,
		).run(collabId, agentType, `session_${agentType}_seed`, now);
	} finally {
		db.close();
	}
}
