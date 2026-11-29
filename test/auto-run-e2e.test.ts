import { execFileSync, spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import * as pty from "node-pty";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ensureNodePtySpawnHelperExecutable } from "../packages/shared/src/index.ts";
import {
	startFakeEvaluatorServer,
	type FakeEvaluatorLogEntry,
	type FakeEvaluatorServer,
} from "./fixtures/auto-run/fake-evaluator-server.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const WHISPER = path.join(REPO, "packages", "cli", "dist", "bin", "whisper.js");
const SCRIPTED_AGENT = path.join(
	import.meta.dirname,
	"fixtures",
	"auto-run",
	"scripted-agent.mjs",
);
const TEST_TIMEOUT_MS = 120_000;
const PARALLEL_TIMEOUT_MS = 240_000;
const CLI_TIMEOUT_MS = 100_000;
/** The notice gate's floor; each handoff waits this long for a quiet terminal. */
const FAST_IDLE_MS = "5000";

/** The full SDD sequence: [phase, step] per handoff, in order. */
const SDD_HANDOFFS = [
	["spec-refining", "review"],
	["plan-writing", "implement"],
	["plan-writing", "review"],
	["plan-execution", "execute"],
	["code-review", "review"],
];
const SDD_PHASES = [
	"spec-refining",
	"plan-writing",
	"plan-execution",
	"code-review",
];
const STEP_VERDICT: Record<string, string> = {
	review: "approve",
	implement: "delivered",
	fix: "delivered",
	execute: "execution-pass",
};

/** The guard from test/node-pty-support.test.ts, plus a real spawn. */
async function nodePtyCanSpawn(): Promise<boolean> {
	try {
		const require = (await import("node:module")).createRequire(
			import.meta.url,
		);
		ensureNodePtySpawnHelperExecutable({
			unixTerminalPath: require.resolve("node-pty/lib/unixTerminal.js"),
		});
		const term = pty.spawn("/bin/sh", ["-c", "exit 0"], { cols: 80, rows: 24 });
		return await new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => resolve(false), 5000);
			term.onExit(() => {
				clearTimeout(timer);
				resolve(true);
			});
		});
	} catch {
		return false;
	}
}

const ptyWorks = await nodePtyCanSpawn();

type Script = "ok" | "exit-after-first" | "silent";

interface Sandbox {
	root: string;
	stateRoot: string;
	repo: string;
	logDir: string;
	trustClaude: string;
	trustCodex: string;
	env: NodeJS.ProcessEnv;
}

interface CliResult {
	code: number | null;
	stdout: string;
	stderr: string;
}

const STRIPPED_ENV =
	/^(AI_WHISPER_|AUTO_RUN_|CLAUDE|ANTHROPIC|OPENAI|CODEX|TMUX|GIT_)/;

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

function writeAgentWrapper(
	root: string,
	agent: string,
	script: Script,
): string {
	const file = path.join(root, "bin", `${agent}-agent.sh`);
	// The sandbox root rides along as an argument so `ps` can attribute the process to this test.
	writeFileSync(
		file,
		`#!/bin/sh\nexport AUTO_RUN_TEST_SCRIPT=${script}\nexec "${process.execPath}" "${SCRIPTED_AGENT}" "${root}" "$@"\n`,
	);
	chmodSync(file, 0o755);
	return file;
}

