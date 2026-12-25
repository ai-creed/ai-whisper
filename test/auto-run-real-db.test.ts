import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createBrokerRuntime,
	type BrokerRuntime,
} from "../packages/broker/src/index.ts";
import {
	appendRunEvent,
	runDir,
	writeRunRecord,
	type RunEvent,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import { createStateReader } from "../packages/cli/src/auto-run/state-reader.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";

/** Lets a test act between two reads of the code under test. */
const readHook = vi.hoisted(() => ({
	after: null as ((file: unknown) => void) | null,
}));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const readAndTell = (...args: Parameters<typeof fs.readFileSync>) => {
		const read = fs.readFileSync(...args);
		readHook.after?.(args[0]);
		return read;
	};
	return { ...fs, readFileSync: readAndTell };
});

const COLLAB_ID = "collab_c1";
const RUN_ID = "ar_20261129100000_a1b2c3";
// Recent, because the CLI reads the real clock and 45 silent minutes make a run stalled.
const START = Date.now() - 40 * 60_000;
const at = (minutes: number) =>
	new Date(START + minutes * 60_000).toISOString();

let stateRoot: string;
let home: string;
let worktree: string;
let broker: BrokerRuntime | null;
let workflowId: string;

const databasePath = () => path.join(stateRoot, "state.db");

function openBroker(): BrokerRuntime {
	broker = createBrokerRuntime({
		sqlitePath: databasePath(),
		host: "127.0.0.1",
		port: 4321,
		runWorkflowDriver: false,
	});
	return broker;
}

async function closeBroker(): Promise<void> {
	await broker?.stop();
	broker = null;
}

const beginPhase = (minutes: number) =>
	broker!.control.beginPhaseRun({
		workflowId,
		phaseIndex: 0,
		phaseName: "spec-refining",
		initialHandoffStep: "review",
		kickoffText: "Review the spec.",
		sender: "claude",
		target: "codex",
		maxRounds: 5,
		now: at(minutes),
	});

function event(
	type: RunEvent["type"],
	minutes: number,
	fields: Record<string, unknown> = {},
): void {
	appendRunEvent(RUN_ID, { at: at(minutes), type, ...fields });
}

const record = (over: Partial<RunRecord> = {}): RunRecord => ({
	runId: RUN_ID,
	name: "topic",
	repoRoot: "/repo",
	worktree,
	branch: "feat/topic",
	baseCommit: "abc",
	specPath: "spec.md",
	specSha256: "sha",
	implementer: "claude",
	reviewer: "codex",
	maxJudgementResumes: 2,
	setupCommand: null,
	createdAt: at(0),
	// A start time that could not be read: this test's own process passes for the run's host.
	host: { pid: process.pid, startTime: "" },
	collabId: COLLAB_ID,
	workflowId,
	...over,
});

beforeEach(() => {
	stateRoot = mkdtempSync(path.join(os.tmpdir(), "rdb-s-"));
	home = mkdtempSync(path.join(os.tmpdir(), "rdb-h-"));
	worktree = mkdtempSync(path.join(os.tmpdir(), "rdb-w-"));
	vi.stubEnv("AI_WHISPER_STATE_ROOT", stateRoot);
	vi.stubEnv("HOME", home);
	const { control } = openBroker();
	control.startCollab({
		collabId: COLLAB_ID,
		workspaceRoot: worktree,
		displayName: "c1",
		orchestratorEnabled: true,
		orchestratorMaxRounds: 3,
		now: at(0),
	});
	for (const agent of ["claude", "codex"] as const)
		control.setSessionBinding({
			collabId: COLLAB_ID,
			agentType: agent,
			sessionId: `session_${agent}`,
			bindingSource: "adopted",
			now: at(0),
		});
	({ workflowId } = control.createWorkflow({
		collabId: COLLAB_ID,
		workflowType: "spec-driven-development",
		specPath: "spec.md",
		roleBindings: { implementer: "claude", reviewer: "codex" },
		now: at(1),
	}));
	writeRunRecord(record());
	event("host_started", 0);
	event("pair_bound", 0.5);
	event("workflow_started", 1);
});

afterEach(async () => {
	await closeBroker();
	vi.unstubAllEnvs();
	for (const dir of [stateRoot, home, worktree])
		rmSync(dir, { recursive: true, force: true });
});

