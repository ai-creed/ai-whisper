import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runSkillInstall } from "../packages/cli/src/commands/skill/install.ts";

// ESM-correct repo root (matches code-review-skill.test.ts; no __dirname).
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceSkillsDir = join(repoRoot, "packages/cli/skills");
const planExecSkill = join(
	sourceSkillsDir,
	"ai-whisper-plan-execution",
	"SKILL.md",
);

/** Run the real build copy from the real source skills dir into a temp dest. */
function copyRealSkills(): string {
	const dest = mkdtempSync(join(tmpdir(), "aiw-planexec-dist-"));
	execFileSync(
		process.execPath,
		[
			join(repoRoot, "packages/cli/scripts/copy-skills.mjs"),
			"--src",
			sourceSkillsDir,
			"--dest",
			join(dest, "skills"),
		],
		{ stdio: "pipe" },
	);
	return join(dest, "skills");
}

describe("ai-whisper-plan-execution skill content", () => {
	const txt = readFileSync(planExecSkill, "utf8");

	it("source SKILL.md exists and names itself in frontmatter", () => {
		expect(existsSync(planExecSkill)).toBe(true);
		expect(txt).toMatch(/^name:\s*ai-whisper-plan-execution\s*$/m);
	});

	it("description gates to the implementer inside an autonomous workflow", () => {
		const desc =
			txt.split("\n").find((l) => l.startsWith("description:")) ?? "";
		expect(desc).toMatch(/autonomous workflow/i);
		expect(desc).toMatch(/implementation plan|plan-execution/i);
		expect(desc).toMatch(/implementer/i);
	});

	it("mandates superpowers:subagent-driven-development when available", () => {
		expect(txt).toContain("superpowers:subagent-driven-development");
		expect(txt).toMatch(/MUST invoke/);
	});

	it("defines the built-in fallback protocol and forbids parallel dispatch", () => {
		expect(txt).toMatch(/built-in minimal protocol/i);
		expect(txt).toMatch(/Never dispatch implementation subagents in parallel/i);
	});

	it("carries the model table with both invariants and no versioned model names", () => {
		expect(txt).toContain("reviewer tier ≥ implementer tier");
		expect(txt).toMatch(/2nd failed review/);
		expect(txt).not.toMatch(/claude-(opus|sonnet|haiku)-\d/);
	});

	it("defines the inline escape with mandatory mode disclosure", () => {
		expect(txt).toContain("≤2 tasks");
		expect(txt).toMatch(/name the execution mode/i);
	});

	it("lists all three execution-mode strings", () => {
		expect(txt).toContain("subagent-driven (superpowers)");
		expect(txt).toContain("subagent-driven (built-in protocol)");
		expect(txt).toContain("inline (");
	});

	it("keeps Path B non-blocking for harnesses without subagent dispatch", () => {
		// The phrase hard-wraps after "your" (lines 99-100: "...changes your\n
		// handback"), so match against a whitespace-normalized copy.
		const norm = (s: string) => s.replace(/\s+/g, " ");
		expect(norm(txt)).toMatch(
			/nothing in this skill blocks or changes your handback/i,
		);
	});

	it("keeps the workflow prompt authoritative", () => {
		expect(txt).toMatch(/workflow prompt is authoritative/i);
	});
});

describe("ai-whisper-plan-execution skill build + install", () => {
	it("ships into the post-build bundled dir alongside the other skills", () => {
		const bundled = copyRealSkills();
		expect(
			existsSync(join(bundled, "ai-whisper-plan-execution", "SKILL.md")),
		).toBe(true);
		expect(
			existsSync(join(bundled, "ai-whisper-code-review", "SKILL.md")),
		).toBe(true);
	});

	it("install enumerates it into the claude, codex, cursor and agy skill dirs", async () => {
		const bundled = copyRealSkills();
		const home = mkdtempSync(join(tmpdir(), "aiw-planexec-home-"));
		await runSkillInstall({
			target: "all",
			fakeHome: home,
			bundledSkillsDir: bundled,
		});
		for (const dir of [
			[".claude", "skills"],
			[".codex", "skills"],
			[".cursor", "skills"],
			[".gemini", "config", "skills"],
		]) {
			expect(
				existsSync(join(home, ...dir, "ai-whisper-plan-execution", "SKILL.md")),
			).toBe(true);
		}
	});
});

