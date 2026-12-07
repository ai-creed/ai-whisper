import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	applyMigrations,
	createBrokerRuntime,
	getSession,
	openDatabase,
} from "@ai-whisper/broker";
import { REMOVED_AGENT_HALT_REASON, REMOVED_AGENT_MESSAGE } from "@ai-whisper/shared";
import { getAttachClaim } from "../packages/broker/src/storage/repositories/attach-claim-repository.ts";
import { CURRENT_SCHEMA_VERSION } from "../packages/broker/src/storage/apply-migrations.ts";
import { readResumeSeedMarker } from "../packages/broker/src/control/resume-seed.ts";
import { runWorkflowCancel } from "../packages/cli/src/commands/workflow/cancel.ts";
import { runWorkflowInspect } from "../packages/cli/src/commands/workflow/inspect.ts";
import { runWorkflowList } from "../packages/cli/src/commands/workflow/list.ts";
import { runWorkflowResume } from "../packages/cli/src/commands/workflow/resume.ts";
import {
	LETTERS,
	seedRemovedAgentDb,
	type SeededRemovedAgentDb,
} from "./fixtures/removed-agent/seed-removed-agent-db.ts";

type Broker = ReturnType<typeof createBrokerRuntime>;
type Db = ReturnType<typeof openDatabase>;

const NOW = "2026-04-22T00:00:00.000Z";
const AGENT_TABLES = ["session", "session_binding", "attach_claim"] as const;

const brokers: Broker[] = [];
const dbs: Db[] = [];

afterEach(async () => {
	while (brokers.length > 0) await brokers.pop()!.stop();
	while (dbs.length > 0) dbs.pop()!.close();
});

function tmpDbPath(): string {
	return path.join(mkdtempSync(path.join(os.tmpdir(), "removed-agent-")), "state.db");
}

async function seeded(): Promise<SeededRemovedAgentDb & { sqlitePath: string }> {
	const sqlitePath = tmpDbPath();
	return { sqlitePath, ...(await seedRemovedAgentDb(sqlitePath)) };
}

function openDb(sqlitePath: string): Db {
	const db = openDatabase(sqlitePath);
	dbs.push(db);
	return db;
}

/** Starts a runtime and lets the driver's setImmediate kickoff run. */
async function boot(sqlitePath: string, runWorkflowDriver = true): Promise<Broker> {
	const broker = createBrokerRuntime({ sqlitePath, port: 4321, runWorkflowDriver });
	brokers.push(broker);
	await new Promise((r) => setImmediate(r));
	return broker;
}

async function stop(broker: Broker): Promise<void> {
	brokers.splice(brokers.indexOf(broker), 1);
	await broker.stop();
}

