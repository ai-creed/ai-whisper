import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations, openDatabase } from "../packages/broker/src/index.ts";
import { rawOutcome, type WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import {
	appendRunEvent,
	readRunEvents,
	readRunRecord,
	runDir,
	writeRunRecord,
	type RunEvent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { createStateReader, type StateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import { runEventEntries } from "../packages/cli/src/auto-run/timeline.ts";
import { isConfirmedHost, isHostAlive, observeRun } from "../packages/cli/src/auto-run/wait.ts";
import {
	killRecordedMounts,
	killRunHost,
	runAutoRunRestart,
} from "../packages/cli/src/commands/auto-run/restart.ts";
import { runAutoRunResume } from "../packages/cli/src/commands/auto-run/resume.ts";

const T0 = Date.parse("2026-11-29T12:00:00.000Z");
const WORKTREE = "/repo/.worktrees/nightly";
const HOST = { pid: 100, startTime: "t0" };

function record(over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129120000_0a1",
		name: "nightly",
		repoRoot: "/repo",
		worktree: WORKTREE,
		branch: "feat/nightly",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date(T0 - 3 * 3600_000).toISOString(),
		host: HOST,
		collabId: "c1",
		workflowId: "w1",
		...over,
	};
}

function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "running",
		haltReason: null,
		updatedAt: new Date(T0).toISOString(),
		phaseName: "plan-execution",
		round: 1,
		latestPhaseRun: null,
		...over,
	};
}

function reader(
	snapshot: WorkflowSnapshot | null,
	collab: { collabId: string; status: string } | null = { collabId: "c1", status: "active" },
): StateReader {
	return {
		readCollabForWorkspace: (root) => (root === WORKTREE ? collab : null),
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => snapshot,
	};
}

function event(type: RunEvent["type"], fields: Record<string, unknown> = {}): void {
	appendRunEvent("ar_20261129120000_0a1", { at: new Date(T0 - 60_000).toISOString(), type, ...fields });
}

interface Calls {
	log: string[];
	input: Parameters<typeof runAutoRunRestart>[0];
}

function deps(snapshot: WorkflowSnapshot | null, opts: { hostAlive?: boolean; r?: StateReader } = {}): Calls {
	const log: string[] = [];
	let alive = opts.hostAlive ?? false;
	return {
		log,
		input: {
			run: "nightly",
			origin: null,
			reader: opts.r ?? reader(snapshot),
			nowMs: T0,
			isHostAlive: (host) => host !== null && alive,
			isHostConfirmed: () => alive,
			killHost: async (host) => {
				log.push(`killHost:${host.pid}`);
				alive = false;
			},
			killStrayMounts: async (r) => {
				log.push(`killStrayMounts:${r.collabId}`);
			},
			launchHost: (runId, mode) => {
				log.push(`launchHost:${runId}:${mode}`);
			},
		},
	};
}

const types = (): string[] => readRunEvents("ar_20261129120000_0a1").map((e) => e.type);
const restartEvent = (): RunEvent | undefined => readRunEvents("ar_20261129120000_0a1").filter((e) => e.type === "restart").at(-1);

