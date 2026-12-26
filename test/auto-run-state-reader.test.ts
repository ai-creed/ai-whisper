import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBrokerRuntime } from "../packages/broker/src/index.ts";
import { appendWorkflowEvent } from "../packages/broker/src/storage/repositories/workflow-event-outbox-repository.ts";
import { createStateReader, isBusy } from "../packages/cli/src/auto-run/state-reader.ts";

const COLLAB_ID = "collab_c1";
const dirs: string[] = [];

afterEach(() => {
	while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function build() {
	const dir = mkdtempSync(join(tmpdir(), "aiw-state-reader-"));
	dirs.push(dir);
	const sqlitePath = join(dir, "state.db");
	const broker = createBrokerRuntime({ sqlitePath, host: "127.0.0.1", port: 4321, runWorkflowDriver: false });
	broker.control.startCollab({
		collabId: COLLAB_ID,
		workspaceRoot: "/work/space",
		displayName: "c1",
		orchestratorEnabled: true,
		orchestratorMaxRounds: 3,
		now: "2026-04-21T00:00:00Z",
	});
	for (const agent of ["claude", "codex"] as const) {
		broker.control.setSessionBinding({
			collabId: COLLAB_ID,
			agentType: agent,
			sessionId: `session_${agent}`,
			bindingSource: "adopted",
			now: "2026-04-21T00:00:00Z",
		});
	}
	const { workflowId } = broker.control.createWorkflow({
		collabId: COLLAB_ID,
		workflowType: "spec-driven-development",
		specPath: "docs/spec.md",
		roleBindings: { implementer: "claude", reviewer: "codex" },
		now: "2026-04-21T00:00:00Z",
	});
	const beginPhase = () =>
		broker.control.beginPhaseRun({
			workflowId,
			phaseIndex: 0,
			phaseName: "spec-refining",
			initialHandoffStep: "review",
			kickoffText: "Review the spec.",
			sender: "claude",
			target: "codex",
			maxRounds: 5,
			now: "2026-04-21T00:01:00Z",
		});
	return { broker, sqlitePath, workflowId, beginPhase };
}

describe("createStateReader", () => {
	it("reads the collab for a workspace and its bound agents", async () => {
		const { broker, sqlitePath } = build();
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		expect(reader.readCollabForWorkspace("/work/space")).toEqual({
			collabId: COLLAB_ID,
			status: expect.any(String),
		});
		expect(reader.readCollabForWorkspace("/elsewhere")).toBeNull();
		expect(reader.readBoundAgents(COLLAB_ID)).toEqual(["claude", "codex"]);
		expect(reader.readBoundAgents("collab_missing")).toEqual([]);
	});

	it("reads one agent's binding with its session id and time", async () => {
		const { broker, sqlitePath } = build();
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		expect(reader.readBinding(COLLAB_ID, "codex")).toEqual({
			state: "bound",
			sessionId: "session_codex",
			updatedAt: "2026-04-21T00:00:00Z",
		});
		expect(reader.readBinding("collab_missing", "codex")).toBeNull();
	});

	it("treats SQLITE_BUSY, SQLITE_LOCKED and their extended codes as busy, and nothing else", () => {
		for (const code of ["SQLITE_BUSY", "SQLITE_BUSY_RECOVERY", "SQLITE_BUSY_SNAPSHOT", "SQLITE_LOCKED", "SQLITE_LOCKED_SHAREDCACHE"]) {
			expect(isBusy(Object.assign(new Error(code), { code }))).toBe(true);
		}
		for (const error of [Object.assign(new Error("io"), { code: "SQLITE_IOERR" }), new Error("plain"), null]) {
			expect(isBusy(error)).toBe(false);
		}
	});

	it("reads a workflow with no phase run yet", async () => {
		const { broker, sqlitePath, workflowId } = build();
		await broker.stop();
		const snapshot = createStateReader(sqlitePath).readWorkflow(workflowId);
		expect(snapshot).toMatchObject({
			status: "running",
			haltReason: null,
			updatedAt: "2026-04-21T00:00:00Z",
			phaseName: null,
			round: null,
			latestPhaseRun: null,
		});
		expect(createStateReader(sqlitePath).readWorkflow("wf_missing")).toBeNull();
	});

	it("reports the phase name, round and latest phase run once a phase run exists", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		const { phaseRunId } = beginPhase();
		await broker.stop();
		const snapshot = createStateReader(sqlitePath).readWorkflow(workflowId);
		expect(snapshot).toMatchObject({
			phaseName: "spec-refining",
			round: 1,
			latestPhaseRun: { phaseRunId, outcome: null },
		});
	});

	it("reads the time of the workflow's latest handback, and null before the first one", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		const { handoffId } = beginPhase();
		expect(createStateReader(sqlitePath).readLastHandbackAt(workflowId)).toBeNull();
		broker.control.acceptRelayHandoff({ handoffId, acceptedAt: "2026-04-21T00:02:00Z" });
		broker.control.handoffBackRelay({
			handoffId,
			senderAgent: "codex",
			targetAgent: "claude",
			requestText: "Approved.",
			now: "2026-04-21T00:03:00Z",
		});
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		expect(reader.readLastHandbackAt(workflowId)).toBe("2026-04-21T00:03:00Z");
		expect(reader.readLastHandbackAt("wf_missing")).toBeNull();
	});

	it("reads the workflow's latest turn change: the later of the newest handoff and the newest handback", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		expect(createStateReader(sqlitePath).readLastTurnChangeAt(workflowId)).toBeNull();
		const { handoffId: a } = beginPhase(); // handoff A, created at t1 = 00:01
		await broker.stop();
		const db = new Database(sqlitePath);
		try {
			// Handoff B, created at t2, with no handback.
			db.prepare(
				`INSERT INTO relay_handoff
				   (handoff_id, collab_id, sender_agent, target_agent, request_text, status, created_at,
				    last_activity_at, workflow_id)
				 VALUES ('handoff_b', ?, 'codex', 'claude', 'Fix it.', 'pending', ?, ?, ?)`,
			).run(COLLAB_ID, "2026-04-21T00:02:00Z", "2026-04-21T00:02:00Z", workflowId);
			expect(createStateReader(sqlitePath).readLastTurnChangeAt(workflowId)).toBe("2026-04-21T00:02:00Z");
			// A is handed back at t3.
			db.prepare(
				"UPDATE relay_handoff SET handback_text = 'Done.', resolved_at = ? WHERE handoff_id = ?",
			).run("2026-04-21T00:03:00Z", a);
		} finally {
			db.close();
		}
		const reader = createStateReader(sqlitePath);
		expect(reader.readLastTurnChangeAt(workflowId)).toBe("2026-04-21T00:03:00Z");
		expect(reader.readLastTurnChangeAt("wf_missing")).toBeNull();
	});

	it("throws, rather than reporting no handback, when the database stays busy", async () => {
		const { broker, sqlitePath, workflowId } = build();
		await broker.stop();
		const lock = new Database(sqlitePath);
		try {
			lock.pragma("locking_mode = EXCLUSIVE");
			lock.exec("BEGIN EXCLUSIVE");
			let thrown: unknown;
			try {
				createStateReader(sqlitePath).readLastHandbackAt(workflowId);
			} catch (error) {
				thrown = error;
			}
			expect(isBusy(thrown)).toBe(true);
			let turnThrown: unknown;
			try {
				createStateReader(sqlitePath).readLastTurnChangeAt(workflowId);
			} catch (error) {
				turnThrown = error;
			}
			expect(isBusy(turnThrown)).toBe(true);
			// The tolerant status reads keep their fallback for wait and list.
			expect(createStateReader(sqlitePath).readWorkflow(workflowId)).toBeNull();
		} finally {
			lock.close();
		}
		// Six busy attempts (three reads, one retry each) block for 19.6–21.0s in
		// total on a developer machine, measured 2026-12-21.
	}, 45_000);

	it("returns null or empty when the database file does not exist", () => {
		const reader = createStateReader(join(tmpdir(), "aiw-no-such-dir", "state.db"));
		expect(reader.readCollabForWorkspace("/work/space")).toBeNull();
		expect(reader.readBoundAgents(COLLAB_ID)).toEqual([]);
		expect(reader.readWorkflow("wf_x")).toBeNull();
		expect(reader.readLastHandbackAt("wf_x")).toBeNull();
		expect(reader.readLastTurnChangeAt("wf_x")).toBeNull();
	});
});

