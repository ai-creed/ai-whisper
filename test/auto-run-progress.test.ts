import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	planTaskIds,
	readTaskProgress,
} from "../packages/cli/src/auto-run/progress.ts";
import {
	fixtures,
	LEDGER_TITLE,
	read,
	scriptsDir,
} from "./helpers/plan-execution.ts";

let root: string;
let worktree: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "aiw-prog-"));
	vi.stubEnv("AI_WHISPER_STATE_ROOT", join(root, "state"));
	worktree = join(root, "wt");
	mkdirSync(worktree);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

// The script is tracked without its execute bit, so it is run through bash.
function scriptIds(plan: string): string[] {
	const r = spawnSync(
		"bash",
		[join(scriptsDir, "task-brief"), "--task-ids", plan],
		{ encoding: "utf8" },
	);
	expect(r.status, `${plan}: ${r.stderr}`).toBe(0);
	return r.stdout.split("\n").filter(Boolean);
}

const planOf = (ids: (string | number)[]): string =>
	ids.map((id) => `### Task ${id}: step\n\ntext\n`).join("\n");

const numbers = (n: number): number[] =>
	Array.from({ length: n }, (_, i) => i + 1);

const complete = (id: string | number): string =>
	`Task ${id}: complete (commits aaaaaaa..bbbbbbb, review clean)`;

const base = (id: string | number): string => `Task ${id}: base ccccccc`;

function writeLedger(
	name: string,
	planPath: string,
	lines: string[],
	title = `${LEDGER_TITLE}${planPath}`,
): string {
	const dir = join(worktree, ".ai-whisper", "plan-execution", name);
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "progress.md"),
		[title, "## Departures from the plan", "## Log", ...lines, ""].join("\n"),
	);
	return dir;
}

function writePlan(text: string, rel = "docs/plan.md"): string {
	const path = join(worktree, rel);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
	return path;
}

describe("planTaskIds", () => {
	it("planTaskIds agrees with scripts/task-brief --task-ids on every fixture plan", () => {
		const plans = readdirSync(fixtures).filter((f) => f.endsWith("-plan.md"));
		expect(plans.length).toBeGreaterThan(0);
		for (const name of plans) {
			const path = join(fixtures, name);
			expect(planTaskIds(read(path)), name).toEqual(scriptIds(path));
		}
	});

	it("skips headings inside code fences and non-task headings, as the script does", () => {
		const text = [
			"## Task Overview",
			"# Task 1: top level",
			"```md",
			"### Task 90: fenced",
			"```",
			"~~~~",
			"~~~",
			"### Task 91: still fenced by the longer fence",
			"```",
			"~~~~",
			"``` not a `fence` opener",
			"### Task 3b: after an inline backtick line",
			"    ```",
			"### Task 2.1: four spaces open no fence",
			"   ```",
			"```js",
			"### Task 92: a fence with an info string does not close",
			"```",
			"###\tTask\tA1: tabs",
			"###Task 93: no space",
			"Task 94: not a heading",
			"### Task 4.: trailing dot\r",
			"```\r",
			"### Task 95: fenced in CRLF",
			"```\r",
			"### Task 5\r",
			"```",
			"### Task 96: never closed",
		].join("\n");
		const path = writePlan(text);
		expect(planTaskIds(text)).toEqual(scriptIds(path));
		expect(planTaskIds(text)).toEqual(["1", "3b", "2.1", "A1", "4", "5"]);
	});
});