describe("auto-run restart", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-restart-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it("refuses a healthy run, a finished run, and a halted run whose host is alive", async () => {
		writeRunRecord(record());
		const cases: Array<[WorkflowSnapshot, string]> = [
			[workflow(), "running"],
			[workflow({ status: "done" }), "done"],
			[workflow({ status: "halted", haltReason: "needs input" }), "halted"],
		];
		for (const [snapshot, state] of cases) {
			const d = deps(snapshot, { hostAlive: true });
			await expect(runAutoRunRestart(d.input)).rejects.toThrow(
				`auto-run nightly is ${state}; restart applies to a lost or stalled pair.`,
			);
			expect(d.log).toEqual([]);
		}
		expect(types()).toEqual([]);
		expect(readRunRecord("ar_20261129120000_0a1")?.host).toEqual(HOST);
	});

	it("accepts a halted run whose host is dead, records resume:false and does not change the workflow", async () => {
		writeRunRecord(record());
		const d = deps(workflow({ status: "halted", haltReason: "needs input" }));
		expect(await runAutoRunRestart(d.input)).toBe("Restarted auto-run nightly (restart 1).");
		expect(d.log).toEqual(["killStrayMounts:c1", "launchHost:ar_20261129120000_0a1:restart"]);
		expect(types()).toEqual(["restart"]);
		expect(restartEvent()).toMatchObject({
			at: new Date(T0).toISOString(),
			resume: false,
			workflowWas: "halted",
			reason: "pair lost",
		});
		expect(readRunRecord("ar_20261129120000_0a1")).toMatchObject({ host: null, collabId: "c1", workflowId: "w1" });
	});

	it("accepts a running run whose host is dead and records resume:true", async () => {
		writeRunRecord(record());
		const d = deps(workflow());
		await runAutoRunRestart(d.input);
		expect(restartEvent()).toMatchObject({ resume: true, workflowWas: "running", reason: "pair lost" });
		expect(types()).not.toContain("limit_wait_abandoned");
	});

	it("from a paused limit wait: records limit_wait_abandoned and resume:true", async () => {
		writeRunRecord(record());
		event("limit_wait", { agent: "claude", resetAt: T0 + 3600_000 });
		const d = deps(workflow({ status: "paused" }));
		await runAutoRunRestart(d.input);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned", "restart"]);
		expect(restartEvent()).toMatchObject({ resume: true, workflowWas: "paused", reason: "pair lost" });
	});

	it("from a limit-caused halt: records limit_wait_abandoned and resume:true", async () => {
		writeRunRecord(record());
		event("limit_wait", { agent: "codex", resetAt: T0 + 3600_000 });
		const d = deps(workflow({ status: "halted", haltReason: "agent went silent" }));
		await runAutoRunRestart(d.input);
		expect(types()).toEqual(["limit_wait", "limit_wait_abandoned", "restart"]);
		expect(restartEvent()).toMatchObject({ resume: true, workflowWas: "halted" });
	});

	it("does not treat a limit wait that already ended as abandoned", async () => {
		writeRunRecord(record());
		event("limit_wait", { agent: "codex" });
		event("limit_resumed");
		const d = deps(workflow({ status: "halted", haltReason: "needs input" }));
		await runAutoRunRestart(d.input);
		expect(types()).toEqual(["limit_wait", "limit_resumed", "restart"]);
		expect(restartEvent()).toMatchObject({ resume: false });
	});

	it("refuses when the recorded collab is no longer active for the worktree", async () => {
		writeRunRecord(record());
		const collabs = [null, { collabId: "c2", status: "active" }, { collabId: "c1", status: "stopped" }];
		for (const collab of collabs) {
			const d = deps(null, { r: reader(workflow(), collab) });
			await expect(runAutoRunRestart(d.input)).rejects.toThrow(
				"auto-run nightly: its collab c1 is no longer active, so its workflow cannot be continued. Park it for the operator.",
			);
			expect(d.log).toEqual([]);
		}
		expect(types()).toEqual([]);
	});

	it("never stops the collab", async () => {
		const dbPath = path.join(root, "state.db");
		const db = openDatabase(dbPath);
		applyMigrations(db);
		db.prepare(
			"INSERT INTO collab (collab_id, workspace_root, display_name, status, workspace_id, created_at, updated_at) VALUES ('c1', ?, 'nightly', 'active', 'ws1', ?, ?)",
		).run(WORKTREE, new Date(T0).toISOString(), new Date(T0).toISOString());
		db.close();
		writeRunRecord(record());
		const real = createStateReader(dbPath);
		const d = deps(null, { r: { ...real, readWorkflow: () => workflow() } });

		await runAutoRunRestart(d.input);

		// The only dependencies restart has are the kills and the launch; none of them stops a collab.
		expect(d.log).toEqual(["killStrayMounts:c1", "launchHost:ar_20261129120000_0a1:restart"]);
		const check = new Database(dbPath, { readonly: true });
		try {
			expect(check.prepare("SELECT status FROM collab WHERE collab_id = 'c1'").get()).toEqual({
				status: "active",
			});
		} finally {
			check.close();
		}
	});

	it("kills a live host before launching the new one", async () => {
		writeRunRecord(record());
		// Alive, running, and nothing has moved for 46 minutes: stalled.
		const d = deps(workflow({ updatedAt: new Date(T0 - 46 * 60_000).toISOString() }), { hostAlive: true });
		await runAutoRunRestart(d.input);
		expect(d.log).toEqual(["killHost:100", "killStrayMounts:c1", "launchHost:ar_20261129120000_0a1:restart"]);
		expect(restartEvent()).toMatchObject({ resume: true, workflowWas: "running", reason: "stalled" });
	});

	it("resumes a workflow the previous restart halted for recovery but never resumed", async () => {
		writeRunRecord(record());
		// The previous restart saw a running workflow; its host halted it for recovery and died.
		event("restart", { resume: true, workflowWas: "running", reason: "pair lost" });
		event("pair_bound", { collabId: "c1" });
		event("host_exited", { exit: "error" });
		const d = deps(workflow({ status: "halted", haltReason: "pair lost" }));
		await runAutoRunRestart(d.input);
		expect(restartEvent()).toMatchObject({ resume: true, workflowWas: "running", reason: "pair lost" });
	});

	it("does not resume a halt after the previous restart's resume was recorded", async () => {
		writeRunRecord(record());
		event("restart", { resume: true, workflowWas: "running", reason: "pair lost" });
		event("restart_resumed", { workflowId: "w1" });
		const d = deps(workflow({ status: "halted", haltReason: "reviewer rejected twice" }));
		await runAutoRunRestart(d.input);
		expect(restartEvent()).toMatchObject({ resume: false, workflowWas: "halted" });
	});

	describe("restart lock", () => {
		const lock = () => path.join(runDir("ar_20261129120000_0a1"), "restart.lock");

		it("a second restart while one holds the lock is refused and launches nothing", async () => {
			writeRunRecord(record());
			mkdirSync(lock(), { recursive: true });
			const d = deps(workflow());
			await expect(runAutoRunRestart(d.input)).rejects.toThrow("auto-run nightly is already being restarted.");
			expect(d.log).toEqual([]);
			expect(types()).toEqual([]);
			expect(existsSync(lock())).toBe(true);
		});

		it("the lock is released after a restart and after a refusal", async () => {
			writeRunRecord(record());
			await runAutoRunRestart(deps(workflow()).input);
			expect(existsSync(lock())).toBe(false);
			writeRunRecord(record());
			await expect(runAutoRunRestart(deps(workflow(), { hostAlive: true }).input)).rejects.toThrow(
				"restart applies to a lost or stalled pair",
			);
			expect(existsSync(lock())).toBe(false);
		});

		it("a lock older than five minutes is broken", async () => {
			writeRunRecord(record());
			mkdirSync(lock(), { recursive: true });
			const old = new Date(T0 - 6 * 60_000);
			utimesSync(lock(), old, old);
			const d = deps(workflow());
			await runAutoRunRestart(d.input);
			expect(d.log).toEqual(["killStrayMounts:c1", "launchHost:ar_20261129120000_0a1:restart"]);
			expect(existsSync(lock())).toBe(false);
		});

		it("two concurrent restarts launch one host", async () => {
			writeRunRecord(record());
			const first = deps(workflow());
			const second = deps(workflow());
			const results = await Promise.allSettled([
				runAutoRunRestart(first.input),
				runAutoRunRestart(second.input),
			]);
			expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
			expect([...first.log, ...second.log].filter((l) => l.startsWith("launchHost"))).toHaveLength(1);
		});
	});

	it("counts restarts from the run's restart events", async () => {
		writeRunRecord(record());
		await runAutoRunRestart(deps(workflow()).input);
		writeRunRecord(record());
		expect(await runAutoRunRestart(deps(workflow()).input)).toBe("Restarted auto-run nightly (restart 2).");
	});

	it("a restarted run's host counts as alive for its first minute, like a fresh start", async () => {
		writeRunRecord(record());
		await runAutoRunRestart(deps(workflow()).input);
		const observe = (nowMs: number) =>
			observeRun("ar_20261129120000_0a1", { reader: reader(workflow()), nowMs, isHostAlive: () => false });
		expect(observe(T0 + 30_000).hostAlive).toBe(true);
		expect(observe(T0 + 61_000).hostAlive).toBe(false);
	});

	it("a halt is not reported while the restarted host has yet to resume it", async () => {
		writeRunRecord(record());
		await runAutoRunRestart(deps(workflow()).input);
		const halted = workflow({ status: "halted", haltReason: "pair lost" });
		const observe = () => observeRun("ar_20261129120000_0a1", { reader: reader(halted), nowMs: T0 + 5000, isHostAlive: () => true });
		appendRunEvent("ar_20261129120000_0a1", { at: new Date(T0 + 3000).toISOString(), type: "pair_bound", collabId: "c1" });
		expect(rawOutcome(observe())).toBeNull();
		appendRunEvent("ar_20261129120000_0a1", { at: new Date(T0 + 4000).toISOString(), type: "restart_resumed" });
		expect(rawOutcome(observe())).toEqual({ outcome: "halted", detail: "pair lost" });
	});

	it("a halt is reported only once the restarted pair is bound, and a dead host in that window is pair_lost", async () => {
		writeRunRecord(record());
		const halted = workflow({ status: "halted", haltReason: "needs input" });
		await runAutoRunRestart(deps(halted).input);
		const observe = (alive: boolean) =>
			observeRun("ar_20261129120000_0a1", { reader: reader(halted), nowMs: T0 + 5000, isHostAlive: () => alive });
		writeRunRecord(record({ host: { pid: 200, startTime: "t1" } }));
		expect(rawOutcome(observe(true))).toBeNull();
		expect(rawOutcome(observe(false))?.outcome).toBe("pair_lost");
		appendRunEvent("ar_20261129120000_0a1", { at: new Date(T0 + 4000).toISOString(), type: "pair_bound", collabId: "c1" });
		expect(rawOutcome(observe(true))).toEqual({ outcome: "halted", detail: "needs input" });
	});

	it("auto-run resume is refused while the restarted pair is not bound", async () => {
		writeRunRecord(record());
		const halted = workflow({ status: "halted", haltReason: "needs input" });
		await runAutoRunRestart(deps(halted).input);
		const resumed: string[] = [];
		const resume = () =>
			runAutoRunResume({
				run: "nightly",
				message: "Use per-process caching.",
				reason: "Spec section 4.",
				by: "supervisor",
				origin: null,
				reader: reader(halted),
				isHostAlive: () => true,
				resumeWorkflow: async (_r, message) => {
					resumed.push(message);
				},
				now: () => new Date(T0 + 5000).toISOString(),
			});
		await expect(resume()).rejects.toThrow(
			"auto-run nightly is restarting; wait for the new pair before resuming.",
		);
		expect(resumed).toEqual([]);
		appendRunEvent("ar_20261129120000_0a1", { at: new Date(T0 + 4000).toISOString(), type: "pair_bound", collabId: "c1" });
		await resume();
		expect(resumed).toEqual(["Use per-process caching."]);
	});
});

