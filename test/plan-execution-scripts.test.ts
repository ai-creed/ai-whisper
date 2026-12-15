import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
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

export function git(repo: string, ...args: string[]): string {
	const r = spawnSync("git", args, { cwd: repo, encoding: "utf8" });
	if (r.status !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
	}
	return r.stdout;
}

export function makeRepo(planFixture = "new-format-plan.md"): string {
	const repo = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-")));
	git(repo, "init", "-q");
	git(repo, "config", "user.name", "Test");
	git(repo, "config", "user.email", "test@example.com");
	mkdirSync(join(repo, "docs"));
	copyFileSync(join(fixtures, planFixture), join(repo, "docs/plan.md"));
	copyFileSync(join(fixtures, "spec.md"), join(repo, "docs/spec.md"));
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", "init");
	return repo;
}

export function run(
	script: string,
	args: string[],
	cwd?: string,
): { status: number; stdout: string; stderr: string } {
	const r = spawnSync("bash", [join(scriptsDir, script), ...args], {
		cwd,
		encoding: "utf8",
	});
	return {
		status: r.status ?? -1,
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? "",
	};
}

describe("workspace script", () => {
	it("creates the workspace and keeps git status clean", () => {
		const repo = makeRepo();
		writeFileSync(join(repo, ".gitignore"), "node_modules\n");
		git(repo, "add", ".gitignore");
		git(repo, "commit", "-m", "ignore");
		const r = run("workspace", ["-C", repo, "docs/plan.md"]);
		expect(r.status).toBe(0);
		const dir = join(repo, ".ai-whisper", "plan-execution", "plan");
		expect(r.stdout.trim()).toBe(dir);
		expect(existsSync(dir)).toBe(true);
		expect(readFileSync(join(dir, "plan-path"), "utf8")).toBe("docs/plan.md\n");
		writeFileSync(join(dir, "progress.md"), "x\n");
		expect(git(repo, "status", "--porcelain")).toBe("");
		expect(readFileSync(join(repo, ".gitignore"), "utf8")).toBe(
			"node_modules\n",
		);
	});

	it("leaves an existing ignore file alone", () => {
		const repo = makeRepo();
		const base = join(repo, ".ai-whisper", "plan-execution");
		mkdirSync(base, { recursive: true });
		writeFileSync(join(base, ".gitignore"), "*\n!keep\n");
		expect(run("workspace", ["-C", repo, "docs/plan.md"]).status).toBe(0);
		expect(readFileSync(join(base, ".gitignore"), "utf8")).toBe("*\n!keep\n");
	});

	it("two plans with one basename get two workspaces", () => {
		const repo = makeRepo();
		mkdirSync(join(repo, "other"));
		copyFileSync(join(repo, "docs/plan.md"), join(repo, "other/plan.md"));
		const a = run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim();
		const b = run("workspace", ["-C", repo, "other/plan.md"]).stdout.trim();
		expect(b).toBe(join(repo, ".ai-whisper", "plan-execution", "plan-other"));
		expect(a).not.toBe(b);
		expect(run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim()).toBe(
			a,
		);
	});

	it("fails outside a git working tree and on a missing plan", () => {
		const outside = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-nogit-")));
		writeFileSync(join(outside, "plan.md"), "# p\n");
		expect(run("workspace", ["-C", outside, "plan.md"]).status).toBe(2);
		expect(run("workspace", ["-C", makeRepo(), "docs/none.md"]).status).toBe(2);
	});
});
