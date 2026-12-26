import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	removeRunDir,
	runDir,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type { WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import {
	defaultWaiterAlive,
	readSupervisor,
	writeWaiter,
	type WaiterRecord,
} from "../packages/cli/src/auto-run/waiters.ts";
import { runAutoRunWait } from "../packages/cli/src/commands/auto-run/wait.ts";
import { readProcessStartTime } from "../packages/cli/src/runtime/process-start-time.ts";

const T0 = Date.parse("2026-11-29T12:00:00.000Z");
const NOW = new Date(T0).toISOString();
const RUN_ID = "ar_20261129120000_0a1";

function record(): RunRecord {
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
	};
}

function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "running",
		haltReason: null,
		updatedAt: NOW,
		phaseName: "implement",
		round: 1,
		latestPhaseRun: null,
		...over,
	};
}

const halted = () => workflow({ status: "halted", haltReason: "max rounds" });

function stubReader(read: () => WorkflowSnapshot | null): StateReader {
	return {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => read(),
	};
}

function wait(over: Partial<Parameters<typeof runAutoRunWait>[0]> = {}) {
	return runAutoRunWait({
		run: "nightly",
		reader: stubReader(halted),
		now: () => T0,
		sleep: () => Promise.resolve(),
		isHostAlive: () => true,
		origin: "term-1",
		pid: process.pid,
		startTime: "",
		isWaiterAlive: () => true,
		...over,
	});
}

const waitersDir = () => path.join(runDir(RUN_ID), "waiters");
const waiterFiles = () => (existsSync(waitersDir()) ? readdirSync(waitersDir()) : []);

function waiter(over: Partial<WaiterRecord> = {}): WaiterRecord {
	return { pid: process.pid, startTime: "", origin: "term-1", at: NOW, ...over };
}

function putWaiterFile(name: string, content: WaiterRecord | string): void {
	mkdirSync(waitersDir(), { recursive: true });
	writeFileSync(
		path.join(waitersDir(), name),
		typeof content === "string" ? content : JSON.stringify(content),
	);
}

