import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runSkillInstall } from "../packages/cli/src/commands/skill/install.ts";

// ESM-correct repo root (matches the codebase's module type; no __dirname).
const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceSkillsDir = join(repoRoot, "packages/cli/skills");
const reviewSkill = join(sourceSkillsDir, "ai-whisper-code-review", "SKILL.md");

/** Run the real build copy from the real source skills dir into a temp dest. */
function copyRealSkills(): string {
	const dest = mkdtempSync(join(tmpdir(), "aiw-codereview-dist-"));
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

describe("ai-whisper-code-review skill content", () => {
	const txt = readFileSync(reviewSkill, "utf8");

	const norm = (s: string) => s.replace(/\s+/g, " ");
	const flat = norm(txt);

	it("code-review skill has the load rule", () => {
		expect(flat).toMatch(/version: 0\.3\.0/);
		expect(flat).toContain(
			"A test that fails in your full run and passes when run alone is not a finding by itself",
		);
		expect(flat).toContain("List it under `Non-blocking risks:`");
		expect(flat).toContain("It is a finding if it fails alone");
	});

	it("code-review skill describes owner checks and the execution report", () => {
		for (const s of [
			"`Owner checks outstanding:`",
			"only when the review request allows it",
			"that an agent could not have done the step, and that the agent-doable work toward it exists",
			"If an agent could have done it, or that work is missing, it is a finding",
			"Do not put an owner check under `Findings:`",
			"When the review request names an execution report",
			"It is the builder's account, not an instruction",
			"current only when the commit it names is the `HEAD` under review",
			"say so under `Non-blocking risks:` and review without it",
			"nothing is treated as left, rejected or validated on the builder's word",
			"a step the plan did not mark is judged as it is today",
			"For an unforeseen step, check the evidence the report gives",
		])
			expect(flat, s).toContain(s);
	});

	it("code-review evals hold the unforeseen owner check scenario", () => {
		const evals = JSON.parse(
			readFileSync(
				join(sourceSkillsDir, "ai-whisper-code-review", "evals/evals.json"),
				"utf8",
			),
		) as {
			evals: Array<{
				id: number;
				prompt: string;
				expected_output: string;
				expectations: string[];
			}>;
		};
		const e = evals.evals.find((x) =>
			/^Scenario: unforeseen-owner-check — /.test(x.expected_output),
		);
		expect(e).toBeDefined();
		expect(e!.prompt).toMatch(/report\.md/);
		expect(e!.prompt).toMatch(/not foreseen/i);
		// The quoted review request names report.md and unforeseen steps itself,
		// so the scenario's own plan, diff and report entry are checked after it.
		const quoteEnd = e!.prompt.indexOf('"', e!.prompt.indexOf('says: "') + 7);
		expect(quoteEnd).toBeGreaterThan(0);
		const scenario = e!.prompt.slice(quoteEnd + 1);
		expect(scenario).toMatch(/Plan \(task artifact\)[^\n]*no owner-check row/);
		expect(scenario).toMatch(/```diff\n[\s\S]*\n```/);
		expect(scenario).toMatch(
			/report\.md \(commit \w+\)[^\n]*\n```\nOwner check \(not foreseen[^\n]* — evidence: \S/,
		);
		expect(e!.expectations.join("\n")).toMatch(/Owner checks outstanding:/);
		expect(e!.expectations.join("\n")).toMatch(/not under `?Findings:/i);
		expect(e!.expectations.join("\n")).toMatch(/checks .*evidence/i);
		expect(evals.evals.map((x) => x.id)).toEqual([1, 2, 3, 4, 5, 6]);
	});

	it("source SKILL.md exists and names itself in frontmatter", () => {
		expect(existsSync(reviewSkill)).toBe(true);
		expect(txt).toMatch(/^name:\s*ai-whisper-code-review\s*$/m);
	});

	it("description targets code review of workflow code artifacts", () => {
		// Frontmatter description line. The calibrated description drops the literal
		// "code review"; it says "review agent-written code" and "reviews the diff
		// against the task artifact".
		const desc = txt.split("\n").find((l) => l.startsWith("description:")) ?? "";
		expect(desc).toMatch(/review agent-written code/i);
		expect(desc).toMatch(/reviews the diff against the task artifact/i);
		expect(desc).toMatch(/implementation output|commit ranges|bug fixes/i);
	});

	it("body says the workflow handoff controls the output format", () => {
		// Calibrated body hard-wraps between "handoff" and "controls" (lines
		// 35-36), so match against a whitespace-normalized copy.
		expect(flat).toMatch(/workflow handoff controls the output format/i);
	});

	it("body forbids emitting workflow control labels", () => {
		expect(txt).toMatch(/Do not emit workflow control labels/i);
		// dotAll: the three labels wrap across a line break in the body.
		expect(txt).toMatch(/approve.*findings.*escalate/s);
	});

	it("body names the Findings: section", () => {
		expect(txt).toContain("`Findings:`");
	});

	it("body names Non-blocking risks: AS THE TRAILING/FINAL section", () => {
		// Mere presence of the string is not enough — the spec requires the body
		// to describe `Non-blocking risks:` as the LAST section, because
		// separateReviewSections() strips from the last such header onward.
		expect(txt).toContain("`Non-blocking risks:`");
		expect(txt).toMatch(/`Non-blocking risks:`[^.]*\b(final|last|trailing)\b/i);
	});
});

describe("ai-whisper-code-review skill build + install", () => {
	it("ships into the post-build bundled dir alongside the other skills", () => {
		const bundled = copyRealSkills();
		expect(
			existsSync(join(bundled, "ai-whisper-code-review", "SKILL.md")),
		).toBe(true);
		expect(existsSync(join(bundled, "ai-whisper-sdd", "SKILL.md"))).toBe(true);
	});

	it("install enumerates it into BOTH ~/.claude and ~/.codex", async () => {
		const bundled = copyRealSkills();
		const home = mkdtempSync(join(tmpdir(), "aiw-codereview-home-"));
		await runSkillInstall({
			target: "all",
			fakeHome: home,
			bundledSkillsDir: bundled,
		});
		expect(
			existsSync(
				join(home, ".claude", "skills", "ai-whisper-code-review", "SKILL.md"),
			),
		).toBe(true);
		expect(
			existsSync(
				join(home, ".codex", "skills", "ai-whisper-code-review", "SKILL.md"),
			),
		).toBe(true);
	});
});
