import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { createBrokerRuntime } from "../packages/broker/src/index.ts";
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
			// The tolerant status reads keep their fallback for wait and list.
			expect(createStateReader(sqlitePath).readWorkflow(workflowId)).toBeNull();
		} finally {
			lock.close();
		}
	}, 20_000);

	it("returns null or empty when the database file does not exist", () => {
		const reader = createStateReader(join(tmpdir(), "aiw-no-such-dir", "state.db"));
		expect(reader.readCollabForWorkspace("/work/space")).toBeNull();
		expect(reader.readBoundAgents(COLLAB_ID)).toEqual([]);
		expect(reader.readWorkflow("wf_x")).toBeNull();
		expect(reader.readLastHandbackAt("wf_x")).toBeNull();
	});
});
