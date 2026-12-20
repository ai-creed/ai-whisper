import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	COVERAGE_HEAD,
	FOREIGN_SPELLINGS,
	git,
	LEDGER_TITLE,
	makeRepo,
	OWN_SPELLINGS,
	pkgPath,
	ROWS_3,
	read,
	run,
	spell,
	taskRepo,
	workspaceOf,
} from "./helpers/plan-execution.ts";

describe("review-package script", () => {
	// The output line CHECK-OUT does not occur in the command text, so finding
	// it proves the command's output was copied, not only its header line.
	const CHECK_CMD = "printf 'CHECK-%s\\n' OUT";
	const CHECK_BLOCK = `=== check: ${CHECK_CMD} ===\nCHECK-OUT\n=== exit: 0 ===`;
	const REPORT =
		"REPORT-FIRST-LINE\nskipped: watching the test fail\nREPORT-LAST-LINE\n";
	function withEvidence(planFixture?: string, task = "3") {
		const t = taskRepo(planFixture);
		run("run-check", ["-C", t.repo, "docs/plan.md", task, CHECK_CMD]);
		writeFileSync(join(t.ws, `task-${task}-report.md`), REPORT);
		return t;
	}
	/** Lines of one `## ` section of a package, heading excluded. */
	function sectionLines(text: string, heading: string): string[] {
		const start = text.indexOf(`## ${heading}\n`);
		const end = text.indexOf("\n## ", start + 1);
		return start < 0
			? []
			: text
					.slice(start, end < 0 ? undefined : end)
					.split("\n")
					.slice(1);
	}

	it("task package carries commits, diff, coverage rows, checks and report", () => {
		const { repo, base } = withEvidence();
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"3",
			"docs/plan.md",
			base,
			"HEAD",
		]);
		expect(r.status).toBe(0);
		const text = read(pkgPath(r.stdout));
		expect(text).toContain("first task commit");
		expect(text).toContain("second task commit");
		expect(text).toContain("+DIFF-MARKER-ONE");
		expect(text).toContain("+DIFF-MARKER-TWO");
		expect(
			sectionLines(text, "Coverage rows for Task 3").filter((l) =>
				l.startsWith("|"),
			),
		).toEqual([...COVERAGE_HEAD, ...ROWS_3]);
		for (const absent of ["R-THIRTY", "R-THREE-B", "R-NONE", "REQ-TWO", "REJ-"])
			expect(text).not.toContain(absent);
		expect(text).toContain("DEC-MARKER-3");
		expect(text).not.toContain("DEC-MARKER-5");
		expect(text).toContain("Path: docs/spec.md");
		expect(text).toContain(CHECK_BLOCK);
		expect(text).toContain(`## Implementer report\n\n${REPORT}`);
		expect(text.indexOf("## Implementer report")).toBeLessThan(
			text.indexOf("## Diff"),
		);
	});

	it("review package carries the same coverage rows", () => {
		const { repo, base } = withEvidence("task-column-forms-plan.md");
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"3",
			"docs/plan.md",
			base,
			"HEAD",
		]);
		expect(r.status).toBe(0);
		const text = read(pkgPath(r.stdout));
		for (const req of [
			"R-BARE",
			"R-WORD",
			"R-RANGE",
			"R-LIST",
			"R-BOLD",
			"R-BARE-LIST",
			"R-TICK",
			"R-UNDER",
			"R-BOLD-BARE",
		])
			expect(text).toContain(`| ${req} |`);
		for (const absent of ["R-THIRTY", "R-THREE-B", "R-PROSE"])
			expect(text).not.toContain(absent);
	});

	it("every package carries Global Constraints", () => {
		const { repo, base } = withEvidence();
		const task = read(
			pkgPath(
				run("review-package", [
					"-C",
					repo,
					"--task",
					"3",
					"docs/plan.md",
					base,
					"HEAD",
				]).stdout,
			),
		);
		const range = read(
			pkgPath(
				run("review-package", [
					"-C",
					repo,
					"docs/plan.md",
					base,
					"HEAD",
					join(repo, "..", "range.diff"),
				]).stdout,
			),
		);
		for (const text of [task, range]) {
			expect(text.match(/GC-MARKER-LAST/g)?.length).toBe(1);
		}
	});

	it("range package without a task has commits, stat and diff", () => {
		const { repo, base } = taskRepo(); // no check log, no report
		const r = run("review-package", ["-C", repo, "docs/plan.md", base, "HEAD"]);
		expect(r.status).toBe(0);
		const text = read(pkgPath(r.stdout));
		expect(text).toContain("## Commits");
		expect(text).toContain("## Files changed");
		expect(text).toContain("+DIFF-MARKER-TWO");
		expect(text).not.toContain("## Implementer report");
		expect(text).not.toContain("## Coverage rows");
	});

	it("refuses an empty range", () => {
		const { repo } = withEvidence();
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"3",
			"docs/plan.md",
			"HEAD",
			"HEAD",
		]);
		expect(r.status).toBe(3);
	});

	it("refuses a head that does not descend from the base", () => {
		const { repo, base } = withEvidence();
		git(repo, "checkout", "-q", "-b", "side", base);
		writeFileSync(join(repo, "c.txt"), "c\n");
		git(repo, "add", "c.txt");
		git(repo, "commit", "-q", "-m", "side");
		const side = git(repo, "rev-parse", "HEAD").trim();
		git(repo, "checkout", "-q", "-");
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"3",
			"docs/plan.md",
			side,
			"HEAD",
		]);
		expect(r.status).toBe(3);
	});

	it("review package shows the empty-coverage warning above its title", () => {
		const warning =
			"WARNING: the plan has a Coverage table, but no row names Task 7. Find this task's rows by hand, or record in the ledger that it has none.";
		const { repo, base } = withEvidence("task-column-forms-plan.md", "7");
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"7",
			"docs/plan.md",
			base,
			"HEAD",
		]);
		expect(r.status).toBe(0);
		const lines = read(pkgPath(r.stdout)).split("\n");
		expect(lines[0]).toBe(warning);
		expect(lines[1]).toBe("");
		expect(lines[2]).toMatch(/^# Review package: /);
		const ctx = run("task-brief", [
			"-C",
			repo,
			"--context-only",
			"docs/plan.md",
			"7",
		]);
		expect(ctx.stdout.split("\n")[0]).toBe(warning);
		expect(ctx.stderr.trim()).toBe(warning);
	});

	it("old-format plan still gets checks and report", () => {
		const { repo, base } = withEvidence("old-format-plan.md", "1");
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"1",
			"docs/plan.md",
			base,
			"HEAD",
		]);
		expect(r.status).toBe(0);
		const text = read(pkgPath(r.stdout));
		expect(text.split("\n")[0]).toBe(
			"> Plan sections not found: Coverage, Plan decisions, Spec",
		);
		expect(text).toContain(CHECK_BLOCK);
		expect(text).toContain(`## Implementer report\n\n${REPORT}`);
		expect(text).toContain("- OLD-GC-MARKER");
		expect(text).not.toContain("BODY-MARKER");
		expect(text).toContain("+DIFF-MARKER-ONE");
	});

	it.each(["task-3-checks.log", "task-3-report.md"])(
		"refuses a task package when the check log or the report is missing (%s)",
		(missing) => {
			const { repo, base, ws } = withEvidence();
			rmSync(join(ws, missing));
			const out = join(ws, "explicit.diff");
			const r = run("review-package", [
				"-C",
				repo,
				"--task",
				"3",
				"docs/plan.md",
				base,
				"HEAD",
				out,
			]);
			expect(r.status).toBe(5);
			expect(r.stderr).toContain(missing);
			expect(existsSync(out)).toBe(false);
			expect(readdirSync(ws).filter((f) => f.startsWith("review-"))).toEqual(
				[],
			);
		},
	);

	it("long check log is cut to its last 200 lines with the path", () => {
		const { repo, base, ws } = withEvidence();
		run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"for i in $(seq 1 300); do echo LONG-$i; done",
		]);
		const text = read(
			pkgPath(
				run("review-package", [
					"-C",
					repo,
					"--task",
					"3",
					"docs/plan.md",
					base,
					"HEAD",
				]).stdout,
			),
		);
		const log = read(join(ws, "task-3-checks.log")).split("\n").slice(0, -1);
		expect(log.length).toBeGreaterThan(200);
		expect(text).toContain(`Log: ${join(ws, "task-3-checks.log")}`);
		// the tail block is exactly the log's last 200 lines
		expect(text).toContain(`Last 200 lines:\n${log.slice(-200).join("\n")}\n`);
		const lastIn = log[log.length - 200];
		const firstOut = log[log.length - 201];
		expect(text).toContain(`\n${lastIn}\n`);
		expect(text.split("\n")).not.toContain(firstOut);
		// the summary still shows the first command, which the tail no longer holds
		expect(text).toContain(`=== check: ${CHECK_CMD} ===`);
		expect(text).not.toMatch(/^CHECK-OUT$/m);
	});

	it("package copies the ledger's gate-red lines for the task", () => {
		const { repo, base, ws } = withEvidence();
		const mine =
			"Task 3: gate red — failures present before task 1 only — npm test — suite A › old failure";
		writeFileSync(
			join(ws, "progress.md"),
			`# Plan-execution ledger — plan: docs/plan.md\n${mine}\nTask 30: gate red — failures present before task 1 only — npm test — OTHER-TASK-GATE\n`,
		);
		const text = read(
			pkgPath(
				run("review-package", [
					"-C",
					repo,
					"--task",
					"3",
					"docs/plan.md",
					base,
					"HEAD",
				]).stdout,
			),
		);
		expect(text).toContain(`## Gates red before task 1\n\n${mine}\n`);
		expect(text).not.toContain("OTHER-TASK-GATE");
	});

	describe("tests validated in isolation", () => {
		const mine =
			"Validated in isolation (3): test/a.test.ts — test: loads the cache — full run: Test timed out in 5000ms — alone: pnpm vitest run test/a.test.ts — not carried: timeout, test unchanged by the branch";
		// the name of test/import-recovery.test.ts:297, which holds the field separator
		const mine2 =
			"Validated in isolation (3): test/a.test.ts — test: is idempotent — second run imports nothing — full run: expected 2 to be 3 — alone: pnpm vitest run test/a.test.ts — carried C1";
		// label 30 must not match task 3, and a name that mentions " — 3 — " must not make a task-30 line match
		const other =
			"Validated in isolation (30): test/z.test.ts — test: retries — 3 — times — full run: Test timed out in 5000ms — alone: pnpm vitest run test/z.test.ts — not carried: timeout, test unchanged by the branch";
		const fin =
			"Validated in isolation (final): test/f.test.ts — test: closes the pool — full run: Test timed out in 5000ms — alone: pnpm vitest run test/f.test.ts — not carried: timeout, test unchanged by the branch";
		const ledger = `${LEDGER_TITLE}\n${mine}\n${other}\n${fin}\n${mine2}\n`;
		const validated = (text: string) =>
			text
				.slice(
					text.indexOf("## Tests validated in isolation"),
					text.indexOf("## Checks run by the controller"),
				)
				.split("\n")
				.filter((l) => l.startsWith("Validated"));

		it("review package carries the validated-in-isolation lines of its label", () => {
			const { repo, base, ws } = withEvidence();
			run("run-check", ["-C", repo, "docs/plan.md", "final", "true"]);
			writeFileSync(join(ws, "progress.md"), ledger);
			const task = read(
				pkgPath(
					run("review-package", [
						"-C",
						repo,
						"--task",
						"3",
						"docs/plan.md",
						base,
						"HEAD",
					]).stdout,
				),
			);
			expect(validated(task)).toEqual([mine, mine2]);
			expect(task).not.toContain("test/z.test.ts");
			expect(task).not.toContain("test/f.test.ts");
			const finalPkg = read(
				pkgPath(
					run("review-package", [
						"-C",
						repo,
						"--checks",
						"final",
						"docs/plan.md",
						base,
						"HEAD",
					]).stdout,
				),
			);
			expect(validated(finalPkg)).toEqual([fin]);
		});

		it("a package with no validated line has no such section", () => {
			const { repo, base, ws } = withEvidence();
			writeFileSync(join(ws, "progress.md"), `${LEDGER_TITLE}\n${other}\n`);
			const text = read(
				pkgPath(
					run("review-package", [
						"-C",
						repo,
						"--task",
						"3",
						"docs/plan.md",
						base,
						"HEAD",
					]).stdout,
				),
			);
			expect(text).not.toContain("## Tests validated in isolation");
		});

		it("the section sits after the gates and before the checks", () => {
			const { repo, base, ws } = withEvidence();
			writeFileSync(
				join(ws, "progress.md"),
				`${LEDGER_TITLE}\nTask 3: gate red — failures present before task 1 only — npm test — x\n${mine}\n`,
			);
			const text = read(
				pkgPath(
					run("review-package", [
						"-C",
						repo,
						"--task",
						"3",
						"docs/plan.md",
						base,
						"HEAD",
					]).stdout,
				),
			);
			const at = (s: string) => text.indexOf(s);
			expect(at("## Gates red before task 1")).toBeGreaterThan(-1);
			expect(at("## Tests validated in isolation")).toBeGreaterThan(
				at("## Gates red before task 1"),
			);
			expect(at("## Checks run by the controller")).toBeGreaterThan(
				at("## Tests validated in isolation"),
			);
		});

		it("the check log shows the red full run and the green one-file run", () => {
			const { repo, base } = taskRepo();
			writeFileSync(join(repo, "r.md"), "r\n");
			run("run-check", ["-C", repo, "docs/plan.md", "3", "exit 1"]);
			run("run-check", ["-C", repo, "docs/plan.md", "3", "exit 0"]);
			writeFileSync(join(workspaceOf(repo), "task-3-report.md"), "report\n");
			const text = read(
				pkgPath(
					run("review-package", [
						"-C",
						repo,
						"--task",
						"3",
						"docs/plan.md",
						base,
						"HEAD",
					]).stdout,
				),
			);
			expect(text).toMatch(/=== exit: 1 ===[\s\S]*=== exit: 0 ===/);
		});
	});

	it("final package carries the full-suite output and the excused failures", () => {
		const { repo, base, ws } = taskRepo(); // no task evidence at all
		const red = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"final",
			"printf 'FAIL suite A %s\\n' old-failure; exit 1",
		]);
		expect(red.status).toBe(1);
		const line =
			"Final: gate red — failures present before task 1 only — npm test — suite A old-failure";
		writeFileSync(
			join(ws, "progress.md"),
			`# Plan-execution ledger — plan: docs/plan.md\n${line}\nFix: gate red — failures present before task 1 only — npm test — FIX-GATE\nTask 3: gate red — failures present before task 1 only — npm test — TASK-GATE\n`,
		);
		const r = run("review-package", [
			"-C",
			repo,
			"--checks",
			"final",
			"docs/plan.md",
			base,
			"HEAD",
		]);
		expect(r.status).toBe(0);
		const text = read(pkgPath(r.stdout));
		expect(text).toContain(`## Gates red before task 1\n\n${line}\n`);
		expect(text).not.toContain("FIX-GATE");
		expect(text).not.toContain("TASK-GATE");
		expect(text).toContain("\nFAIL suite A old-failure\n=== exit: 1 ===");
		expect(text).toContain(`Log: ${join(ws, "final-checks.log")}`);
		expect(text.match(/GC-MARKER-LAST/g)?.length).toBe(1);
		expect(text).not.toContain("## Implementer report");
		expect(text).toContain("+DIFF-MARKER-TWO");
	});

	it.each([
		["no marker", null],
		["a matching marker", "docs/plan.md\n"],
	])(
		"a workspace whose ledger names another plan is never adopted (%s)",
		(_name, marker) => {
			const repo = makeRepo();
			git(repo, "commit", "-q", "--allow-empty", "-m", "task");
			const taken = join(repo, ".ai-whisper", "plan-execution", "plan");
			mkdirSync(taken, { recursive: true });
			if (marker !== null) writeFileSync(join(taken, "plan-path"), marker);
			const foreign =
				"# Plan-execution ledger — plan: other/plan.md\nFinal: gate red — x — y — FOREIGN-EXEMPTION\nValidated in isolation (final): test/x.test.ts — test: t — full run: f — alone: c — carried C1 FOREIGN-VALIDATED\n";
			writeFileSync(join(taken, "progress.md"), foreign);
			const ws = run("workspace", ["-C", repo, "docs/plan.md"]);
			expect(ws.status).toBe(0);
			expect(ws.stdout.trim()).toBe(
				join(repo, ".ai-whisper", "plan-execution", "plan-docs"),
			);
			run("run-check", ["-C", repo, "docs/plan.md", "final", "true"]);
			const r = run("review-package", [
				"-C",
				repo,
				"--checks",
				"final",
				"docs/plan.md",
				"HEAD~1",
				"HEAD",
			]);
			expect(r.status).toBe(0);
			expect(read(pkgPath(r.stdout))).not.toContain("FOREIGN-EXEMPTION");
			expect(read(pkgPath(r.stdout))).not.toContain("FOREIGN-VALIDATED");
			expect(read(join(taken, "progress.md"))).toBe(foreign);
			expect(readdirSync(taken).sort()).toEqual(
				marker === null ? ["progress.md"] : ["plan-path", "progress.md"],
			);
		},
	);

	it("task package of a CRLF plan carries its context", () => {
		const { repo, base } = withEvidence();
		const plan = read(join(repo, "docs/plan.md"));
		writeFileSync(join(repo, "docs/plan.md"), plan.replace(/\n/g, "\r\n"));
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"3",
			"docs/plan.md",
			base,
			"HEAD",
		]);
		expect(r.status).toBe(0);
		const text = read(pkgPath(r.stdout));
		expect(text.startsWith("# Review package: ")).toBe(true);
		expect(text).toContain("Path: docs/spec.md\n");
		expect(text).toContain("- GC-MARKER-LAST: run the typecheck");
		expect(
			sectionLines(text, "Coverage rows for Task 3").filter((l) =>
				l.startsWith("|"),
			),
		).toEqual([...COVERAGE_HEAD, ...ROWS_3].map((l) => `${l}\r`));
		expect(text).toContain("DEC-MARKER-3\r\n");
		expect(text).not.toContain("DEC-MARKER-5");
	});

	// review-package asks `workspace --ledger-owner` about the ledger in the
	// workspace it gets, so its verdict and workspace's choice must agree on
	// every spelling.
	it.each([
		...OWN_SPELLINGS.map((s) => [s, true] as const),
		...FOREIGN_SPELLINGS.map((s) => [s, false] as const),
	])(
		"a ledger titled with %s: its gate lines reach the final package = %s",
		(s, own) => {
			const repo = makeRepo();
			git(repo, "commit", "-q", "--allow-empty", "-m", "task");
			const ws = workspaceOf(repo);
			const gate = "Final: gate red — x — y — LEDGER-GATE";
			writeFileSync(
				join(ws, "progress.md"),
				`${LEDGER_TITLE}${spell(repo, s)}\n${gate}\n`,
			);
			run("run-check", ["-C", repo, "docs/plan.md", "final", "true"]);
			const r = run("review-package", [
				"-C",
				repo,
				"--checks",
				"final",
				"docs/plan.md",
				"HEAD~1",
				"HEAD",
			]);
			expect(r.status).toBe(0);
			const text = read(pkgPath(r.stdout));
			expect(text.includes(`## Gates red before task 1\n\n${gate}\n`)).toBe(
				own,
			);
			expect(pkgPath(r.stdout).startsWith(own ? ws : `${ws}-docs`)).toBe(true);
		},
	);

	it("fix package takes the fix log and the Fix gate lines", () => {
		const { repo, base, ws } = taskRepo();
		run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"fix",
			"printf 'FIX-%s\\n' OUT",
		]);
		const fixLine = "Fix: gate red — x — y — FIX-GATE";
		writeFileSync(
			join(ws, "progress.md"),
			`# Plan-execution ledger — plan: docs/plan.md\nFinal: gate red — x — y — FINAL-GATE\n${fixLine}\nTask 3: gate red — x — y — TASK-GATE\n`,
		);
		const text = read(
			pkgPath(
				run("review-package", [
					"-C",
					repo,
					"--checks",
					"fix",
					"docs/plan.md",
					base,
					"HEAD",
				]).stdout,
			),
		);
		expect(text).toContain("\nFIX-OUT\n=== exit: 0 ===");
		expect(sectionLines(text, "Gates red before task 1")).toEqual([
			"",
			fixLine,
			"",
		]);
		expect(text).not.toContain("FINAL-GATE");
		expect(text).not.toContain("TASK-GATE");
	});

	it.each([
		["the plan", "REPO/docs/plan.md"],
		["the spec", "REPO/docs/../docs/spec.md"],
		["the check log", "WS/task-3-checks.log"],
		["the report", "WS/task-3-report.md"],
		["the ledger", "WS/progress.md"],
	])("refuses an OUTFILE that is %s and leaves it unchanged", (_n, target) => {
		const { repo, base, ws } = withEvidence();
		writeFileSync(
			join(ws, "progress.md"),
			"# Plan-execution ledger — plan: docs/plan.md\n",
		);
		const path = target.replace("REPO", repo).replace("WS", ws);
		const before = read(path);
		const r = run("review-package", [
			"-C",
			repo,
			"--task",
			"3",
			"docs/plan.md",
			base,
			"HEAD",
			path,
		]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/OUTFILE .* is one of the package's inputs/);
		expect(read(path)).toBe(before);
	});

	// File modes do not bind root, so the spec stays readable there.
	it.skipIf(process.getuid?.() === 0).each([
		["the spec's path", "docs/spec.md"],
		["a dotted path to the spec", "./docs/../docs/spec.md"],
		["a symlink to the spec", "spec-link.md"],
	])(
		"refuses an OUTFILE that is %s when the spec cannot be read",
		(_n, outArg) => {
			const { repo, base } = taskRepo();
			const spec = join(repo, "docs/spec.md");
			symlinkSync("docs/spec.md", join(repo, "spec-link.md"));
			const before = read(spec);
			chmodSync(spec, 0o000);
			try {
				const pkg = (out: string) =>
					run("review-package", [
						"-C",
						repo,
						"docs/plan.md",
						base,
						"HEAD",
						out,
					]);
				const r = pkg(outArg);
				expect(r.status).toBe(2);
				expect(r.stderr).toMatch(/OUTFILE .* is one of the package's inputs/);
				expect(pkg("x.diff").status).toBe(0);
			} finally {
				chmodSync(spec, 0o644);
			}
			expect(read(spec)).toBe(before);
		},
	);

	it("refuses an OUTFILE at the path of a spec that does not exist", () => {
		const { repo, base } = taskRepo();
		rmSync(join(repo, "docs/spec.md"));
		const r = run("review-package", [
			"-C",
			repo,
			"docs/plan.md",
			base,
			"HEAD",
			"docs/spec.md",
		]);
		expect(r.status).toBe(2);
		expect(existsSync(join(repo, "docs/spec.md"))).toBe(false);
	});

	it("refuses a checks package when its log is missing, and --checks with --task", () => {
		const { repo, base, ws } = withEvidence();
		const out = join(ws, "explicit.diff");
		const r = run("review-package", [
			"-C",
			repo,
			"--checks",
			"final",
			"docs/plan.md",
			base,
			"HEAD",
			out,
		]);
		expect(r.status).toBe(5);
		expect(r.stderr).toContain("final-checks.log");
		expect(existsSync(out)).toBe(false);
		expect(
			run("review-package", [
				"-C",
				repo,
				"--checks",
				"final",
				"--task",
				"3",
				"docs/plan.md",
				base,
				"HEAD",
			]).status,
		).toBe(2);
		expect(
			run("review-package", [
				"-C",
				repo,
				"--checks",
				"nonsense",
				"docs/plan.md",
				base,
				"HEAD",
			]).status,
		).toBe(2);
	});
});