const skillDir = join(sourceSkillsDir, "ai-whisper-plan-execution");
const norm = (s: string) => s.replace(/\s+/g, " ");
const file = (rel: string) => norm(readFileSync(join(skillDir, rel), "utf8"));
const PORTED = [
	"implementer-prompt.md",
	"task-reviewer-prompt.md",
	"re-review-prompt.md",
	"references/preflight.md",
	"references/handling-reports.md",
	"references/fix-loop.md",
	"references/final-review.md",
	"references/resuming.md",
	"references/cannot-verify.md",
];

describe("ported prompts and references", () => {
	it("carries the MIT notice and a provenance line", () => {
		const lic = file("LICENSE-superpowers");
		expect(lic).toContain("MIT License");
		expect(lic).toContain("Copyright (c) 2025 Jesse Vincent");
		expect(lic).toContain("Permission is hereby granted, free of charge");
		for (const rel of PORTED)
			expect(file(rel)).toContain("Ported from the superpowers project");
	});

	it("ported files name no forbidden string, old path or old script", () => {
		for (const rel of PORTED) {
			const t = file(rel);
			for (const bad of [
				"superpowers:",
				"ai-cortex",
				"local-docs",
				".superpowers",
				"sdd-workspace",
				"sdd-repo",
				"human partner",
				"finishing-a-development-branch",
				"using-git-worktrees",
				"requesting-code-review",
			]) {
				expect(t, `${rel} contains ${bad}`).not.toContain(bad);
			}
		}
	});

	it("ported files carry no batching rule", () => {
		expect(existsSync(join(skillDir, "references/batching.md"))).toBe(false);
		for (const rel of PORTED) expect(file(rel)).not.toMatch(/batch/i);
	});

	it("reviewer prompt puts the spec first", () => {
		const t = file("task-reviewer-prompt.md");
		expect(t).toContain(
			"Judge the work against the spec first, then against the plan",
		);
		expect(t).toContain("is always blocking");
		expect(t).toContain("never Minor");
		expect(t).toContain('"The plan mandates this" is not a reason to pass it');
		expect(t).not.toContain("the human decides");
	});

	it("reviewer prompt demands a failing counterexample per test", () => {
		const t = file("task-reviewer-prompt.md");
		expect(t).toContain(
			"For each test the task added or changed, state what wrong implementation would make it fail",
		);
		expect(t).toContain("Rejects");
		expect(t).toContain(
			"A test that cannot fail for the named wrong implementation is a blocking finding",
		);
		expect(t).toContain("Checks run by the controller");
	});

	it("prompts send the subagent to the spec file", () => {
		for (const rel of ["implementer-prompt.md", "task-reviewer-prompt.md"]) {
			const t = file(rel);
			expect(t).toContain(
				"Open the spec at the path the brief gives and read the parts your coverage rows cite",
			);
			expect(t).toContain("If you cannot read the spec, say so in your report");
		}
	});

	it("implementer report has Departures and Skipped steps", () => {
		const t = file("implementer-prompt.md");
		expect(t).toContain("**Departures**");
		expect(t).toContain("build what the spec requires");
		expect(t).toContain("**Skipped steps**");
		expect(t).toContain("Edit/Write");
		expect(t).toContain("Bash `description`");
	});

	it("fix loop keeps five rounds and escalates after the second failed review", () => {
		const t = file("references/fix-loop.md");
		expect(t).toContain("Five rounds maximum per task");
		expect(t).toContain("**Round 1 — resume the original implementer.**");
		expect(t).toContain(
			"**Rounds 2-5 — dispatch a fresh implementer on the strongest tier**",
		);
		expect(t).toContain("fix round <R>/5");
		expect(t).not.toContain("Rounds 4-5");
		expect(t).toContain("run the task's checks again");
	});

	it("final review hands over deferred minors and unassigned coverage rows", () => {
		const t = file("references/final-review.md");
		expect(t).toContain("Build base");
		expect(t).toContain("deferred");
		expect(t).toContain("coverage rows that name no task");
		expect(t).toContain("Run the full suite");
		expect(t).toContain("after the last fix");
		expect(t).toContain("review-package --checks final");
		expect(t).toContain("Final: gate red");
	});

	it("re-review prompt serves a task fix round and the whole-branch fix wave", () => {
		const t = file("re-review-prompt.md");
		expect(t).toContain("## Two uses");
		expect(t).toContain("**Per-task fix round**");
		expect(t).toContain("**Whole-branch fix wave**");
		expect(t).toContain("review-package --task N PLAN_FILE FIX_BASE HEAD");
		expect(t).toContain(
			"review-package --checks final PLAN_FILE FIX_BASE HEAD",
		);
		expect(t).toContain("no task number, no task brief and no task report");
		expect(t).toContain("final-fix-report.md");
		expect(t).toContain("[SCOPE]");
		expect(t).not.toContain("[BRIEF_FILE]");
		const wave = t.slice(
			t.indexOf("**Whole-branch fix wave**"),
			t.indexOf("```"),
		);
		expect(wave).not.toContain("--task");
		expect(wave).toContain("ran the full suite again");
	});

	it("final review re-reviews its fix wave with the final checks, not a task package", () => {
		const t = file("references/final-review.md");
		const at = [
			"Run the full suite again after the last fix",
			"review-package --checks final PLAN_FILE FIX_BASE HEAD",
			"Whole-branch fix wave",
		].map((x) => t.indexOf(x));
		for (const i of at) expect(i).toBeGreaterThan(-1);
		expect([...at].sort((a, b) => a - b)).toEqual(at); // suite, then package, then re-review
		expect(t).toContain("final-fix-report.md");
		expect(t).not.toContain("--task");
		expect(file("references/fix-loop.md")).toContain(
			"review-package --task N PLAN_FILE FIX_BASE HEAD",
		);
	});

	it("final review keeps the workspace and names no outside skill", () => {
		const t = file("references/final-review.md");
		expect(t).toContain("Keep the workspace");
		expect(t).not.toContain("rm -rf");
	});

	it("preflight rulings and report handling follow the spec-wins rule", () => {
		expect(file("references/preflight.md")).toContain(
			"Departures from the plan",
		);
		expect(file("references/preflight.md")).toContain("before Task 1");
		const h = file("references/handling-reports.md");
		expect(h).toContain(
			"copy every entry of the report's Departures section into the ledger's Departures from the plan list",
		);
		expect(h).toContain("decided by reviewer finding");
		expect(h).toContain("says it could not read the spec is a failed dispatch");
		expect(h).toContain("whatever status it reports");
		expect(file("references/resuming.md")).toContain(
			".ai-whisper/plan-execution",
		);
	});

	it("dispatch rules moved out of SKILL.md are in the prompt files", () => {
		const imp = file("implementer-prompt.md");
		expect(imp).toContain("## Dispatch rules");
		for (const s of [
			"read this first",
			"Exact values (numbers, magic strings, signatures, test cases) appear only in the brief",
			"Never make a task subagent read the whole plan file",
			"task-N-report.md",
			"one task, not the session's history",
			"Record the implementer's agent identity",
			"parked a finding",
			"answer clearly and completely",
		]) {
			expect(imp, s).toContain(s);
		}
		const rev = file("task-reviewer-prompt.md");
		expect(rev).toContain("## Dispatch rules");
		for (const s of [
			"three paths",
			"never `HEAD~1`",
			"Never dispatch a task reviewer without a diff file",
			"Do not pre-judge findings",
			"open-ended directives",
			"both verdicts",
		]) {
			expect(rev, s).toContain(s);
		}
	});
});