function makeSandbox(
	evaluator: FakeEvaluatorServer,
	opts: { claude?: Script; codex?: Script; idleMs?: string } = {},
): Sandbox {
	const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "are-")));
	const stateRoot = path.join(root, "s");
	const home = path.join(root, "h");
	const tmp = path.join(root, "t");
	const repo = path.join(root, "r");
	const logDir = path.join(root, "replies");
	for (const dir of [
		stateRoot,
		home,
		tmp,
		repo,
		logDir,
		path.join(root, "bin"),
	]) {
		mkdirSync(dir, { recursive: true });
	}

	const env: NodeJS.ProcessEnv = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (!STRIPPED_ENV.test(key)) env[key] = value;
	}
	Object.assign(env, {
		HOME: home,
		TMPDIR: tmp,
		AI_WHISPER_STATE_ROOT: stateRoot,
		AI_WHISPER_CLAUDE_CMD: writeAgentWrapper(
			root,
			"claude",
			opts.claude ?? "ok",
		),
		AI_WHISPER_CODEX_CMD: writeAgentWrapper(root, "codex", opts.codex ?? "ok"),
		AI_WHISPER_IDLE_THRESHOLD_MS: opts.idleMs ?? FAST_IDLE_MS,
		// A paste or /copy fallback escalates instead of touching the clipboard.
		AI_WHISPER_NOTICE_STRICT: "1",
		AI_WHISPER_EVALUATOR_PROVIDER: "openai",
		AI_WHISPER_EVALUATOR_OPENAI_BASE_URL: evaluator.url,
		AI_WHISPER_EVALUATOR_OPENAI_MODEL: "fake",
		OPENAI_API_KEY: "test-key",
		AUTO_RUN_TRUST_CLAUDE_JSON: path.join(root, "trust", "claude.json"),
		AUTO_RUN_TRUST_CODEX_TOML: path.join(root, "trust", "codex.toml"),
		AUTO_RUN_TEST_WHISPER: WHISPER,
		AUTO_RUN_TEST_LOG: logDir,
		GIT_AUTHOR_NAME: "auto-run test",
		GIT_AUTHOR_EMAIL: "auto-run@example.com",
		GIT_COMMITTER_NAME: "auto-run test",
		GIT_COMMITTER_EMAIL: "auto-run@example.com",
		GIT_CONFIG_NOSYSTEM: "1",
	});

	const gitEnv = { ...env };
	execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env: gitEnv });
	mkdirSync(path.join(repo, "docs"), { recursive: true });
	writeFileSync(path.join(repo, ".gitignore"), ".worktrees/\n");
	writeFileSync(
		path.join(repo, "docs", "spec.md"),
		"# Greeting\n\nAdd a `greet(name)` function that returns `Hello, <name>!`.\n",
	);
	execFileSync("git", ["add", "."], { cwd: repo, env: gitEnv });
	execFileSync("git", ["commit", "-q", "-m", "init"], {
		cwd: repo,
		env: gitEnv,
	});

	return {
		root,
		stateRoot,
		repo,
		logDir,
		trustClaude: env.AUTO_RUN_TRUST_CLAUDE_JSON!,
		trustCodex: env.AUTO_RUN_TRUST_CODEX_TOML!,
		env,
	};
}

function whisper(
	sandbox: Sandbox,
	args: string[],
	opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {},
): Promise<CliResult> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [WHISPER, ...args], {
			cwd: opts.cwd ?? sandbox.repo,
			env: { ...sandbox.env, ...opts.env },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
		child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
		const timer = setTimeout(() => {
			child.kill("SIGKILL");
			reject(
				new Error(`whisper ${args.join(" ")} timed out\n${stdout}\n${stderr}`),
			);
		}, opts.timeoutMs ?? CLI_TIMEOUT_MS);
		child.on("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolve({ code, stdout, stderr });
		});
	});
}

async function startRun(
	sandbox: Sandbox,
	name: string,
	env: NodeJS.ProcessEnv = {},
): Promise<string> {
	const result = await whisper(
		sandbox,
		[
			"auto-run",
			"start",
			"--spec",
			"docs/spec.md",
			"--name",
			name,
			"--workspace",
			sandbox.repo,
		],
		{ env },
	);
	expect(result.code, `${result.stdout}${result.stderr}`).toBe(0);
	const runId = /Auto-run started: (ar_\S+)/.exec(result.stdout)?.[1];
	expect(runId, result.stdout).toBeDefined();
	return runId!;
}

interface RunJson {
	runId: string;
	name: string;
	worktree: string;
	branch: string;
	host: { pid: number; startTime: string } | null;
	collabId: string | null;
	workflowId: string | null;
}

function runFolder(sandbox: Sandbox, runId: string): string {
	return path.join(sandbox.stateRoot, "auto-runs", runId);
}

function readRun(sandbox: Sandbox, runId: string): RunJson {
	return JSON.parse(
		readFileSync(path.join(runFolder(sandbox, runId), "run.json"), "utf8"),
	) as RunJson;
}

function withDb<T>(sandbox: Sandbox, fn: (db: Database.Database) => T): T {
	const db = new Database(path.join(sandbox.stateRoot, "state.db"), {
		readonly: true,
		fileMustExist: true,
	});
	try {
		db.pragma("busy_timeout = 5000");
		return fn(db);
	} finally {
		db.close();
	}
}

interface HandoffRow {
	handoff_id: string;
	handoff_step: string;
	target_agent: string;
	fetched_at: string | null;
	handback_text: string | null;
	capture_path: string | null;
}

