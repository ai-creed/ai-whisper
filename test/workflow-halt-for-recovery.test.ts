import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readResumeSeedMarker } from "../packages/broker/src/control/resume-seed.ts";
import { runWorkflowHaltForRecovery } from "../packages/cli/src/commands/workflow/halt-for-recovery.ts";
import {
	type Broker,
	COLLAB,
	T0,
	bootBroker,
	makeRelay,
	rawRow,
	startPendingWorkflow,
	stopBrokers,
} from "./helpers/notice-path-broker.ts";

const NOW = "2026-04-21T01:00:00.000Z";
const REASON = "pair lost";

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
	vi.restoreAllMocks();
	await stopBrokers();
});

/** A running SDD workflow with phase 0 begun and its first handoff accepted. */
async function acceptedWorkflow() {
	const broker = bootBroker();
	const { workflowId, handoff } = await startPendingWorkflow(broker);
	const { claimed } = broker.control.claimWorkflowNotice({
		handoffId: handoff.handoffId,
		now: "2026-04-21T00:10:00.000Z",
	});
	if (!claimed) throw new Error("setup: first handoff was not accepted");
	const [run] = broker.control.getWorkflowPhaseRuns(workflowId);
	if (!run || run.endedAt !== null) throw new Error("setup: expected one open phase run");
	return { broker, workflowId, handoff, run };
}

function chainRow(broker: Broker, chainId: string) {
	return broker.db
		.prepare("SELECT status, terminal_handoff_id, terminal_reason, updated_at FROM relay_chains WHERE chain_id = ?")
		.get(chainId) as {
		status: string;
		terminal_handoff_id: string | null;
		terminal_reason: string | null;
		updated_at: string;
	};
}

function turnState(broker: Broker) {
	return broker.db
		.prepare("SELECT unresolved_handoff_id, handoff_state, turn_owner, chain_status FROM relay_turn_state WHERE collab_id = ?")
		.get(COLLAB) as {
		unresolved_handoff_id: string | null;
		handoff_state: string;
		turn_owner: string;
		chain_status: string;
	};
}

async function waitFor(check: () => boolean): Promise<void> {
	for (let i = 0; i < 100 && !check(); i++) {
		await new Promise((r) => setTimeout(r, 5));
	}
}

function expectRecoveryHalt(
	broker: Broker,
	s: Awaited<ReturnType<typeof acceptedWorkflow>>,
	result: { halted: boolean; failedHandoffId: string | null; closedPhaseRunId: string | null },
) {
	expect(result).toEqual({
		halted: true,
		failedHandoffId: s.handoff.handoffId,
		closedPhaseRunId: s.run.phaseRunId,
	});

	const wf = broker.control.getWorkflow(s.workflowId)!;
	expect(wf.status).toBe("halted");
	expect(wf.haltReason).toBe(REASON);
	expect(wf.updatedAt).toBe(NOW);
	expect(wf.currentPhaseIndex).toBe(0);

	const [run] = broker.control.getWorkflowPhaseRuns(s.workflowId);
	expect(run!.outcome).toBe("escalated");
	expect(run!.endedAt).toBe(NOW); // same instant as the workflow's update time

	const chain = chainRow(broker, s.run.chainId);
	expect(chain.status).toBe("escalated");
	expect(chain.terminal_reason).toBe(REASON);
	expect(chain.terminal_handoff_id).toBe(s.handoff.handoffId);

	const row = rawRow(broker, s.handoff.handoffId);
	expect(row.status).toBe("failed");
	expect(row.resolved_at).toBe(NOW);
	expect(row.handback_text).toBeNull();

	expect(turnState(broker)).toEqual({
		unresolved_handoff_id: null,
		handoff_state: "idle",
		turn_owner: "none",
		chain_status: "escalated",
	});
}

