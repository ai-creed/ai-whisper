import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateTaskBrief } from "@ai-whisper/broker";
import { viewDeps } from "./helpers/auto-run-view-deps.ts";
import { runAutoRunList } from "../packages/cli/src/commands/auto-run/list.ts";
import { runAutoRunPark } from "../packages/cli/src/commands/auto-run/park.ts";
import {
	formatAutoRunStart,
	runAutoRunStart,
} from "../packages/cli/src/commands/auto-run/start.ts";
import { runAutoRunStop } from "../packages/cli/src/commands/auto-run/stop.ts";
import { runAutoRunWait } from "../packages/cli/src/commands/auto-run/wait.ts";
import { deriveRunState, type WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import { isConfirmedHost, isHostAlive, observeRun } from "../packages/cli/src/auto-run/wait.ts";
import {
	appendRunEvent,
	listRunRecords,
	readRunEvents,
	readRunRecord,
	resolveRun,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type { StateReader } from "../packages/cli/src/auto-run/state-reader.ts";

const T0 = Date.parse("2026-11-29T12:00:00.000Z");
const RUN = "ar_20261129120000_0a1";
const dirs: string[] = [];
const VALID_BRIEF = `## Task
Add a helper.

## Approved approach
Do X.

## Scope
- src/helper.ts
- test/helper.test.ts

## Acceptance checks
- tests pass
`;

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function makeRepo(): string {
	const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "aiw-auto-cmd-")));
	dirs.push(dir);
	git(dir, "init", "-q", "-b", "main");
	git(dir, "config", "user.name", "test");
	git(dir, "config", "user.email", "test@example.com");
	git(dir, "config", "commit.gpgsign", "false");
	writeFileSync(path.join(dir, ".gitignore"), ".worktrees/\n");
	writeFileSync(path.join(dir, "spec.md"), "# spec\n");
	git(dir, "add", ".");
	git(dir, "commit", "-q", "-m", "init");
	return dir;
}

function workflow(over: Partial<WorkflowSnapshot> = {}): WorkflowSnapshot {
	return {
		status: "running",
		haltReason: null,
		updatedAt: new Date(T0).toISOString(),
		phaseName: "implement",
		round: 2,
		latestPhaseRun: null,
		...over,
	};
}

function stubReader(read: () => WorkflowSnapshot | null = () => null): StateReader {
	return {
		readCollabForWorkspace: () => null,
		readBoundAgents: () => [],
		readBinding: () => null,
		readWorkflow: () => read(),
	};
}

function record(over: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129120000_0a1",
		name: "nightly",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/nightly",
		branch: "feat/nightly",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date(T0 - 3 * 3600_000).toISOString(),
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: "w1",
		...over,
	};
}

function fakeClock() {
	let now = T0;
	let sleeps = 0;
	return {
		now: () => now,
		sleep: async (ms: number) => {
			sleeps += 1;
			if (sleeps > 1000) throw new Error("fake clock: waitForRun did not terminate");
			await new Promise((resolve) => setImmediate(resolve));
			now += ms;
		},
	};
}