function readHandoffs(sandbox: Sandbox, workflowId: string): HandoffRow[] {
	return withDb(
		sandbox,
		(db) =>
			db
				.prepare(
					`SELECT h.handoff_id, h.handoff_step, h.target_agent, h.fetched_at, h.handback_text, h.capture_path
				   FROM relay_handoff h
				  WHERE h.workflow_id = ?
				  ORDER BY h.created_at, h.rowid`,
				)
				.all(workflowId) as HandoffRow[],
	);
}

/** When the first handoff's one-line notice was typed into its seat, if it was. */
function readNoticeSentAt(sandbox: Sandbox, workflowId: string): string | null {
	return withDb(sandbox, (db) => {
		const row = db
			.prepare(
				"SELECT notice_sent_at FROM relay_handoff WHERE workflow_id = ? ORDER BY created_at, rowid LIMIT 1",
			)
			.get(workflowId) as { notice_sent_at: string | null } | undefined;
		return row?.notice_sent_at ?? null;
	});
}

function readWorkflowRow(
	sandbox: Sandbox,
	workflowId: string,
): { status: string; current_phase_index: number } {
	return withDb(
		sandbox,
		(db) =>
			db
				.prepare(
					"SELECT status, current_phase_index FROM workflows WHERE workflow_id = ?",
				)
				.get(workflowId) as { status: string; current_phase_index: number },
	);
}

function readReplies(
	sandbox: Sandbox,
): Map<string, { agent: string; text: string }> {
	const file = path.join(sandbox.logDir, "replies.jsonl");
	const replies = new Map<string, { agent: string; text: string }>();
	if (!existsSync(file)) return replies;
	for (const line of readFileSync(file, "utf8").split("\n")) {
		if (!line.trim()) continue;
		const entry = JSON.parse(line) as {
			agent: string;
			handoffId: string;
			text: string;
		};
		replies.set(entry.handoffId, { agent: entry.agent, text: entry.text });
	}
	return replies;
}

function evaluatorEntries(
	evaluator: FakeEvaluatorServer,
	workflowId: string,
): FakeEvaluatorLogEntry[] {
	return evaluator.log.filter((entry) => entry.workflowId === workflowId);
}

/** Every process command line that belongs to this sandbox (mounts and scripted agents). */
function sandboxProcesses(
	sandbox: Sandbox,
	pattern?: RegExp,
): Array<{ pid: number; command: string }> {
	const out = execFileSync("ps", ["-axo", "pid=,command="], {
		encoding: "utf8",
	});
	return out
		.split("\n")
		.map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
		.filter((m): m is RegExpExecArray => m !== null)
		.map((m) => ({ pid: Number(m[1]), command: m[2]! }))
		.filter((p) => p.pid !== process.pid && p.command.includes(sandbox.root))
		.filter((p) => !p.command.startsWith("ps "))
		.filter((p) => (pattern ? pattern.test(p.command) : true));
}

function pidCommand(pid: number): string | null {
	try {
		return (
			execFileSync("ps", ["-o", "command=", "-p", String(pid)], {
				encoding: "utf8",
			}).trim() || null
		);
	} catch {
		return null;
	}
}

/** Pids this sandbox started that are not visible by path: run hosts and broker daemons. */
function ownedPids(sandbox: Sandbox): Array<{ pid: number; marker: string }> {
	const pids: Array<{ pid: number; marker: string }> = [];
	const runsDir = path.join(sandbox.stateRoot, "auto-runs");
	if (existsSync(runsDir)) {
		for (const runId of readdirSync(runsDir)) {
			try {
				const host = readRun(sandbox, runId).host;
				if (host)
					pids.push({ pid: host.pid, marker: `auto-run host ${runId}` });
			} catch {
				// No readable run.json.
			}
		}
	}
	if (existsSync(path.join(sandbox.stateRoot, "state.db"))) {
		try {
			const rows = withDb(
				sandbox,
				(db) =>
					db
						.prepare("SELECT pid FROM broker_daemon WHERE pid IS NOT NULL")
						.all() as Array<{ pid: number }>,
			);
			for (const row of rows)
				pids.push({ pid: row.pid, marker: "broker-daemon" });
		} catch {
			// No daemon table yet.
		}
	}
	return pids;
}

function killSandbox(sandbox: Sandbox): void {
	for (const { pid, marker } of ownedPids(sandbox)) {
		// Only a pid whose command line still matches what we started: pids get reused.
		if (pidCommand(pid)?.includes(marker)) {
			try {
				process.kill(pid, "SIGKILL");
			} catch {
				// Already gone.
			}
		}
	}
	for (const { pid } of sandboxProcesses(sandbox)) {
		try {
			process.kill(pid, "SIGKILL");
		} catch {
			// Already gone.
		}
	}
}

