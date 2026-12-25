import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { validateTaskBrief } from "@ai-whisper/broker";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	appendRunEvent,
	listRunRecords,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import {
	formatAutoRunStartJson,
	type AutoRunStartResult,
} from "../packages/cli/src/commands/auto-run/start.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";

// The real launch would spawn process.argv[1], which under vitest is vitest itself.
const mocks = vi.hoisted(() => ({ launchAutoRunHost: vi.fn() }));
vi.mock("../packages/cli/src/commands/auto-run/start.ts", async (importOriginal) => ({
	...(await importOriginal<object>()),
	launchAutoRunHost: mocks.launchAutoRunHost,
}));

interface CliResult {
	out: string;
	err: string;
	exitCode: number;
}

async function runCli(...args: string[]): Promise<CliResult> {
	const previousExitCode = process.exitCode;
	process.exitCode = undefined;
	let out = "";
	let err = "";
	const logSpy = vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
		out += `${parts.join(" ")}\n`;
	});
	const errorSpy = vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
		err += `${parts.join(" ")}\n`;
	});
	const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: unknown) => {
		out += String(chunk);
		return true;
	});
	const errWriteSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
		err += String(chunk);
		return true;
	});
	try {
		await createCli().parseAsync(["node", "whisper", "auto-run", ...args]);
		return { out, err, exitCode: Number(process.exitCode ?? 0) };
	} finally {
		logSpy.mockRestore();
		errorSpy.mockRestore();
		writeSpy.mockRestore();
		errWriteSpy.mockRestore();
		process.exitCode = previousExitCode;
	}
}

function seedRun(over: Partial<RunRecord> = {}): void {
	const runId = "ar_20261129120000_0a1";
	const record: RunRecord = {
		runId,
		name: "broken",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/broken",
		branch: "feat/broken",
		baseCommit: "abc",
		specPath: "spec.md",
		specSha256: "sha",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: "2026-11-29T12:00:00.000Z",
		host: { pid: 100, startTime: "t0" },
		collabId: "c1",
		workflowId: null,
		...over,
	};
	writeRunRecord(record);
	appendRunEvent(runId, {
		at: "2026-11-29T12:00:00.000Z",
		type: "setup_failed",
		detail: "pnpm install exited 1",
	});
}

describe("auto-run list flags", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-json-cli-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it("list --json with no runs", async () => {
		expect(await runCli("list", "--json")).toEqual({
			out: '{"schemaVersion":1,"filter":{"live":false,"since":"all"},"runs":[]}\n',
			err: "",
			exitCode: 0,
		});
	});

	it.each([
		["--since", "7"],
		["--since", "week"],
		["--since", "0d"],
	])("list %s %s exits 1 with empty stdout", async (flag, value) => {
		seedRun();
		for (const args of [["list"], ["list", "--json"]]) {
			const result = await runCli(...args, flag, value);
			expect(result.out).toBe("");
			expect(result.err).toContain("--since");
			expect(result.exitCode).toBe(1);
		}
	});

	it("list passes --live and --since on to both outputs", async () => {
		seedRun();
		// Far older than any window against the real clock the command reads.
		appendRunEvent("ar_20261129120000_0a1", { at: "2000-01-01T00:00:00.000Z", type: "setup_failed" });
		const listed = async (...flags: string[]) => {
			const { out } = await runCli("list", "--json", ...flags);
			return (JSON.parse(out) as { runs: unknown[] }).runs.length;
		};
		expect(await listed()).toBe(1);
		expect(await listed("--since", "1d")).toBe(0);
		expect(await listed("--live")).toBe(0);
		expect((await runCli("list")).out).toContain("1 older ended run(s) hidden");
		expect((await runCli("list", "--since", "all")).out).toContain("broken  ");
		expect((await runCli("list", "--live")).out).toBe("No auto-runs.\n");
	});

	it("list --json and --pretty carry the same data", async () => {
		seedRun();
		const compact = await runCli("list", "--json");
		const pretty = await runCli("list", "--json", "--pretty");
		expect(JSON.parse(pretty.out)).toEqual(JSON.parse(compact.out));
		expect(pretty.out).toBe(`${JSON.stringify(JSON.parse(compact.out), null, "\t")}\n`);
		expect(compact.exitCode).toBe(0);
		expect(pretty.exitCode).toBe(0);
	});

	it("list without flags keeps its text", async () => {
		expect(await runCli("list")).toEqual({ out: "No auto-runs.\n", err: "", exitCode: 0 });
	});

	it.each([[["list", "--json"]], [["list"]]])(
		"%j fails with nothing on stdout when the database cannot be read",
		async (args) => {
			// A run with a workflowId is what makes the reader open the database.
			seedRun({ workflowId: "w-1" });
			writeFileSync(path.join(root, "state.db"), "not a database");
			const result = await runCli(...args);
			expect(result.out).toBe("");
			expect(result.err).not.toBe("");
			expect(result.exitCode).toBe(1);
		},
	);

	it("list --pretty without --json is refused", async () => {
		const result = await runCli("list", "--pretty");
		expect(result.out).toBe("");
		expect(result.err).toContain("--pretty");
		expect(result.err).toContain("--json");
		expect(result.exitCode).toBe(1);
	});
});

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