describe("auto-run waiter records", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-waiters-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
		writeRunRecord(record());
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it("wait writes a record and removes it on every outcome, on a thrown error and on a signal", async () => {
		for (const last of [halted(), workflow({ status: "done" }), workflow({ status: "canceled" })]) {
			let current = workflow();
			let during: unknown;
			await wait({
				reader: stubReader(() => current),
				sleep: () => {
					during = readSupervisor(RUN_ID, () => true);
					current = last;
					return Promise.resolve();
				},
			});
			expect(during, last.status).toEqual({ origin: "term-1", since: NOW });
			expect(waiterFiles(), last.status).toEqual([]);
		}

		await expect(
			wait({
				reader: stubReader(() => workflow()),
				sleep: () => Promise.reject(new Error("did not terminate")),
			}),
		).rejects.toThrow("did not terminate");
		expect(waiterFiles()).toEqual([]);

		let onExit: (() => void) | undefined;
		let afterSignal: string[] | undefined;
		let current = workflow();
		await wait({
			reader: stubReader(() => current),
			onSignal: (handler) => {
				onExit = handler;
			},
			sleep: () => {
				expect(waiterFiles()).toHaveLength(1);
				onExit!();
				afterSignal = waiterFiles();
				current = halted();
				return Promise.resolve();
			},
		});
		expect(afterSignal).toEqual([]);
	});

	it("a record whose process is dead is ignored", () => {
		putWaiterFile("1-aaaaaaaa.json", waiter());
		expect(readSupervisor(RUN_ID, () => false)).toBeNull();
		expect(waiterFiles()).toEqual(["1-aaaaaaaa.json"]);
	});

	it("the newest live waiter wins, and the earlier one after it exits", () => {
		const newer = "2026-11-29T10:05:00.000Z";
		const older = "2026-11-29T10:00:00.000Z";
		// The newer record sorts first by name, so name order alone picks the wrong one.
		putWaiterFile("1-aaaaaaaa.json", waiter({ pid: 2, origin: "b", at: newer }));
		putWaiterFile("2-aaaaaaaa.json", waiter({ pid: 1, origin: "a", at: older }));
		expect(readSupervisor(RUN_ID, () => true)).toEqual({ origin: "b", since: newer });
		expect(readSupervisor(RUN_ID, (w) => w.pid !== 2)).toEqual({ origin: "a", since: older });

		putWaiterFile("3-aaaaaaaa.json", waiter({ origin: "c", at: newer }));
		expect(readSupervisor(RUN_ID, () => true)).toEqual({ origin: "c", since: newer });
	});

	it("a half-written or non-JSON record is ignored", () => {
		putWaiterFile("0-aaaaaaaa.json", "{");
		putWaiterFile("1-aaaaaaaa.json", "null");
		putWaiterFile("2-aaaaaaaa.json", JSON.stringify({ pid: "7" }));
		putWaiterFile("3-aaaaaaaa.json", waiter());
		putWaiterFile("9-aaaaaaaa.json", "not json");
		expect(readSupervisor(RUN_ID, () => true)).toEqual({ origin: "term-1", since: NOW });
	});

	it("a run with no waiter has no supervisor", () => {
		expect(readSupervisor(RUN_ID, () => true)).toBeNull();
	});

	it("wait prunes dead records when it begins; readSupervisor never deletes", async () => {
		putWaiterFile("999-aaaaaaaa.json", waiter({ pid: 999 }));
		putWaiterFile("5-aaaaaaaa.json", waiter({ pid: 5 }));
		const alive = (w: Pick<WaiterRecord, "pid">) => w.pid !== 999;
		readSupervisor(RUN_ID, alive);
		expect(waiterFiles()).toHaveLength(2);
		await wait({ isWaiterAlive: alive });
		expect(waiterFiles()).toEqual(["5-aaaaaaaa.json"]);
	});

	it("removing a record twice is safe", () => {
		const remove = writeWaiter(RUN_ID, waiter());
		expect(waiterFiles()).toHaveLength(1);
		remove();
		remove();
		expect(waiterFiles()).toEqual([]);
	});

	it("defaultWaiterAlive: this process is alive, an exited child is not", () => {
		expect(
			defaultWaiterAlive({
				pid: process.pid,
				startTime: readProcessStartTime(process.pid) ?? "",
			}),
		).toBe(true);
		const child = spawnSync(process.execPath, ["-e", ""]);
		expect(defaultWaiterAlive({ pid: child.pid, startTime: "" })).toBe(false);
	});

	it("wait's text and exit code are the same with a waiter record", async () => {
		putWaiterFile("5-aaaaaaaa.json", waiter({ origin: "other" }));
		const result = await wait();
		expect(result).toEqual({
			text: "auto-run nightly (ar_20261129120000_0a1): halted\nreason: max rounds",
			exitCode: 10,
		});
	});

	it("wait reports the outcome when its record cannot be written", async () => {
		writeFileSync(waitersDir(), "in the way");
		await expect(wait()).resolves.toMatchObject({ exitCode: 10 });
	});

	it("removeRunDir deletes a run folder that holds waiter records", () => {
		writeWaiter(RUN_ID, waiter());
		expect(waiterFiles()).toHaveLength(1);
		removeRunDir(RUN_ID);
		expect(existsSync(runDir(RUN_ID))).toBe(false);
	});

	it("a wait whose run is removed before it registers fails and leaves no folder", async () => {
		// `now` is read for the record's time: after the run was resolved, before the record is written.
		let removed = false;
		const removeOnceThenTell = () => {
			if (!removed) removeRunDir(RUN_ID);
			removed = true;
			return T0;
		};
		await expect(wait({ now: removeOnceThenTell })).rejects.toThrow(RUN_ID);
		expect(readdirSync(path.dirname(runDir(RUN_ID)))).toEqual([]);
	});
});