describe("restart_failed in the timeline", () => {
	it("renders as a plain line with its detail", () => {
		const at = new Date(T0).toISOString();
		expect(
			runEventEntries([{ at, type: "restart_failed", detail: "codex mount did not bind within 120000 ms" }]),
		).toMatchObject([
			{ at, actor: "ai-whisper", kind: "event", text: "restart failed: codex mount did not bind within 120000 ms" },
		]);
	});
});

describe("host identity before a signal", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-restart-id-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});
	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	/** The real liveness and identity checks over a pid that is alive with start time `current`. */
	const checks = (current: string | null) => {
		const ps = { isPidAlive: () => true, readStartTime: () => current };
		return {
			isHostAlive: (host: RunRecord["host"]) => host !== null && isHostAlive(host, ps),
			isHostConfirmed: (host: NonNullable<RunRecord["host"]>) => isConfirmedHost(host, ps),
		};
	};
	const stalled = () => workflow({ updatedAt: new Date(T0 - 46 * 60_000).toISOString() });

	it("an empty recorded start time with a live pid: restart refuses and signals nothing", async () => {
		writeRunRecord(record({ host: { pid: 100, startTime: "" } }));
		const d = deps(stalled());
		Object.assign(d.input, checks("t9"));
		await expect(runAutoRunRestart(d.input)).rejects.toThrow(
			"auto-run nightly: its host (pid 100) may still be running but could not be confirmed; stop that process and retry.",
		);
		expect(d.log).toEqual([]);
		expect(types()).toEqual([]);
	});

	it("a matching readable start time is signalled as before", async () => {
		writeRunRecord(record());
		const d = deps(stalled());
		Object.assign(d.input, checks("t0"));
		await runAutoRunRestart(d.input);
		expect(d.log[0]).toBe("killHost:100");
	});

	it("a mismatching start time is not signalled and the pid reads as a dead host", async () => {
		writeRunRecord(record());
		const d = deps(workflow());
		Object.assign(d.input, checks("t9"));
		await runAutoRunRestart(d.input);
		expect(d.log).toEqual(["killStrayMounts:c1", "launchHost:ar_20261129120000_0a1:restart"]);
		expect(restartEvent()).toMatchObject({ reason: "pair lost" });
	});

	it("killRunHost sends no signal to a pid whose identity cannot be confirmed", async () => {
		const signals: string[] = [];
		const ps = { isPidAlive: () => true, readStartTime: () => "t9" };
		const processDeps = { signal: (pid: number, sig: NodeJS.Signals) => void signals.push(`${pid}:${sig}`), now: () => 0, sleep: async () => {} };
		await killRunHost({ pid: 100, startTime: "" }, (h) => isConfirmedHost(h, ps), processDeps);
		await killRunHost({ pid: 100, startTime: "t0" }, (h) => isConfirmedHost(h, { ...ps, readStartTime: () => null }), processDeps);
		expect(signals).toEqual([]);
	});
});

