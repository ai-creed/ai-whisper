import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	isolatedTicks,
	runAutoRunHost,
	type HostDeps,
	type HostExit,
	type HostTickContext,
} from "../packages/cli/src/auto-run/host.ts";
import { LIMIT_HALT_RESUME_MESSAGE } from "../packages/cli/src/auto-run/limit-constants.ts";
import { rawOutcome, type WorkflowSnapshot } from "../packages/cli/src/auto-run/run-state.ts";
import { observeRun } from "../packages/cli/src/auto-run/wait.ts";
import {
	runAutoRunHostCommand,
	runWhisper,
	stopKeepsCollabFor,
} from "../packages/cli/src/commands/auto-run/host.ts";
import { runAutoRunRestart } from "../packages/cli/src/commands/auto-run/restart.ts";
import {
	appendRunEvent,
	readRunEvents,
	readRunRecord,
	runDir,
	writeRunRecord,
	type AutoRunAgent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { createFakePty } from "./helpers/fake-pty.ts";

type FakePty = ReturnType<typeof createFakePty>;

const RUN_ID = "ar_20261129100211_a1b2c3";
const WORKTREE = "/repo/.worktrees/topic";

function makeRecord(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: RUN_ID,
		name: "topic",
		repoRoot: "/repo",
		worktree: WORKTREE,
		branch: "feat/topic",
		baseCommit: "abc123",
		specPath: "docs/superpowers/specs/spec.md",
		specSha256: "deadbeef",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: "pnpm install",
		createdAt: "2026-11-29T10:02:11.000Z",
		host: null,
		collabId: null,
		workflowId: null,
		...overrides,
	};
}

function snapshot(status: WorkflowSnapshot["status"]): WorkflowSnapshot {
	return {
		status,
		haltReason: status === "halted" ? "needs input" : null,
		updatedAt: "2026-11-29T10:05:00.000Z",
		phaseName: "plan-execution",
		round: 1,
		latestPhaseRun: null,
	};
}

interface HarnessOptions {
	setupExitCode?: number;
	/** Agents that never bind. */
	neverBind?: AutoRunAgent[];
	workflowStartStdout?: string;
	/** Status per readWorkflow call; the last entry repeats. */
	statuses?: Array<WorkflowSnapshot["status"]>;
	onTick?: (ctx: HostTickContext, tick: number, h: Harness) => Promise<void> | void;
	shouldStop?: (h: Harness) => boolean;
}

interface Harness {
	deps: HostDeps;
	calls: string[];
	whisperCalls: string[][];
	ptys: Partial<Record<AutoRunAgent, FakePty>>;
	spawns: Array<{ agent: AutoRunAgent; cwd: string; env: NodeJS.ProcessEnv }>;
	bound: string[];
	/** Per agent, the session id and time of its binding; an agent in `bound` without one has a stale row. */
	bindings: Partial<Record<AutoRunAgent, { sessionId: string; updatedAt: string }>>;
	ticks: number;
	clock: { t: number };
}

function makeHarness(options: HarnessOptions = {}): Harness {
	const statuses = options.statuses ?? ["running", "done"];
	let workflowReads = 0;
	let sleeps = 0;
	const h: Harness = {
		calls: [],
		whisperCalls: [],
		ptys: {},
		spawns: [],
		bound: [],
		bindings: {},
		ticks: 0,
		clock: { t: Date.parse("2026-11-29T10:03:00.000Z") },
		deps: undefined as unknown as HostDeps,
	};
	h.deps = {
		runId: RUN_ID,
		spawnMount(agent, cwd, env) {
			h.calls.push(`mount:${agent}`);
			h.spawns.push({ agent, cwd, env });
			const pty = createFakePty();
			h.ptys[agent] = pty;
			if (!options.neverBind?.includes(agent)) bindNow(h, agent);
			return pty;
		},
		runWhisper(args) {
			h.whisperCalls.push(args);
			h.calls.push(`whisper:${args.slice(0, 2).join(" ")}`);
			if (args[0] === "workflow" && args[1] === "start") {
				return {
					exitCode: 0,
					stdout: options.workflowStartStdout ?? "Workflow started: wf_abc123\n",
				};
			}
			return { exitCode: 0, stdout: "" };
		},
		runSetup(command) {
			h.calls.push(`setup:${command}`);
			return { exitCode: options.setupExitCode ?? 0, output: "setup output" };
		},
		grantTrust(paths) {
			h.calls.push(`trust:${paths.join(",")}`);
		},
		reader: {
			readCollabForWorkspace(workspaceRoot) {
				return workspaceRoot === WORKTREE ? { collabId: "col_1", status: "active" } : null;
			},
			readBoundAgents(collabId) {
				return collabId === "col_1" ? [...h.bound] : [];
			},
			readBinding(collabId, agent) {
				if (collabId !== "col_1" || !h.bound.includes(agent)) return null;
				return {
					state: "bound",
					...(h.bindings[agent] ?? { sessionId: `stale_${agent}`, updatedAt: STALE_BINDING_AT }),
				};
			},
			readWorkflow(workflowId) {
				if (workflowId !== "wf_abc123") return null;
				const status = statuses[Math.min(workflowReads, statuses.length - 1)]!;
				workflowReads++;
				return snapshot(status);
			},
		},
		now: () => h.clock.t,
		async sleep(ms) {
			// A host that never finishes must fail the test, not hang it: this sleep never yields to timers.
			if (++sleeps > MAX_SLEEPS) throw new Error("fake clock: the host did not finish");
			h.clock.t += ms;
		},
		env: { PATH: "/bin", AI_WHISPER_AGENT: "claude" },
		hostIdentity: { pid: 4242, startTime: "Sun Nov 29 10:03:00 2026" },
		async onTick(ctx) {
			h.ticks++;
			await options.onTick?.(ctx, h.ticks, h);
		},
		pollMs: 2000,
		bindTimeoutMs: 120_000,
		...(options.shouldStop ? { shouldStop: () => options.shouldStop!(h) } : {}),
	};
	return h;
}