describe("review-package with unusual plan paths", () => {
	/** A task repo with a copy of the fixture plan at `name`. */
	function namedPlan(name: string) {
		const t = taskRepo();
		const path = join(t.repo, name);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, read(join(t.repo, "docs/plan.md")));
		// Evidence for the task and final forms, so they reach the guard;
		// workspace refuses a path with a newline, and then there is none.
		const ws = run("workspace", ["-C", t.repo, name]);
		if (ws.status === 0) {
			run("run-check", ["-C", t.repo, name, "3", "true"]);
			run("run-check", ["-C", t.repo, name, "final", "true"]);
			writeFileSync(join(ws.stdout.trim(), "task-3-report.md"), "report\n");
		}
		return { ...t, path, before: read(path) };
	}
	const forms: [string, string[]][] = [
		["a range", []],
		["a task", ["--task", "3"]],
		["--checks final", ["--checks", "final"]],
	];

	it.each([
		["a newline in the file name", "a\nb.md"],
		["a newline in a directory name", "docs/x\ny/plan.md"],
		["a backslash in the file name", "docs/a\\b.md"],
		["a leading dash in the file name", "-p.md"],
		["an awk assignment shape", "a=b.md"],
	])("refuses OUTFILE = the plan with %s and keeps its bytes", (_n, name) => {
		const { repo, base, path, before } = namedPlan(name);
		for (const [form, opts] of forms) {
			const r = run("review-package", [
				"-C",
				repo,
				...opts,
				name,
				base,
				"HEAD",
				name,
			]);
			expect(r.status, form).toBe(2);
			expect(read(path), form).toBe(before);
		}
	});

	it.each([
		["a backslash in the file name", "docs/a\\b.md"],
		["a leading dash in the file name", "-p.md"],
		["an awk assignment shape", "a=b.md"],
	])("builds a range package for a plan with %s", (_n, name) => {
		const { repo, base } = namedPlan(name);
		const r = run("review-package", ["-C", repo, name, base, "HEAD"]);
		expect(r.status, r.stderr).toBe(0);
		expect(read(pkgPath(r.stdout))).toContain("GC-MARKER-LAST");
	});
});
