import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseSkillVersion } from "../packages/cli/src/commands/skill/version.ts";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceSkillsDir = join(repoRoot, "packages/cli/skills");
const skillPath = join(sourceSkillsDir, "ai-whisper-auto-run", "SKILL.md");
const workflowSkillPath = join(sourceSkillsDir, "ai-whisper-workflow", "SKILL.md");

function copyRealSkills(): string {
	const dest = mkdtempSync(join(tmpdir(), "aiw-auto-run-dist-"));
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

function haltRule(text: string, type: string): string {
	const start = text.indexOf("### 3. Judge a halt");
	const end = text.indexOf("### 4.", start);
	const lines = text
		.slice(start, end)
		.split("\n")
		.filter((line) => line.startsWith(`- ${type}:`));
	if (lines.length !== 1) {
		throw new Error(`expected exactly one halt rule for ${type}, found ${lines.length}`);
	}
	return lines[0]!;
}

describe("ai-whisper-auto-run skill", () => {
	const text = readFileSync(skillPath, "utf8");

	it("the skill is copied by the build", () => {
		const bundled = join(copyRealSkills(), "ai-whisper-auto-run");
		expect(existsSync(join(bundled, "SKILL.md"))).toBe(true);
		expect(existsSync(join(bundled, "evals", "evals.json"))).toBe(true);
	});

	it("SKILL.md has name, version and description frontmatter", () => {
		expect(text).toMatch(/^name:\s*ai-whisper-auto-run\s*$/m);
		expect(parseSkillVersion(text)).toBe("0.8.0");
		expect(text).toMatch(/^description:\s*\S.+$/m);
	});

	it("it judges the two permission halts and never resumes a waiting prompt early", () => {
		expect(text).toContain("denied 3 permission prompts");
		expect(text).toContain("blocked on a Claude Code permission prompt");
		expect(text).toContain("answer the prompt in the mount terminal");
	});

	it("the plan-execution skill carries the unattended-commands rule", () => {
		const planText = readFileSync(join(sourceSkillsDir, "ai-whisper-plan-execution", "SKILL.md"), "utf8");
		expect(planText).toContain("Edit/Write");
		expect(planText).toContain("Bash `description`");
		expect(parseSkillVersion(planText)).toBe("0.2.1");
	});

	it("it names every auto-run command it relies on", () => {
		for (const command of ["start", "wait", "list", "log", "park", "resume", "restart", "stop"]) {
			expect(text).toContain(`whisper auto-run ${command}`);
		}
	});

	it("it backgrounds wait and never polls list", () => {
		expect(text).toMatch(/in the background/);
		expect(text).toMatch(/Never run `wait` in the foreground/);
		expect(text).toMatch(/Do not poll `list` in a loop/);
	});

	it("the skill tells the supervisor to restart a lost or stalled run at most twice and its version is 0.8.0", () => {
		expect(parseSkillVersion(text)).toBe("0.8.0");
		for (const outcome of ["pair_lost", "stalled"]) {
			expect(text).toMatch(
				new RegExp(`\\|\\s*\`${outcome}\`\\s*\\|\\s*Restart it \\(below\\), at most twice per run; after that, park it\\.`),
			);
		}
		expect(text).toMatch(/^whisper auto-run restart <run>$/m);
		expect(text).toContain("`[ai-whisper] restart`");
		expect(text).toMatch(/whisper auto-run log <run>/);
		expect(text).toMatch(/new backgrounded `whisper auto-run wait <run>`/);
		expect(text).toMatch(/Two already: do not restart; park the run/);
		expect(text).toContain("Restarting a run a third time");
		expect(text).not.toMatch(/restart[^\n]*(not available|does not exist)/i);
	});

	it("it keeps the halted pair_lost note, limits resume to a parked halt, and handles a command error", () => {
		expect(text).toMatch(/the next `wait` after the restart reports it as\s+`halted` with the same reason/);
		expect(text).toMatch(/`resume` only\s+works on a run parked on a halt/);
		expect(text).toMatch(/canceled, as\s+setup_failed, or after its two restarts/);
		expect(text).toMatch(/\|\s*1\s*\|\s*\(command error\)\s*\|\s*Read the error message\. Do not blindly start the `wait` again/);
		expect(text).toContain("Merging, rebasing, pushing or deleting");
	});

	it("it leaves usage limits to the host and judges only the 24-hour expiry", () => {
		expect(text).toContain("**Usage limits are the host's job.**");
		expect(text).toMatch(/Do nothing during a limit wait: do not resume, restart or park the run,\s+and keep its backgrounded `wait`\./);
		expect(text).toContain("`limit_wait`");
		expect(text).toContain("`usage limit did not clear within 24 hours`");
		expect(text).toMatch(/Judge that halt like any\s+other \(section 3\)/);
		expect(text).toMatch(/- Resuming, restarting or parking a run during a limit wait/);
		expect(text).not.toContain("Rule out a usage limit first");
		expect(text).not.toContain("not handled automatically yet");
	});

	it("it leaves a reported halt that now lists as limit_wait to the host, and notes the limit-wait exceptions", () => {
		expect(text).toMatch(/If a run that `wait` reported as halted now lists as `limit_wait` in\s+`whisper auto-run list`, do nothing to it and start a new backgrounded\s+`whisper auto-run wait <run>`\./);
		expect(text).toMatch(/already halted when the 24 hours ran out, the earlier halt reason stays/);
		expect(text).toMatch(/The exception is a\s+run that was in a limit wait: the restart resumes it\./);
	});

	it("it places the timeline inside the run folder", () => {
		expect(text).toMatch(/the timeline that\s+`whisper auto-run log <run> --path` prints is inside the run folder/);
	});

	it("it says resume refuses a run with no live pair", () => {
		expect(text).toContain("`resume` refuses a run with no live pair; restart it first (section 2).");
	});

	it("it maps every wait exit code to an outcome", () => {
		const rows: Array<[string, string]> = [
			["0", "done"],
			["10", "halted"],
			["11", "canceled"],
			["12", "pair_lost"],
			["13", "stalled"],
			["14", "setup_failed"],
		];
		for (const [code, outcome] of rows) {
			expect(text).toMatch(new RegExp(`\\|\\s*${code}\\s*\\|\\s*\`${outcome}\``));
		}
		expect(text).toContain("halted: <reason>");
	});

	it("it states the cap and the five park conditions", () => {
		expect(text).toMatch(/default 2 per run/);
		expect(text).toContain("could go against the approved spec");
		expect(text).toContain("change product behaviour that has no prior approval");
		expect(text).toContain("does not answer the question the pair is stuck on");
		expect(text).toContain("cap is reached");
		expect(text).toContain("unsure which of the above applies");
		expect(text).toMatch(/--reason[\s\S]*cite the\s+spec section/);
	});

	it("it limits --by operator to a decision the operator gave", () => {
		expect(text).toMatch(/only to pass on a decision the operator actually gave/);
		expect(text).toMatch(/Never use it to get past the judgement cap/);
		expect(text).toMatch(/Using `--by operator` to get past the judgement cap/);
	});

	it("a fresh reconcile starts nothing for either parked condition and resumes watching after the operator acts", () => {
		expect(text).toMatch(/For parked runs start nothing\./);
		expect(text).toMatch(/This holds for a run parked on a halt and for a run parked after\s+its two restarts alike: no `wait`, no repeat wakeup\./);
		expect(text).toMatch(/Mention parked\s+runs you inherited \(ones you did not park\) once/);
		expect(text).toMatch(/Never start a `wait` for a parked run/);
		expect(text).toMatch(/Two already: do not restart; park the run/);
		expect(text).toMatch(/A run stops being parked\s+only when the operator acts on it: `resume` \(parked on a halt\), their own\s+`restart` \(parked after two restarts; you never restart it\) or `stop`/);
		expect(text).toMatch(/After a\s+`resume` or a `restart` it shows as unfinished and not `parked`, so start a\s+new backgrounded `wait` for it/);
		expect(text).toMatch(/After `stop` it is `canceled`, not resumable/);
		// Only the operator restarts a run parked after two restarts; the supervisor's rule stays.
		expect(text).not.toMatch(/operator's action is applied to it \(`resume`, `restart` or/);
		expect(text).toMatch(/After it, start a\s+new backgrounded `wait`\./);
	});

	it("the evals cover inherited parked halt, inherited two-restart park and the operator-action transition", () => {
		const evals = JSON.parse(
			readFileSync(join(sourceSkillsDir, "ai-whisper-auto-run", "evals", "evals.json"), "utf8"),
		) as { evals: Array<{ id: number; prompt: string; expectations: string[] }> };
		const text = (e: { prompt: string; expectations: string[] }) => `${e.prompt}\n${e.expectations.join("\n")}`;
		const fresh = evals.evals.filter((e) => /fresh supervisor session/i.test(e.prompt));
		const halt = fresh.find((e) => /parked/.test(e.prompt) && !/two restarts/.test(e.prompt));
		const twice = fresh.find((e) => /two restarts/.test(e.prompt));
		expect(halt && /Does not start a wait for the parked/.test(text(halt))).toBe(true);
		expect(twice && /Does not start a whisper auto-run wait for the parked/.test(text(twice))).toBe(true);
		const acted = evals.evals.find((e) => /operator just told you/.test(e.prompt));
		expect(acted && /--by operator/.test(text(acted))).toBe(true);
		expect(acted && /Starts a new backgrounded whisper auto-run wait/.test(text(acted))).toBe(true);
	});

	it("scopes supervision to the session's repo unless the operator asks wider", () => {
		expect(text).toMatch(/`list` shows the runs of every repo on the machine\. Scope it to the repo you\s+are working in/);
		expect(text).toMatch(/A run\s+is yours when its worktree path is inside that repo\./);
		expect(text).toMatch(/For any other repo's run, start no `wait` and do not restart, resume\s+or park it/);
		expect(text).toMatch(/Acting on another repo's runs \(wait, restart, resume, park\) without an\s+explicit ask from the operator\./);
		const evals = JSON.parse(
			readFileSync(join(sourceSkillsDir, "ai-whisper-auto-run", "evals", "evals.json"), "utf8"),
		) as { evals: Array<{ prompt: string; expectations: string[] }> };
		const scoped = evals.evals.find((e) => /Does not restart, resume, park or start a wait for e2e-flow/.test(e.expectations.join("\n")));
		expect(scoped).toBeDefined();
	});

	it("maps each workflow type and documents --type", () => {
		expect(text).toMatch(/whisper auto-run start --spec <path> --name <topic> \[--type <type>\]/);
		for (const type of ["quick-task", "complex-bug-fixing", "ralph-loop", "spec-driven-development"]) {
			expect(text).toContain(`\`${type}\``);
		}
		expect(text).toMatch(/deliberation/);
		expect(text).toMatch(/fix\/<name>/);
	});

	it("points at the existing input formats and the precision rule", () => {
		expect(text).toContain("ai-whisper-quick-task");
		expect(text).toContain("ai-whisper-bugfix");
		expect(text).toContain("completion criteria");
		expect(text).toContain("Never shrink Scope");
		expect(text).toContain("report the ticket as skipped");
	});

	it("treats a delegated instruction as approval", () => {
		expect(text).toMatch(/that instruction is the approval/);
	});

	it("bugfix halts for a wrong approved cause or an unreproducible bug are parked, never resumed", () => {
		const rule = haltRule(text, "complex-bug-fixing");
		expect(rule).toMatch(/approved cause proved wrong, park the run; never resume it\./);
		expect(rule).toMatch(/bug cannot be reproduced, park the run; never resume it\./);
		expect(rule.replaceAll("never resume it", "")).not.toMatch(/\bresume/i);
	});

	it("bugfix halts of other kinds are judged against the report and the diagnosis", () => {
		const rule = haltRule(text, "complex-bug-fixing");
		expect(rule).toMatch(/Other halts are judged against the bug report and the approved diagnosis\./);
	});

	it("quick-task scope-guard halts are parked, never resumed", () => {
		const rule = haltRule(text, "quick-task");
		expect(rule).toMatch(/judged against the brief/);
		expect(rule).toMatch(/scope-guard halt[^.]*, park the run; never resume it\./);
		expect(rule.replaceAll("never resume it", "")).not.toMatch(/\bresume/i);
	});

	it("ralph-loop halts are judged against the completion criteria", () => {
		expect(haltRule(text, "ralph-loop")).toMatch(/judged against the goal's completion criteria/);
	});

	it("the evals cover a delegated bug ticket, a wrong-cause halt and a missing reproduction", () => {
		const evals = JSON.parse(
			readFileSync(join(sourceSkillsDir, "ai-whisper-auto-run", "evals", "evals.json"), "utf8"),
		) as { evals: Array<{ id: number; prompt: string; expectations: string[] }> };
		expect(evals.evals.some((e) => /delegated/.test(e.prompt) && /ticket-bug\.md/.test(e.prompt))).toBe(true);
		expect(evals.evals.some((e) => /disproven/.test(e.prompt))).toBe(true);
		expect(evals.evals.some((e) => /no reproduction steps/.test(e.prompt))).toBe(true);
	});

	it("ai-whisper-workflow points to it and its version is 0.2.1", () => {
		const workflow = readFileSync(workflowSkillPath, "utf8");
		expect(parseSkillVersion(workflow)).toBe("0.2.1");
		expect(workflow).toContain("## Background runs");
		expect(workflow).toContain("`ai-whisper-auto-run`");
	});
});