const MAX_SLEEPS = 10_000;

/** When the previous pair bound: before every harness clock reading. */
const STALE_BINDING_AT = "2026-11-29T09:00:00.000Z";

/** The agent's mount binds now, with a new session. */
function bindNow(h: Harness, agent: AutoRunAgent): void {
	if (!h.bound.includes(agent)) h.bound.push(agent);
	h.bindings[agent] = {
		sessionId: `sess_${agent}_${h.spawns.length}`,
		updatedAt: new Date(h.clock.t).toISOString(),
	};
}

function eventTypes(): string[] {
	return readRunEvents(RUN_ID).map((event) => event.type);
}

function hostExitedEvent() {
	return readRunEvents(RUN_ID).find((event) => event.type === "host_exited");
}

function collabStopped(h: Harness): boolean {
	return h.whisperCalls.some((args) => args[0] === "collab" && args[1] === "stop");
}

function expectBothKilled(h: Harness): void {
	expect(h.ptys.claude!.kills.length).toBeGreaterThan(0);
	expect(h.ptys.codex!.kills.length).toBeGreaterThan(0);
}

describe("auto-run host", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-host-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
		writeRunRecord(makeRecord());
	});
	afterEach(() => {
		if (originalEnv !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(root, { recursive: true, force: true });
	});

	it("trusts the broker folder the mounts are handed, with the worktree, before any mount", async () => {
		const h = makeHarness();
		h.deps.brokerTempRoot = "/no/such/aiw-broker-root";
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(h.calls.slice(1, 3)).toEqual([`trust:${WORKTREE},/no/such/aiw-broker-root`, "mount:claude"]);
	});

	it("workflow start receives the recorded type", async () => {
		writeRunRecord(makeRecord({ workflowType: "quick-task" }));
		const h = makeHarness();
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(h.whisperCalls[0]![3]).toBe("quick-task");
	});

	it("runs setup, trust, both mounts and workflow start in order", async () => {
		const h = makeHarness();
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(h.calls.slice(0, 5)).toEqual([
			"setup:pnpm install",
			`trust:${WORKTREE}`,
			"mount:claude",
			"mount:codex",
			"whisper:workflow start",
		]);
		expect(h.whisperCalls[0]).toEqual([
			"workflow",
			"start",
			"--type",
			"spec-driven-development",
			"--spec",
			path.join(WORKTREE, "docs/superpowers/specs/spec.md"),
			"--implementer",
			"claude",
			"--reviewer",
			"codex",
		]);
		for (const spawn of h.spawns) {
			expect(spawn.cwd).toBe(WORKTREE);
			expect(spawn.env.AI_WHISPER_AUTO_RUN_ID).toBe(RUN_ID);
			expect(spawn.env.AI_WHISPER_AGENT).toBeUndefined();
		}
		expect(readRunRecord(RUN_ID)).toMatchObject({
			host: { pid: 4242, startTime: "Sun Nov 29 10:03:00 2026" },
			collabId: "col_1",
			workflowId: "wf_abc123",
		});
		expect(eventTypes()).toEqual([
			"host_started",
			"pair_bound",
			"workflow_started",
			"workflow_status",
			"workflow_status",
			"host_exited",
		]);
	});

	it("starts the reviewer's mount only after the implementer binds", async () => {
		writeRunRecord(makeRecord({ implementer: "codex", reviewer: "claude" }));
		const h = makeHarness({ neverBind: ["codex"] });
		h.deps.bindTimeoutMs = 5000;
		expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
		expect(h.spawns.map((spawn) => spawn.agent)).toEqual(["codex"]);
	});

	it("skips the setup command when the record has none", async () => {
		writeRunRecord(makeRecord({ setupCommand: null }));
		const h = makeHarness();
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(h.calls.some((call) => call.startsWith("setup:"))).toBe(false);
	});

	it("returns setup_failed when the setup command exits non-zero, and starts no mount", async () => {
		const h = makeHarness({ setupExitCode: 1 });
		expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
		expect(h.spawns).toEqual([]);
		const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
		expect(failed?.detail).toEqual(expect.stringContaining("exited 1"));
	});

	it("returns setup_failed when a mount does not bind within the timeout", async () => {
		const h = makeHarness({ neverBind: ["codex"] });
		h.deps.bindTimeoutMs = 5000;
		expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
		expect(h.whisperCalls.some((args) => args[0] === "workflow")).toBe(false);
		const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
		expect(failed?.detail).toEqual(expect.stringContaining("codex"));
	});

	it("returns setup_failed when a mount exits before binding", async () => {
		const h = makeHarness({ neverBind: ["claude"] });
		const sleep = h.deps.sleep.bind(h.deps);
		h.deps.sleep = async (ms) => {
			h.ptys.claude?.emitExit(1);
			await sleep(ms);
		};
		expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
		expect(h.spawns.map((s) => s.agent)).toEqual(["claude"]);
		const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
		expect(failed?.detail).toEqual(expect.stringContaining("exited"));
	});

	describe("binding of a new mount", () => {
		it("a bound row left by a dead mount does not count: the host waits for the new mount's binding", async () => {
			const h = makeHarness({ neverBind: ["codex"] });
			h.bound.push("codex");
			h.deps.bindTimeoutMs = 5000;
			expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
			const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
			expect(failed?.detail).toBe("codex mount did not bind within 5000 ms");
			expect(eventTypes()).not.toContain("pair_bound");
		});

		it("returns only once the stale row has been replaced by the new mount", async () => {
			const h = makeHarness({ neverBind: ["codex"] });
			h.bound.push("claude", "codex");
			let sleeps = 0;
			let replacedAt: number | null = null;
			const sleep = h.deps.sleep.bind(h.deps);
			h.deps.sleep = async (ms) => {
				sleeps++;
				if (sleeps === 4 && h.spawns.length === 2) {
					bindNow(h, "codex");
					replacedAt = h.clock.t;
				}
				await sleep(ms);
			};
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(replacedAt).not.toBeNull();
			const bound = readRunEvents(RUN_ID).find((event) => event.type === "pair_bound");
			expect(Date.parse(bound!.at)).toBeGreaterThanOrEqual(replacedAt!);
		});
	});

	describe("a failing state read does not end a healthy pair", () => {
		const failing = (fails: (call: number) => boolean, read: (call: number) => unknown) => {
			let call = 0;
			return (): never => {
				call++;
				if (fails(call)) throw Object.assign(new Error("disk I/O error"), { code: "SQLITE_IOERR" });
				return read(call) as never;
			};
		};

		it("in the poll loop: the error is logged and the host finishes done", async () => {
			const h = makeHarness({ statuses: ["running", "running", "done"] });
			const real = h.deps.reader.readWorkflow.bind(h.deps.reader);
			h.deps.reader.readWorkflow = failing((call) => call === 2 || call === 3, () => real("wf_abc123"));
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(readFileSync(path.join(runDir(RUN_ID), "host.log"), "utf8")).toContain(
				"state read failed: disk I/O error",
			);
			expectBothKilled(h);
		});

		it("while binding: the host keeps waiting and finishes done", async () => {
			const h = makeHarness();
			const real = h.deps.reader.readCollabForWorkspace.bind(h.deps.reader);
			h.deps.reader.readCollabForWorkspace = failing((call) => call <= 3, () => real(WORKTREE));
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(eventTypes()).not.toContain("setup_failed");
		});

		it("a reader that keeps failing while binding ends in the normal bind timeout", async () => {
			const h = makeHarness();
			h.deps.bindTimeoutMs = 5000;
			h.deps.reader.readCollabForWorkspace = failing(() => true, () => null);
			expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
			const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
			expect(failed?.detail).toBe("claude mount did not bind within 5000 ms");
		});
	});

	it("a failing workflow start reports its stderr in the setup_failed detail", async () => {
		const h = makeHarness();
		h.deps.runWhisper = (args) => {
			h.whisperCalls.push(args);
			if (args[0] === "workflow") {
				return { exitCode: 1, stdout: "", stderr: "Error: no active collab for this workspace\n" };
			}
			return { exitCode: 0, stdout: "" };
		};
		expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
		const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
		expect(failed?.detail).toBe(
			"workflow start printed no workflow id (exit 1): Error: no active collab for this workspace",
		);
		const observation = observeRun(RUN_ID, { reader: h.deps.reader, nowMs: h.clock.t, isHostAlive: () => false });
		expect(rawOutcome(observation)).toEqual({ outcome: "setup_failed", detail: failed?.detail });
	});

	it("the real runWhisper returns the command's stderr with its exit code", () => {
		const script = path.join(root, "fake-whisper.mjs");
		writeFileSync(script, 'process.stderr.write("boom: " + process.argv.slice(2).join(" ")); process.exit(3);\n');
		const saved = process.argv[1];
		process.argv[1] = script;
		try {
			expect(runWhisper(["workflow", "start"], root, process.env)).toEqual({
				exitCode: 3,
				stdout: "",
				stderr: "boom: workflow start",
			});
		} finally {
			process.argv[1] = saved!;
		}
	});

	it("the host command refuses a run id that is not one, before touching anything", async () => {
		const before = readdirSync(root);
		await expect(runAutoRunHostCommand("../../x")).rejects.toThrow('Invalid auto-run id: "../../x"');
		expect(readdirSync(root)).toEqual(before);
	});

	it("returns setup_failed when workflow start prints no workflow id", async () => {
		const h = makeHarness({ workflowStartStdout: "something went wrong\n" });
		expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
		expect(readRunRecord(RUN_ID)?.workflowId).toBeNull();
		expect(eventTypes()).toContain("setup_failed");
		expect(eventTypes()).not.toContain("workflow_started");
	});

	describe("treats an error thrown during setup as a setup failure", () => {
		const expectSetupFailed = async (h: Harness, message: string): Promise<void> => {
			expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
			const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
			expect(failed?.detail).toBe(message);
			expect(collabStopped(h)).toBe(true);
		};

		it("when grantTrust throws", async () => {
			const h = makeHarness();
			h.deps.grantTrust = () => {
				throw new Error("trust lock timed out");
			};
			await expectSetupFailed(h, "trust lock timed out");
			expect(h.spawns).toEqual([]);
		});

		it("when spawnMount throws for the second agent after the first bound", async () => {
			const h = makeHarness();
			const spawn = h.deps.spawnMount.bind(h.deps);
			h.deps.spawnMount = (agent, cwd, env) => {
				if (agent === "codex") throw new Error("pty spawn failed");
				return spawn(agent, cwd, env);
			};
			await expectSetupFailed(h, "pty spawn failed");
			expect(h.ptys.claude!.kills.length).toBeGreaterThan(0);
		});

		it("when runSetup throws", async () => {
			const h = makeHarness();
			h.deps.runSetup = () => {
				throw new Error("setup crashed");
			};
			await expectSetupFailed(h, "setup crashed");
		});

		it("when a mount log cannot be opened, before any terminal is spawned", async () => {
			mkdirSync(path.join(runDir(RUN_ID), "mount-claude.log"), { recursive: true });
			const h = makeHarness();
			expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
			expect(h.spawns).toEqual([]);
			expect(collabStopped(h)).toBe(true);
		});
	});

	it("returns done when a mount exits in the same pass the workflow reads done", async () => {
		const h = makeHarness({
			statuses: ["running", "done"],
			onTick: (_ctx, _tick, harness) => harness.ptys.codex!.emitExit(1),
		});
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(collabStopped(h)).toBe(true);
		expect(eventTypes()).not.toContain("agent_exited");
	});

	it("returns done when the workflow becomes done", async () => {
		const h = makeHarness({ statuses: ["running", "running", "done"] });
		expect(await runAutoRunHost(h.deps)).toBe("done");
	});

	it("returns canceled when the workflow is canceled", async () => {
		const h = makeHarness({ statuses: ["running", "canceled"] });
		expect(await runAutoRunHost(h.deps)).toBe("canceled");
	});

	it("stays alive while the workflow is halted or paused", async () => {
		const h = makeHarness({
			statuses: ["halted", "halted", "paused", "halted", "halted", "done"],
		});
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(h.ticks).toBe(5);
	});

	it("returns agent_exited when a mount exits mid-run and appends an agent_exited event naming the agent", async () => {
		const h = makeHarness({
			statuses: ["running"],
			onTick: (_ctx, tick, harness) => {
				if (tick === 2) harness.ptys.codex!.emitExit(1);
			},
		});
		expect(await runAutoRunHost(h.deps)).toBe("agent_exited");
		const exited = readRunEvents(RUN_ID).find((event) => event.type === "agent_exited");
		expect(exited?.agent).toBe("codex");
	});

	it("returns stopped when shouldStop becomes true", async () => {
		const h = makeHarness({ statuses: ["running"], shouldStop: (harness) => harness.ticks >= 3 });
		expect(await runAutoRunHost(h.deps)).toBe("stopped");
		expect(h.ticks).toBe(3);
		expect(hostExitedEvent()?.exit).toBe("stopped");
	});

	it("returns stopped when shouldStop becomes true while waiting for an agent to bind", async () => {
		const h = makeHarness({
			neverBind: ["codex"],
			shouldStop: (harness) => harness.spawns.length === 2,
		});
		expect(await runAutoRunHost(h.deps)).toBe("stopped");
		expect(h.whisperCalls.some((args) => args[0] === "workflow")).toBe(false);
	});

	describe("kills both terminals and appends host_exited on every exit", () => {
		it("on done", async () => {
			const h = makeHarness();
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expectBothKilled(h);
			expect(hostExitedEvent()?.exit).toBe("done");
		});

		it("on agent_exited", async () => {
			const h = makeHarness({
				statuses: ["running"],
				onTick: (_ctx, tick, harness) => {
					if (tick === 1) harness.ptys.claude!.emitExit(0);
				},
			});
			expect(await runAutoRunHost(h.deps)).toBe("agent_exited");
			expectBothKilled(h);
			expect(hostExitedEvent()?.exit).toBe("agent_exited");
		});

		it("on a thrown error inside the loop, which still reaches the caller", async () => {
			const h = makeHarness({
				statuses: ["running"],
				onTick: (_ctx, tick) => {
					if (tick === 2) throw new Error("boom");
				},
			});
			await expect(runAutoRunHost(h.deps)).rejects.toThrow("boom");
			expectBothKilled(h);
			expect(hostExitedEvent()).toMatchObject({ exit: "error", error: "boom" });
		});

		it("sends SIGKILL to a terminal still alive 10 s after the first kill", async () => {
			const h = makeHarness();
			const start = h.clock.t;
			await runAutoRunHost(h.deps);
			expect(h.ptys.claude!.kills).toEqual([undefined, "SIGKILL"]);
			expect(h.ptys.codex!.kills).toEqual([undefined, "SIGKILL"]);
			expect(h.clock.t - start).toBeGreaterThanOrEqual(10_000);
		});

		it("does not SIGKILL a terminal that exits after the first kill", async () => {
			const h = makeHarness();
			const spawn = h.deps.spawnMount.bind(h.deps);
			h.deps.spawnMount = (agent, cwd, env) => {
				const pty = spawn(agent, cwd, env) as FakePty;
				pty.kill = (signal?: string) => {
					pty.kills.push(signal);
					pty.emitExit(0);
				};
				return pty;
			};
			await runAutoRunHost(h.deps);
			expect(h.ptys.claude!.kills).toEqual([undefined]);
			expect(h.ptys.codex!.kills).toEqual([undefined]);
		});
	});

	describe("stops the collab on done, canceled, stopped and setup_failed", () => {
		const cases: Array<[HostExit, HarnessOptions]> = [
			["done", { statuses: ["done"] }],
			["canceled", { statuses: ["canceled"] }],
			["stopped", { statuses: ["running"], shouldStop: (h) => h.ticks >= 1 }],
			["setup_failed", { setupExitCode: 2 }],
		];
		for (const [exit, options] of cases) {
			it(exit, async () => {
				const h = makeHarness(options);
				expect(await runAutoRunHost(h.deps)).toBe(exit);
				expect(collabStopped(h)).toBe(true);
				expect(h.whisperCalls.at(-1)).toEqual(["collab", "stop"]);
			});
		}
	});

	describe("does not stop the collab on agent_exited or on a thrown error", () => {
		it("agent_exited", async () => {
			const h = makeHarness({
				statuses: ["running"],
				onTick: (_ctx, _tick, harness) => harness.ptys.claude!.emitExit(1),
			});
			expect(await runAutoRunHost(h.deps)).toBe("agent_exited");
			expect(collabStopped(h)).toBe(false);
		});

		it("thrown error", async () => {
			const h = makeHarness({
				statuses: ["running"],
				onTick: () => {
					throw new Error("boom");
				},
			});
			await expect(runAutoRunHost(h.deps)).rejects.toThrow("boom");
			expect(collabStopped(h)).toBe(false);
		});
	});

	it("writes each terminal's output to its mount log", async () => {
		const h = makeHarness({
			statuses: ["running", "done"],
			onTick: (_ctx, _tick, harness) => {
				harness.ptys.claude!.emitData("hello from claude\r\n");
				harness.ptys.codex!.emitData("hello from codex\r\n");
			},
		});
		await runAutoRunHost(h.deps);
		expect(readFileSync(path.join(runDir(RUN_ID), "mount-claude.log"), "utf8")).toBe(
			"hello from claude\r\n",
		);
		expect(readFileSync(path.join(runDir(RUN_ID), "mount-codex.log"), "utf8")).toBe(
			"hello from codex\r\n",
		);
	});

	describe("workflow_status events and timeline rebuilds", () => {
		const statusEvents = () => readRunEvents(RUN_ID).filter((event) => event.type === "workflow_status");

		/** Serves one snapshot per readWorkflow call; the last one repeats. */
		const serve = (h: Harness, snapshots: WorkflowSnapshot[]): void => {
			let reads = 0;
			h.deps.reader.readWorkflow = () => snapshots[Math.min(reads++, snapshots.length - 1)]!;
		};
		const snap = (
			status: WorkflowSnapshot["status"],
			updatedAt: string,
			latestPhaseRun: WorkflowSnapshot["latestPhaseRun"] = null,
		): WorkflowSnapshot => ({
			...snapshot(status),
			updatedAt,
			latestPhaseRun,
		});

		it("appends one workflow_status event per status change and none while the status is unchanged", async () => {
			const h = makeHarness({
				statuses: ["running", "running", "halted", "halted", "running", "paused", "paused", "done"],
			});
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(statusEvents().map((event) => event.status)).toEqual([
				"running",
				"halted",
				"running",
				"paused",
				"done",
			]);
			expect(statusEvents()[1]).toMatchObject({
				status: "halted",
				haltReason: "needs input",
				statusAt: "2026-11-29T10:05:00.000Z",
				phaseRunId: null,
			});
		});

		it("a halted status event carries the escalated phase run's id, and null when that id was already used or the latest run is not escalated", async () => {
			const h = makeHarness();
			serve(h, [
				snap("running", "2026-11-29T10:04:00.000Z", { phaseRunId: "wfp_a", outcome: null }),
				snap("halted", "2026-11-29T10:05:00.000Z", { phaseRunId: "wfp_a", outcome: "escalated" }),
				snap("running", "2026-11-29T10:06:00.000Z", { phaseRunId: "wfp_a", outcome: "escalated" }),
				snap("halted", "2026-11-29T10:06:10.000Z", { phaseRunId: "wfp_a", outcome: "escalated" }),
				snap("running", "2026-11-29T10:07:00.000Z", { phaseRunId: "wfp_b", outcome: null }),
				snap("halted", "2026-11-29T10:08:00.000Z", { phaseRunId: "wfp_b", outcome: "done" }),
				snap("halted", "2026-11-29T10:08:00.000Z", { phaseRunId: "wfp_b", outcome: "done" }),
				snap("done", "2026-11-29T10:09:00.000Z", { phaseRunId: "wfp_c", outcome: "done" }),
			]);
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(statusEvents().map((event) => [event.status, event.statusAt, event.phaseRunId])).toEqual([
				["running", "2026-11-29T10:04:00.000Z", null],
				["halted", "2026-11-29T10:05:00.000Z", "wfp_a"],
				["running", "2026-11-29T10:06:00.000Z", null],
				["halted", "2026-11-29T10:06:10.000Z", null],
				["running", "2026-11-29T10:07:00.000Z", null],
				["halted", "2026-11-29T10:08:00.000Z", null],
				["done", "2026-11-29T10:09:00.000Z", null],
			]);
		});

		it("rebuilds the timeline once when the workflow halts and again on exit", async () => {
			const rebuilds: string[] = [];
			const h = makeHarness({ statuses: ["running", "halted", "halted", "halted", "done"] });
			h.deps.onRebuildTimeline = (runId) => {
				const last = readRunEvents(runId).at(-1);
				rebuilds.push(`${runId}:${last?.type}:${String(last?.status ?? last?.exit)}`);
			};
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(rebuilds).toEqual([
				`${RUN_ID}:workflow_status:halted`,
				`${RUN_ID}:host_exited:done`,
			]);
		});

		it("rebuilds on exit after a setup failure", async () => {
			const rebuilds: string[] = [];
			const h = makeHarness({ setupExitCode: 1 });
			h.deps.onRebuildTimeline = (runId) => rebuilds.push(runId);
			expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
			expect(rebuilds).toEqual([RUN_ID]);
		});

		it("a failing timeline rebuild is logged and never breaks the host", async () => {
			const h = makeHarness({ statuses: ["running", "halted", "done"] });
			h.deps.onRebuildTimeline = () => {
				throw new Error("disk full");
			};
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(hostExitedEvent()?.exit).toBe("done");
			expect(readFileSync(path.join(runDir(RUN_ID), "host.log"), "utf8")).toContain(
				"timeline rebuild failed: disk full",
			);
		});
	});

	it("keeps the collab when stopped by a signal that is not auto-run stop", async () => {
		const h = makeHarness({ statuses: ["running"], shouldStop: (harness) => harness.ticks >= 1 });
		h.deps.stopKeepsCollab = () => true;
		expect(await runAutoRunHost(h.deps)).toBe("terminated");
		expect(collabStopped(h)).toBe(false);
		expectBothKilled(h);
		expect(hostExitedEvent()?.exit).toBe("terminated");
	});

	it("stops the collab on a bare signal before the run has a workflow", async () => {
		const h = makeHarness({
			neverBind: ["codex"],
			shouldStop: (harness) => harness.spawns.length === 2,
		});
		h.deps.stopKeepsCollab = () => true;
		expect(await runAutoRunHost(h.deps)).toBe("stopped");
		expect(collabStopped(h)).toBe(true);
	});

	it("the real stopKeepsCollab wiring still stops the collab after auto-run stop", async () => {
		expect(stopKeepsCollabFor(RUN_ID)).toBe(true);
		const h = makeHarness({
			statuses: ["running"],
			onTick: (_ctx, tick) => {
				if (tick === 1) appendRunEvent(RUN_ID, { at: "2026-11-29T10:04:00.000Z", type: "stopped" });
			},
			shouldStop: () => readRunEvents(RUN_ID).some((event) => event.type === "stopped"),
		});
		h.deps.stopKeepsCollab = () => stopKeepsCollabFor(RUN_ID);
		expect(await runAutoRunHost(h.deps)).toBe("stopped");
		expect(stopKeepsCollabFor(RUN_ID)).toBe(false);
		expect(collabStopped(h)).toBe(true);
	});

	describe("restart mode", () => {
		const restartRecord = (overrides: Partial<RunRecord> = {}): RunRecord =>
			makeRecord({
				collabId: "col_1",
				workflowId: "wf_abc123",
				host: { pid: 1111, startTime: "old" },
				...overrides,
			});

		/** A harness in restart mode that records halt and resume calls with the bound agents at that moment. */
		const restartHarness = (
			restart: { resume: boolean; workflowWas: string; reason: string },
			options: HarnessOptions,
		): Harness => {
			appendRunEvent(RUN_ID, { at: "2026-11-29T10:02:30.000Z", type: "restart", ...restart });
			const h = makeHarness(options);
			h.deps.mode = "restart";
			h.deps.haltForRecovery = async (workflowId, reason) => {
				h.calls.push(`halt:${workflowId}:${reason}:bound=${h.bound.join(",")}`);
			};
			h.deps.resumeWorkflow = async (workflowId, message) => {
				h.calls.push(`resume:${workflowId}:${message ?? "-"}`);
			};
			return h;
		};

		it("restart mode skips setup and workflow start", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: false, workflowWas: "halted", reason: "pair lost" },
				{ statuses: ["halted", "done"] },
			);
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(h.calls.some((call) => call.startsWith("setup:"))).toBe(false);
			expect(h.whisperCalls.some((args) => args[0] === "workflow")).toBe(false);
			expect(h.calls.slice(0, 3)).toEqual([`trust:${WORKTREE}`, "mount:claude", "mount:codex"]);
			expect(readRunRecord(RUN_ID)).toMatchObject({
				host: { pid: 4242 },
				collabId: "col_1",
				workflowId: "wf_abc123",
			});
			expect(eventTypes()).not.toContain("workflow_started");
			expect(eventTypes().slice(0, 3)).toEqual(["restart", "host_started", "pair_bound"]);
		});

		it("halts a running workflow for recovery only after both agents are bound, then resumes", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running", "running", "done"] },
			);
			expect(await runAutoRunHost(h.deps)).toBe("done");
			const relevant = h.calls.filter((call) => /^(mount|halt|resume):/.test(call));
			expect(relevant).toEqual([
				"mount:claude",
				"mount:codex",
				"halt:wf_abc123:pair lost:bound=claude,codex",
				"resume:wf_abc123:-",
			]);
			expect(eventTypes()).toContain("restart_resumed");
		});

		it("halts a paused workflow with the stalled reason", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "paused", reason: "stalled" },
				{ statuses: ["paused", "running", "done"] },
			);
			await runAutoRunHost(h.deps);
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([
				"halt:wf_abc123:stalled:bound=claude,codex",
				"resume:wf_abc123:-",
			]);
		});

		it("resumes a limit-caused halt with the fixed limit message and no new halt", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "halted", reason: "pair lost" },
				{ statuses: ["halted", "running", "done"] },
			);
			await runAutoRunHost(h.deps);
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([
				`resume:wf_abc123:${LIMIT_HALT_RESUME_MESSAGE}`,
			]);
		});

		it("leaves a genuinely halted workflow halted and does not resume it", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: false, workflowWas: "halted", reason: "pair lost" },
				{ statuses: ["halted", "halted", "halted", "done"] },
			);
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([]);
			expect(eventTypes()).not.toContain("restart_resumed");
			expect(h.ticks).toBe(2);
		});

		it("exits with setup_failed when the bound collab id differs from the record", async () => {
			writeRunRecord(restartRecord({ collabId: "col_old" }));
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running"] },
			);
			expect(await runAutoRunHost(h.deps)).toBe("setup_failed");
			const failed = readRunEvents(RUN_ID).find((event) => event.type === "setup_failed");
			expect(failed?.detail).toBe("restart bound a different collab");
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([]);
			expect(readRunRecord(RUN_ID)?.collabId).toBe("col_old");
		});

		it("a bind failure keeps the collab, records restart_failed, and the run can be restarted again", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running"], neverBind: ["codex"] },
			);
			h.deps.bindTimeoutMs = 5000;
			expect(await runAutoRunHost(h.deps)).toBe("restart_failed");
			expect(collabStopped(h)).toBe(false);
			expect(eventTypes()).not.toContain("setup_failed");
			const failed = readRunEvents(RUN_ID).find((event) => event.type === "restart_failed");
			expect(failed?.detail).toEqual(expect.stringContaining("codex mount did not bind"));
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([]);

			// The host is gone and the workflow is unfinished: a lost pair, which restart accepts.
			const observation = observeRun(RUN_ID, { reader: h.deps.reader, nowMs: h.clock.t, isHostAlive: () => false });
			expect(rawOutcome(observation)?.outcome).toBe("pair_lost");
			const launched: string[] = [];
			expect(
				await runAutoRunRestart({
					run: RUN_ID,
					origin: null,
					reader: h.deps.reader,
					nowMs: h.clock.t,
					isHostAlive: () => false,
					isHostConfirmed: () => false,
					killHost: async () => undefined,
					killStrayMounts: async () => undefined,
					launchHost: (runId, mode) => launched.push(`${runId}:${mode}`),
				}),
			).toBe("Restarted auto-run topic (restart 2).");
			expect(launched).toEqual([`${RUN_ID}:restart`]);
		});

		it("a bind timeout is a restart failure even though the dead pair's rows still read bound", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running"], neverBind: ["codex"] },
			);
			h.bound.push("claude", "codex");
			h.deps.bindTimeoutMs = 5000;
			expect(await runAutoRunHost(h.deps)).toBe("restart_failed");
			expect(eventTypes()).not.toContain("pair_bound");
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([]);
			const failed = readRunEvents(RUN_ID).find((event) => event.type === "restart_failed");
			expect(failed?.detail).toBe("codex mount did not bind within 5000 ms");
		});

		it("a mount that exits while binding is a restart failure, not a setup failure", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running"], neverBind: ["claude"] },
			);
			const sleep = h.deps.sleep.bind(h.deps);
			h.deps.sleep = async (ms) => {
				h.ptys.claude?.emitExit(1);
				await sleep(ms);
			};
			expect(await runAutoRunHost(h.deps)).toBe("restart_failed");
			expect(collabStopped(h)).toBe(false);
			expect(eventTypes()).not.toContain("setup_failed");
		});

		it("does not halt for recovery when the restart saw a halted workflow that was resumed before the pair bound", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: false, workflowWas: "halted", reason: "pair lost" },
				// The supervisor's resume landed before bind: the live status is running.
				{ statuses: ["running", "running", "done"] },
			);
			expect(await runAutoRunHost(h.deps)).toBe("done");
			expect(h.calls.filter((call) => /^(halt|resume):/.test(call))).toEqual([]);
		});

		it("a host that dies between the recovery halt and the resume reads as pair_lost", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running"] },
			);
			h.deps.resumeWorkflow = async () => {
				throw new Error("host killed");
			};
			await expect(runAutoRunHost(h.deps)).rejects.toThrow("host killed");
			expect(collabStopped(h)).toBe(false);
			const halted = { ...h.deps.reader, readWorkflow: () => ({ ...snapshot("halted"), haltReason: "pair lost" }) };
			const observation = observeRun(RUN_ID, { reader: halted, nowMs: h.clock.t, isHostAlive: () => false });
			expect(rawOutcome(observation)).toEqual({ outcome: "pair_lost", detail: "workflow is halted; halted: pair lost" });
		});

		it("a failing recovery halt ends the host without stopping the collab", async () => {
			writeRunRecord(restartRecord());
			const h = restartHarness(
				{ resume: true, workflowWas: "running", reason: "pair lost" },
				{ statuses: ["running"] },
			);
			h.deps.haltForRecovery = async () => {
				throw new Error("broker unavailable");
			};
			await expect(runAutoRunHost(h.deps)).rejects.toThrow("broker unavailable");
			expect(collabStopped(h)).toBe(false);
			expectBothKilled(h);
		});
	});

	it("calls onTick once per poll with the live terminals", async () => {
		const seen: Array<{ status: string | undefined; claude: boolean; codex: boolean }> = [];
		const recent: string[] = [];
		const outputAt: number[] = [];
		const h = makeHarness({
			statuses: ["running", "halted", "running", "done"],
			onTick: (ctx, tick, harness) => {
				seen.push({
					status: ctx.workflow?.status,
					claude: ctx.ptys.claude === harness.ptys.claude,
					codex: ctx.ptys.codex === harness.ptys.codex,
				});
				expect(ctx.record.workflowId).toBe("wf_abc123");
				if (tick === 1) harness.ptys.claude!.emitData("x".repeat(5000) + "tail");
				if (tick === 2) {
					recent.push(ctx.recentOutput("claude"));
					outputAt.push(ctx.lastOutputAt("claude"));
				}
			},
		});
		const tickAt: number[] = [];
		const sleep = h.deps.sleep.bind(h.deps);
		h.deps.sleep = async (ms) => {
			tickAt.push(h.clock.t);
			await sleep(ms);
		};
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(seen).toEqual([
			{ status: "running", claude: true, codex: true },
			{ status: "halted", claude: true, codex: true },
			{ status: "running", claude: true, codex: true },
		]);
		expect(recent[0]).toHaveLength(4000);
		expect(recent[0]!.endsWith("tail")).toBe(true);
		expect(outputAt[0]).toBe(tickAt[0]);
	});

	it("passes every terminal chunk to onOutput with its agent", async () => {
		const chunks: Array<[AutoRunAgent, string]> = [];
		const h = makeHarness({
			statuses: ["running", "running", "done"],
			onTick: (_ctx, tick, harness) => {
				if (tick === 1) {
					harness.ptys.claude!.emitData("one");
					harness.ptys.codex!.emitData("two");
					harness.ptys.claude!.emitData("three");
				}
			},
		});
		h.deps.onOutput = (agent, chunk) => chunks.push([agent, chunk]);
		expect(await runAutoRunHost(h.deps)).toBe("done");
		expect(chunks).toEqual([
			["claude", "one"],
			["codex", "two"],
			["claude", "three"],
		]);
	});
});

describe("isolatedTicks", () => {
	it("runs every tick in order even when one throws or rejects, logging each failure", async () => {
		const calls: string[] = [];
		const lines: string[] = [];
		const onTick = isolatedTicks(
			[
				{
					name: "limits",
					tick: async () => {
						calls.push("limits");
						throw new Error("limits broke");
					},
				},
				{
					name: "permissions",
					tick: () => {
						calls.push("permissions");
						throw new Error("permissions broke");
					},
				},
				{
					name: "last",
					tick: async () => {
						calls.push("last");
					},
				},
			],
			(line) => lines.push(line),
		);
		await expect(onTick({} as HostTickContext)).resolves.toBeUndefined();
		expect(calls).toEqual(["limits", "permissions", "last"]);
		expect(lines).toEqual([
			expect.stringMatching(/limits.*limits broke/),
			expect.stringMatching(/permissions.*permissions broke/),
		]);
	});
});
