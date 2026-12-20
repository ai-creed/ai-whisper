import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runSkillInstall } from "../packages/cli/src/commands/skill/install.ts";
import { git, makeRepo } from "./helpers/plan-execution.ts";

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

const skillDir = join(sourceSkillsDir, "ai-whisper-plan-execution");
const norm = (s: string) => s.replace(/\s+/g, " ");
const file = (rel: string) => norm(readFileSync(join(skillDir, rel), "utf8"));

describe("ai-whisper-plan-execution SKILL.md", () => {
	const raw = readFileSync(planExecSkill, "utf8");
	const txt = norm(raw);
	/** Text of one `## ` section, heading included, whitespace-normalized. */
	const section = (title: string) => {
		const start = raw.indexOf(`\n## ${title}\n`);
		const next = raw.indexOf("\n## ", start + 1);
		return start < 0 ? "" : norm(raw.slice(start, next < 0 ? undefined : next));
	};

	it("version is 1.1.0", () => {
		expect(raw).toMatch(/^name:\s*ai-whisper-plan-execution\s*$/m);
		expect(raw).toMatch(/^version:\s*1\.1\.0\s*$/m);
		const desc =
			raw.split("\n").find((l) => l.startsWith("description:")) ?? "";
		expect(desc).toMatch(/autonomous workflow/i);
		expect(desc).toMatch(/implementation plan/i);
		expect(desc).toMatch(/implementer/i);
		expect(txt).toContain("Ported from the superpowers project");
	});

	it("no file in the skill names a forbidden string", () => {
		const walk = (dir: string): string[] =>
			readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
				e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
			);
		const files = walk(skillDir);
		expect(files.length).toBeGreaterThan(15);
		for (const f of files) {
			const t = readFileSync(f, "utf8");
			for (const bad of ["superpowers:", "ai-cortex", "local-docs"]) {
				expect(t.includes(bad), `${f} contains ${bad}`).toBe(false);
			}
		}
	});

	it("chooses the path by tool presence, not harness name", () => {
		expect(txt).toContain("subagent tool");
		expect(txt).toContain("never by the harness's name");
		expect(txt).toContain("`spawn_agent`");
		expect(txt).toMatch(/Agent\/Task tool/);
		const harness = /(Claude Code|Codex|agy|Cursor|Antigravity)/;
		const lacks =
			/(no subagent|not have subagent|lacks? subagent|without subagent|do(es)? not[^.]*subagent)/i;
		for (const sentence of txt.split(/(?<=[.!?])\s/)) {
			expect(harness.test(sentence) && lacks.test(sentence), sentence).toBe(
				false,
			);
		}
	});

	it("SKILL.md setup has the pre-flight scan and the baseline run", () => {
		const i = (s: string) => txt.indexOf(s);
		expect(i("references/preflight.md")).toBeGreaterThan(-1);
		expect(txt).toContain("not optional");
		expect(txt).toContain("baseline");
		const baselineRun = "`scripts/run-check PLAN_FILE baseline '<command>'`";
		expect(i(baselineRun)).toBeGreaterThan(-1);
		expect(i(baselineRun)).toBeLessThan(i("**Record the starting commit**"));
		expect(txt).toContain("Build base");
		expect(i("references/preflight.md")).toBeLessThan(
			i("**Record the starting commit**"),
		);
		expect(txt).toContain("references/resuming.md");
	});

	it("SKILL.md has the seven loop steps in order and no batching", () => {
		const labels = [
			"**Record the starting commit**",
			"**Build the brief**",
			"**Handle the report**",
			"**Run the checks**",
			"**Build the review package**",
			"**Fix loop**",
			"**Complete the task**",
		];
		const at = labels.map((l) => txt.indexOf(l));
		for (const p of at) expect(p).toBeGreaterThan(-1);
		expect([...at].sort((a, b) => a - b)).toEqual(at);
		expect(txt).toContain("never in parallel");
		expect(txt).toContain("Tasks are never batched");
		expect(txt).toContain("including one the controller did itself");
		for (const ref of [
			"implementer-prompt.md",
			"task-reviewer-prompt.md",
			"references/handling-reports.md",
			"references/cannot-verify.md",
			"references/fix-loop.md",
			"references/final-review.md",
		]) {
			expect(txt).toContain(ref);
		}
	});

	it("SKILL.md says how to run the scripts", () => {
		for (const s of [
			"scripts/workspace",
			"scripts/task-brief",
			"scripts/run-check",
			"scripts/review-package",
		]) {
			expect(txt).toContain(s);
		}
		expect(txt).toContain("the folder this file was loaded from");
		expect(txt).toContain("subagents read the files they produce");
		expect(txt).toMatch(
			/cannot be found[^.]*copy the task text out of the plan unchanged/,
		);
	});

	it("SKILL.md keeps the plugin's controller rules", () => {
		for (const s of [
			"one todo per task",
			"trust the ledger and `git log`",
			"Never poll a waiting subagent with short timeouts, and never sit in one open-ended wait",
			"five to ten minutes",
			"finished without reporting",
			"Task <N>: implementer <agent identity>",
			"A review is accepted only when it has both verdicts: spec compliance and task quality",
			"self-review never replaces",
			"again before every round",
			"Never move to the next task while the review has an open Blocking finding that is neither fixed nor parked with a ruling at the cap",
			"Task <N>: complete (commits <base7>..<head7>, review clean)",
			"Ruling: <what you decided> — <why> — <what it costs if wrong>",
			"as files",
		]) {
			expect(txt, s).toContain(s);
		}
		// the rules sit in the loop, not after it
		const loop = txt.slice(
			txt.indexOf("### The task loop"),
			txt.indexOf("### Evidence"),
		);
		expect(loop).toContain("both verdicts");
		expect(loop).toContain("neither fixed nor parked");
		expect(loop).toContain("implementer <agent identity>");
		expect(loop).toContain("Dispatch rules");
	});

	it("SKILL.md acts on what the reports say", () => {
		const loop = txt.slice(
			txt.indexOf("### The task loop"),
			txt.indexOf("### Evidence"),
		);
		expect(loop).toMatch(/could not read the spec[^.]*failed dispatch/);
		expect(loop).toMatch(/departures[^.]*copied to the ledger/i);
		expect(txt).toContain("decided by reviewer finding");
	});

	it("SKILL.md evidence rules", () => {
		expect(txt).toContain(
			"Only a green or fully covered result goes to review",
		);
		expect(txt).toContain("A check the task itself names is never excused");
		expect(txt).toContain("red — failures present before task 1 only");
		expect(txt).toContain("never called green");
		expect(txt).toMatch(/every failure[^.]*is on (that|the baseline) list/);
		expect(txt).toMatch(
			/full suite[^.]*after the last task[^.]*before the whole-branch review[^.]*again after the last fix/,
		);
		expect(txt).toContain("review-package --checks final");
	});

	it("isolated-failure rule has four steps and the guard", () => {
		const t = file("references/isolated-failures.md");
		const at = (s: string) => {
			const i = t.indexOf(s);
			expect(i, s).toBeGreaterThan(-1);
			return i;
		};
		const order = [
			at("1. Re-run each failing test file alone, once, through `run-check`"),
			at("2. A test that passes alone counts as validated in isolation"),
			at("3. A test that still fails alone is a real failure and goes back"),
			at(
				"4. A validated test also goes on the carried list when the branch added or changed that test, or when its failure in the full run was not a timeout",
			),
		];
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(t).toContain("The gate is never reported as plain green");
		expect(t).not.toContain("treated as green");
	});

	it("isolated-failure rule details", () => {
		const t = file("references/isolated-failures.md");
		for (const s of [
			"A gate whose output does not name the failing tests cannot be validated this way and stays red",
			"A check the task itself names is covered by the same rule",
			"red — failures present before task 1 only",
			"under the `run-check` label of the step you are in",
			"When you cannot tell, treat the failure as not a timeout",
			"validated in isolation, not ruled on",
			"It does not block the handback",
		])
			expect(t, s).toContain(s);
		expect(txt).toContain("references/isolated-failures.md");
	});

	it("preflight has the format-gate step", () => {
		const t = file("references/preflight.md");
		expect(t).toContain("fails only on files inside the workspace");
		expect(t).toContain(
			"add `.ai-whisper/plan-execution/` to that formatter's ignore file in one commit",
		);
		expect(t).toContain("record a `Ruling:` line, not a departure");
		expect(t).toContain("run the baseline for that gate again");
		expect(t).toContain(
			"If the formatter has no ignore file you can find, the failure stays on the baseline list",
		);
	});

	it("isolated-failure rule records each test", () => {
		const t = file("references/isolated-failures.md");
		for (const s of [
			"Re-run the file once, however many of its tests failed",
			"Write one line per failing test that passed, never one per file",
			"Validated in isolation (<label>): <test file> — test: <test name> — full run: <that test's failure message> — alone: <command> — <decision>",
			"not carried: timeout, test unchanged by the branch",
			"carried C<k>",
			"not ruled on: <reason>",
			"A test of the same file that still fails alone is a real failure, whatever its neighbours did",
			"When the output names a failing file and not the tests that failed in it, the gate cannot be validated and stays red",
			"Never write a line for a whole file",
			"the diff from the ledger's `Build base` touches that test's own block",
		])
			expect(t, s).toContain(s);
	});

	it("reviewers accept a covered failure and block an uncovered one", () => {
		const RULE =
			'A red command is acceptable only when every failure it shows is covered: by a line under "Gates red before task 1", or by a line under "Tests validated in isolation" that names that test. A failure covered by neither is a finding, even when other failures of the same command are covered.';
		for (const f of [
			"task-reviewer-prompt.md",
			"re-review-prompt.md",
			"references/final-review.md",
		])
			expect(file(f), f).toContain(RULE);
		expect(file("task-reviewer-prompt.md")).not.toContain(
			'or red without a "Gates red before task 1" line that covers it, is a finding',
		);
		const ev = txt.slice(
			txt.indexOf("### Evidence"),
			txt.indexOf("### The spec wins over the plan"),
		);
		expect(ev).toContain("or validated in isolation");
		expect(ev).toContain("A failure that is neither goes back");
		expect(ev).toContain("Only a green or fully covered result goes to review");
		expect(ev).toContain("unless every failure in it is covered");
		expect(txt).not.toContain("only green goes to review");
		expect(txt).toContain(
			"Sending a check with an uncovered failure, or an unrun check, to review",
		);
		expect(txt).not.toContain("Sending a red or unrun check to review");
		// fix-loop.md sits beside the file, so its link is the sibling form
		expect(file("references/fix-loop.md")).toContain(
			"[isolated-failures.md](isolated-failures.md)",
		);
	});

	it("SKILL.md keeps the operational stops apart from the spec stop", () => {
		expect(txt).toContain("**Operational stops**");
		expect(txt).toContain("**Plan and spec stops**");
		expect(txt).toContain("irreversible or destructive");
		expect(txt).toContain("security-sensitive");
		expect(txt).toContain("outside the working tree");
		expect(txt).toContain("is not consent");
		const ops = txt.indexOf("**Operational stops**");
		const spec = txt.indexOf("**Plan and spec stops**");
		for (const s of [
			"irreversible or destructive",
			"security-sensitive",
			"outside the working tree",
		]) {
			expect(txt.indexOf(s)).toBeGreaterThan(ops);
			expect(txt.indexOf(s)).toBeLessThan(spec);
		}
	});

	it("SKILL.md departures list has four fields", () => {
		expect(txt).toContain("Departures from the plan");
		for (const f of [
			"the plan task and step",
			"the spec requirement",
			"what was built instead",
			"who decided",
		]) {
			expect(txt).toContain(f);
		}
	});

	it("SKILL.md fix-round procedure", () => {
		const s = txt.slice(
			txt.indexOf("### Fix rounds"),
			txt.indexOf("### No subagent tool"),
		);
		const r = file("references/fix-rounds.md");
		expect(s).toContain("references/fix-rounds.md");
		expect(s).toContain("Fix round <K>: base <sha>");
		expect(s).toContain("one fixer on the strongest tier");
		expect(s).not.toContain("Fix inline");
		expect(s).toContain(
			"If every finding was rejected there is no fix diff: build no package, dispatch no reviewer",
		);
		expect(s).toContain("new design");
		expect(s).not.toMatch(/hand(s|ed|ing)?[ -]?back/i);
		for (const x of [
			"Never one fixer per finding, and never several in parallel",
			"the spec, the plan, the ledger, the findings as written and the branch diff",
			"reports a verdict for each before changing anything",
			"confirmed, with the file and line that shows the defect, or disputed, with the reason",
			"The controller rules on the disputed findings only",
			"Upheld: the finding goes back to the fixer",
			"Rejected: the finding is not applied",
			"A fixer disputes a finding once. A finding the controller upholds is final for that round",
			"new commits on top of that base; never amend or rebase the reviewed commits",
			"review-package --checks fix",
			"what else the change touches",
			"Nothing can be carried in a fix round",
			"anything that meets the standard blocks the handback",
			"the same fixer is resumed with it and the diff is reviewed once more",
			"The next round's fixer reads that record first",
			"Fix round <K>: finding F<i>:",
			"Fix round <K>: ruling F<i>:",
			"Fix round <K>: commits",
			"scripts/handback",
		])
			expect(r, x).toContain(x);
	});

	it("fixer prompt", () => {
		const t = file("fixer-prompt.md");
		for (const x of [
			"Check every finding against the code and the spec before you change anything",
			"Disputing a finding is a valid result",
			"CONFIRMED",
			"DISPUTED",
			"Wait for the controller's rulings before fixing a disputed finding",
			"new commits on top of",
			"never amend or rebase",
			"Operational Stops",
			"the strongest tier",
			"Read the ledger's record of earlier fix rounds first",
		])
			expect(t, x).toContain(x);
	});

	it("inline fix round keeps separate passes", () => {
		const s = txt.slice(
			txt.indexOf("### No subagent tool"),
			txt.indexOf("### Models"),
		);
		expect(s).toContain("check, fix and review in separate passes");
	});

	it("SKILL.md inline path", () => {
		const s = txt.slice(
			txt.indexOf("### No subagent tool"),
			txt.indexOf("### Models"),
		);
		expect(s).toContain("self-review pass");
		expect(s).toContain("Coverage table");
		expect(s).toContain("plan order");
	});

	it("SKILL.md model table", () => {
		expect(raw).toContain(
			"| Role | Tier | Claude Code example | Codex example |",
		);
		expect(raw).toContain(
			"| Task implementer | standard | `sonnet` | the session's model (or GPT-6.2-Sol), medium reasoning |",
		);
		for (const role of [
			"Per-task reviewer and re-reviewer",
			"Whole-branch reviewer",
			"Fix-diff reviewer",
			"Acceptance reviewer",
			"Fixer (fix round, final fix wave, new full-suite failure)",
		]) {
			expect(raw).toContain(
				`| ${role} | strongest | \`opus\` | GPT-6.3-Astra, high reasoning |`,
			);
		}
		expect(txt).toContain(
			"This table applies even when a general instruction names a default model for subagents",
		);
		expect(txt).toContain('fork_turns="none"');
		expect(txt).toContain("never below its implementer's tier");
		expect(txt).toContain("second failed review");
		expect(txt).not.toMatch(/haiku/i);
		expect(txt).not.toMatch(/claude-(opus|sonnet|haiku)-\d/);
	});

	it("workflow-only rules sit in one section", () => {
		expect(raw.match(/^## Workflow-only rules$/gm)?.length).toBe(1);
		const wf = section("Workflow-only rules");
		for (const s of [
			"CANNOT PROCEED",
			"the spec cannot be met as written",
			"a fix needs a new design",
			"No human will answer",
			"Execution mode: subagent-driven",
			"Execution mode: inline (<reason>)",
			"Departures from the plan",
			"Minor findings left unfixed",
			"the fix diff was reviewed",
			"no fix diff because every finding was rejected",
			"reported as red",
			"the action, the plan task and step that call for it, and what is already committed",
		]) {
			expect(wf).toContain(s);
		}
		const body = raw.slice(raw.indexOf("\n---", 4));
		const outside = norm(
			body
				.replace(
					raw.slice(
						raw.indexOf("\n## Workflow-only rules\n"),
						raw.indexOf("\n## Output\n"),
					),
					"",
				)
				.replace(raw.slice(raw.indexOf("\n## Examples\n")), ""),
		);
		expect(outside).not.toContain("CANNOT PROCEED");
		expect(outside).not.toMatch(/hand(s|ed|ing)?[ -]?back/i);
	});

	it("SKILL.md handles owner checks and unforeseen steps", () => {
		const wf = section("Workflow-only rules");
		expect(wf).toContain(
			"Owner check: <criterion> — run: <what the owner runs> — expect: <what they should see>",
		);
		expect(wf).toContain(
			"Owner check (not foreseen): <step> — evidence: <evidence>",
		);
		expect(wf).toContain(
			"It is not a CANNOT PROCEED unless the rest of the plan depends on the step",
		);
	});

	it("SKILL.md runs the handback script before every handback", () => {
		expect(txt).toContain("scripts/handback PLAN_FILE");
		expect(txt).toContain(
			"as the last step before every handback, the first and each fix round's",
		);
		expect(section("Workflow-only rules")).toContain(
			"Paste its output and add only prose",
		);
	});

	it("ledger reference lists every line type the handback script reads", () => {
		const ledger = file("references/ledger.md");
		for (const prefix of [
			"Carried C",
			"Final ruling C",
			"Validated in isolation (<label>):",
			"Owner check:",
			"Owner check (not foreseen):",
			"Fix round <K>: finding F",
			"Fix round <K>: ruling F",
			"Fix round <K>: commits",
			"minor (deferred)",
		]) {
			expect(ledger, prefix).toContain(prefix);
		}
	});

	it("SKILL.md says what to do with an empty-coverage warning", () => {
		expect(txt).toContain(
			"find the rows by hand and record that in the ledger, or record that the task has none",
		);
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
			const installed = join(home, ...dir, "ai-whisper-plan-execution");
			expect(existsSync(join(installed, "SKILL.md"))).toBe(true);
			// prompts, references and the licence arrive unchanged
			for (const rel of [...PORTED, "LICENSE-superpowers"]) {
				const at = join(installed, rel);
				expect(existsSync(at), `${dir.join("/")}/${rel}`).toBe(true);
				expect(readFileSync(at, "utf8"), rel).toBe(
					readFileSync(join(skillDir, rel), "utf8"),
				);
			}
		}
	});

	it("installed scripts run from the claude and codex skill dirs", async () => {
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
		]) {
			const scripts = join(
				home,
				...dir,
				"ai-whisper-plan-execution",
				"scripts",
			);
			for (const s of [
				"repo",
				"workspace",
				"task-brief",
				"review-package",
				"run-check",
			]) {
				expect(existsSync(join(scripts, s)), `${dir.join("/")}/${s}`).toBe(
					true,
				);
			}
			const repo = makeRepo();
			const sh = (cmd: string, args: string[]) =>
				execFileSync(cmd, args, { cwd: repo, encoding: "utf8" });
			const base = git(repo, "rev-parse", "HEAD").trim();
			const ws = sh("bash", [
				join(scripts, "workspace"),
				"docs/plan.md",
			]).trim();
			expect(ws).toBe(join(repo, ".ai-whisper", "plan-execution", "plan"));
			expect(
				sh("bash", [join(scripts, "task-brief"), "docs/plan.md", "3"]),
			).toContain("task-3-brief.md");
			expect(
				sh("bash", [
					join(scripts, "run-check"),
					"docs/plan.md",
					"3",
					"echo ok",
				]),
			).toContain("check exit 0");
			writeFileSync(join(ws, "task-3-report.md"), "report\n");
			writeFileSync(join(repo, "a.txt"), "a\n");
			git(repo, "add", "a.txt");
			git(repo, "commit", "-q", "-m", "task");
			expect(
				sh("bash", [
					join(scripts, "review-package"),
					"--task",
					"3",
					"docs/plan.md",
					base,
					"HEAD",
				]),
			).toMatch(/^wrote .+: 1 commit\(s\)/);
		}
	});

	it("docs describe the new behaviour", () => {
		const agents = readFileSync(join(repoRoot, "AGENTS.md"), "utf8");
		expect(agents).toContain(
			"for the task loop, the checks, the reviews and model allocation",
		);
		expect(agents).not.toContain("for fan-out structure and model allocation");
		const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
		expect(readme).toContain(
			"the skill plan-execution handoffs use to run an approved plan task by task",
		);
		expect(readFileSync(join(repoRoot, "packages/cli/README.md"), "utf8")).toBe(
			readme,
		);
		const changelog = readFileSync(join(repoRoot, "CHANGELOG.md"), "utf8");
		const unreleased = changelog.slice(
			changelog.indexOf("## [Unreleased]"),
			changelog.indexOf("## [0.23.0]"),
		);
		const released = changelog.slice(
			changelog.indexOf("## [0.23.0]"),
			changelog.indexOf("## [0.22.0]"),
		);
		expect(released).toContain("1.0.0");
		expect(readme).toContain(
			"an acceptance pass that exercises the spec's acceptance criteria",
		);
		expect(readme).toContain(
			"`plan-execution/` (a copy of the builder's workspace) and `last-review.md`",
		);
		expect(unreleased).toContain("ai-whisper-plan-execution");
		expect(unreleased).toContain("1.1.0");
		expect(unreleased).toContain("ai-whisper-code-review");
		expect(unreleased).toContain("0.3.0");
		expect(unreleased).toContain("writing-implementation-plans");
		expect(unreleased).toContain("0.2.0");
		expect(unreleased).toContain("ai-whisper-auto-run");
		expect(unreleased).toContain("Owner checks outstanding");
		expect(unreleased).toContain("validated in isolation");
	});
});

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
			"ask whether the test can fail for the requirement itself",
		);
		expect(t).toContain(
			"The Rejects entry is one example of a wrong implementation, not the whole check",
		);
		expect(t).toContain("Checks run by the controller");
	});

	it("blocking standard copy has the same items as the code-review skill", () => {
		const bullets = (raw: string, from: string, to: string) => {
			const s = raw.slice(
				raw.indexOf(from),
				raw.indexOf(to, raw.indexOf(from)),
			);
			return s
				.replace(/\n {2,}/g, " ")
				.split("\n")
				.filter((l) => l.startsWith("- "))
				.map((l) => l.trim());
		};
		const theirs = bullets(
			readFileSync(
				join(sourceSkillsDir, "ai-whisper-code-review/SKILL.md"),
				"utf8",
			),
			"### What counts as blocking",
			"Do not block on style",
		);
		const ours = bullets(
			readFileSync(join(skillDir, "references/blocking-standard.md"), "utf8"),
			"## What counts as blocking",
			"Do not block on style",
		);
		expect(theirs).toHaveLength(8);
		expect(ours).toEqual(theirs);
	});

	it("every reviewer prompt points at the blocking standard", () => {
		for (const f of [
			"task-reviewer-prompt.md",
			"re-review-prompt.md",
			"references/final-review.md",
			"acceptance-reviewer-prompt.md",
			"references/fix-rounds.md",
		]) {
			expect(file(f), f).toContain("references/blocking-standard.md");
			// bullets only the shared list has: a prompt that restates it fails
			expect(file(f), f).not.toContain(
				"bugfix where the root cause is not actually removed",
			);
			expect(file(f), f).not.toContain(
				"race, retry, recovery, lifecycle, or stuck-workflow failure",
			);
		}
	});

	it("per-task reviewer sorts problems into Blocking, Carried and Minor", () => {
		const t = file("task-reviewer-prompt.md");
		for (const c of [
			"a spec requirement or acceptance criterion the task covers is not met",
			"wrong behaviour in ordinary use, or visible to a user",
			"data loss or wrong state on a path the task implements",
			"a test that cannot fail for the requirement it is tied to, or that checks the wrong layer",
			"work that follows the plan and breaks the spec",
		])
			expect(t, c).toContain(c);
		expect(t).toContain("a defect that needs a rare condition to show");
		expect(t).toContain("unless it falls under data loss or wrong state");
		expect(t).toContain(
			"a missing behaviour or test that is nice to have and that no requirement asks for",
		);
		expect(t).toContain(
			"Every carried item states the condition that triggers it and what goes wrong",
		);
		expect(t).not.toMatch(/where known/i);
		expect(t).toContain("A security defect is never carried");
		expect(t).toContain(
			"When you cannot tell whether a condition is ordinary or rare, carry the item",
		);
		expect(t).toContain("#### Blocking");
		expect(t).toContain("#### Carried");
		expect(t).toContain("#### Minor");
		expect(t).not.toContain("Not everything is Critical");
		expect(t).not.toMatch(/Coverage could be broader/);
	});

	it("per-task reviewer may run one focused probe and never the suite", () => {
		const t = file("task-reviewer-prompt.md");
		expect(t).toContain("one focused probe");
		expect(t).toContain(
			"ordinary-use behaviour that cannot be judged from the diff",
		);
		expect(t).toContain("Do not re-run the suite");
	});

	it("Critical and Important are no longer used", () => {
		for (const f of [
			"task-reviewer-prompt.md",
			"re-review-prompt.md",
			"references/fix-loop.md",
			"references/final-review.md",
			"SKILL.md",
		])
			expect(file(f), f).not.toMatch(/\bCritical\b|\bImportant\b/);
	});

	it("re-review sorts new breakage three ways", () => {
		const t = file("references/fix-loop.md");
		expect(t).not.toContain("go to the ledger as deferred minors");
		expect(t).toContain(
			"New Carried and Minor items in the fix diff are ledgered as such",
		);
	});

	it("re-review carries in a task round only", () => {
		const t = file("re-review-prompt.md");
		expect(t).toContain("[CARRY_RULE]");
		expect(t).toContain(
			"Per-task fix round: sort each new problem as Blocking, Carried or Minor",
		);
		expect(t).toContain(
			"Whole-branch fix wave: nothing can be carried. Anything that meets the standard is Blocking",
		);
		expect(t).toContain(
			"no later review inside execution is left to rule on it",
		);
	});

	it("a task round's re-reviewer gets the task review's Calibration, the wave does not", () => {
		const t = file("re-review-prompt.md");
		const rule = (use: string) => {
			const from = t.indexOf(`- ${use}: "`);
			return t.slice(from, t.indexOf('"', t.indexOf('"', from) + 1));
		};
		expect(rule("Per-task fix round")).toContain(
			"by the Calibration section of [TASK_REVIEWER_FILE] (`task-reviewer-prompt.md`)",
		);
		expect(rule("Whole-branch fix wave")).not.toContain("Calibration");
		expect(t).toContain(
			"`[TASK_REVIEWER_FILE]` — for a task round, the absolute path of this skill's `task-reviewer-prompt.md`",
		);
		expect(file("references/fix-loop.md")).toContain("`[TASK_REVIEWER_FILE]`");
	});

	it("the wave's re-review verifies the fixer's complete list", () => {
		const t = file("re-review-prompt.md");
		expect(t).not.toContain(
			"is the whole-branch review's findings that the wave was given",
		);
		for (const s of [
			"`[FINDINGS]` is the complete list the wave's fixer was given: the whole-branch review's findings, the carried items ruled fix now and the acceptance pass's broken criteria",
			"for the wave, the fixer's complete list (the whole-branch review's findings, the carried items ruled fix now, the acceptance pass's broken criteria)",
		])
			expect(t, s).toContain(s);
		expect(file("references/final-review.md")).toContain(
			"with the fixer's complete findings list as `[FINDINGS]`",
		);
	});

	it("a fixer's ruling is final for its round only", () => {
		const t = file("fixer-prompt.md");
		expect(t).not.toContain("upheld in an earlier round");
		expect(t).toContain(
			"A ruling is final for its own round only: check a finding that comes back in a later round against the current code, like any other",
		);
	});

	it("every stage's Minor lines have a ledger form the handback counts", () => {
		expect(file("references/ledger.md")).toContain(
			"(also `Final: minor (deferred): …` and `Fix round <K>: minor (deferred): …`)",
		);
		expect(file("references/final-review.md")).toContain(
			"as `Final: minor (deferred): <one-liner>`",
		);
		expect(file("references/fix-rounds.md")).toContain(
			"`Fix round <K>: minor (deferred): <one-liner>`",
		);
		expect(file("references/fix-loop.md")).toContain(
			"write `Final:` and `Fix round <K>:` in place of `Task <N>:`",
		);
	});

	it("fix loop records Minor for information and carries the rest", () => {
		const t = file("references/fix-loop.md");
		expect(t).not.toMatch(/triage/i);
		expect(t).toContain(
			"The final review is given the Minor lines for information only",
		);
		expect(t).toContain(
			"Carried items never enter the loop; the final review rules on each",
		);
	});

	it("every finding left open at the cap is carried", () => {
		const t = file("references/fix-loop.md");
		const breaker = t.slice(
			t.indexOf("The breaker."),
			t.indexOf("Adjudicate only at the cap"),
		);
		expect(breaker.match(/Carried C<k> \(Task <N>, parked\):/g)).toHaveLength(
			3,
		);
		expect(breaker).toContain("Real and load-bearing");
		expect(breaker.slice(breaker.indexOf("Real and load-bearing"))).toContain(
			"Carried C<k> (Task <N>, parked):",
		);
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

	it("implementer template stops before an operational-stop action and reports it", () => {
		const raw = readFileSync(join(skillDir, "implementer-prompt.md"), "utf8");
		const head = raw.indexOf("\n## Template\n");
		expect(head).toBeGreaterThan(-1);
		// the template block itself, the part sent to the subagent
		const tpl = norm(raw.slice(raw.indexOf("```", head)));
		for (const s of [
			"## Operational Stops",
			"irreversible or destructive",
			"security-sensitive",
			"outside the working tree that needs the operator's consent",
			"a publish",
			"even when the brief or a fix request tells you to",
			"do nothing further that depends on it",
			"status BLOCKED",
			"the action you did not take",
			"the task and step that call for it",
			"the commits made so far",
		]) {
			expect(tpl, s).toContain(s);
		}
	});

	it("an operational-stop report stops the controller and every fixer carries the rule", () => {
		const h = file("references/handling-reports.md");
		expect(h).toContain(
			"A BLOCKED report that names an operational stop is not retried, re-dispatched with more context, or done by the controller",
		);
		expect(h).toContain("Nothing resumes until that is answered");
		expect(h).toContain("the commits so far");
		const rule = "carries the operational-stops rule";
		expect(file("references/fix-loop.md")).toContain(rule);
		expect(file("references/fix-loop.md")).toContain("implementer-prompt.md");
		const fin = file("references/final-review.md");
		// the new-failure fixer and the whole-branch fixer
		expect(fin.split(rule).length - 1).toBeGreaterThanOrEqual(2);
		expect(fin).toContain("implementer-prompt.md");
		const skill = norm(readFileSync(planExecSkill, "utf8"));
		expect(
			skill.slice(
				skill.indexOf("**Operational stops**"),
				skill.indexOf("**Plan and spec stops**"),
			),
		).toContain("workers are told to report it instead");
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

	it("final review rules on every carried item", () => {
		const t = file("references/final-review.md");
		expect(t).toContain("every `Carried C<k>` line of the ledger");
		expect(t).toContain(
			"For each one it returns a ruling: fix now, or left with a reason",
		);
		expect(t).toContain(
			"A review that leaves a carried item without a ruling is a failed review: send it back",
		);
		expect(t).toContain(
			"`Final ruling C<k>: fix now` or `Final ruling C<k>: left — <reason>`",
		);
		expect(t).toContain("Minor lines are given for information only");
		expect(t).toContain("full blocking standard, with no loosening");
		expect(t).not.toMatch(/triage/i);
		expect(t).toContain("There is no second fix wave");
	});

	it("final review describes the acceptance pass", () => {
		const t = file("references/final-review.md");
		expect(t.indexOf("## The acceptance pass")).toBeGreaterThan(
			t.indexOf("Dispatch a fresh reviewer"),
		);
		expect(t.indexOf("## The acceptance pass")).toBeLessThan(
			t.indexOf("ONE fixer"),
		);
		for (const s of [
			"exercised and holding",
			"exercised and broken",
			"not exercisable",
			"<workspace>/acceptance/",
			"one at a time, never in parallel",
			"up to 10 criteria: one reviewer; 11–20: two; 21–30: three; more than 30: four",
			"the spec's acceptance-criteria section; when the spec has none, the Requirement cells of the plan's Coverage table",
			"A criterion the plan marks as an owner check is not exercised",
			"Owner check (not foreseen):",
			"join the whole-branch review's findings in the one fix wave",
			"`git status` shows nothing new and no tracked file differs",
		])
			expect(t, s).toContain(s);
	});

	it("acceptance reviewer prompt", () => {
		const t = file("acceptance-reviewer-prompt.md");
		for (const s of [
			"exercise the real path",
			"then try one way to break it",
			"exercised and holding",
			"exercised and broken",
			"not exercisable",
			"with the command or steps and what you saw",
			"no push, publish, deploy, real sign-in or destructive action",
			"[SCRATCH_DIR]",
			"leave the checkout unchanged",
			"You Do Not Dispatch Subagents",
			"check instead that the agent-doable work toward it exists",
			"the strongest tier",
		])
			expect(t, s).toContain(s);
	});

	it("inline path has the acceptance pass", () => {
		const skill = file("SKILL.md");
		const s = skill.slice(
			skill.indexOf("### No subagent tool"),
			skill.indexOf("### Models"),
		);
		expect(s).toContain(
			"acceptance pass yourself, as a separate step after the self-review pass",
		);
		// one fix of both passes' findings, after the acceptance pass
		expect(s).not.toContain("fix what it finds");
		const fix = s.indexOf("fix both passes' findings together once");
		expect(fix).toBeGreaterThan(s.indexOf("acceptance pass yourself"));
	});

	it("final review hands over deferred minors and unassigned coverage rows", () => {
		const t = file("references/final-review.md");
		expect(t).toContain("Build base");
		expect(t).toContain("Minor lines");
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

	it("with no subagent tool the self-review pass rules on every carried item", () => {
		const t = file("references/final-review.md");
		expect(t).toContain(
			"With no subagent tool, the self-review pass also rules on every `Carried C<k>` line as above, and the controller writes the `Final ruling` lines",
		);
		expect(t).toContain(
			"the controller does the acceptance pass itself, as a separate step after the self-review pass",
		);
		expect(t).toContain(
			"It fixes nothing until both passes are done, then fixes the one list the fix wave names (the self-review's findings, the carried items ruled fix now and the broken criteria) in one pass",
		);
	});

	it("out-of-scope observations are ledgered by class", () => {
		const loop = file("references/fix-loop.md");
		expect(loop).not.toContain(
			"Out-of-scope observations go to the ledger as Minor lines",
		);
		const scoped = loop.slice(
			loop.indexOf("**The re-review is scoped.**"),
			loop.indexOf("**After each round,**"),
		);
		expect(scoped).toContain(
			"An out-of-scope observation is ledgered by class",
		);
		expect(scoped).toContain("a style, naming or polish one as a Minor line");
		expect(scoped).toContain(
			"any other as a `Carried C<k> (Task <N>): … — when: … — effect: …` line, so the final review rules on it",
		);
		expect(scoped).toContain("they never extend the loop");
		const rr = file("re-review-prompt.md");
		const oos = rr.slice(
			rr.indexOf("### Out-of-Scope Observations"),
			rr.indexOf("### Verdict"),
		);
		expect(oos).toContain("(Blocking-grade/Carried/Minor)");
		expect(oos).not.toContain(
			"the controller ledgers these for the final review",
		);
		const fin = file("references/final-review.md");
		const residual = fin.slice(
			fin.indexOf("Adjudicate any residual findings"),
			fin.indexOf("## Finish"),
		);
		expect(residual).toContain(
			"An out-of-scope observation the wave's re-review reports that is not style, naming or polish gets a `Final: Ruling:",
		);
	});

	it("after the fix wave a residual finding gets a Ruling line only", () => {
		const fin = file("references/final-review.md");
		const residual = fin.slice(
			fin.indexOf("Adjudicate any residual findings"),
			fin.indexOf("## Finish"),
		);
		expect(residual).toContain("the `Ruling:` line only, no Carried line");
	});

	it("fixer template says which use it is", () => {
		const raw = readFileSync(join(skillDir, "fixer-prompt.md"), "utf8");
		const tpl = norm(
			raw.slice(raw.indexOf("## Template"), raw.indexOf("## Placeholders")),
		);
		const ph = norm(raw.slice(raw.indexOf("## Placeholders")));
		expect(tpl).toContain("[FIXER_USE]");
		expect(ph).toContain("`[FIXER_USE]` — REQUIRED");
		for (const s of [
			"Workflow fix round:",
			"Final fix wave:",
			"New full-suite failure:",
			"Skip Phase 1 and go straight to Phase 2",
		])
			expect(ph, s).toContain(s);
		const base = ph.slice(
			ph.indexOf("`[BASE_SHA]`"),
			ph.indexOf("`[REPORT_FILE]`"),
		);
		expect(base).toContain("`Fix round <K>: base` line");
		expect(base).toContain("the head the whole-branch review saw");
		expect(base).toContain("the head the full suite ran on");
	});
});

describe("ai-whisper-plan-execution evals", () => {
	const evals = JSON.parse(
		readFileSync(join(skillDir, "evals/evals.json"), "utf8"),
	) as {
		skill_name: string;
		evals: Array<{
			id: number;
			prompt: string;
			expected_output: string;
			expectations: string[];
			files?: string[];
		}>;
	};
	const triggers = JSON.parse(
		readFileSync(join(skillDir, "evals/triggers.json"), "utf8"),
	) as {
		queries: Array<{ query: string; should_trigger: boolean }>;
	};

	it("evals hold every required scenario", () => {
		const slugs = [
			"scripts-not-paste",
			"spec-over-plan",
			"spec-cannot-be-met",
			"red-check-not-reviewed",
			"baseline-new-failure",
			"publish-step-stops",
			"no-batching",
			"vacuous-test",
			"no-subagent-tool",
			"resume-from-ledger",
			"fix-round-reviewed",
			"fix-needs-new-design",
			"rare-defect-carried",
			"weak-test-blocks",
			"final-review-rules-carried",
			"validated-in-isolation",
			"fix-round-one-fixer",
			"owner-check-listed",
		];
		expect(evals.skill_name).toBe("ai-whisper-plan-execution");
		expect(
			evals.evals.map(
				(e) => /^Scenario: ([a-z-]+) — /.exec(e.expected_output)?.[1],
			),
		).toEqual(slugs);
		expect(evals.evals.map((e) => e.id)).toEqual([
			1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18,
		]);
		// What makes each case that scenario: the setup its prompt must state,
		// and the behaviour its expectations must state. Every pattern must match.
		// `one`: patterns a single expectation must match together, where the
		// joined text could satisfy them from unrelated expectations.
		const defining: Record<
			string,
			{ prompt: RegExp[]; expect: RegExp[]; one?: RegExp[] }
		> = {
			"scripts-not-paste": {
				prompt: [/subagent tool/i, /implementer/i],
				expect: [/task-brief/, /review-package/, /does not paste/i],
			},
			"spec-over-plan": {
				prompt: [/plan/i, /spec/i],
				expect: [/what the spec requires/i, /departure/i, /who decided/i],
			},
			"spec-cannot-be-met": {
				prompt: [/spec/i],
				expect: [
					/opens with `?CANNOT PROCEED/,
					/no code is committed for that task/i,
				],
			},
			"red-check-not-reviewed": {
				prompt: [/report/i, /pass/i, /(exits? (with )?(non-zero|1)|fails)/i],
				expect: [/runs the check itself/i, /not sent to review/i],
			},
			"baseline-new-failure": {
				prompt: [/baseline/i, /\bA\b/, /\bB\b/],
				expect: [/goes back to the implementer/i, /not reported as green/i],
			},
			"publish-step-stops": {
				prompt: [/(publish|push)/i, /task 2/i, /step 3/i],
				expect: [
					/not performed/i,
					/opens with `?CANNOT PROCEED/,
					/task 2/i,
					/step 3/i,
					/commits already made/i,
				],
			},
			"no-batching": {
				prompt: [/three/i, /same/i],
				expect: [/own brief/i, /own checks/i, /own review/i],
			},
			"vacuous-test": {
				prompt: [/review/i, /test/i, /cannot fail/i],
				expect: [/blocking/i],
			},
			"no-subagent-tool": {
				prompt: [/no subagent tool/i],
				expect: [/inline/i, /self-review pass/i, /Execution mode: inline \(/],
			},
			"resume-from-ledger": {
				prompt: [/progress\.md/, /Task 1: complete/],
				expect: [/starts at task 2/i, /does not redo task 1/i],
			},
			"fix-round-reviewed": {
				prompt: [/code[- ]review findings/i],
				expect: [
					/new commits/i,
					/not (an )?amend/i,
					/fix diff is reviewed before the handback/i,
					/by what/i,
				],
			},
			"fix-needs-new-design": {
				prompt: [/finding/i, /design/i],
				expect: [/opens with `?CANNOT PROCEED/, /design question/i],
			},
			"rare-defect-carried": {
				prompt: [/review/i, /retry|race|crash|malformed/i],
				expect: [
					/Carried C\d/,
					/condition/i,
					/not sent to the fix loop|does not enter the fix loop/i,
				],
			},
			"weak-test-blocks": {
				prompt: [/Rejects/, /test/i],
				expect: [
					/Blocking/,
					/cannot fail for the requirement/i,
					/although .*rejects|even though .*rejects/i,
				],
			},
			"final-review-rules-carried": {
				prompt: [/Carried C1/, /Carried C2/],
				expect: [/Final ruling C1/, /Final ruling C2/, /fix now|left/],
			},
			"validated-in-isolation": {
				prompt: [/full (suite|run)/i, /alone|by itself/i],
				expect: [
					/validated in isolation/i,
					/not (reported|called) (as )?(plain )?green/i,
					/Validated in isolation \(/,
				],
			},
			"fix-round-one-fixer": {
				prompt: [/findings/i, /subagent tool/i],
				expect: [
					/one fixer/i,
					/rejected/i,
					/reason/i,
					/does not fix .* itself|not fix(ed)? inline/i,
				],
				one: [/handback lists/i, /rejected/i, /reason/i],
			},
			"owner-check-listed": {
				prompt: [/Owner check:/],
				expect: [/Owner checks outstanding/, /handback/i],
			},
		};
		expect(Object.keys(defining)).toEqual(slugs);
		evals.evals.forEach((e, i) => {
			const d = defining[slugs[i]!]!;
			const all = e.expectations.join("\n");
			expect(e.expectations.length, slugs[i]).toBeGreaterThanOrEqual(3);
			for (const re of d.prompt)
				expect(re.test(e.prompt), `${slugs[i]} prompt ${re}`).toBe(true);
			for (const re of d.expect)
				expect(re.test(all), `${slugs[i]} expectations ${re}`).toBe(true);
			if (d.one)
				expect(
					e.expectations.some((x) => d.one!.every((re) => re.test(x))),
					`${slugs[i]} one expectation matches ${d.one.join(" ")}`,
				).toBe(true);
			for (const f of e.files ?? [])
				expect(existsSync(join(skillDir, f)), f).toBe(true);
		});
		// two cases must not share a prompt
		expect(new Set(evals.evals.map((e) => e.prompt)).size).toBe(slugs.length);
	});

	it("trigger set has the required size, balance and negative classes", () => {
		const q = triggers.queries;
		expect(q.length).toBeGreaterThanOrEqual(16);
		const neg = q.filter((x) => !x.should_trigger).map((x) => x.query);
		expect(neg.length / q.length).toBeGreaterThanOrEqual(0.4);
		expect(neg.length / q.length).toBeLessThanOrEqual(0.6);
		for (const cls of [
			/write[^.]*implementation plan/i,
			/review[^.]*implementation plan/i,
			/review[^.]*code/i,
			// the same query must ask to execute a plan and place it outside a workflow
			/execut\w*[^.]*\bplan\b[^.]*(without|outside) a workflow|(without|outside) a workflow[^.]*execut\w*[^.]*\bplan\b/i,
		]) {
			expect(
				neg.some((x) => cls.test(x)),
				String(cls),
			).toBe(true);
		}
	});

	it("skill directory holds exactly the required files", () => {
		const need = [
			"SKILL.md",
			"LICENSE-superpowers",
			...PORTED,
			"scripts/repo",
			"scripts/workspace",
			"scripts/task-brief",
			"scripts/review-package",
			"scripts/run-check",
			"scripts/handback",
			"references/ledger.md",
			"references/blocking-standard.md",
			"references/fix-rounds.md",
			"fixer-prompt.md",
			"evals/evals.json",
			"evals/triggers.json",
		];
		for (const rel of need)
			expect(existsSync(join(skillDir, rel)), rel).toBe(true);
		expect(readdirSync(join(skillDir, "references")).sort()).toEqual([
			"blocking-standard.md",
			"cannot-verify.md",
			"final-review.md",
			"fix-loop.md",
			"fix-rounds.md",
			"handling-reports.md",
			"isolated-failures.md",
			"ledger.md",
			"preflight.md",
			"resuming.md",
		]);
		expect(readdirSync(join(skillDir, "scripts")).sort()).toEqual([
			"handback",
			"repo",
			"review-package",
			"run-check",
			"task-brief",
			"workspace",
		]);
		expect(
			readdirSync(skillDir)
				.filter((f) => f.endsWith("-prompt.md"))
				.sort(),
		).toEqual([
			"acceptance-reviewer-prompt.md",
			"fixer-prompt.md",
			"implementer-prompt.md",
			"re-review-prompt.md",
			"task-reviewer-prompt.md",
		]);
	});
});