describe("haltWorkflowForRecovery", () => {
	it("from running: closes the open phase run as escalated, fails the open handoff, halts with the reason", async () => {
		const s = await acceptedWorkflow();
		const result = s.broker.control.haltWorkflowForRecovery({
			workflowId: s.workflowId,
			reason: REASON,
			now: NOW,
		});
		expectRecoveryHalt(s.broker, s, result);
	});

	it("from paused: the same, and clears the pause markers", async () => {
		const s = await acceptedWorkflow();
		s.broker.control.pauseWorkflow({ workflowId: s.workflowId, now: "2026-04-21T00:20:00.000Z" });
		expect(s.broker.control.getWorkflow(s.workflowId)!.workflowContext.pausedAt).toBe(
			"2026-04-21T00:20:00.000Z",
		);

		const result = s.broker.control.haltWorkflowForRecovery({
			workflowId: s.workflowId,
			reason: REASON,
			now: NOW,
		});

		expectRecoveryHalt(s.broker, s, result);
		const ctx = s.broker.control.getWorkflow(s.workflowId)!.workflowContext as {
			pausedAt?: string | null;
			pauseSnapshotRef?: string | null;
		};
		expect(ctx.pausedAt ?? null).toBeNull();
		expect(ctx.pauseSnapshotRef ?? null).toBeNull();
	});

	it("a reply to the failed handoff is refused", async () => {
		const s = await acceptedWorkflow();
		s.broker.control.haltWorkflowForRecovery({ workflowId: s.workflowId, reason: REASON, now: NOW });

		const reply = s.broker.control.replyWorkflowHandoff({
			handoffId: s.handoff.handoffId,
			collabId: COLLAB,
			callerAgent: s.handoff.targetAgent,
			body: "late reply from the lost session",
			now: "2026-04-21T01:05:00.000Z",
		});

		expect(reply).toMatchObject({ ok: false, reason: "not_accepted", status: "failed" });
		const row = rawRow(s.broker, s.handoff.handoffId);
		expect(row.status).toBe("failed");
		expect(row.handback_text).toBeNull();
	});

	it("a later capture for the failed handoff does not create a handback", async () => {
		// Control: the same mount capture path does hand back an accepted handoff.
		const live = await acceptedWorkflow();
		const liveRelay = makeRelay(live.broker, { currentAgent: live.handoff.targetAgent, deliveryMode: "notice" });
		await liveRelay.relay.handbackResolvedContent("captured answer");
		expect(rawRow(live.broker, live.handoff.handoffId).status).toBe("handed_back");

		const s = await acceptedWorkflow();
		s.broker.control.haltWorkflowForRecovery({ workflowId: s.workflowId, reason: REASON, now: NOW });
		const { relay } = makeRelay(s.broker, { currentAgent: s.handoff.targetAgent, deliveryMode: "notice" });
		await relay.handbackResolvedContent("captured answer from the lost session");

		const row = rawRow(s.broker, s.handoff.handoffId);
		expect(row.status).toBe("failed");
		expect(row.handback_text).toBeNull();
		expect(
			s.broker.control.listRelayHandoffs(COLLAB).filter((h) => h.status === "handed_back"),
		).toEqual([]);
	});

	it("resumeWorkflow afterwards starts a new phase run with a fresh handoff", async () => {
		const s = await acceptedWorkflow();
		s.broker.control.haltWorkflowForRecovery({ workflowId: s.workflowId, reason: REASON, now: NOW });

		s.broker.control.resumeWorkflow({ workflowId: s.workflowId, now: "2026-04-21T01:10:00.000Z" });
		await waitFor(() => s.broker.control.getWorkflowPhaseRuns(s.workflowId).length === 2);

		const runs = s.broker.control.getWorkflowPhaseRuns(s.workflowId);
		expect(runs).toHaveLength(2);
		const fresh = runs[1]!;
		expect(fresh.phaseIndex).toBe(0);
		expect(fresh.endedAt).toBeNull();
		expect(fresh.phaseRunId).not.toBe(s.run.phaseRunId);
		expect(fresh.chainId).not.toBe(s.run.chainId);

		const wf = s.broker.control.getWorkflow(s.workflowId)!;
		expect(wf.status).toBe("running");
		expect(wf.currentPhaseIndex).toBe(0);

		const freshHandoff = s.broker.control
			.listRelayHandoffs(COLLAB)
			.find((h) => h.chainId === fresh.chainId);
		expect(freshHandoff).toBeDefined();
		expect(freshHandoff!.handoffId).not.toBe(s.handoff.handoffId);
		expect(freshHandoff!.status).toBe("pending");
		expect(turnState(s.broker).unresolved_handoff_id).toBe(freshHandoff!.handoffId);
	});

	it("the resume seed carries the reason and the old chain", async () => {
		const s = await acceptedWorkflow();
		s.broker.control.haltWorkflowForRecovery({ workflowId: s.workflowId, reason: REASON, now: NOW });

		s.broker.control.resumeWorkflow({ workflowId: s.workflowId, now: "2026-04-21T01:10:00.000Z" });

		// Read before the driver's deferred kickoff consumes the marker.
		const marker = readResumeSeedMarker(s.broker.control.getWorkflow(s.workflowId)!.workflowContext);
		expect(marker).not.toBeNull();
		expect(marker!.phaseIndex).toBe(0);
		expect(marker!.haltReason).toBe(REASON);
		expect(marker!.chainId).toBe(s.run.chainId);

		// Let the deferred kickoff finish before the broker is stopped.
		await waitFor(() => s.broker.control.getWorkflowPhaseRuns(s.workflowId).length === 2);
		expect(s.broker.control.getWorkflowPhaseRuns(s.workflowId)).toHaveLength(2);
	});

	it("no-op on halted, done and canceled workflows", async () => {
		for (const status of ["halted", "done", "canceled"] as const) {
			const s = await acceptedWorkflow();
			s.broker.db
				.prepare("UPDATE workflows SET status = ?, halt_reason = 'earlier', updated_at = ? WHERE workflow_id = ?")
				.run(status, T0, s.workflowId);
			const snapshot = () => ({
				workflow: s.broker.db.prepare("SELECT * FROM workflows").all(),
				phases: s.broker.db.prepare("SELECT * FROM workflow_phases").all(),
				chains: s.broker.db.prepare("SELECT * FROM relay_chains").all(),
				handoffs: s.broker.db.prepare("SELECT * FROM relay_handoff").all(),
				turn: s.broker.db.prepare("SELECT * FROM relay_turn_state").all(),
			});
			const before = snapshot();
			const emitted = vi.fn();
			s.broker.events.on("workflow.halted", emitted);

			const result = s.broker.control.haltWorkflowForRecovery({
				workflowId: s.workflowId,
				reason: REASON,
				now: NOW,
			});

			expect(result).toEqual({ halted: false, failedHandoffId: null, closedPhaseRunId: null });
			expect(snapshot()).toEqual(before);
			expect(emitted).not.toHaveBeenCalled();
		}
	});

	it("unknown workflow throws", () => {
		const broker = bootBroker();
		expect(() =>
			broker.control.haltWorkflowForRecovery({ workflowId: "wf_missing", reason: REASON, now: NOW }),
		).toThrow(/unknown workflowId wf_missing/);
	});

	it("from running with no open phase run: halts without touching chains", async () => {
		const s = await acceptedWorkflow();
		// Close the phase run as a completed attempt would, leaving the workflow running.
		s.broker.db
			.prepare("UPDATE workflow_phases SET ended_at = ?, outcome = 'done' WHERE phase_run_id = ?")
			.run("2026-04-21T00:30:00.000Z", s.run.phaseRunId);
		const chainsBefore = s.broker.db.prepare("SELECT * FROM relay_chains").all();
		const handoffsBefore = s.broker.db.prepare("SELECT * FROM relay_handoff").all();
		const turnBefore = turnState(s.broker);

		const result = s.broker.control.haltWorkflowForRecovery({
			workflowId: s.workflowId,
			reason: REASON,
			now: NOW,
		});

		expect(result).toEqual({ halted: true, failedHandoffId: null, closedPhaseRunId: null });
		const wf = s.broker.control.getWorkflow(s.workflowId)!;
		expect(wf.status).toBe("halted");
		expect(wf.haltReason).toBe(REASON);
		expect(s.broker.db.prepare("SELECT * FROM relay_chains").all()).toEqual(chainsBefore);
		expect(s.broker.db.prepare("SELECT * FROM relay_handoff").all()).toEqual(handoffsBefore);
		expect(turnState(s.broker)).toEqual(turnBefore);
	});

	it("emits workflow.halted once", async () => {
		const s = await acceptedWorkflow();
		const emitted = vi.fn();
		s.broker.events.on("workflow.halted", emitted);

		s.broker.control.haltWorkflowForRecovery({ workflowId: s.workflowId, reason: REASON, now: NOW });

		expect(emitted).toHaveBeenCalledTimes(1);
		expect(emitted).toHaveBeenCalledWith({ workflowId: s.workflowId, reason: REASON });
	});
});

describe("runWorkflowHaltForRecovery", () => {
	it("passes the input through and returns whether the workflow halted", async () => {
		const haltWorkflowForRecovery = vi.fn(() => ({ halted: true }));
		const result = await runWorkflowHaltForRecovery({
			broker: { control: { haltWorkflowForRecovery } },
			workflowId: "wf_1",
			reason: "stalled",
			now: NOW,
		});
		expect(result).toEqual({ halted: true });
		expect(haltWorkflowForRecovery).toHaveBeenCalledWith({ workflowId: "wf_1", reason: "stalled", now: NOW });
	});
});