interface InsertedHandoff {
	id: string;
	workflowId: string;
	target: "claude" | "codex";
	status: string;
	createdAt: string;
	lastActivityAt?: string;
	resolvedAt?: string;
	handbackText?: string;
	round?: number;
}

function insertHandoff(sqlitePath: string, handoff: InsertedHandoff): void {
	const db = new Database(sqlitePath);
	try {
		db.prepare(
			`INSERT INTO relay_handoff
			   (handoff_id, collab_id, sender_agent, target_agent, request_text, status, created_at,
			    last_activity_at, resolved_at, handback_text, round_number, workflow_id)
			 VALUES (?, ?, ?, ?, 'Do it.', ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			handoff.id,
			COLLAB_ID,
			handoff.target === "claude" ? "codex" : "claude",
			handoff.target,
			handoff.status,
			handoff.createdAt,
			handoff.lastActivityAt ?? handoff.createdAt,
			handoff.resolvedAt ?? null,
			handoff.handbackText ?? null,
			handoff.round ?? null,
			handoff.workflowId,
		);
	} finally {
		db.close();
	}
}

function execute(sqlitePath: string, sql: string, ...params: string[]): void {
	const db = new Database(sqlitePath);
	try {
		db.prepare(sql).run(...params);
	} finally {
		db.close();
	}
}

describe("createStateReader run facts", () => {
	beforeEach(() => {
		const root = mkdtempSync(join(tmpdir(), "aiw-state-root-"));
		dirs.push(root);
		vi.stubEnv("AI_WHISPER_STATE_ROOT", root);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("readWorkflowFacts returns the open handoff's agent, round and creation time", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		const { handoffId } = beginPhase();
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		expect(reader.readWorkflowFacts(workflowId)).toEqual({
			openTurn: { agent: "codex", round: 1, since: "2026-04-21T00:01:00Z" },
			lastHandbackAt: {},
			resumes: [],
		});
		execute(sqlitePath, "UPDATE relay_handoff SET status = 'accepted', round_number = 3 WHERE handoff_id = ?", handoffId);
		expect(reader.readWorkflowFacts(workflowId)?.openTurn).toEqual({
			agent: "codex",
			round: 3,
			since: "2026-04-21T00:01:00Z",
		});
		// Same creation time: the later insert is the newer handoff. It has no round recorded.
		insertHandoff(sqlitePath, {
			id: "handoff_b",
			workflowId,
			target: "claude",
			status: "deferred",
			createdAt: "2026-04-21T00:01:00Z",
		});
		expect(reader.readWorkflowFacts(workflowId)?.openTurn).toEqual({
			agent: "claude",
			round: 1,
			since: "2026-04-21T00:01:00Z",
		});
	});

	it("readWorkflowFacts tells a resume that ended a pause from one that ended a halt", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		const at = (minute: number) => `2026-04-21T00:0${minute}:00Z`;
		const { control } = broker;
		control.haltWorkflow({ workflowId, reason: "escalated", now: at(1) });
		control.resumeWorkflow({ workflowId, now: at(2) });
		control.pauseWorkflow({ workflowId, now: at(3) });
		control.resumeWorkflow({ workflowId, now: at(4) });
		beginPhase();
		control.pauseWorkflow({ workflowId, now: at(5) });
		control.haltWorkflowForRecovery({ workflowId, reason: "pair lost", now: at(6) });
		control.resumeWorkflow({ workflowId, now: at(7) });
		// The attempt is closed by now, so this halt leaves no phase run behind that shows it.
		control.pauseWorkflow({ workflowId, now: at(8) });
		control.haltWorkflowForRecovery({ workflowId, reason: "pair lost", now: at(8) });
		control.resumeWorkflow({ workflowId, now: at(9) });
		await broker.stop();
		const resumes = () => createStateReader(sqlitePath).readWorkflowFacts(workflowId)?.resumes;
		const known = [
			{ at: at(2), pausedAt: null },
			{ at: at(4), pausedAt: at(3) },
			{ at: at(7), pausedAt: null },
		];
		expect(resumes()).toEqual([...known, { at: at(9), pausedAt: null }]);

		// Rows from before the broker recorded the status: the halt they cannot show reads as a pause.
		execute(
			sqlitePath,
			"UPDATE workflow_event_outbox SET payload_json = json_remove(payload_json, '$.previousStatus')",
		);
		expect(resumes()).toEqual([...known, { at: at(9), pausedAt: at(8) }]);
	});

	it("a resume that replaced neither a halt nor a pause is not one of a halt", async () => {
		const { broker, sqlitePath, workflowId } = build();
		const now = "2026-04-21T00:03:00Z";
		appendWorkflowEvent(broker.db, {
			collabId: COLLAB_ID,
			eventName: "workflow.resumed",
			payload: { workflowId, phaseIndex: 0, previousStatus: "running" },
			now,
		});
		await broker.stop();
		expect(createStateReader(sqlitePath).readWorkflowFacts(workflowId)?.resumes).toEqual([
			{ at: now, pausedAt: now },
		]);
	});

	it("a failed, a declined and a phase-ended handoff are not open", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		const { handoffId, phaseRunId } = beginPhase();
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		const setStatus = "UPDATE relay_handoff SET status = ? WHERE handoff_id = ?";
		for (const status of ["failed", "declined"]) {
			execute(sqlitePath, setStatus, status, handoffId);
			expect(reader.readWorkflowFacts(workflowId)?.openTurn, status).toBeNull();
		}
		execute(sqlitePath, setStatus, "pending", handoffId);
		expect(reader.readWorkflowFacts(workflowId)?.openTurn).not.toBeNull();
		execute(sqlitePath, "UPDATE workflow_phases SET ended_at = ? WHERE phase_run_id = ?", "2026-04-21T00:02:00Z", phaseRunId);
		expect(reader.readWorkflowFacts(workflowId)?.openTurn).toBeNull();
	});

	it("no turn is open in a done or canceled workflow", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		beginPhase();
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		const setStatus = "UPDATE workflows SET status = ? WHERE workflow_id = ?";
		for (const status of ["done", "canceled"]) {
			execute(sqlitePath, setStatus, status, workflowId);
			expect(reader.readWorkflowFacts(workflowId)?.openTurn, status).toBeNull();
		}
		execute(sqlitePath, setStatus, "paused", workflowId);
		expect(reader.readWorkflowFacts(workflowId)?.openTurn).not.toBeNull();
	});

	it("lastHandbackAt holds each agent's newest handback", async () => {
		const { broker, sqlitePath, workflowId } = build();
		await broker.stop();
		const handback = { workflowId, status: "handed_back", handbackText: "Done." };
		insertHandoff(sqlitePath, {
			...handback,
			id: "handoff_a",
			target: "claude",
			createdAt: "2026-04-21T00:01:00Z",
			resolvedAt: "2026-04-21T00:09:00Z",
		});
		insertHandoff(sqlitePath, {
			...handback,
			id: "handoff_b",
			target: "claude",
			createdAt: "2026-04-21T00:02:00Z",
			resolvedAt: "2026-04-21T00:03:00Z",
		});
		insertHandoff(sqlitePath, {
			...handback,
			id: "handoff_c",
			target: "codex",
			createdAt: "2026-04-21T00:04:00Z",
			lastActivityAt: "2026-04-21T00:05:00Z",
		});
		insertHandoff(sqlitePath, {
			id: "handoff_d",
			workflowId,
			target: "codex",
			status: "failed",
			createdAt: "2026-04-21T00:06:00Z",
			resolvedAt: "2026-04-21T00:07:00Z",
		});
		expect(createStateReader(sqlitePath).readWorkflowFacts(workflowId)?.lastHandbackAt).toEqual({
			claude: "2026-04-21T00:09:00Z",
			codex: "2026-04-21T00:05:00Z",
		});
	});

	it("history rows carry phaseRunId, status and resolvedAt", async () => {
		const { broker, sqlitePath, workflowId, beginPhase } = build();
		const { handoffId, phaseRunId } = beginPhase();
		broker.control.acceptRelayHandoff({ handoffId, acceptedAt: "2026-04-21T00:02:00Z" });
		broker.control.handoffBackRelay({
			handoffId,
			senderAgent: "codex",
			targetAgent: "claude",
			requestText: "Approved.",
			now: "2026-04-21T00:03:00Z",
		});
		await broker.stop();
		insertHandoff(sqlitePath, {
			id: "handoff_b",
			workflowId,
			target: "claude",
			status: "pending",
			createdAt: "2026-04-21T00:04:00Z",
		});
		const history = createStateReader(sqlitePath).readWorkflowHistoryStrict(workflowId, [])!;
		expect(history.phaseRuns[0]?.phaseRunId).toBe(phaseRunId);
		expect(history.handoffs[0]).toMatchObject({
			phaseRunId,
			status: "handed_back",
			resolvedAt: "2026-04-21T00:03:00Z",
			lastActivityAt: "2026-04-21T00:03:00Z",
		});
		expect(history.handoffs[1]).toMatchObject({
			phaseRunId: null,
			status: "pending",
			resolvedAt: null,
			lastActivityAt: "2026-04-21T00:04:00Z",
		});
	});

	it("the strict reads throw on a busy database and return null for a missing row", async () => {
		const { broker, sqlitePath, workflowId } = build();
		await broker.stop();
		const reader = createStateReader(sqlitePath);
		expect(reader.readWorkflowStrict("wf_missing")).toBeNull();
		expect(reader.readWorkflowFacts("wf_missing")).toBeNull();
		expect(reader.readWorkflowHistoryStrict("wf_missing", [])).toBeNull();
		const absent = createStateReader(join(tmpdir(), "aiw-no-such-dir", "state.db"));
		expect(absent.readWorkflowStrict(workflowId)).toBeNull();
		expect(absent.readWorkflowFacts(workflowId)).toBeNull();
		expect(absent.readWorkflowHistoryStrict(workflowId, [])).toBeNull();
		const lock = new Database(sqlitePath);
		try {
			lock.pragma("locking_mode = EXCLUSIVE");
			lock.exec("BEGIN EXCLUSIVE");
			for (const strict of [
				() => reader.readWorkflowStrict(workflowId),
				() => reader.readWorkflowFacts(workflowId),
				() => reader.readWorkflowHistoryStrict(workflowId, []),
			]) {
				let thrown: unknown;
				try {
					strict();
				} catch (error) {
					thrown = error;
				}
				expect(isBusy(thrown)).toBe(true);
			}
		} finally {
			lock.close();
		}
	}, 45_000);
});