async function runCli(...args: string[]): Promise<string> {
	const previousExitCode = process.exitCode;
	process.exitCode = undefined;
	let out = "";
	let err = "";
	const logSpy = vi
		.spyOn(console, "log")
		.mockImplementation((...parts: unknown[]) => {
			out += `${parts.join(" ")}\n`;
		});
	const errorSpy = vi
		.spyOn(console, "error")
		.mockImplementation((...parts: unknown[]) => {
			err += `${parts.join(" ")}\n`;
		});
	try {
		await createCli().parseAsync(["node", "whisper", "auto-run", ...args]);
		expect([err, process.exitCode ?? 0]).toEqual(["", 0]);
		return out;
	} finally {
		logSpy.mockRestore();
		errorSpy.mockRestore();
		process.exitCode = previousExitCode;
	}
}

interface Run {
	name: string;
	state: string;
	phase: string | null;
	stateSince: string | null;
}

const listed = async () =>
	(JSON.parse(await runCli("list", "--json")) as { runs: Run[] }).runs;

function snapshot(root: string): Array<[string, string, number]> {
	return readdirSync(root, { recursive: true, encoding: "utf8" })
		.sort()
		.map((name) => {
			const file = path.join(root, name);
			const stat = statSync(file);
			return [
				name,
				stat.isDirectory() ? "" : readFileSync(file, "base64"),
				stat.mtimeMs,
			];
		});
}

describe("a run the broker resumed", () => {
	const halt = (minutes: number) =>
		broker!.control.haltWorkflow({
			workflowId,
			reason: "escalated",
			now: at(minutes),
		});
	const pause = (minutes: number) =>
		broker!.control.pauseWorkflow({ workflowId, now: at(minutes) });
	const resume = (minutes: number, message?: string) =>
		broker!.control.resumeWorkflow({
			workflowId,
			now: at(minutes),
			...(message === undefined ? {} : { message }),
		});
	const recoveryHalt = (minutes: number) =>
		broker!.control.haltWorkflowForRecovery({
			workflowId,
			reason: "pair lost",
			now: at(minutes),
		});
	/** The host's next poll. */
	const poll = (minutes: number, status: string) =>
		event("workflow_status", minutes, {
			status,
			statusAt: at(minutes),
			haltReason: status === "halted" ? "escalated" : null,
		});
	const expectRunningSince = async (minutes: number) => {
		const [run] = await listed();
		expect([run!.state, run!.stateSince]).toEqual(["running", at(minutes)]);
	};

	it("show lists each resume once, with the message it was given", async () => {
		halt(5);
		poll(5, "halted");
		resume(6, "Use the second option.");
		pause(8);
		resume(9);
		halt(11);
		poll(11, "halted");
		resume(12, "In scope.");
		event("judgement_resume", 12.01, {
			reason: "in scope",
			message: "In scope.",
			origin: "o1",
		});
		const { run, history } = JSON.parse(
			await runCli("show", "topic", "--json"),
		) as {
			run: { operatorResumes: number };
			history: Array<Record<string, unknown>>;
		};
		expect(history).toEqual([
			{
				kind: "judgement_resume",
				at: at(12.01),
				reason: "in scope",
				message: "In scope.",
				number: 1,
				origin: "o1",
			},
			{ kind: "halt", at: at(11), reason: "escalated" },
			{ kind: "operator_resume", at: at(9), message: null, origin: null },
			{
				kind: "operator_resume",
				at: at(6),
				message: "Use the second option.",
				origin: null,
			},
			{ kind: "halt", at: at(5), reason: "escalated" },
		]);
		expect(run.operatorResumes).toBe(0);
	});

	it("stateSince is the resume's own time, whatever the host saw of it", async () => {
		await expectRunningSince(1);
		halt(5);
		resume(10);
		await expectRunningSince(10);
		poll(5, "halted");
		poll(10, "running");
		await expectRunningSince(10);

		pause(12);
		resume(14);
		await expectRunningSince(10);

		halt(20);
		poll(20, "halted");
		resume(25);
		await expectRunningSince(25);
		event("judgement_resume", 25.01, { reason: "in scope", message: "Go on." });
		await expectRunningSince(25);
		// Halted again and resumed before the host's next poll.
		halt(26);
		resume(30);
		await expectRunningSince(30);
		poll(30, "running");
		await expectRunningSince(30);
	});

	it.each([
		["in a phase", true],
		["before any phase", false],
	])(
		"stateSince is moved by a halt that ended a pause %s, and not by a restart's own halt and resume",
		async (_when, inPhase) => {
			if (inPhase) beginPhase(2);
			pause(5);
			recoveryHalt(7);
			resume(9);
			await expectRunningSince(9);
			event("judgement_resume", 9.01, { reason: "in scope", message: "Go on." });
			await expectRunningSince(9);
			poll(7, "halted");
			await expectRunningSince(9);
			pause(12);
			resume(14);
			await expectRunningSince(9);

			event("restart", 20, { resume: true, workflowWas: "running" });
			event("pair_bound", 21);
			await expectRunningSince(20);
			recoveryHalt(22);
			await expectRunningSince(20);
			resume(23);
			await expectRunningSince(20);
			event("restart_resumed", 23.01);
			await expectRunningSince(20);

			pause(25);
			recoveryHalt(26);
			resume(28);
			await expectRunningSince(28);
		},
	);

	it("a halt before any phase and its resume are each listed once, and a busy database gives null", async () => {
		pause(5);
		recoveryHalt(7);
		resume(9, "Go on.");
		const history = async () =>
			(
				JSON.parse(await runCli("show", "topic", "--json")) as {
					history: Array<{ kind: string; at: string; message?: string }>;
				}
			).history.map((item) => [item.kind, item.at, item.message]);
		const resumed = ["operator_resume", at(9), "Go on."];
		expect(await history()).toEqual([resumed]);
		poll(7, "halted");
		expect(await history()).toEqual([resumed, ["halt", at(7), undefined]]);

		await closeBroker();
		const lock = new Database(databasePath());
		try {
			lock.pragma("locking_mode = EXCLUSIVE");
			lock.exec("BEGIN EXCLUSIVE");
			expect((await listed())[0]!.stateSince).toBeNull();
		} finally {
			lock.close();
		}
		await expectRunningSince(9);
	});
});