const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(
	what: string,
	probe: () => T | null | undefined | false,
	timeoutMs = 60_000,
	pollMs = 500,
): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = probe();
		if (value) return value;
		if (Date.now() >= deadline)
			throw new Error(`timed out waiting for ${what}`);
		await sleep(pollMs);
	}
}

/** Everything the brief requires of a run that completed. */
function expectCompletedRun(
	sandbox: Sandbox,
	evaluator: FakeEvaluatorServer,
	runId: string,
): RunJson {
	const record = readRun(sandbox, runId);
	expect(record.host).not.toBeNull();
	expect(record.collabId).toMatch(/\S/);
	expect(record.workflowId).toMatch(/^wf_/);
	for (const agent of ["claude", "codex"]) {
		expect(
			existsSync(path.join(runFolder(sandbox, runId), `mount-${agent}.log`)),
		).toBe(true);
	}
	const workflowId = record.workflowId!;

	const replies = readReplies(sandbox);
	const handoffs = readHandoffs(sandbox, workflowId);
	expect(handoffs.map((h) => [h.handoff_step])).toEqual(
		SDD_HANDOFFS.map(([, step]) => [step]),
	);
	for (const handoff of handoffs) {
		expect(handoff.fetched_at, handoff.handoff_id).not.toBeNull();
		expect(handoff.capture_path, handoff.handoff_id).toBe("reply");
		const reply = replies.get(handoff.handoff_id);
		expect(reply, `no scripted reply for ${handoff.handoff_id}`).toBeDefined();
		expect(reply!.agent).toBe(handoff.target_agent);
		expect(handoff.handback_text).toBe(reply!.text);
	}

	const entries = evaluatorEntries(evaluator, workflowId);
	expect(
		entries.map((e) => [e.phaseName, e.handoffStep, e.verdict, e.status]),
	).toEqual(
		SDD_HANDOFFS.map(([phase, step]) => [
			phase,
			step,
			STEP_VERDICT[step!],
			200,
		]),
	);
	expect(entries.map((e) => e.handbackText)).toEqual(
		handoffs.map((h) => h.handback_text),
	);

	const phases = withDb(
		sandbox,
		(db) =>
			db
				.prepare(
					"SELECT phase_name, outcome FROM workflow_phases WHERE workflow_id = ? ORDER BY phase_index, started_at",
				)
				.all(workflowId) as Array<{
				phase_name: string;
				outcome: string | null;
			}>,
	);
	expect(phases).toEqual(
		SDD_PHASES.map((phase) => ({ phase_name: phase, outcome: "done" })),
	);

	const evaluatorErrors = withDb(sandbox, (db) =>
		db
			.prepare(
				"SELECT outcome, error_message FROM relay_evaluator_diagnostics WHERE workflow_id = ? AND (outcome <> 'ok' OR error_message IS NOT NULL)",
			)
			.all(workflowId),
	);
	expect(evaluatorErrors).toEqual([]);
	expect(readWorkflowRow(sandbox, workflowId).status).toBe("done");
	return record;
}

/** After `wait` returned: the host, both mounts and both scripted agents of the run are gone. */
async function expectPairGone(sandbox: Sandbox, runId: string): Promise<void> {
	const record = readRun(sandbox, runId);
	await until(
		`run ${runId} processes to exit`,
		() =>
			(record.host === null || !pidCommand(record.host.pid)?.includes(runId)) &&
			sandboxProcesses(sandbox).filter(
				(p) =>
					p.command.includes(record.worktree) ||
					/scripted-agent/.test(p.command),
			).length === 0,
		15_000,
	);
}

function diagnostics(sandbox: Sandbox): string {
	const lines: string[] = [];
	const runsDir = path.join(sandbox.stateRoot, "auto-runs");
	if (!existsSync(runsDir)) return "no runs";
	for (const runId of readdirSync(runsDir)) {
		for (const file of [
			"run.json",
			"events.jsonl",
			"host.log",
			"mount-claude.log",
			"mount-codex.log",
		]) {
			const full = path.join(runsDir, runId, file);
			if (!existsSync(full)) continue;
			const text = readFileSync(full, "utf8")
				// eslint-disable-next-line no-control-regex
				.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
			lines.push(`--- ${runId}/${file}\n${text.slice(-3000)}`);
		}
	}
	return lines.join("\n");
}