describe("auto-run start flags", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	const dirs: string[] = [];
	let root: string;
	let repo: string;

	function makeTempDir(prefix: string): string {
		const dir = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
		dirs.push(dir);
		return dir;
	}

	function makeRepo(): string {
		const dir = makeTempDir("auto-run-json-start-");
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

	function expectedStart(saved: RunRecord) {
		return {
			schemaVersion: 1,
			id: saved.runId,
			name: "nightly",
			type: "spec-driven-development",
			repoRoot: repo,
			worktree: path.join(repo, ".worktrees", "nightly"),
			branch: "feat/nightly",
			baseCommit: git(repo, "rev-parse", "HEAD"),
		};
	}

	function start(extra: string[] = [], spec = "spec.md"): Promise<CliResult> {
		return runCli("start", "--spec", spec, "--name", "nightly", "--workspace", repo, ...extra);
	}

	beforeEach(() => {
		mocks.launchAutoRunHost.mockReset();
		root = makeTempDir("auto-run-json-cli-");
		process.env.AI_WHISPER_STATE_ROOT = root;
		repo = makeRepo();
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it("start --json prints the compact object", async () => {
		const result = await start(["--json"]);
		expect(result.err).toBe("");
		expect(result.exitCode).toBe(0);
		expect(mocks.launchAutoRunHost).toHaveBeenCalledTimes(1);
		const saved = listRunRecords()[0]!;
		expect(result.out).toBe(`${JSON.stringify(expectedStart(saved))}\n`);
	});

	it("start --json --pretty prints the same object indented with tabs", async () => {
		const result = await start(["--json", "--pretty"]);
		expect(result.err).toBe("");
		expect(result.exitCode).toBe(0);
		const saved = listRunRecords()[0]!;
		expect(result.out).toBe(`${JSON.stringify(expectedStart(saved), null, "\t")}\n`);
	});

	it("start json: pretty is the compact object, same fields, order and values", () => {
		const result: AutoRunStartResult = {
			runId: "ar_20261129120000_0a1",
			name: "nightly",
			workflowType: "quick-task",
			repoRoot: "/repo",
			worktree: "/repo/.worktrees/nightly",
			branch: "feat/nightly",
			baseCommit: "abc",
		};
		const compact = formatAutoRunStartJson(result);
		const pretty = formatAutoRunStartJson(result, true);
		expect(compact).not.toContain("\n");
		expect(pretty).toContain('\n\t"id": "ar_20261129120000_0a1"');
		expect(JSON.stringify(JSON.parse(pretty))).toBe(compact);
	});

	it("start without flags keeps its text", async () => {
		const result = await start();
		const saved = listRunRecords()[0]!;
		expect(result).toEqual({
			out: `Auto-run started: ${saved.runId}\nworktree: ${saved.worktree}\nbranch: ${saved.branch}\n`,
			err: "",
			exitCode: 0,
		});
	});

	it("start --json fails with nothing on stdout when the branch exists", async () => {
		git(repo, "branch", "feat/nightly");
		const result = await start(["--json"]);
		expect(result.out).toBe("");
		expect(result.err).toContain("Branch already exists");
		expect(result.exitCode).toBe(1);
	});

	it("start --json fails with nothing on stdout when the spec is outside the repo", async () => {
		const outside = makeTempDir("auto-run-json-outside-");
		writeFileSync(path.join(outside, "spec.md"), "# spec\n");
		const result = await start(["--json"], path.join(outside, "spec.md"));
		expect(result.out).toBe("");
		expect(result.err).toContain("outside the repo root");
		expect(result.exitCode).toBe(1);
	});

	it("start --json fails with nothing on stdout when the brief fails the scope gate", async () => {
		const brief = "## Task\nDo it.\n";
		writeFileSync(path.join(repo, "brief.md"), brief);
		git(repo, "add", ".");
		git(repo, "commit", "-q", "-m", "brief");
		const result = await start(["--type", "quick-task", "--json"], "brief.md");
		expect(result.out).toBe("");
		expect(result.err).toContain("Task brief failed the quick-task scope gate");
		for (const violation of validateTaskBrief(brief).violations) {
			expect(result.err).toContain(violation);
		}
		expect(result.exitCode).toBe(1);
	});

	it("start --json fails with nothing on stdout when the host cannot launch", async () => {
		mocks.launchAutoRunHost.mockImplementation(() => {
			throw new Error("spawn failed");
		});
		const result = await start(["--json"]);
		expect(result.out).toBe("");
		expect(result.err).toContain("spawn failed");
		expect(result.exitCode).toBe(1);
	});

	it("start --pretty without --json is refused before anything is created", async () => {
		const result = await start(["--pretty"]);
		expect(result.out).toBe("");
		expect(result.err).toContain("--pretty");
		expect(result.err).toContain("--json");
		expect(result.exitCode).toBe(1);
		expect(listRunRecords()).toEqual([]);
		expect(existsSync(path.join(repo, ".worktrees", "nightly"))).toBe(false);
		expect(git(repo, "branch", "--list", "feat/nightly")).toBe("");
		expect(mocks.launchAutoRunHost).not.toHaveBeenCalled();
	});
});