/** Runs every form of `list` and `show` on a run in its first phase, and checks what they leave. */
async function expectReadsLeaveNoTrace(): Promise<void> {
	const roots = () => [stateRoot, home, worktree].map(snapshot);
	const before = roots();
	expect((await listed())[0]!.phase).toBe("spec-refining");
	const shown = JSON.parse(await runCli("show", "topic", "--json")) as {
		phases: Array<{ name: string; turns: Array<{ id: string }> }>;
	};
	expect(shown.phases.map((phase) => phase.name)).toEqual(["spec-refining"]);
	const turn = shown.phases[0]!.turns[0]!.id;
	await runCli("show", "topic", "--turn", turn, "--json");
	for (const args of [["list"], ["show", "topic"]])
		expect(await runCli(...args)).toContain("spec-refining");
	expect(roots()).toEqual(before);
}

/**
 * Closes the broker, then puts the files back as they were while it had them open, as a backup
 * without the `-shm` does.
 */
async function restoreWithWal(): Promise<void> {
	const saved = ["", "-wal"].map((suffix) => {
		const file = `${databasePath()}${suffix}`;
		return [file, readFileSync(file)] as const;
	});
	await closeBroker();
	for (const [file, bytes] of saved) writeFileSync(file, bytes);
}

const brokerFiles = () =>
	readdirSync(stateRoot).filter((name) => name.startsWith("state"));

describe("reading a database with a -wal and no -shm", () => {
	const walPath = () => `${databasePath()}-wal`;

	/** The main file knows the run, and only the WAL knows its phase. */
	async function leavePhaseInWal(): Promise<void> {
		await closeBroker();
		openBroker();
		beginPhase(2);
		await restoreWithWal();
	}

	it("list and show see what only the WAL holds, and create, change and delete nothing", async () => {
		await leavePhaseInWal();
		const wal = readFileSync(walPath());
		rmSync(walPath());
		expect((await listed())[0]!.phase).toBeNull();
		writeFileSync(walPath(), wal);

		await expectReadsLeaveNoTrace();
		expect(brokerFiles()).toEqual(["state.db", "state.db-wal"]);
	});

	it("an empty WAL is read without a trace too", async () => {
		beginPhase(2);
		await closeBroker();
		writeFileSync(walPath(), "");
		await expectReadsLeaveNoTrace();
		expect(brokerFiles()).toEqual(["state.db", "state.db-wal"]);
	});

	it("one reader follows a broker that takes such a database over", async () => {
		await leavePhaseInWal();
		const reader = createStateReader(databasePath());
		const state = () => {
			const workflow = reader.readWorkflow(workflowId)!;
			return [workflow.status, workflow.phaseName];
		};
		expect(state()).toEqual(["running", "spec-refining"]);
		expect(state()).toEqual(["running", "spec-refining"]);
		expect(brokerFiles()).toEqual(["state.db", "state.db-wal"]);

		openBroker().control.haltWorkflowForRecovery({
			workflowId,
			reason: "pair lost",
			now: at(5),
		});
		expect(brokerFiles()).toContain("state.db-shm");
		expect(state()).toEqual(["halted", "spec-refining"]);
		await restoreWithWal();
		expect(state()).toEqual(["halted", "spec-refining"]);
		expect(brokerFiles()).toEqual(["state.db", "state.db-wal"]);
	});

	it.each([
		["keeps it open", false],
		["closes it again", true],
	])(
		"a process that writes to the database while it is read, and %s, is not missed",
		async (_name, closes) => {
			await leavePhaseInWal();
			let writer: Database.Database | undefined;
			readHook.after = (file) => {
				if (!String(file).endsWith("-wal")) return;
				readHook.after = null;
				writer = new Database(databasePath());
				writer.exec("UPDATE workflows SET status = 'halted'");
				if (closes) writer.close();
			};
			const reader = createStateReader(databasePath());
			expect(reader.readWorkflow(workflowId)!.status).toBe("halted");
			expect(writer).toBeDefined();
			writer!.close();
		},
	);

	it("a WAL that cannot be verified is left to SQLite", async () => {
		await leavePhaseInWal();
		const wal = readFileSync(walPath());
		wal.writeUInt32BE(0, 0);
		writeFileSync(walPath(), wal);
		// SQLite takes a WAL without a valid header for an empty one.
		expect((await listed())[0]!.phase).toBeNull();
	});
});

