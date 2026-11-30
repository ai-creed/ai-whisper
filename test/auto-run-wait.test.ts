import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	appendRunEvent,
	runDir,
	writeRunRecord,
	type RunEvent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import {
	conditionKey,
	STALL_MS,
	WAIT_EXIT_CODES,
	type WorkflowSnapshot,
} from "../packages/cli/src/auto-run/run-state.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import {
	formatWaitResult,
	isConfirmedHost,
	isHostAlive,
	observeRun,
	waitForRun,
} from "../packages/cli/src/auto-run/wait.ts";

const T0 = Date.parse("2026-11-29T12:00:00.000Z");
const RUN_ID = "ar_20261129120000_0a1";

function record(over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: RUN_ID,
		name: "nightly",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/run",
		branch: "auto/run",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 3,
		setupCommand: null,
		createdAt: "2026-11-29T10:00:00.000Z",
		host: { pid: 100, startTime: "t0" },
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
		phaseName: "implement",
		round: 1,
		latestPhaseRun: null,
		...over,
	};
}

function event(type: RunEvent["type"], extra: Record<string, unknown> = {}): RunEvent {
	return { at: new Date(T0).toISOString(), type, ...extra };
}

function stubReader(read: () => WorkflowSnapshot | null): StateReader {
	return {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => read(),
	};
}

function fakeClock(start = T0) {
	let now = start;
	let sleeps = 0;
	return {
		now: () => now,
		sleep: async (ms: number) => {
			sleeps += 1;
			if (sleeps > 1000) {
				throw new Error("fake clock: more than 1000 sleeps — waitForRun did not terminate");
			}
			await new Promise((resolve) => setImmediate(resolve));
			now += ms;
		},
	};
}

