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

describe("ai-whisper-auto-run skill", () => {
	const text = readFileSync(skillPath, "utf8");

	it("the skill is copied by the build", () => {
		const bundled = join(copyRealSkills(), "ai-whisper-auto-run");
		expect(existsSync(join(bundled, "SKILL.md"))).toBe(true);
		expect(existsSync(join(bundled, "evals", "evals.json"))).toBe(true);
	});

	it("SKILL.md has name, version and description frontmatter", () => {
		expect(text).toMatch(/^name:\s*ai-whisper-auto-run\s*$/m);
		expect(parseSkillVersion(text)).toBe("0.5.0");
		expect(text).toMatch(/^description:\s*\S.+$/m);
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

	it("the skill tells the supervisor to restart a lost or stalled run at most twice and its version is 0.5.0", () => {
		expect(parseSkillVersion(text)).toBe("0.5.0");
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

	it("ai-whisper-workflow points to it and its version is 0.2.0", () => {
		const workflow = readFileSync(workflowSkillPath, "utf8");
		expect(parseSkillVersion(workflow)).toBe("0.2.0");
		expect(workflow).toContain("## Background runs");
		expect(workflow).toContain("`ai-whisper-auto-run`");
	});
});