describe("reading a cleanly closed database", () => {
	it("list and show create, change and delete nothing", async () => {
		beginPhase(2);
		await closeBroker();
		expect(readdirSync(stateRoot).sort()).toEqual(["auto-runs", "state.db"]);
		await expectReadsLeaveNoTrace();
	});

	it("one reader follows the database as it is opened, written, and closed again", async () => {
		await closeBroker();
		const reader = createStateReader(databasePath());
		const phase = () => reader.readWorkflow(workflowId)!.phaseName;
		expect(phase()).toBeNull();

		openBroker();
		beginPhase(2);
		const wal = `${databasePath()}-wal`;
		const size = statSync(wal).size;
		expect(size).toBeGreaterThan(0);
		// Not in the main file yet: only a reader that looks into the WAL sees the phase.
		expect(phase()).toBe("spec-refining");
		expect([existsSync(`${databasePath()}-shm`), statSync(wal).size]).toEqual([
			true,
			size,
		]);

		await closeBroker();
		expect(phase()).toBe("spec-refining");
		openBroker().control.haltWorkflowForRecovery({
			workflowId,
			reason: "pair lost",
			now: at(5),
		});
		await closeBroker();
		expect(reader.readWorkflow(workflowId)!.status).toBe("halted");
		expect(brokerFiles()).toEqual(["state.db"]);
	});

	it("a database behind a symbolic link is read with its WAL, and closed without a trace", async () => {
		await closeBroker();
		const target = path.join(worktree, "real.db");
		renameSync(databasePath(), target);
		symlinkSync(target, databasePath());
		const databaseFiles = () =>
			[stateRoot, worktree]
				.flatMap((dir) => readdirSync(dir))
				.filter((name) => name.includes(".db"));
		const reader = createStateReader(databasePath());
		const status = () => reader.readWorkflow(workflowId)?.status;
		expect(status()).toBe("running");
		expect(databaseFiles()).toEqual(["state.db", "real.db"]);

		openBroker().control.haltWorkflow({
			workflowId,
			reason: "escalated",
			now: at(5),
		});
		expect(statSync(`${target}-wal`).size).toBeGreaterThan(0);
		expect(status()).toBe("halted");
		expect((await listed())[0]!.state).toBe("halted");

		await closeBroker();
		expect(status()).toBe("halted");
		expect(databaseFiles()).toEqual(["state.db", "real.db"]);

		rmSync(target);
		expect([status(), databaseFiles()]).toEqual([undefined, ["state.db"]]);
		rmSync(databasePath());
		expect([status(), databaseFiles()]).toEqual([undefined, []]);
	});
});

it.each([
	["a large closed database", closeBroker],
	["a large database with a -wal and no -shm", restoreWithWal],
])(
	"%s is read once for the whole command, not once per run",
	async (_name, leave) => {
		const { db } = broker!;
		db.pragma("wal_autocheckpoint = 0");
		db.exec("CREATE TABLE padding (bytes BLOB)");
		const pad = db.prepare("INSERT INTO padding VALUES (zeroblob(?))");
		pad.run(64 * 1024 * 1024);
		db.pragma("wal_checkpoint(TRUNCATE)");
		pad.run(16 * 1024 * 1024);
		await leave();
		for (let i = 1; i < 105; i++)
			writeRunRecord(
				record({ runId: `ar_${20261129100000 + i}_0a1`, name: `run-${i}` }),
			);
		const files = brokerFiles();
		const started = performance.now();
		const runs = await listed();
		expect(performance.now() - started).toBeLessThan(2000);
		expect(runs).toHaveLength(105);
		expect(brokerFiles()).toEqual(files);
		expect(existsSync(path.join(runDir(RUN_ID), "transcripts"))).toBe(false);
	},
);
