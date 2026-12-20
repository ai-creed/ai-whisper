import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	fixtures,
	git,
	planRepo,
	read,
	run,
	workspaceOf,
} from "./helpers/plan-execution.ts";

const LEDGER = read(join(fixtures, "handback-ledger.md"));
const PLAN = read(join(fixtures, "handback-plan.md"));

/** The text between `## <title>` and the next `## `, heading excluded. */
function section(out: string, title: string): string {
	const start = out.indexOf(`## ${title}\n`);
	if (start < 0) return "";
	const from = start + `## ${title}\n`.length;
	const end = out.indexOf("\n## ", from);
	return out.slice(from, end < 0 ? undefined : end);
}

const bullets = (text: string): string[] =>
	text.split("\n").filter((l) => l.startsWith("- "));

/** A repo with the fixture plan and a ledger for it; returns the report run. */
function handback(
	ledger: string | null = LEDGER.replace("PLAN", "docs/plan.md"),
) {
	const repo = planRepo(PLAN);
	if (ledger !== null) {
		writeFileSync(join(workspaceOf(repo), "progress.md"), ledger);
	}
	const r = run("handback", ["-C", repo, "docs/plan.md"]);
	return { repo, r, out: r.stdout };
}

describe("handback script", () => {
	it("heads the report with the plan, HEAD and the handback", () => {
		const { repo, out } = handback();
		expect(out.split("\n")[0]).toBe("# Execution report — plan: docs/plan.md");
		expect(out).toContain(`HEAD: ${git(repo, "rev-parse", "HEAD").trim()}`);
		expect(out).toContain("Handback: fix round 1");
	});

	it("names the first handback when the ledger has no fix round", () => {
		const noFix = LEDGER.replace("PLAN", "docs/plan.md")
			.split("\n")
			.filter((l) => !l.startsWith("Fix round 1:"))
			.join("\n");
		const { out } = handback(noFix);
		expect(out).toContain("Handback: first");
		expect(section(out, "Fix rounds").trim()).toBe("None.");
	});

	it("counts done tasks against the plan's tasks, not against the ledger", () => {
		expect(section(handback().out, "Tasks")).toContain(
			"3 of 5 tasks complete.",
		);
	});

	it("lists departures and rulings", () => {
		const { out } = handback();
		expect(bullets(section(out, "Departures from the plan"))).toEqual([
			"- Task 2 step 3 — Tokens are stored hashed — built hashed storage — controller ruling",
			"- Task 3 step 1 — Sessions expire after 30 minutes — built a 30-minute expiry — reviewer finding",
		]);
		expect(bullets(section(out, "Rulings"))).toEqual([
			"- Ruling: keep the retry count at 3 — the spec leaves it open — one extra request if wrong",
			"- Task 2: parked — helper name is unclear — Ruling: the name follows the plan",
			"- Fix round 2: Ruling: keep the old API — spec silent — one caller breaks",
		]);
		// a ruling-only "Fix round" line opens no round of its own
		expect(section(out, "Fix rounds")).not.toContain("### Fix round 2");
	});

	it("says None. for Minor findings when the ledger has no minor line", () => {
		const noMinor = LEDGER.replace("PLAN", "docs/plan.md")
			.split("\n")
			.filter((l) => !l.includes(": minor (deferred):"))
			.join("\n");
		expect(section(handback(noMinor).out, "Minor findings").trim()).toBe(
			"None.",
		);
	});

	it("says None. for empty departures and rulings, never an empty bullet", () => {
		const bare =
			"# Plan-execution ledger — plan: docs/plan.md\n\n## Departures from the plan\n\n## Log\n\nBuild base: 0000000\n";
		const { out } = handback(bare);
		expect(section(out, "Departures from the plan").trim()).toBe("None.");
		expect(section(out, "Rulings").trim()).toBe("None.");
		expect(section(out, "Tasks")).toContain("0 of 5 tasks complete.");
	});

	it("lists every carried item with its final ruling", () => {
		const s = section(handback().out, "Carried items");
		expect(s).toContain(
			"- C1 (Task 2): cache key ignores locale — when: two locales share a slug — effect: wrong page served — ruling: left — no locale shares a slug in this release",
		);
		expect(s).toContain(
			"- C2 (Task 3, parked): retry loses the body — when: the first send times out — effect: empty request — ruling: fix now",
		);
	});

	it("shows a carried item with no ruling as unruled and warns", () => {
		const { out, r } = handback();
		expect(section(out, "Carried items")).toMatch(
			/- C3 \(Task 3\): .* — ruling: no ruling recorded/,
		);
		expect(r.stderr).toContain(
			"handback: warning: carried item C3 has no final ruling",
		);
		expect(r.status).toBe(0);
	});

	it("two tests in one file keep their own records", () => {
		const { out } = handback();
		expect(bullets(section(out, "Tests validated in isolation"))).toEqual([
			"- (final): test/a.test.ts — test: loads the cache — full run: Test timed out in 5000ms — alone: pnpm vitest run test/a.test.ts — not carried: timeout, test unchanged by the branch",
			"- (final): test/a.test.ts — test: evicts the oldest entry — full run: expected 2 to be 3 — alone: pnpm vitest run test/a.test.ts — carried C4",
			// a test name that holds the field separator is printed whole
			"- (fix): test/b.test.ts — test: is idempotent — second run imports nothing — full run: expected 2 to be 3 — alone: pnpm vitest run test/b.test.ts — not ruled on: the branch changed this test",
		]);
		expect(section(out, "Carried items")).toContain(
			"- C4 (isolated): test/a.test.ts — test: evicts the oldest entry — when: the suite runs in parallel — effect: eviction order differs — ruling: left — order is only observable under parallel load",
		);
	});

	it("lists gates red from the baseline and owner checks, the unforeseen one with its evidence", () => {
		const { out } = handback();
		expect(section(out, "Gates red from the baseline")).toContain(
			"pnpm lint — no-unused-vars in old.ts",
		);
		const s = section(out, "Owner checks outstanding:");
		expect(s).toContain(
			'- AC7 sign-in works — run: whisper login with a real account — expect: "signed in as <name>"',
		);
		expect(s).toContain(
			"- not foreseen by the plan: record the demo with tool v3 — evidence: v3 exits 1: unsupported codec",
		);
	});

	it("counts minor lines and lists fix rounds with verdicts and a rejected finding's reason", () => {
		const { out } = handback();
		expect(section(out, "Minor findings")).toContain("4 recorded, not fixed.");
		const s = section(out, "Fix rounds");
		expect(s).toContain(
			"### Fix round 1 (base 1111111, commits 1111111..2222222)",
		);
		expect(s).toContain("- F1: null check missing — confirmed — src/p.ts:14");
		expect(s).toContain(
			"- F2: rename helper — disputed — the spec names it this way — ruling: rejected — spec §3 fixes the name",
		);
	});

	it("counts the final review's and a fix round's Minor lines with the tasks'", () => {
		const mixed = `${LEDGER.replace("PLAN", "docs/plan.md")}
Final: minor (deferred): the wave left a long line
Fix round 1: minor (deferred): MINOR-IN-ROUND
Note: minor (deferred): not a stage this script knows
`;
		const { out } = handback(mixed);
		expect(section(out, "Minor findings")).toContain("6 recorded, not fixed.");
		// a fix round's Minor line opens no round and is not a ruling
		expect(out).not.toContain("MINOR-IN-ROUND");
	});

	it("writes the same text to report.md in the workspace", () => {
		const { repo, r } = handback();
		expect(read(join(workspaceOf(repo), "report.md"))).toBe(r.stdout);
	});

	it("refuses a missing ledger with exit 5 and writes no report", () => {
		const { repo, r } = handback(null);
		expect(r.status).toBe(5);
		expect(existsSync(join(workspaceOf(repo), "report.md"))).toBe(false);
	});

	it("refuses another plan's ledger with exit 5 and writes no report", () => {
		const { repo, r } = handback(LEDGER.replace("PLAN", "other/plan.md"));
		expect(r.status).toBe(5);
		expect(existsSync(join(workspaceOf(repo), "report.md"))).toBe(false);
	});

	it("prints the sections in the fixed order", () => {
		const { out } = handback();
		expect([...out.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual([
			"Tasks",
			"Departures from the plan",
			"Rulings",
			"Carried items",
			"Tests validated in isolation",
			"Gates red from the baseline",
			"Owner checks outstanding:",
			"Minor findings",
			"Fix rounds",
		]);
	});
});

describe("task-brief --task-ids", () => {
	it("prints each task id once, in plan order, skipping fenced headings", () => {
		const repo = planRepo(PLAN);
		expect(
			run("task-brief", ["-C", repo, "--task-ids", "docs/plan.md"]).stdout,
		).toBe("1\n2\n3\n3b\n4\n");
	});

	it("exits 2 for a missing plan", () => {
		const repo = planRepo(PLAN);
		expect(
			run("task-brief", ["-C", repo, "--task-ids", "docs/none.md"]).status,
		).toBe(2);
	});
});
