import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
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
	git(repo, "config", "commit.gpgsign", "false");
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

const read = (p: string) => readFileSync(p, "utf8");
function brief(repo: string, n: string) {
	const r = run("task-brief", ["-C", repo, "docs/plan.md", n]);
	const out = join(
		repo,
		".ai-whisper",
		"plan-execution",
		"plan",
		`task-${n}-brief.md`,
	);
	return { r, out, text: r.status === 0 ? read(out) : "" };
}
/** The exact text of one task in a fixture plan: from its heading to the next task heading. */
function taskText(plan: string, id: string, nextId: string): string {
	const start = plan.indexOf(`### Task ${id}\n`);
	const end = plan.indexOf(`### Task ${nextId}\n`);
	return plan.slice(start, end);
}

describe("task-brief script", () => {
	const plan = read(join(fixtures, "new-format-plan.md"));

	it("brief carries the task text character for character", () => {
		const { r, text } = brief(makeRepo(), "3");
		expect(r.status).toBe(0);
		const expected = taskText(plan, "3", "3b");
		expect(expected).toContain("### Task 99: inside a fence");
		expect(text.startsWith(expected)).toBe(true);
	});

	it("brief carries the whole Global Constraints section", () => {
		const { text } = brief(makeRepo(), "3");
		const ctx = text.slice(text.indexOf("# Plan context for Task 3"));
		expect(ctx).toContain("## Global Constraints\n");
		expect(ctx).toContain(
			"- Indent with tabs.\n- GC-MARKER-LAST: run the typecheck before every commit.",
		);
	});

	it("brief carries exactly the coverage rows naming the task", () => {
		const { text } = brief(makeRepo(), "3");
		const sec = text.slice(text.indexOf("## Coverage rows for Task 3"));
		const rows = sec.split("\n").filter((l) => l.startsWith("|"));
		// whole rows, in table order: Test and Rejects cells included
		expect(rows).toEqual([...COVERAGE_HEAD, ...ROWS_3]);
		for (const absent of ["R-THIRTY", "R-THREE-B", "R-NONE", "REQ-TWO", "REJ-"])
			expect(text).not.toContain(absent);
		const two = brief(makeRepo(), "2").text;
		expect(two).toContain("REQ-TWO");
		expect(two).toContain("R-RANGE");
		expect(two).not.toContain("Error handling section");
	});

	it("brief carries the plan decisions for the task", () => {
		const { text } = brief(makeRepo(), "3");
		expect(text).toContain("## Plan decisions for Task 3");
		expect(text).toContain("DEC-MARKER-3");
		expect(text).toContain("DEC-MARKER-GLOBAL");
		expect(text).not.toContain("DEC-MARKER-5");
	});

	it("non-list Plan decisions section is copied whole", () => {
		const repo = makeRepo("prose-decisions-plan.md");
		expect(brief(repo, "1").text).toContain("PROSE-DECISIONS-MARKER");
	});

	it("brief carries the spec path and located spec text", () => {
		const { text } = brief(makeRepo(), "3");
		expect(text).toContain("Path: docs/spec.md");
		expect(text).toContain("SPEC-BEHAVIOR-MARKER"); // quoted phrase
		expect(text).toContain("SPEC-ERRORS-MARKER"); // cited heading
		expect(text).not.toContain("SPEC-STORAGE-MARKER");
		expect(text).toMatch(
			/Spec text was not extracted for:\n- R-RANGE unlocatable requirement/,
		);
	});

	it("missing spec file still yields path and labels", () => {
		const repo = makeRepo();
		rmSync(join(repo, "docs/spec.md"));
		const { r, text } = brief(repo, "3");
		expect(r.status).toBe(0);
		expect(text).toContain("Path: docs/spec.md");
		expect(text).toMatch(
			/Spec text was not extracted for:\n- "Greeting ends with an exclamation mark" \(Behavior\)\n- Error handling section\n- R-RANGE unlocatable requirement/,
		);
	});

	it("old-format plan gets a first-line notice and keeps Global Constraints", () => {
		const { r, text } = brief(makeRepo("old-format-plan.md"), "1");
		expect(r.status).toBe(0);
		expect(text.split("\n")[0]).toBe(
			"> Plan sections not found: Coverage, Plan decisions, Spec",
		);
		expect(text).toContain("BODY-MARKER-1");
		expect(text).not.toContain("BODY-MARKER-2");
		expect(text).toContain("- OLD-GC-MARKER");
		expect(text).not.toContain("## Coverage rows");
		// the Global Constraints section stops at the first task heading
		expect(text.slice(text.indexOf("# Plan context for Task 1"))).not.toContain(
			"BODY-MARKER",
		);
		expect(text.match(/BODY-MARKER-1/g)?.length).toBe(1);
		const gc = run("task-brief", [
			"-C",
			makeRepo("old-format-plan.md"),
			"--constraints-only",
			"docs/plan.md",
		]);
		expect(gc.stdout).toBe("## Global Constraints\n\n- OLD-GC-MARKER\n\n");
	});

	it("new-format plan has no notice line", () => {
		expect(brief(makeRepo(), "3").text.startsWith("### Task 3\n")).toBe(true);
	});

	it("Task 6 brief excludes Task 6b", () => {
		const { text } = brief(makeRepo(), "6");
		expect(text).toContain("BODY-MARKER-6\n");
		expect(text).not.toContain("BODY-MARKER-6b");
	});

	it("unclosed fence that hides a heading is refused", () => {
		const { r, out } = brief(makeRepo("broken-fence-plan.md"), "1");
		expect(r.status).toBe(4);
		expect(existsSync(out)).toBe(false);
	});

	it("unknown task and missing task argument fail", () => {
		const repo = makeRepo();
		const { r, out } = brief(repo, "99");
		expect(r.status).toBe(3);
		expect(existsSync(out)).toBe(false);
		expect(run("task-brief", ["-C", repo, "docs/plan.md"]).status).toBe(2);
	});

	it("--context-only prints the context and writes no file", () => {
		const repo = makeRepo();
		const r = run("task-brief", [
			"-C",
			repo,
			"--context-only",
			"docs/plan.md",
			"3",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout.startsWith("---\n# Plan context for Task 3\n")).toBe(true);
		expect(r.stdout).not.toContain("BODY-MARKER-3");
		expect(
			existsSync(
				join(repo, ".ai-whisper", "plan-execution", "plan", "task-3-brief.md"),
			),
		).toBe(false);
	});

	it("--constraints-only prints the Global Constraints block alone", () => {
		const r = run("task-brief", [
			"-C",
			makeRepo(),
			"--constraints-only",
			"docs/plan.md",
		]);
		expect(r.status).toBe(0);
		expect(r.stdout).toBe(
			"## Global Constraints\n\n- Indent with tabs.\n- GC-MARKER-LAST: run the typecheck before every commit.\n\n",
		);
	});
});