describe("readTaskProgress", () => {
	it("60 complete lines, Task 61: base, 66 tasks", () => {
		writePlan(planOf(numbers(66)));
		writeLedger("plan", "docs/plan.md", [
			"Build base: ddddddd",
			...numbers(60).flatMap((n) => [base(n), complete(n)]),
			base(61),
			"Fix round 1: base eeeeeee",
		]);
		expect(readTaskProgress(worktree)).toEqual({
			done: 60,
			total: 66,
			current: "61",
		});
	});

	it("ids 3b and 2.1 are tasks; a repeated complete line counts once", () => {
		writePlan(planOf(["2.1", "3", "3b"]));
		writeLedger("plan", "docs/plan.md", [
			complete("3b"),
			complete("3b"),
			complete("2.1"),
			base("3"),
		]);
		expect(readTaskProgress(worktree)).toEqual({
			done: 2,
			total: 3,
			current: "3",
		});
	});

	it("current is the last unfinished base line", () => {
		writePlan(planOf(numbers(5)));
		writeLedger("plan", "docs/plan.md", [base(4), base(5), complete(5)]);
		expect(readTaskProgress(worktree)?.current).toBe("4");

		writeLedger("plan", "docs/plan.md", [base(3), base(4)]);
		expect(readTaskProgress(worktree)?.current).toBe("4");

		writeLedger("plan", "docs/plan.md", [base(4), complete(4)]);
		expect(readTaskProgress(worktree)?.current).toBeNull();
	});

	it("a relative plan path resolves against the worktree", () => {
		writePlan(planOf([1, 2]), "nested/dir/plan.md");
		writeLedger("plan", "nested/dir/plan.md", [complete(1)]);
		expect(readTaskProgress(worktree)).toEqual({
			done: 1,
			total: 2,
			current: null,
		});
	});

	it("an absolute plan path is read as written", () => {
		const path = writePlan(planOf([1]));
		writeLedger("plan", path, []);
		expect(readTaskProgress(worktree)?.total).toBe(1);
	});

	it("the ledger folder modified last is used", () => {
		writePlan(planOf([1, 2]), "a.md");
		writePlan(planOf([1, 2, 3]), "b.md");
		const a = writeLedger("a", "a.md", []);
		const b = writeLedger("b", "b.md", []);
		const older = new Date("2026-01-01T00:00:00Z");
		const newer = new Date("2026-01-02T00:00:00Z");

		utimesSync(a, newer, newer);
		utimesSync(b, older, older);
		expect(readTaskProgress(worktree)?.total).toBe(2);

		utimesSync(a, older, older);
		utimesSync(b, newer, newer);
		expect(readTaskProgress(worktree)?.total).toBe(3);
	});

	it("a newer folder with no ledger is not a ledger", () => {
		writePlan(planOf([1]));
		const dir = writeLedger("plan", "docs/plan.md", []);
		const older = new Date("2026-01-01T00:00:00Z");
		utimesSync(dir, older, older);
		mkdirSync(join(dir, "..", "briefs-only"));
		expect(readTaskProgress(worktree)?.total).toBe(1);
	});

	it.each([
		["missing ledger", () => {}],
		[
			"first line names no plan",
			() => {
				writeLedger("plan", "", [complete(1)], "# Notes");
			},
		],
		[
			"missing plan file",
			() => {
				writeLedger("plan", "docs/gone.md", [complete(1)]);
			},
		],
		[
			"ledger is a directory",
			() => {
				mkdirSync(
					join(worktree, ".ai-whisper/plan-execution/plan/progress.md"),
					{ recursive: true },
				);
			},
		],
		[
			"done > total",
			() => {
				writeLedger("plan", "docs/plan.md", [complete(1), complete(2)]);
			},
		],
	])("null for %s", (_name, arrange) => {
		writePlan(planOf([1]));
		arrange();
		expect(readTaskProgress(worktree)).toBeNull();
	});
});

describe("the ledger reference", () => {
	it("ledger.md defines the base line and names its second reader", () => {
		const skill = join(scriptsDir, "..");
		const ledger = read(join(skill, "references/ledger.md"));
		expect(ledger).toContain("| `Task <N>: base <sha>` |");
		expect(ledger).toContain("whisper auto-run list");
		expect(read(join(skill, "SKILL.md"))).toMatch(/^version:\s*1\.2\.0\s*$/m);
	});
});