describe("auto-run wait", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-wait-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
		writeRunRecord(record());
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	function wait(
		read: () => WorkflowSnapshot | null,
		opts: { alive?: () => boolean; clock?: ReturnType<typeof fakeClock> } = {},
	) {
		const clock = opts.clock ?? fakeClock();
		return waitForRun({
			runId: RUN_ID,
			reader: stubReader(read),
			now: clock.now,
			sleep: clock.sleep,
			isHostAlive: opts.alive ?? (() => true),
		});
	}

	it("returns done", async () => {
		const r = await wait(() => workflow({ status: "done" }));
		expect(r.outcome).toBe("done");
	});

	it("returns halted with the halt reason", async () => {
		const r = await wait(() => workflow({ status: "halted", haltReason: "max rounds" }));
		expect(r).toEqual({ outcome: "halted", detail: "max rounds" });
	});

	it("returns canceled", async () => {
		const r = await wait(() => workflow({ status: "canceled" }));
		expect(r.outcome).toBe("canceled");
	});

	it("returns pair_lost when the host is dead", async () => {
		const r = await wait(() => workflow(), { alive: () => false });
		expect(r.outcome).toBe("pair_lost");
	});

	it("returns stalled after the stall window", async () => {
		const clock = fakeClock(T0 + STALL_MS);
		const r = await wait(() => workflow(), { clock });
		expect(r.outcome).toBe("stalled");
	});

	it("returns setup_failed", async () => {
		appendRunEvent(RUN_ID, event("setup_failed"));
		const r = await wait(() => null);
		expect(r.outcome).toBe("setup_failed");
	});

	it("setup_failed carries the event's detail through to the reason line", async () => {
		appendRunEvent(RUN_ID, event("setup_failed", { detail: "setup command exited 2: missing lockfile" }));
		const r = await wait(() => null);
		expect(formatWaitResult(record(), r)).toBe(
			`auto-run nightly (${RUN_ID}): setup_failed\nreason: setup command exited 2: missing lockfile`,
		);
	});

	it("keeps polling through failing reads and returns the outcome once a read succeeds", async () => {
		let polls = 0;
		const r = await wait(() => {
			polls += 1;
			if (polls <= 2) throw Object.assign(new Error("database is locked"), { code: "SQLITE_BUSY_SNAPSHOT" });
			return workflow({ status: "halted", haltReason: "max rounds" });
		});
		expect(r).toEqual({ outcome: "halted", detail: "max rounds" });
		expect(polls).toBe(3);
	});

	describe("while the workflow state cannot be read", () => {
		const failingRead = (): never => {
			throw Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR" });
		};

		it("one failed read with a dead host does not report a lost pair", async () => {
			let polls = 0;
			const r = await wait(
				() => {
					polls += 1;
					if (polls === 1) failingRead();
					return workflow({ status: "done" });
				},
				{ alive: () => false },
			);
			expect(r.outcome).toBe("done");
		});

		it("a host seen dead on two consecutive failed reads is a lost pair", async () => {
			let polls = 0;
			const r = await wait(
				() => {
					polls += 1;
					return failingRead();
				},
				{ alive: () => false },
			);
			expect(r).toEqual({ outcome: "pair_lost", detail: "host is gone; the workflow state could not be read" });
			expect(polls).toBe(2);
		});

		it("a live host between two failed reads resets the count", async () => {
			const alive = [false, true, false, false];
			let polls = 0;
			const r = await wait(failingRead, { alive: () => alive[Math.min(polls++, alive.length - 1)]! });
			expect(r.outcome).toBe("pair_lost");
			expect(polls).toBe(4);
		});

		it("a stopped event is reported as canceled", async () => {
			appendRunEvent(RUN_ID, event("stopped"));
			const r = await wait(failingRead);
			expect(r).toEqual({ outcome: "canceled", detail: "run was canceled" });
		});

		it("a setup_failed event is reported", async () => {
			appendRunEvent(RUN_ID, event("setup_failed", { detail: "setup command exited 1" }));
			const r = await wait(failingRead);
			expect(r).toEqual({ outcome: "setup_failed", detail: "setup command exited 1" });
		});

		it("rejects with the read error after five minutes of failed reads", async () => {
			const clock = fakeClock();
			await expect(wait(failingRead, { clock })).rejects.toThrow(
				"auto-run nightly: the workflow state could not be read for 5 minutes (disk I/O error)",
			);
			expect(clock.now() - T0).toBe(5 * 60_000);
		});

		it("a reader that recovers within five minutes behaves normally", async () => {
			const clock = fakeClock();
			let polls = 0;
			const r = await wait(
				() => {
					polls += 1;
					if (clock.now() - T0 < 4 * 60_000) failingRead();
					return polls < 60 ? workflow() : workflow({ status: "halted", haltReason: "max rounds" });
				},
				{ clock },
			);
			expect(r).toEqual({ outcome: "halted", detail: "max rounds" });
		});
	});

	it("keeps waiting on a halted workflow while its live host is in a limit wait, and returns halted after limit_wait_expired", async () => {
		appendRunEvent(RUN_ID, event("limit_wait"));
		let polls = 0;
		const r = await wait(() => {
			polls += 1;
			if (polls === 3) appendRunEvent(RUN_ID, event("limit_wait_expired"));
			return workflow({ status: "halted", haltReason: "usage limit" });
		});
		expect(r).toEqual({ outcome: "halted", detail: "usage limit" });
		expect(polls).toBe(3);
	});

	it("returns pair_lost for a halted workflow whose host died", async () => {
		const r = await wait(() => workflow({ status: "halted", haltReason: "boom" }), {
			alive: () => false,
		});
		expect(r.outcome).toBe("pair_lost");
		expect(r.detail).toContain("boom");
	});

	it("keeps waiting while the workflow is running, paused, or in a limit wait", async () => {
		const statuses: WorkflowSnapshot["status"][] = ["running", "paused", "running", "done"];
		let polls = 0;
		const r = await wait(() => {
			const status = statuses[Math.min(polls, statuses.length - 1)]!;
			polls += 1;
			if (polls === 3) appendRunEvent(RUN_ID, event("limit_wait"));
			return workflow({ status });
		});
		expect(r.outcome).toBe("done");
		expect(polls).toBe(4);
	});

	it("blocks on a parked halted run and returns once an operator_resume is followed by a new halt", async () => {
		const halted = workflow({ status: "halted", haltReason: "first" });
		const key = conditionKey(
			{
				record: record(),
				events: [],
				workflow: halted,
				hostAlive: true,
				lastActivityMs: null,
				nowMs: T0,
			},
			"halted",
		);
		appendRunEvent(RUN_ID, event("parked", { condition: key }));
		let polls = 0;
		const r = await wait(() => {
			polls += 1;
			if (polls === 3) appendRunEvent(RUN_ID, event("operator_resume"));
			if (polls === 3) return workflow({ status: "running" });
			if (polls > 3) {
				return workflow({
					status: "halted",
					haltReason: "second",
					updatedAt: new Date(T0 + 60_000).toISOString(),
				});
			}
			return halted;
		});
		expect(r).toEqual({ outcome: "halted", detail: "second" });
		expect(polls).toBe(4);
	});

	it("rejects instead of hanging when no outcome ever appears", async () => {
		await expect(wait(() => workflow({ status: "paused" }))).rejects.toThrow("did not terminate");
	});

	it("two concurrent waiters on one run both return the same outcome", async () => {
		let polls = 0;
		const read = () => {
			polls += 1;
			return workflow({ status: polls > 4 ? "done" : "running" });
		};
		const [a, b] = await Promise.all([wait(read), wait(read)]);
		expect(a).toEqual(b);
		expect(a.outcome).toBe("done");
	});

	it("a waiter started after the outcome exists returns it at once", async () => {
		const clock = fakeClock();
		const r = await wait(() => workflow({ status: "done" }), { clock });
		expect(r.outcome).toBe("done");
		expect(clock.now()).toBe(T0);
	});

	it("treats a missing database as not started", async () => {
		let polls = 0;
		const r = await wait(() => {
			polls += 1;
			return polls <= 3 ? null : workflow({ status: "done" });
		});
		expect(r.outcome).toBe("done");
		expect(polls).toBe(4);
	});

	it("throws for an unknown run", async () => {
		await expect(
			waitForRun({
				runId: "nope",
				reader: stubReader(() => null),
				now: () => T0,
				sleep: async () => {},
				isHostAlive: () => true,
			}),
		).rejects.toThrow("No auto-run nope");
	});

	it("observeRun tolerates a null workflowId and uses log mtimes for activity", () => {
		writeRunRecord(record({ workflowId: null }));
		const log = path.join(runDir(RUN_ID), "mount-claude.log");
		mkdirSync(runDir(RUN_ID), { recursive: true });
		writeFileSync(log, "x");
		const when = new Date(T0 - 5000);
		utimesSync(log, when, when);
		const obs = observeRun(RUN_ID, {
			reader: stubReader(() => {
				throw new Error("must not be read");
			}),
			nowMs: T0,
			isHostAlive: () => true,
		});
		expect(obs.workflow).toBeNull();
		expect(obs.lastActivityMs).toBe(T0 - 5000);
		expect(obs.hostAlive).toBe(true);
	});

	it("formatWaitResult prints the outcome and the reason", () => {
		expect(formatWaitResult(record(), { outcome: "halted", detail: "why" })).toBe(
			"auto-run nightly (ar_20261129120000_0a1): halted\nreason: why",
		);
		expect(formatWaitResult(record(), { outcome: "done", detail: "" })).toBe(
			"auto-run nightly (ar_20261129120000_0a1): done",
		);
	});

	it("isHostAlive is false when the pid is alive but the start time differs", () => {
		const host = { pid: 100, startTime: "t0" };
		const deps = { isPidAlive: () => true, readStartTime: () => "t1" };
		expect(isHostAlive(host, deps)).toBe(false);
		expect(isHostAlive(host, { ...deps, readStartTime: () => "t0" })).toBe(true);
		expect(isHostAlive(host, { isPidAlive: () => false, readStartTime: () => "t0" })).toBe(
			false,
		);
	});

	it("isHostAlive reads a live pid as alive when a start time cannot be read", () => {
		const alive = () => true;
		expect(isHostAlive({ pid: 100, startTime: "" }, { isPidAlive: alive, readStartTime: () => "t1" })).toBe(true);
		expect(isHostAlive({ pid: 100, startTime: "t0" }, { isPidAlive: alive, readStartTime: () => null })).toBe(true);
		expect(isHostAlive({ pid: 100, startTime: "" }, { isPidAlive: () => false, readStartTime: () => null })).toBe(
			false,
		);
	});

	it("isConfirmedHost confirms a pid only on a known, readable, equal start time", () => {
		const alive = () => true;
		expect(isConfirmedHost({ pid: 100, startTime: "t0" }, { isPidAlive: alive, readStartTime: () => "t0" })).toBe(true);
		expect(isConfirmedHost({ pid: 100, startTime: "" }, { isPidAlive: alive, readStartTime: () => "" })).toBe(false);
		expect(isConfirmedHost({ pid: 100, startTime: "t0" }, { isPidAlive: alive, readStartTime: () => null })).toBe(false);
		expect(isConfirmedHost({ pid: 100, startTime: "t0" }, { isPidAlive: alive, readStartTime: () => "t1" })).toBe(false);
		expect(isConfirmedHost({ pid: 100, startTime: "t0" }, { isPidAlive: () => false, readStartTime: () => "t0" })).toBe(
			false,
		);
	});

	it("isHostAlive tolerates a null host for 60 seconds after creation", () => {
		const createdAt = "2026-11-29T10:00:00.000Z";
		const created = Date.parse(createdAt);
		expect(isHostAlive(null, undefined, { createdAt, nowMs: created + 59_000 })).toBe(true);
		expect(isHostAlive(null, undefined, { createdAt, nowMs: created + 61_000 })).toBe(false);
	});

	it("WAIT_EXIT_CODES are distinct and done is 0", () => {
		const codes = Object.values(WAIT_EXIT_CODES);
		expect(new Set(codes).size).toBe(codes.length);
		expect(WAIT_EXIT_CODES.done).toBe(0);
	});
});
