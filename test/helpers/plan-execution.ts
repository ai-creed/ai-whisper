// Shared fixtures and process helpers for the plan-execution script tests.
// The tests are split by script into separate files so each runs in its own
// worker; this module holds everything more than one of them needs.
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";

// These tests block in spawnSync, so a file's worker never returns to its
// event loop to read the runner's reply to a task update. Past 60 s of that,
// vitest reports `Timeout calling "onTaskUpdate"` and the run exits 1 with
// every test green. One full turn of the loop after each test lets the reply in.
afterEach(() => new Promise<void>((resolve) => setImmediate(resolve)));

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
export const scriptsDir = join(
	repoRoot,
	"packages/cli/skills/ai-whisper-plan-execution/scripts",
);
export const fixtures = join(repoRoot, "test/fixtures/plan-execution");

export const COVERAGE_HEAD = [
	"| Requirement | Task | Test | Rejects |",
	"| --- | --- | --- | --- |",
];
export const ROWS_3 = [
	'| "Greeting ends with an exclamation mark" (Behavior) | Task 3 | `greets with bang` | Drops the mark |',
	"| Error handling section | Task 3, Task 5 | `rejects empty name` | Returns an empty greeting |",
	"| R-RANGE unlocatable requirement | Tasks 2-5 | `range test` | Skips the middle tasks |",
];

export const read = (p: string): string => readFileSync(p, "utf8");

export function git(repo: string, ...args: string[]): string {
	const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
	if (r.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
	}
	return r.stdout;
}

/**
 * A git repo with one commit holding docs/plan.md (from the named fixture),
 * docs/spec.md and any extra files given (repo-relative path → content).
 * The repo goes in a new temp directory, or at `at` when given.
 */
export function makeRepo(
	planFixture = "new-format-plan.md",
	at?: string,
	extra: Record<string, string> = {},
): string {
	let repo: string;
	if (at === undefined) {
		repo = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-")));
	} else {
		mkdirSync(at, { recursive: true });
		repo = realpathSync(at);
	}
	git(repo, "init", "-q");
	// Written directly rather than with three `git config` processes.
	appendFileSync(
		join(repo, ".git", "config"),
		"[user]\n\tname = Test\n\temail = test@example.com\n[commit]\n\tgpgsign = false\n",
	);
	mkdirSync(join(repo, "docs"));
	copyFileSync(join(fixtures, planFixture), join(repo, "docs/plan.md"));
	copyFileSync(join(fixtures, "spec.md"), join(repo, "docs/spec.md"));
	for (const [path, content] of Object.entries(extra)) {
		mkdirSync(join(repo, path, ".."), { recursive: true });
		writeFileSync(join(repo, path), content);
	}
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	return repo;
}

export function run(
	script: string,
	args: string[],
	cwd?: string,
	input?: string,
	timeout?: number,
	env?: Record<string, string | undefined>,
): { status: number; stdout: string; stderr: string } {
	// An env value of undefined removes that variable from the child's env.
	let childEnv: NodeJS.ProcessEnv | undefined;
	if (env !== undefined) {
		childEnv = { ...process.env };
		for (const [k, v] of Object.entries(env)) {
			if (v === undefined) delete childEnv[k];
			else childEnv[k] = v;
		}
	}
	const r = spawnSync("bash", [join(scriptsDir, script), ...args], {
		cwd,
		input,
		encoding: "utf8",
		timeout,
		env: childEnv,
	});
	return {
		status: r.status ?? -1,
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? "",
	};
}

/**
 * The workspace of docs/plan.md in the repo. Throws when the script fails,
 * so a test never writes its fixture to a relative path in the cwd.
 */
export function workspaceOf(repo: string): string {
	const r = run("workspace", ["-C", repo, "docs/plan.md"]);
	const ws = r.stdout.trim();
	if (r.status !== 0 || ws === "") {
		throw new Error(`workspace failed (${r.status}): ${r.stderr}`);
	}
	return ws;
}

/** A repo whose docs/plan.md holds the given text. */
export function planRepo(text: string): string {
	const repo = makeRepo();
	writeFileSync(join(repo, "docs/plan.md"), text);
	return repo;
}

/** A repo with two task commits on top of the base; returns the pieces the tests need. */
export function taskRepo(planFixture?: string) {
	const repo = makeRepo(planFixture);
	const base = git(repo, "rev-parse", "HEAD").trim();
	writeFileSync(join(repo, "a.txt"), "DIFF-MARKER-ONE\n");
	git(repo, "add", "a.txt");
	git(repo, "commit", "-q", "-m", "first task commit");
	writeFileSync(join(repo, "b.txt"), "DIFF-MARKER-TWO\n");
	git(repo, "add", "b.txt");
	git(repo, "commit", "-q", "-m", "second task commit");
	return { repo, base, ws: workspaceOf(repo) };
}

/** The package path from review-package's "wrote <path>: ..." line. */
export function pkgPath(out: string): string {
	return /^wrote (.+): \d+ commit/.exec(out)?.[1] ?? "";
}

// Ledger first-line spellings of the plan path, shared by the workspace and
// review-package tests. ABS is the physical absolute path, LOGICAL the same
// path without the /private prefix macOS temp directories resolve through,
// HOME a ~/ spelling.
export const OWN_SPELLINGS = [
	"docs/plan.md",
	"./docs/plan.md",
	"`docs/plan.md`",
	'"docs/plan.md"',
	"[docs/plan.md](docs/plan.md)",
	"docs/plan.md (spec: docs/spec.md)",
	"../docs/plan.md",
	"ABS",
	"LOGICAL",
	"HOME",
];
export const FOREIGN_SPELLINGS = [
	"other/plan.md",
	"docs/plan2.md",
	"xdocs/plan.md",
	"/elsewhere/docs/plan2.md",
];
export const LEDGER_TITLE = "# Plan-execution ledger — plan: ";
export function spell(repo: string, s: string): string {
	const abs = join(repo, "docs/plan.md");
	if (s === "ABS") return abs;
	if (s === "LOGICAL") return abs.replace(/^\/private\//, "/");
	if (s === "HOME") return `~/${relative(homedir(), abs)}`;
	return s;
}