describe.skipIf(!ptyWorks)("auto-run end to end with scripted agents", () => {
	let evaluator: FakeEvaluatorServer;
	const sandboxes: Sandbox[] = [];

	beforeAll(() => {
		if (!existsSync(WHISPER)) {
			throw new Error(
				`Built CLI entry missing: ${WHISPER}. Run pnpm build first.`,
			);
		}
	});

	afterEach(async (context) => {
		if (context.task.result?.state === "fail") {
			for (const sandbox of sandboxes) console.error(diagnostics(sandbox));
		}
		for (const sandbox of sandboxes.splice(0)) {
			killSandbox(sandbox);
			rmSync(sandbox.root, { recursive: true, force: true });
		}
		await evaluator?.close();
	});

	async function setup(
		opts: Parameters<typeof makeSandbox>[1] = {},
	): Promise<Sandbox> {
		evaluator = await startFakeEvaluatorServer();
		const sandbox = makeSandbox(evaluator, opts);
		sandboxes.push(sandbox);
		return sandbox;
	}

	it(
		"a run completes",
		async () => {
			const sandbox = await setup();
			const runId = await startRun(sandbox, "greet");

			const waited = await whisper(sandbox, ["auto-run", "wait", runId]);
			expect(waited.code, waited.stdout).toBe(0);
			expect(waited.stdout).toContain(": done");

			const record = expectCompletedRun(sandbox, evaluator, runId);
			await expectPairGone(sandbox, runId);

			const status = await whisper(
				sandbox,
				["collab", "status", "--collab", record.collabId!],
				{
					cwd: record.worktree,
				},
			);
			expect(status.stdout).toMatch(/status: stopped/);
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"an agent exit is reported as pair_lost",
		async () => {
			const sandbox = await setup({ claude: "exit-after-first" });
			const runId = await startRun(sandbox, "greet");

			const waited = await whisper(sandbox, ["auto-run", "wait", runId]);
			expect(waited.stdout).toContain(": pair_lost");
			expect(waited.code).toBe(12);
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"a silent agent cannot be driven to completion",
		async () => {
			// SDD's first handoff (spec-refining review) goes to the reviewer. The longer idle gate keeps the
			// silent seat's notice ladder from escalating inside the observation window.
			const sandbox = await setup({ codex: "silent", idleMs: "12000" });
			const runId = await startRun(sandbox, "greet");
			const startedAt = Date.now();
			const workflowId = await until(
				"the workflow to start",
				() => readRun(sandbox, runId).workflowId,
			);
			// The daemon's sweep kicks the first phase off up to 30 s after `workflow start`; the silent seat
			// must have been told about its handoff before its silence means anything.
			await until(
				"the reviewer's notice",
				() => readNoticeSentAt(sandbox, workflowId),
				TEST_TIMEOUT_MS - 30_000,
			);
			await sleep(Math.max(5_000, startedAt + 20_000 - Date.now()));

			const workflow = readWorkflowRow(sandbox, workflowId);
			expect(workflow).toEqual({ status: "running", current_phase_index: 0 });
			const handoffs = readHandoffs(sandbox, workflowId);
			expect(handoffs[0]?.target_agent).toBe("codex");
			expect(handoffs[0]?.handback_text).toBeNull();
			expect(evaluatorEntries(evaluator, workflowId)).toEqual([]);
			expect(evaluator.log).toEqual([]);

			const stopped = await whisper(sandbox, ["auto-run", "stop", runId]);
			expect(stopped.code, stopped.stdout + stopped.stderr).toBe(0);
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"a silent implementer stalls at the first implementer handoff",
		async () => {
			const sandbox = await setup({ claude: "silent" });
			const runId = await startRun(sandbox, "greet");
			const workflowId = await until(
				"the workflow to start",
				() => readRun(sandbox, runId).workflowId,
			);
			const first = await until("the first implementer handoff", () =>
				readHandoffs(sandbox, workflowId).find(
					(h) => h.target_agent === "claude",
				),
			);
			// Give the silent seat time it would need to answer; nothing may move past its handoff.
			await sleep(12_000);

			const handoffs = readHandoffs(sandbox, workflowId);
			const index = handoffs.findIndex(
				(h) => h.handoff_id === first.handoff_id,
			);
			expect(index).toBe(handoffs.length - 1);
			expect(handoffs[index]!.handback_text).toBeNull();
			const reviewerHandbacks = handoffs.slice(0, index);
			expect(reviewerHandbacks.length).toBeGreaterThan(0);
			for (const h of reviewerHandbacks) expect(h.target_agent).toBe("codex");
			expect(
				evaluatorEntries(evaluator, workflowId).map((e) => e.handbackText),
			).toEqual(reviewerHandbacks.map((h) => h.handback_text));
			expect(readWorkflowRow(sandbox, workflowId).status).not.toBe("done");

			const stopped = await whisper(sandbox, ["auto-run", "stop", runId]);
			expect(stopped.code, stopped.stdout + stopped.stderr).toBe(0);
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"stop cancels",
		async () => {
			const sandbox = await setup({ codex: "silent" });
			const runId = await startRun(sandbox, "greet");
			await until(
				"the workflow to start",
				() => readRun(sandbox, runId).workflowId,
			);

			const stopped = await whisper(sandbox, ["auto-run", "stop", runId]);
			expect(stopped.code, stopped.stdout + stopped.stderr).toBe(0);
			const waited = await whisper(sandbox, ["auto-run", "wait", runId]);
			expect(waited.code, waited.stdout).toBe(11);

			const record = readRun(sandbox, runId);
			expect(existsSync(record.worktree)).toBe(true);
			expect(git(sandbox.repo, "branch", "--list", record.branch)).toContain(
				record.branch,
			);
			await expectPairGone(sandbox, runId);
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"stop right after start shuts the run down",
		async () => {
			const sandbox = await setup();
			const runId = await startRun(sandbox, "greet");
			const stopped = await whisper(sandbox, ["auto-run", "stop", runId]);
			expect(stopped.code, stopped.stdout + stopped.stderr).toBe(0);

			const waited = await whisper(sandbox, ["auto-run", "wait", runId]);
			expect(waited.code, waited.stdout).toBe(11);
			// The host may not have recorded itself when stop ran, so stop sent no signal: the host must
			// notice the stopped event, shut the pair down and exit.
			await until(
				"the host to record itself",
				() => readRun(sandbox, runId).host,
				30_000,
			);
			await until(
				"the host to exit",
				() =>
					existsSync(path.join(runFolder(sandbox, runId), "events.jsonl")) &&
					readFileSync(
						path.join(runFolder(sandbox, runId), "events.jsonl"),
						"utf8",
					).includes('"host_exited"'),
				30_000,
			);
			await expectPairGone(sandbox, runId);
			expect(readRun(sandbox, runId).workflowId).toBeNull();
		},
		TEST_TIMEOUT_MS,
	);

	it(
		"three runs in parallel on one state root all complete",
		async () => {
			const sandbox = await setup();
			const names = ["alpha", "beta", "gamma"];
			const runIds: string[] = [];
			for (const name of names) runIds.push(await startRun(sandbox, name));

			const waits = await Promise.all(
				runIds.map((runId) =>
					whisper(sandbox, ["auto-run", "wait", runId], {
						timeoutMs: PARALLEL_TIMEOUT_MS,
					}),
				),
			);
			for (const waited of waits) expect(waited.code, waited.stdout).toBe(0);

			const records: RunJson[] = [];
			for (const runId of runIds)
				records.push(expectCompletedRun(sandbox, evaluator, runId));
			expect(new Set(records.map((r) => r.collabId)).size).toBe(3);
			for (const runId of runIds) await expectPairGone(sandbox, runId);

			const claude = JSON.parse(readFileSync(sandbox.trustClaude, "utf8")) as {
				projects: Record<string, { hasTrustDialogAccepted?: boolean }>;
			};
			const codex = readFileSync(sandbox.trustCodex, "utf8");
			for (const record of records) {
				expect(claude.projects[record.worktree]?.hasTrustDialogAccepted).toBe(
					true,
				);
				expect(codex).toContain(
					`[projects.${JSON.stringify(record.worktree)}]`,
				);
			}
		},
		PARALLEL_TIMEOUT_MS,
	);

	it(
		"the supervisor's seat does not leak",
		async () => {
			const sandbox = await setup();
			const runId = await startRun(sandbox, "greet", {
				AI_WHISPER_AGENT: "claude",
				AI_WHISPER_COLLAB: "collab_bogus",
			});

			const waited = await whisper(sandbox, ["auto-run", "wait", runId]);
			expect(waited.code, waited.stdout).toBe(0);
			const record = expectCompletedRun(sandbox, evaluator, runId);
			expect(record.collabId).not.toBe("collab_bogus");
		},
		TEST_TIMEOUT_MS,
	);
});