describe("killRecordedMounts", () => {
	const mountCommand = (agent: string, worktree = WORKTREE) =>
		`/usr/local/bin/node /x/whisper.js collab mount ${agent} --workspace ${worktree}`;

	function harness(commands: Record<number, string | null>) {
		const live = new Set(Object.keys(commands).map(Number));
		const signals: string[] = [];
		let now = 0;
		return {
			signals,
			deps: {
				readMountPids: (collabId: string) => (collabId === "c1" ? Object.keys(commands).map(Number) : []),
				commandOf: (pid: number) => (live.has(pid) ? (commands[pid] ?? null) : null),
				signal: (pid: number, sig: NodeJS.Signals) => {
					signals.push(`${pid}:${sig}`);
					if (sig === "SIGKILL" || pid !== 3) live.delete(pid);
				},
				now: () => now,
				sleep: async (ms: number) => {
					now += ms;
				},
			},
		};
	}

	it("signals only recorded pids whose command line is a collab mount for this worktree", async () => {
		const h = harness({
			1: mountCommand("claude"),
			2: mountCommand("codex", "/repo/.worktrees/other"),
			6: mountCommand("codex", `${WORKTREE}-2`),
			7: `${mountCommand("codex", `${WORKTREE}-2`)} --verbose`,
			4: "/bin/zsh",
			5: null,
		});
		await killRecordedMounts(record(), h.deps);
		expect(h.signals).toEqual(["1:SIGTERM"]);
	});

	it("sends SIGKILL to a mount still alive after the grace period", async () => {
		const h = harness({ 3: mountCommand("codex") });
		await killRecordedMounts(record(), h.deps);
		expect(h.signals).toEqual(["3:SIGTERM", "3:SIGKILL"]);
	});

	it("does nothing for a run with no collab", async () => {
		const h = harness({ 1: mountCommand("claude") });
		await killRecordedMounts(record({ collabId: null }), h.deps);
		expect(h.signals).toEqual([]);
	});
});