describe("auto-run commands", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-cmds-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	function start(repo: string, over: Partial<Parameters<typeof runAutoRunStart>[0]> = {}) {
		const launchHost = vi.fn();
		let counter = 0;
		const promise = runAutoRunStart({
			cwd: repo,
			spec: "spec.md",
			name: "nightly",
			origin: null,
			reader: stubReader(),
			isHostAlive: () => true,
			launchHost,
			now: () => new Date(T0),
			randomHex: () => `0000000${counter++}`,
			...over,
		});
		return { promise, launchHost };
	}

	describe("start", () => {
		it("start creates the worktree, writes the record and launches the host once", async () => {
			const repo = makeRepo();
			const { promise, launchHost } = start(repo);
			const result = await promise;

			expect(existsSync(path.join(repo, ".worktrees", "nightly", "spec.md"))).toBe(true);
			expect(launchHost).toHaveBeenCalledTimes(1);
			expect(launchHost).toHaveBeenCalledWith(result.runId);
			const saved = readRunRecord(result.runId)!;
			expect(saved).toMatchObject({
				name: "nightly",
				repoRoot: repo,
				worktree: result.worktree,
				host: null,
				collabId: null,
				workflowId: null,
				specPath: "spec.md",
			});
			expect(formatAutoRunStart(result)).toBe(
				`Auto-run started: ${result.runId}\nworktree: ${result.worktree}\nbranch: ${result.branch}`,
			);
		});

		it("start records spec-driven-development when --type is omitted", async () => {
			const repo = makeRepo();
			const result = await start(repo).promise;
			expect(readRunRecord(result.runId)!.workflowType).toBe("spec-driven-development");
			expect(readRunRecord(result.runId)!.branch).toBe("feat/nightly");
		});

		it("start records each accepted type", async () => {
			const repo = makeRepo();
			writeFileSync(path.join(repo, "brief.md"), VALID_BRIEF);
			git(repo, "add", ".");
			git(repo, "commit", "-q", "-m", "brief");
			const cases = [
				["quick-task", "brief.md"],
				["complex-bug-fixing", "spec.md"],
				["ralph-loop", "spec.md"],
			] as const;
			for (const [index, [type, spec]] of cases.entries()) {
				const result = await start(repo, {
					workflowType: type,
					spec,
					name: type,
					randomHex: () => `1000000${index}`,
				}).promise;
				expect(readRunRecord(result.runId)!.workflowType).toBe(type);
			}
		});

		it("start refuses deliberation and unknown types before touching git", async () => {
			const repo = makeRepo();
			for (const [type, pattern] of [
				["deliberation", /does not run deliberation/],
				["bogus", /Unknown workflow type/],
			] as const) {
				const { promise, launchHost } = start(repo, { workflowType: type });
				await expect(promise).rejects.toThrow(pattern);
				expect(launchHost).not.toHaveBeenCalled();
				expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
				expect(listRunRecords()).toEqual([]);
			}
		});

		it("a type error wins over a missing spec", async () => {
			const repo = makeRepo();
			const error = (await start(repo, { workflowType: "deliberation", spec: "nope.md" })
				.promise.catch((e: unknown) => e)) as Error;
			expect(error.message).toMatch(/deliberation/);
			expect(error.message).not.toMatch(/Spec file not found/);
		});

		it("quick-task preflight refuses a failing brief with every violation and creates nothing", async () => {
			const repo = makeRepo();
			const text = "## Task\nDo it.\n";
			writeFileSync(path.join(repo, "brief.md"), text);
			const { violations } = validateTaskBrief(text);
			expect(violations.length).toBeGreaterThanOrEqual(2);
			const { promise, launchHost } = start(repo, {
				workflowType: "quick-task",
				spec: "brief.md",
			});
			const error = (await promise.catch((e: unknown) => e)) as Error;
			expect(error).toBeInstanceOf(Error);
			expect(error.message).toContain("Task brief failed the quick-task scope gate");
			for (const violation of violations) expect(error.message).toContain(violation);
			expect(launchHost).not.toHaveBeenCalled();
			expect(existsSync(path.join(repo, ".worktrees", "nightly"))).toBe(false);
			expect(git(repo, "branch", "--list")).not.toContain("feat/nightly");
			expect(listRunRecords()).toEqual([]);
		});

		it("quick-task preflight validates the calling checkout's bytes", async () => {
			const repo = makeRepo();
			writeFileSync(path.join(repo, "brief.md"), "## Task\nDo it.\n");
			git(repo, "add", "brief.md");
			git(repo, "commit", "-m", "invalid brief");
			writeFileSync(path.join(repo, "brief.md"), VALID_BRIEF);
			const result = await start(repo, { workflowType: "quick-task", spec: "brief.md" })
				.promise;
			expect(readFileSync(path.join(result.worktree, "brief.md"), "utf8")).toBe(VALID_BRIEF);
			expect(git(result.worktree, "log", "-1", "--format=%s")).toMatch(
				/^docs\(spec\): brief.md/,
			);
		});

		it("non-quick-task types get no content check", async () => {
			const repo = makeRepo();
			const result = await start(repo, { workflowType: "ralph-loop" }).promise;
			expect(readRunRecord(result.runId)!.workflowType).toBe("ralph-loop");
		});

		it("a missing or out-of-repo input is refused for every type", async () => {
			const repo = makeRepo();
			const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), "aiw-outside-")));
			dirs.push(outside);
			writeFileSync(path.join(outside, "x.md"), "# x\n");
			for (const type of [
				"spec-driven-development",
				"quick-task",
				"complex-bug-fixing",
				"ralph-loop",
			]) {
				await expect(
					start(repo, { workflowType: type, spec: "missing.md" }).promise,
				).rejects.toThrow(/Spec file not found/);
				await expect(
					start(repo, { workflowType: type, spec: path.join(outside, "x.md") }).promise,
				).rejects.toThrow(/outside the repo root/);
			}
		});

		it("complex-bug-fixing defaults to fix/<name>; --branch overrides", async () => {
			const repo = makeRepo();
			const first = await start(repo, { workflowType: "complex-bug-fixing" }).promise;
			expect(readRunRecord(first.runId)!.branch).toBe("fix/nightly");
			expect(git(repo, "branch", "--list", "fix/nightly")).toContain("fix/nightly");
			const second = await start(repo, {
				workflowType: "complex-bug-fixing",
				name: "other",
				branch: "feat/custom",
				randomHex: () => "11111111",
			}).promise;
			expect(readRunRecord(second.runId)!.branch).toBe("feat/custom");
		});

		it("start refuses a second unfinished run with the same name and leaves git untouched", async () => {
			const repo = makeRepo();
			await start(repo).promise;
			const before = {
				branches: git(repo, "branch", "--list"),
				worktrees: git(repo, "worktree", "list"),
				head: git(repo, "rev-parse", "HEAD"),
			};

			const second = start(repo);
			await expect(second.promise).rejects.toThrow(/already/);

			expect(second.launchHost).not.toHaveBeenCalled();
			expect({
				branches: git(repo, "branch", "--list"),
				worktrees: git(repo, "worktree", "list"),
				head: git(repo, "rev-parse", "HEAD"),
			}).toEqual(before);
		});

		it("start refuses an invalid name before touching git", async () => {
			const repo = makeRepo();
			const { promise, launchHost } = start(repo, { name: "../evil" });
			await expect(promise).rejects.toThrow(/Invalid run name/);
			expect(launchHost).not.toHaveBeenCalled();
			expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
		});

		it("start refuses when implementer and reviewer are the same agent", async () => {
			const repo = makeRepo();
			const { promise, launchHost } = start(repo, {
				implementer: "codex",
				reviewer: "codex",
			});
			await expect(promise).rejects.toThrow(/different agents/);
			expect(launchHost).not.toHaveBeenCalled();
			expect(existsSync(path.join(repo, ".worktrees", "nightly"))).toBe(false);
		});

		it("start applies defaults: feat/<name>, claude, codex, cap 2", async () => {
			const repo = makeRepo();
			const result = await start(repo).promise;
			expect(result.branch).toBe("feat/nightly");
			expect(git(repo, "branch", "--list", "feat/nightly")).toContain("feat/nightly");
			expect(readRunRecord(result.runId)).toMatchObject({
				branch: "feat/nightly",
				implementer: "claude",
				reviewer: "codex",
				maxJudgementResumes: 2,
				setupCommand: null,
			});
		});

		it("a setup_failed run that was stopped reads canceled, and reusing its name names the leftover worktree and branch", async () => {
			const repo = makeRepo();
			const first = await start(repo).promise;
			appendRunEvent(first.runId, {
				at: new Date(T0).toISOString(),
				type: "setup_failed",
				detail: "setup command exited 1",
			});
			const dead = { isHostAlive: () => false, now: () => new Date(T0 + 3600_000) };
			await runAutoRunStop({
				run: "nightly",
				reader: stubReader(),
				nowMs: T0 + 3600_000,
				isHostAlive: dead.isHostAlive,
				isHostConfirmed: () => false,
				cancelWorkflow: () => Promise.resolve(),
				killHost: () => undefined,
				killStrayMounts: () => Promise.resolve(),
				stopCollab: () => undefined,
			});
			const observation = observeRun(first.runId, { reader: stubReader(), nowMs: T0 + 3600_000, isHostAlive: dead.isHostAlive });
			expect(deriveRunState(observation)).toBe("canceled");

			const second = start(repo, dead);
			await expect(second.promise).rejects.toThrow(
				`auto-run nightly: the earlier run ${first.runId} left its worktree ${first.worktree} and branch feat/nightly; pick another name, or remove that worktree and branch first.`,
			);
			expect(second.launchHost).not.toHaveBeenCalled();
		});

		it("start allows reusing the name of a finished run", async () => {
			const repo = makeRepo();
			writeRunRecord(record({ name: "nightly" }));
			const { promise } = start(repo, {
				reader: stubReader(() => workflow({ status: "done" })),
			});
			await expect(promise).resolves.toMatchObject({ branch: "feat/nightly" });
		});
	});

	describe("list", () => {
		const alive = () => true;

		it('prints "No auto-runs." when empty', () => {
			expect(runAutoRunList(viewDeps({ reader: stubReader(), nowMs: T0, isHostAlive: alive }))).toBe(
				"No auto-runs.",
			);
		});

		it("shows run lines newest first, and parked runs with their reason", () => {
			writeRunRecord(record({ runId: "ar_20261127120000_0b2", name: "old", createdAt: new Date(T0 - 2 * 86400_000).toISOString() }));
			writeRunRecord(record());
			const reader = stubReader(() => workflow());
			let out = runAutoRunList(viewDeps({ reader, nowMs: T0, isHostAlive: alive })).split("\n");
			expect(out[0]).toBe(
				"nightly  sdd  running  implement r2  /repo/.worktrees/nightly  3h",
			);
			expect(out[1]).toContain("old  sdd  running");
			expect(out[1]).toMatch(/\s2d$/);

			const halted = stubReader(() => workflow({ status: "halted", haltReason: "escalated" }));
			runAutoRunPark({ run: "nightly", reason: "needs a human", origin: null, reader: halted, nowMs: T0, isHostAlive: alive });
			out = runAutoRunList(viewDeps({ reader: halted, nowMs: T0, isHostAlive: alive })).split("\n");
			expect(out[0]).toBe(
				"nightly  sdd  parked  implement r2  /repo/.worktrees/nightly  3h — needs a human",
			);
		});
	});

	describe("list types", () => {
		it("list shows each run's type, including an unknown one", () => {
			writeRunRecord(record({ runId: "ar_20261127120000_0b2", name: "bug", workflowType: "complex-bug-fixing" }));
			writeRunRecord(record({ runId: "ar_20261127120000_0b3", name: "future", workflowType: "future-type" }));
			const out = runAutoRunList(
				viewDeps({ reader: stubReader(() => workflow()), nowMs: T0, isHostAlive: () => true }),
			);
			expect(out).toContain("  complex-bug-fixing  running");
			expect(out).toContain("  future-type  running");
		});
	});

	describe("park", () => {
		const alive = () => true;

		it("park refuses a healthy run", () => {
			writeRunRecord(record());
			expect(() =>
				runAutoRunPark({
					run: "nightly",
					reason: "why",
					origin: null,
					reader: stubReader(() => workflow()),
					nowMs: T0,
					isHostAlive: alive,
				}),
			).toThrow("auto-run nightly is running; there is nothing to park.");
			expect(readRunEvents("ar_20261129120000_0a1")).toEqual([]);
		});

		it("park refuses an empty reason", () => {
			writeRunRecord(record());
			expect(() =>
				runAutoRunPark({
					run: "nightly",
					reason: "   ",
					origin: null,
					reader: stubReader(() => workflow({ status: "halted", haltReason: "x" })),
					nowMs: T0,
					isHostAlive: alive,
				}),
			).toThrow(/reason/);
			expect(readRunEvents("ar_20261129120000_0a1")).toEqual([]);
		});

		it("park records the condition and a following waitForRun blocks", async () => {
			writeRunRecord(record());
			const halted = () => workflow({ status: "halted", haltReason: "escalated" });
			const message = runAutoRunPark({
				run: "nightly",
				reason: "waiting for the operator",
				origin: null,
				reader: stubReader(halted),
				nowMs: T0,
				isHostAlive: alive,
			});
			expect(message).toBe("Parked auto-run nightly: waiting for the operator");
			const events = readRunEvents("ar_20261129120000_0a1");
			expect(events).toHaveLength(1);
			expect(events[0]).toMatchObject({
				type: "parked",
				reason: "waiting for the operator",
				outcome: "halted",
				condition: `halted|halted|${new Date(T0).toISOString()}|100`,
			});

			// Blocks on the parked condition; returns once the workflow leaves it.
			const clock = fakeClock();
			let reads = 0;
			const result = await runAutoRunWait({
				run: "nightly",
				reader: stubReader(() => {
					reads += 1;
					return reads <= 3 ? halted() : workflow({ status: "done" });
				}),
				now: clock.now,
				sleep: clock.sleep,
				isHostAlive: alive,
				origin: null,
				pid: process.pid,
				startTime: "",
				isWaiterAlive: () => true,
			});
			expect(reads).toBeGreaterThan(3);
			expect(result.exitCode).toBe(0);
			expect(result.text).toContain("nightly (ar_20261129120000_0a1): done");
		});
	});

	describe("wait", () => {
		it("returns the formatted result and the exit code of the outcome", async () => {
			writeRunRecord(record());
			const clock = fakeClock();
			const result = await runAutoRunWait({
				run: "ar_20261129120000_0a1",
				reader: stubReader(() => workflow({ status: "halted", haltReason: "escalated" })),
				now: clock.now,
				sleep: clock.sleep,
				isHostAlive: () => true,
				origin: null,
				pid: process.pid,
				startTime: "",
				isWaiterAlive: () => true,
			});
			expect(result.exitCode).toBe(10);
			expect(result.text).toBe("auto-run nightly (ar_20261129120000_0a1): halted\nreason: escalated");
		});
	});

	describe("stop", () => {
		function stop(
			over: Partial<Parameters<typeof runAutoRunStop>[0]> = {},
			wf: WorkflowSnapshot | null = workflow(),
		) {
			const cancelWorkflow = vi.fn((_record: RunRecord) => Promise.resolve());
			const killHost = vi.fn();
			const killStrayMounts = vi.fn((_record: RunRecord) => Promise.resolve());
			const stopCollab = vi.fn((_record: RunRecord & { collabId: string }) => undefined);
			const promise = runAutoRunStop({
				run: "nightly",
				reader: stubReader(() => wf),
				nowMs: T0,
				isHostAlive: () => true,
				isHostConfirmed: () => true,
				cancelWorkflow,
				killHost,
				killStrayMounts,
				stopCollab,
				...over,
			});
			return { promise, cancelWorkflow, killHost, killStrayMounts, stopCollab };
		}

		it("stop appends stopped, cancels a running workflow and signals the host; it does not delete the worktree or branch", async () => {
			const repo = makeRepo();
			const started = await start(repo).promise;
			const saved = readRunRecord(started.runId)!;
			writeRunRecord({ ...saved, host: { pid: 100, startTime: "t0" }, workflowId: "w1" });

			const { promise, cancelWorkflow, killHost } = stop();
			const out = await promise;

			expect(readRunEvents(started.runId).map((e) => e.type)).toEqual(["stopped"]);
			expect(cancelWorkflow).toHaveBeenCalledTimes(1);
			expect(cancelWorkflow.mock.calls[0]![0]).toMatchObject({ runId: started.runId });
			expect(killHost).toHaveBeenCalledWith({ pid: 100, startTime: "t0" });
			expect(out).toBe(
				`Stopped auto-run nightly. Worktree and branch kept: ${started.worktree} (feat/nightly)`,
			);
			expect(existsSync(started.worktree)).toBe(true);
			expect(git(repo, "branch", "--list", "feat/nightly")).toContain("feat/nightly");
			expect(resolveRun("nightly").runId).toBe(started.runId);
		});

		it("stop on a done or canceled run changes nothing", async () => {
			writeRunRecord(record());
			for (const status of ["done", "canceled"] as const) {
				const { promise, cancelWorkflow, killHost } = stop({}, workflow({ status }));
				expect(await promise).toBe(`auto-run nightly is already ${status}.`);
				expect(cancelWorkflow).not.toHaveBeenCalled();
				expect(killHost).not.toHaveBeenCalled();
			}
			expect(readRunEvents("ar_20261129120000_0a1")).toEqual([]);
		});

		it("stop still succeeds when the workflow cannot be canceled, and says so", async () => {
			writeRunRecord(record());
			const { promise, killHost } = stop({
				cancelWorkflow: () => Promise.reject(new Error("broker unreachable")),
			});
			const out = await promise;
			expect(readRunEvents("ar_20261129120000_0a1").map((e) => e.type)).toEqual(["stopped"]);
			expect(killHost).toHaveBeenCalledTimes(1);
			expect(out).toContain("Stopped auto-run nightly.");
			expect(out).toContain("could not cancel the workflow (broker unreachable)");
		});

		it("stop on a run whose host is gone ends its stray mounts and stops its collab, after canceling", async () => {
			writeRunRecord(record());
			const order: string[] = [];
			const { promise, killHost } = stop({
				isHostAlive: () => false,
				cancelWorkflow: async () => void order.push("cancel"),
				killStrayMounts: async (r) => void order.push(`mounts:${r.worktree}`),
				stopCollab: (r) => void order.push(`collab:${r.collabId}`),
			});
			const out = await promise;
			expect(readRunEvents(RUN).map((e) => e.type)).toEqual(["stopped"]);
			expect(order).toEqual(["cancel", "mounts:/repo/.worktrees/nightly", "collab:c1"]);
			expect(killHost).not.toHaveBeenCalled();
			expect(out).toBe("Stopped auto-run nightly. Worktree and branch kept: /repo/.worktrees/nightly (feat/nightly)");
		});

		it("stop on a run whose host is alive leaves mounts and collab to the host", async () => {
			writeRunRecord(record());
			const { promise, killHost, killStrayMounts, stopCollab } = stop();
			await promise;
			expect(killHost).toHaveBeenCalledWith({ pid: 100, startTime: "t0" });
			expect(killStrayMounts).not.toHaveBeenCalled();
			expect(stopCollab).not.toHaveBeenCalled();
		});

		it("stop on a dead-host run reports a collab that could not be stopped", async () => {
			writeRunRecord(record());
			const { promise } = stop({
				isHostAlive: () => false,
				stopCollab: () => {
					throw new Error("collab stop timed out");
				},
			});
			expect(await promise).toContain("could not stop the collab (collab stop timed out)");
		});

		describe("host identity", () => {
			/** The real liveness and identity checks over a pid that is alive with start time `current`. */
			const checks = (current: string | null) => {
				const ps = { isPidAlive: () => true, readStartTime: () => current };
				return {
					isHostAlive: (host: RunRecord["host"]) => host !== null && isHostAlive(host, ps),
					isHostConfirmed: (host: NonNullable<RunRecord["host"]>) => isConfirmedHost(host, ps),
				};
			};

			it("an empty recorded start time with a live pid: no signal, no dead-host cleanup, and it says so", async () => {
				writeRunRecord(record({ host: { pid: 100, startTime: "" } }));
				const { promise, cancelWorkflow, killHost, killStrayMounts, stopCollab } = stop(checks("t9"));
				const out = await promise;
				expect(readRunEvents(RUN).map((e) => e.type)).toEqual(["stopped"]);
				expect(cancelWorkflow).toHaveBeenCalledTimes(1);
				expect(killHost).not.toHaveBeenCalled();
				expect(killStrayMounts).not.toHaveBeenCalled();
				expect(stopCollab).not.toHaveBeenCalled();
				expect(out).toContain("could not confirm host pid 100 is this run's host; no signal sent");
			});

			it("a matching readable start time is signalled as before", async () => {
				writeRunRecord(record());
				const { promise, killHost, killStrayMounts } = stop(checks("t0"));
				await promise;
				expect(killHost).toHaveBeenCalledWith({ pid: 100, startTime: "t0" });
				expect(killStrayMounts).not.toHaveBeenCalled();
			});

			it("a mismatching start time is not signalled and is cleaned up as a dead host", async () => {
				writeRunRecord(record());
				const { promise, killHost, killStrayMounts, stopCollab } = stop(checks("t9"));
				await promise;
				expect(killHost).not.toHaveBeenCalled();
				expect(killStrayMounts).toHaveBeenCalledTimes(1);
				expect(stopCollab).toHaveBeenCalledTimes(1);
			});
		});

		it("stop on a dead-host run with no recorded collab stops no collab", async () => {
			writeRunRecord(record({ collabId: null, workflowId: null }));
			const { promise, killStrayMounts, stopCollab } = stop({ isHostAlive: () => false }, null);
			await promise;
			expect(killStrayMounts).toHaveBeenCalledTimes(1);
			expect(stopCollab).not.toHaveBeenCalled();
		});

		it("stop does not cancel a workflow that has not started and does not signal a missing host", async () => {
			writeRunRecord(record({ host: null, workflowId: null }));
			const { promise, cancelWorkflow, killHost } = stop({}, null);
			await promise;
			expect(cancelWorkflow).not.toHaveBeenCalled();
			expect(killHost).not.toHaveBeenCalled();
			expect(readRunEvents("ar_20261129120000_0a1").map((e) => e.type)).toEqual(["stopped"]);
		});
	});
});
