import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrokerRuntime } from "../packages/broker/src/index.ts";
import { createWorkflowDriver } from "../packages/broker/src/runtime/workflow-driver.ts";
import type { HostTickContext } from "../packages/cli/src/auto-run/host.ts";
import {
	CONTINUE_LINE,
	createLimitController,
	LIMIT_EXPIRED_REASON,
	LIMIT_RETRY_MS,
} from "../packages/cli/src/auto-run/limit-controller.ts";
import { inLimitWait } from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	readRunEvents,
	readRunRecord,
	writeRunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { buildHistory } from "../packages/cli/src/auto-run/show.ts";
import { createStateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import { waitForRun } from "../packages/cli/src/auto-run/wait.ts";
import { runAutoRunResume } from "../packages/cli/src/commands/auto-run/resume.ts";
import { createFakePty } from "./helpers/fake-pty.ts";

const RUN_ID = "ar_20261129130000_e1e1e1";
const COLLAB_ID = "collab_limit";
const START = Date.parse("2026-11-29T13:00:00.000Z");
const HOUR = 60 * 60_000;
/** The claude limit wording with no reset time the parser can read. */
const LIMIT_MESSAGE = "You've hit your session limit\n";

type Broker = ReturnType<typeof createBrokerRuntime>;

describe("auto-run limit expiry against the real broker", () => {
	const originalRoot = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;
	let broker: Broker;
	let sqlitePath: string;
	const clock = { t: START };
	const iso = (): string => new Date(clock.t).toISOString();

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-limit-expiry-"));
		process.env.AI_WHISPER_STATE_ROOT = path.join(root, "state");
		mkdirSync(path.join(root, "workspace"), { recursive: true });
		sqlitePath = path.join(root, "state.db");
		clock.t = START;
		broker = createBrokerRuntime({
			sqlitePath,
			runWorkflowDriver: false,
			runDiagnosticsSweep: false,
			runDaemonHeartbeat: false,
			runBrokerDaemonSweep: false,
		});
	});
	afterEach(async () => {
		await broker.stop();
		if (originalRoot !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalRoot;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(root, { recursive: true, force: true });
	});

	/** A collab, both bindings, an SDD workflow, its first phase run and the accepted first handoff. */
	function seedRun(maxRounds = 3): { workflowId: string; handoffId: string } {
		const workspace = path.join(root, "workspace");
		broker.control.startCollab({
			collabId: COLLAB_ID,
			workspaceRoot: workspace,
			displayName: "limit",
			orchestratorEnabled: true,
			orchestratorMaxRounds: 3,
			now: iso(),
		});
		for (const agent of ["claude", "codex"] as const) {
			broker.control.setSessionBinding({
				collabId: COLLAB_ID,
				agentType: agent,
				sessionId: `session_${agent}`,
				bindingSource: "adopted",
				now: iso(),
			});
		}
		const { workflowId } = broker.control.createWorkflow({
			collabId: COLLAB_ID,
			workflowType: "spec-driven-development",
			specPath: "docs/spec.md",
			roleBindings: { implementer: "claude", reviewer: "codex" },
			now: iso(),
		});
		const { handoffId } = broker.control.beginPhaseRun({
			workflowId,
			phaseIndex: 0,
			phaseName: "spec-refining",
			initialHandoffStep: "review",
			kickoffText: "Review the spec.",
			sender: "claude",
			target: "codex",
			maxRounds,
			now: iso(),
		});
		broker.control.acceptRelayHandoff({ handoffId, acceptedAt: iso() });
		writeRunRecord({
			runId: RUN_ID,
			name: "limit",
			repoRoot: workspace,
			worktree: workspace,
			branch: "feat/limit",
			baseCommit: "abc123",
			specPath: "docs/spec.md",
			specSha256: "deadbeef",
			implementer: "claude",
			reviewer: "codex",
			maxJudgementResumes: 2,
			setupCommand: null,
			createdAt: iso(),
			host: { pid: 4242, startTime: "alive" },
			collabId: COLLAB_ID,
			workflowId,
		});
		appendRunEvent(RUN_ID, { at: iso(), type: "workflow_started", workflowId });
		return { workflowId, handoffId };
	}

	function harness() {
		const reader = createStateReader(sqlitePath);
		const ptys = { claude: createFakePty(), codex: createFakePty() };
		const newController = () =>
			createLimitController({
				runId: RUN_ID,
				now: () => clock.t,
				pauseWorkflow: async (workflowId) => broker.control.pauseWorkflow({ workflowId, now: iso() }),
				resumeWorkflow: async (workflowId, message) =>
					broker.control.resumeWorkflow({
						workflowId,
						now: iso(),
						...(message !== undefined ? { message } : {}),
					}),
				haltForRecovery: async (workflowId, reason) => {
					broker.control.haltWorkflowForRecovery({ workflowId, reason, now: iso() });
				},
				lastHandbackAt: (workflowId) => reader.readLastHandbackAt(workflowId),
			});
		const ctx = (): HostTickContext => {
			const record = readRunRecord(RUN_ID)!;
			return {
				record,
				workflow: reader.readWorkflow(record.workflowId!),
				ptys,
				recentOutput: () => "",
				lastOutputAt: () => clock.t,
			};
		};
		const wait = () =>
			waitForRun({
				runId: RUN_ID,
				reader,
				now: () => clock.t,
				sleep: async (ms) => {
					clock.t += ms;
				},
				isHostAlive: () => true,
			});
		const resume = (message: string, reason: string) =>
			runAutoRunResume({
				run: RUN_ID,
				message,
				reason,
				by: "supervisor",
				origin: null,
				reader,
				isHostAlive: () => true,
				resumeWorkflow: async (record, text) =>
					broker.control.resumeWorkflow({ workflowId: record.workflowId!, now: iso(), message: text }),
				now: iso,
			});
		return { reader, ptys, newController, ctx, wait, resume };
	}

	type Harness = ReturnType<typeof harness>;
	type Controller = ReturnType<Harness["newController"]>;

	/** Codex shows the limit; one tick starts the wait and pauses the workflow. */
	async function limitAndTick(h: Harness, controller: Controller): Promise<void> {
		controller.feed("codex", LIMIT_MESSAGE);
		await controller.tick(h.ctx());
	}

	/** Waits out the retry, resumes, and hits the limit again, until the controller gives up. */
	async function waitUntilExpired(h: Harness, controller: Controller, workflowId: string): Promise<void> {
		for (;;) {
			clock.t += LIMIT_RETRY_MS;
			await controller.tick(h.ctx());
			const status = h.reader.readWorkflow(workflowId)?.status;
			if (status === "halted") return;
			expect(status).toBe("running");
			await limitAndTick(h, controller);
			expect(h.reader.readWorkflow(workflowId)?.status).toBe("paused");
		}
	}

	async function kickoffDriver(): Promise<void> {
		const driver = createWorkflowDriver({
			broker: { control: broker.control, events: broker.events },
			headReader: { readHead: async () => "f".repeat(40) },
			sweepIntervalMs: 5,
		});
		driver.start();
		await new Promise((resolve) => setTimeout(resolve, 60));
		driver.stop();
	}

	/** The first handoff of a phase run's chain. */
	function firstHandoffId(chainId: string): string | undefined {
		const row = broker.db
			.prepare("SELECT handoff_id FROM relay_handoff WHERE chain_id = ? ORDER BY created_at, rowid LIMIT 1")
			.get(chainId) as { handoff_id: string } | undefined;
		return row?.handoff_id;
	}

	function phaseRuns(workflowId: string) {
		return broker.control.getWorkflowPhaseRuns(workflowId);
	}

	it("expiry from a real paused limit wait", async () => {
		const { workflowId, handoffId } = seedRun();
		const h = harness();
		const controller = h.newController();

		await limitAndTick(h, controller);
		expect(h.reader.readWorkflow(workflowId)?.status).toBe("paused");
		expect(inLimitWait(readRunEvents(RUN_ID))).toBe(true);

		await waitUntilExpired(h, controller, workflowId);
		expect(clock.t - START).toBe(24 * HOUR);

		const workflow = broker.control.getWorkflow(workflowId)!;
		expect(workflow.status).toBe("halted");
		expect(workflow.haltReason).toBe(LIMIT_EXPIRED_REASON);
		expect(phaseRuns(workflowId).map((run) => run.outcome)).toEqual(["escalated"]);
		expect(broker.control.getRelayHandoff(handoffId)!.status).toBe("failed");
		const events = readRunEvents(RUN_ID);
		expect(events.at(-1)?.type).toBe("limit_wait_expired");
		expect(inLimitWait(events)).toBe(false);
		expect([...h.ptys.claude.writes, ...h.ptys.codex.writes]).not.toContain(CONTINUE_LINE);

		expect(await h.wait()).toEqual({ outcome: "halted", detail: LIMIT_EXPIRED_REASON });

		const resumed = await h.resume(
			"The usage limit has cleared; continue the spec review.",
			"Spec section 8: a limit expiry is not a spec question.",
		);
		expect(resumed).toMatch(/judgement resume 1 of 2/);
		expect(readRunEvents(RUN_ID).at(-1)).toMatchObject({
			type: "judgement_resume",
			haltReason: LIMIT_EXPIRED_REASON,
		});

		await kickoffDriver();
		const runs = phaseRuns(workflowId);
		expect(runs).toHaveLength(2);
		expect(runs[1]!.phaseIndex).toBe(runs[0]!.phaseIndex);
		const fresh = firstHandoffId(runs[1]!.chainId);
		expect(fresh).toBeDefined();
		expect(fresh).not.toBe(handoffId);
	});

	it("the 24-hour count survives a restart", async () => {
		const { workflowId } = seedRun();
		const h = harness();
		// (The new host's halt-and-resume is reduced to a resume: the count is what this test checks.)
		await waitTenHoursThenRestart(h, workflowId);

		const controller = h.newController();
		await limitAndTick(h, controller);
		expect(h.reader.readWorkflow(workflowId)?.status).toBe("paused");
		await waitUntilExpired(h, controller, workflowId);

		expect(clock.t - START).toBe(24 * HOUR);
		expect(broker.control.getWorkflow(workflowId)!.haltReason).toBe(LIMIT_EXPIRED_REASON);
		expect(await h.wait()).toEqual({ outcome: "halted", detail: LIMIT_EXPIRED_REASON });
	});

	/** 10 h of waits, then the host is lost: restart abandons the wait and resumes the workflow. */
	async function waitTenHoursThenRestart(h: Harness, workflowId: string): Promise<void> {
		const controller = h.newController();
		await limitAndTick(h, controller);
		while (clock.t - START < 10 * HOUR) {
			clock.t += LIMIT_RETRY_MS;
			await controller.tick(h.ctx());
			await limitAndTick(h, controller);
		}
		appendRunEvent(RUN_ID, { at: iso(), type: "limit_wait_abandoned" });
		appendRunEvent(RUN_ID, { at: iso(), type: "restart", resume: true, workflowWas: "paused", reason: "pair lost" });
		broker.control.resumeWorkflow({ workflowId, now: iso() });
		appendRunEvent(RUN_ID, { at: iso(), type: "pair_bound", collabId: COLLAB_ID });
		appendRunEvent(RUN_ID, { at: iso(), type: "restart_resumed", workflowId });
	}

	it("after a restart, a handback in the database separates a new wait from the old one", async () => {
		const { workflowId, handoffId } = seedRun();
		const h = harness();
		await waitTenHoursThenRestart(h, workflowId);

		const controller = h.newController();
		await controller.tick(h.ctx());
		expect(readRunEvents(RUN_ID).at(-1)?.type).toBe("restart_resumed");
		// The pair works for two days; codex hands back the spec review.
		clock.t += 48 * HOUR;
		broker.control.handoffBackRelay({
			handoffId,
			senderAgent: "codex",
			targetAgent: "claude",
			requestText: "Approved: the spec is ready.",
			now: iso(),
		});
		clock.t += 2000;
		await controller.tick(h.ctx());

		await limitAndTick(h, controller);
		const waitStart = clock.t;
		while (clock.t - waitStart < 14 * HOUR) {
			clock.t += LIMIT_RETRY_MS;
			await controller.tick(h.ctx());
			await limitAndTick(h, controller);
		}
		expect(h.reader.readWorkflow(workflowId)?.status).toBe("paused");
		expect(readRunEvents(RUN_ID).map((e) => e.type)).not.toContain("limit_wait_expired");
	});

	it("a busy database at the expiry check defers expiry instead of reading as no handback", async () => {
		const { workflowId, handoffId } = seedRun();
		const h = harness();
		await waitTenHoursThenRestart(h, workflowId);

		const lock = { held: false };
		let lookups = 0;
		const controller = createLimitController({
			runId: RUN_ID,
			now: () => clock.t,
			pauseWorkflow: async (id) => broker.control.pauseWorkflow({ workflowId: id, now: iso() }),
			resumeWorkflow: async (id, message) =>
				broker.control.resumeWorkflow({
					workflowId: id,
					now: iso(),
					...(message !== undefined ? { message } : {}),
				}),
			haltForRecovery: async (id, reason) => {
				broker.control.haltWorkflowForRecovery({ workflowId: id, reason, now: iso() });
			},
			// The real reader, run while another connection holds the database exclusively.
			lastHandbackAt: (id) => {
				lookups += 1;
				if (!lock.held) return h.reader.readLastHandbackAt(id);
				// A copy of the database that another connection holds exclusively: the real reader
				// meets SQLITE_BUSY on every attempt.
				const copy = path.join(root, "locked.db");
				rmSync(copy, { force: true });
				broker.db.exec(`VACUUM INTO '${copy}'`);
				const holder = new Database(copy);
				try {
					holder.pragma("locking_mode = EXCLUSIVE");
					holder.exec("BEGIN EXCLUSIVE");
					return createStateReader(copy).readLastHandbackAt(id);
				} finally {
					holder.close();
				}
			},
		});
		await controller.tick(h.ctx());
		// The pair works and codex hands back; only the database knows.
		clock.t += HOUR;
		broker.control.handoffBackRelay({
			handoffId,
			senderAgent: "codex",
			targetAgent: "claude",
			requestText: "Approved: the spec is ready.",
			now: iso(),
		});
		clock.t += 2000;
		await controller.tick(h.ctx());

		// A new 14-hour wait: with the old 10 hours, the events alone reach 24 hours, and every
		// lookup the controller makes meets a busy database.
		lookups = 0;
		lock.held = true;
		await limitAndTick(h, controller);
		const waitStart = clock.t;
		while (lookups < 2 && clock.t - waitStart < 20 * HOUR) {
			clock.t += LIMIT_RETRY_MS;
			await controller.tick(h.ctx());
			await limitAndTick(h, controller);
		}
		expect(lookups).toBe(2);
		expect(readRunEvents(RUN_ID).map((e) => e.type)).not.toContain("limit_wait_expired");
		expect(h.reader.readWorkflow(workflowId)?.status).not.toBe("halted");

		// Once the database is readable, the handback splits the count and the wait goes on.
		lock.held = false;
		await limitAndTick(h, controller);
		clock.t += LIMIT_RETRY_MS;
		await controller.tick(h.ctx());
		expect(readRunEvents(RUN_ID).map((e) => e.type)).not.toContain("limit_wait_expired");
	}, 60_000);

	it("history keeps a direct resume the host never saw, and lists the host's own resume once", async () => {
		const { workflowId } = seedRun();
		const h = harness();
		const controller = h.newController();
		const history = () => {
			const events = readRunEvents(RUN_ID);
			const { lifecycle } = h.reader.readWorkflowHistoryStrict(workflowId, events)!;
			return buildHistory(events, lifecycle).map((item) =>
				item.kind === "operator_resume" ? [item.kind, item.message, item.origin] : [item.kind],
			);
		};
		const direct = ["operator_resume", "Use the API key instead.", null];

		await limitAndTick(h, controller);
		clock.t += 1000;
		broker.control.resumeWorkflow({ workflowId, now: iso(), message: "Use the API key instead." });
		clock.t += 1000;
		await controller.tick(h.ctx());
		expect(history()).toEqual([direct, ["limit_wait"]]);

		clock.t += LIMIT_RETRY_MS;
		await controller.tick(h.ctx());
		expect(history()).toEqual([["limit_resumed"], direct, ["limit_wait"]]);

		clock.t += 60_000;
		await limitAndTick(h, controller);
		expect(h.reader.readWorkflow(workflowId)?.status).toBe("paused");
		clock.t += LIMIT_RETRY_MS;
		await controller.tick(h.ctx());
		expect(h.reader.readWorkflow(workflowId)?.status).toBe("running");
		expect(history()).toEqual([
			["limit_resumed"],
			["limit_wait"],
			["limit_resumed"],
			direct,
			["limit_wait"],
		]);
	});

	it("an ordinary halt is reported and resumed", async () => {
		const { workflowId, handoffId } = seedRun(1);
		const h = harness();
		const controller = h.newController();
		broker.db
			.prepare("UPDATE relay_handoff SET handback_text = ? WHERE handoff_id = ?")
			.run("Not approved: the spec leaves the error format open.", handoffId);
		broker.control.applyOrchestratorVerdict({
			handoffId,
			verdict: "findings",
			confidence: 0.9,
			reason: "unresolved findings",
			now: iso(),
		});
		const haltReason = broker.control.getWorkflow(workflowId)!.haltReason!;
		expect(haltReason).toMatch(/max-rounds-reached/);

		// No limit was seen, so the controller leaves the halt alone.
		await controller.tick(h.ctx());
		clock.t += HOUR;
		await controller.tick(h.ctx());
		expect(readRunEvents(RUN_ID).map((e) => e.type)).toEqual(["workflow_started"]);

		expect(await h.wait()).toEqual({ outcome: "halted", detail: haltReason });
		await h.resume("Use the error format of spec section 3.", "Spec section 3 defines the error format.");
		await kickoffDriver();
		const runs = phaseRuns(workflowId);
		expect(runs).toHaveLength(2);
		expect(runs[0]!.outcome).toBe("escalated");
		const fresh = firstHandoffId(runs[1]!.chainId);
		expect(fresh).toBeDefined();
		expect(fresh).not.toBe(handoffId);
	});
});