function removedAgentRowCount(db: Db): number {
	return AGENT_TABLES.reduce(
		(n, t) =>
			n +
			(db.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE agent_type = 'ezio'`).get() as { n: number })
				.n,
		0,
	);
}

function dump(db: Db, table: string, orderBy: string): unknown[] {
	return db.prepare(`SELECT * FROM ${table} ORDER BY ${orderBy}`).all();
}

function workflowRow(db: Db, workflowId: string) {
	return db.prepare("SELECT * FROM workflows WHERE workflow_id = ?").get(workflowId) as {
		status: string;
		halt_reason: string | null;
		role_bindings: string;
		workflow_context: string;
	};
}

function phaseRunCount(db: Db, workflowId: string): number {
	return (
		db.prepare("SELECT COUNT(*) AS n FROM workflow_phases WHERE workflow_id = ?").get(workflowId) as {
			n: number;
		}
	).n;
}

function resumedEventCount(db: Db, collabId: string): number {
	return (
		db
			.prepare(
				"SELECT COUNT(*) AS n FROM workflow_event_outbox WHERE collab_id = ? AND event_name = 'workflow.resumed'",
			)
			.get(collabId) as { n: number }
	).n;
}

/** Everything the sweep may touch, for before/after comparisons. */
function snapshot(db: Db) {
	return {
		workflows: dump(db, "workflows", "workflow_id"),
		phases: dump(db, "workflow_phases", "phase_run_id"),
		chains: dump(db, "relay_chains", "chain_id"),
		handoffs: dump(db, "relay_handoff", "handoff_id"),
		turnState: dump(db, "relay_turn_state", "collab_id"),
	};
}

describe("v9 migration: removed-agent rows", () => {
	it("deletes removed-agent sessions, bindings and claims and touches no workflow row", async () => {
		const s = await seeded();
		const db = openDb(s.sqlitePath);
		expect(db.pragma("user_version", { simple: true })).toBe(8);
		expect(removedAgentRowCount(db)).toBe(18);
		const workflowsBefore = dump(db, "workflows", "workflow_id");
		const phasesBefore = dump(db, "workflow_phases", "phase_run_id");

		applyMigrations(db);

		expect(CURRENT_SCHEMA_VERSION).toBe(9);
		expect(db.pragma("user_version", { simple: true })).toBe(9);
		expect(removedAgentRowCount(db)).toBe(0);
		expect(dump(db, "workflows", "workflow_id")).toEqual(workflowsBefore);
		expect(dump(db, "workflow_phases", "phase_run_id")).toEqual(phasesBefore);

		const all = () => AGENT_TABLES.map((t) => dump(db, t, "rowid"));
		const afterFirst = all();
		applyMigrations(db);
		expect(all()).toEqual(afterFirst);
		expect(dump(db, "workflows", "workflow_id")).toEqual(workflowsBefore);
		expect(db.pragma("user_version", { simple: true })).toBe(9);
	});
});

describe("startup sweep: workflows with a removed role", () => {
	it("halts running and paused workflows with a removed role before the driver starts", async () => {
		const s = await seeded();
		const pre = openDb(s.sqlitePath);
		const rolesBefore = Object.fromEntries(
			LETTERS.map((l) => [l, workflowRow(pre, s.ids[l]).role_bindings]),
		);
		const phasesBefore = Object.fromEntries(LETTERS.map((l) => [l, phaseRunCount(pre, s.ids[l])]));
		const untouched = Object.fromEntries(
			(["d", "e", "f"] as const).map((l) => [l, workflowRow(pre, s.ids[l])]),
		);
		const runA = pre
			.prepare("SELECT * FROM workflow_phases WHERE workflow_id = ? AND ended_at IS NULL")
			.get(s.ids.a) as { phase_run_id: string; chain_id: string };
		const handoffA = pre
			.prepare("SELECT handoff_id, status FROM relay_handoff WHERE chain_id = ? ORDER BY created_at DESC")
			.get(runA.chain_id) as { handoff_id: string; status: string };
		expect(handoffA.status).toBe("pending");

		const broker = await boot(s.sqlitePath);
		const db = broker.db;

		for (const l of ["a", "b", "c"] as const) {
			const wf = workflowRow(db, s.ids[l]);
			expect(wf.status, l).toBe("halted");
			expect(wf.halt_reason, l).toBe(REMOVED_AGENT_HALT_REASON);
		}

		const run = broker.control.getWorkflowPhaseRuns(s.ids.a).find((r) => r.phaseRunId === runA.phase_run_id)!;
		expect(run.outcome).toBe("escalated");
		expect(run.endedAt).not.toBeNull();
		expect(
			(db.prepare("SELECT status FROM relay_handoff WHERE handoff_id = ?").get(handoffA.handoff_id) as {
				status: string;
			}).status,
		).toBe("failed");
		expect(
			(db.prepare("SELECT status FROM relay_chains WHERE chain_id = ?").get(runA.chain_id) as {
				status: string;
			}).status,
		).toBe("escalated");
		expect(
			(db.prepare("SELECT handoff_state FROM relay_turn_state WHERE collab_id = ?").get(s.collabs.a) as {
				handoff_state: string;
			}).handoff_state,
		).toBe("idle");

		expect(broker.control.getWorkflow(s.ids.c)!.workflowContext.pausedAt).toBeNull();

		for (const l of ["d", "e", "f"] as const) {
			expect(workflowRow(db, s.ids[l]), l).toEqual(untouched[l]);
		}
		expect(workflowRow(db, s.ids.d).halt_reason).toBe("old reason");

		for (const l of LETTERS) {
			expect(workflowRow(db, s.ids[l]).role_bindings, l).toBe(rolesBefore[l]);
		}
		for (const l of ["a", "b", "c", "d", "e"] as const) {
			expect(phaseRunCount(db, s.ids[l]), l).toBe(phasesBefore[l]);
		}

		// A second start finds nothing and changes nothing.
		const afterFirst = snapshot(db);
		await stop(broker);
		const again = await boot(s.sqlitePath);
		expect(again.control.haltWorkflowsWithRemovedRoles(NOW)).toEqual([]);
		expect(snapshot(again.db)).toEqual(afterFirst);
	});
});

describe("reads after migration", () => {
	it("parses sessions, bindings, claims and workflows with no zod error", async () => {
		const s = await seeded();
		const broker = await boot(s.sqlitePath);

		const sessionsA = broker.control.listSessions(s.collabs.a);
		expect(sessionsA.map((x) => x.sessionId)).toEqual([s.kept.sessionId]);
		expect(sessionsA[0]!.agentType).toBe("claude");
		for (const l of LETTERS) {
			expect(() => broker.control.listSessions(s.collabs[l])).not.toThrow();
			const bindings = broker.control.listSessionBindings(s.collabs[l]);
			expect(bindings.map((b) => b.agentType)).not.toContain("ezio");
		}
		for (const id of s.removed.sessionIds) expect(getSession(broker.db, id)).toBeFalsy();

		expect(getAttachClaim(broker.db, s.kept.claimId)?.agentType).toBe("codex");
		for (const id of s.removed.claimIds) expect(getAttachClaim(broker.db, id)).toBeFalsy();

		for (const l of LETTERS) expect(() => broker.control.getWorkflow(s.ids[l])).not.toThrow();
		const listed = runWorkflowList({ broker }).map((w) => w.workflowId);
		for (const l of ["a", "b", "c", "d", "e"] as const) expect(listed).toContain(s.ids[l]);

		const expected = {
			a: { role: "implementer", status: "halted", haltReason: REMOVED_AGENT_HALT_REASON },
			b: { role: "reviewer", status: "halted", haltReason: REMOVED_AGENT_HALT_REASON },
			c: { role: "implementer", status: "halted", haltReason: REMOVED_AGENT_HALT_REASON },
			d: { role: "implementer", status: "halted", haltReason: "old reason" },
			e: { role: "implementer", status: "done", haltReason: undefined },
		} as const;
		for (const l of ["a", "b", "c", "d", "e"] as const) {
			const want = expected[l];
			const inspected = await runWorkflowInspect({ broker, workflowId: s.ids[l] });
			expect(inspected.workflow.workflowId, l).toBe(s.ids[l]);
			expect(inspected.workflow.status, l).toBe(want.status);
			expect(inspected.workflow.roleBindings[want.role], l).toBe("ezio");
			if (want.haltReason !== undefined) expect(inspected.workflow.haltReason, l).toBe(want.haltReason);
			expect(inspected.phaseRuns.length, l).toBeGreaterThan(0);
		}

		const inspectedA = await runWorkflowInspect({ broker, workflowId: s.ids.a });
		expect(
			inspectedA.phaseRuns.some((r) => r.outcome === "escalated" && r.endedAt !== null),
		).toBe(true);
	});
});

describe("resume refuses a workflow with a removed role", () => {
	function expectRefused(broker: Broker, workflowId: string, collabId: string, suffix: string) {
		const before = workflowRow(broker.db, workflowId);
		let message = "";
		try {
			broker.control.resumeWorkflow({ workflowId, now: NOW });
		} catch (err) {
			message = (err as Error).message;
		}
		expect(message.startsWith(`resumeWorkflow: workflow ${workflowId} binds role`)).toBe(true);
		expect(message).toContain(suffix);
		expect(workflowRow(broker.db, workflowId)).toEqual(before);
		expect(readResumeSeedMarker(broker.control.getWorkflow(workflowId)!.workflowContext)).toBeNull();
		expect(resumedEventCount(broker.db, collabId)).toBe(0);
	}

	it("refuses (a)–(d) after the sweep, each staying halted", async () => {
		const s = await seeded();
		const broker = await boot(s.sqlitePath);
		for (const l of ["a", "b", "c", "d"] as const) {
			const role = l === "b" ? "reviewer" : "implementer";
			await expect(runWorkflowResume({ broker, workflowId: s.ids[l], now: NOW }), l).rejects.toThrow(
				`resumeWorkflow: workflow ${s.ids[l]} binds role ${role} to "ezio", which is no longer a supported agent. ${REMOVED_AGENT_MESSAGE}`,
			);
			expectRefused(broker, s.ids[l], s.collabs[l], REMOVED_AGENT_MESSAGE);
			expect(workflowRow(broker.db, s.ids[l]).status, l).toBe("halted");
		}
	});

	it("refuses through a driver-off runtime opened on a never-swept database", async () => {
		const s = await seeded();
		const broker = await boot(s.sqlitePath, false);
		expect(() => broker.control.resumeWorkflow({ workflowId: s.ids.a, now: NOW })).toThrow(
			`resumeWorkflow: workflow ${s.ids.a} binds role implementer to "ezio", which is no longer a supported agent. ${REMOVED_AGENT_MESSAGE}`,
		);
		for (const l of ["a", "b", "c", "d"] as const) {
			expectRefused(broker, s.ids[l], s.collabs[l], REMOVED_AGENT_MESSAGE);
		}
	});

	it("checks the role before the archived-collab check and the status branch", async () => {
		const s = await seeded();
		const broker = await boot(s.sqlitePath, false);
		broker.db.prepare("UPDATE workflows SET status = 'paused' WHERE workflow_id = ?").run(s.ids.c);
		broker.db.prepare("UPDATE collab SET archived_at = ? WHERE collab_id = ?").run(NOW, s.collabs.c);
		expectRefused(broker, s.ids.c, s.collabs.c, REMOVED_AGENT_MESSAGE);
		expect(workflowRow(broker.db, s.ids.c).status).toBe("paused");
	});

	it("refuses another unsupported role value with the generic suffix", async () => {
		const s = await seeded();
		const broker = await boot(s.sqlitePath);
		broker.db
			.prepare("UPDATE workflows SET role_bindings = ? WHERE workflow_id = ?")
			.run(JSON.stringify({ implementer: "claude", reviewer: "gpt" }), s.ids.d);
		expect(() => broker.control.resumeWorkflow({ workflowId: s.ids.d, now: NOW })).toThrow(
			`resumeWorkflow: workflow ${s.ids.d} binds role reviewer to "gpt", which is no longer a supported agent. Start a new workflow.`,
		);
		expectRefused(broker, s.ids.d, s.collabs.d, "Start a new workflow.");
	});

	it("still cancels a halted workflow with a removed role", async () => {
		const s = await seeded();
		const broker = await boot(s.sqlitePath);
		await runWorkflowCancel({ broker, workflowId: s.ids.d, now: NOW });
		expect(workflowRow(broker.db, s.ids.d).status).toBe("canceled");
	});
});
