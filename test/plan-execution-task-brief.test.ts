import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	COVERAGE_HEAD,
	fixtures,
	makeRepo,
	planRepo,
	ROWS_3,
	read,
	run,
} from "./helpers/plan-execution.ts";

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

	it("a decision wrapped over lines names every task in its list", () => {
		const wrapped = "- Apply to Tasks 2,\n  3 and 4. WRAPPED-MARKER";
		const repo = planRepo(
			plan.replace(
				"DEC-MARKER-GLOBAL\n",
				`DEC-MARKER-GLOBAL\n${wrapped}\n- Task 5\n  3 more retries. WRAP-FIVE\n`,
			),
		);
		const three = brief(repo, "3").text;
		expect(three).toContain(`DEC-MARKER-GLOBAL\n${wrapped}\n`);
		// a number after a list-ending word on the next line names nothing
		expect(three).not.toContain("WRAP-FIVE");
		const five = brief(repo, "5").text;
		expect(five).not.toContain("WRAPPED-MARKER");
		expect(five).toContain("- Task 5\n  3 more retries. WRAP-FIVE");
	});

	it("a CRLF plan keeps its sections and its bytes", () => {
		const crlf = plan.replace(/\n/g, "\r\n");
		const { r, text } = brief(planRepo(crlf), "3");
		expect(r.status).toBe(0);
		const task = crlf.slice(
			crlf.indexOf("### Task 3\r\n"),
			crlf.indexOf("### Task 3b\r\n"),
		);
		expect(text.startsWith(task)).toBe(true);
		const ctx = text.slice(text.indexOf("# Plan context for Task 3"));
		expect(ctx).toContain("Path: docs/spec.md\n");
		expect(ctx).toContain("SPEC-BEHAVIOR-MARKER");
		expect(ctx).toContain(
			"## Global Constraints\n\n- Indent with tabs.\r\n- GC-MARKER-LAST: run the typecheck before every commit.\r\n\n## Coverage",
		);
		expect(ctx.split("\n").filter((l) => l.startsWith("|"))).toEqual(
			[...COVERAGE_HEAD, ...ROWS_3].map((l) => `${l}\r`),
		);
		expect(ctx).toContain(
			"## Plan decisions for Task 3\n\n- Task 3 uses the name `greet`. DEC-MARKER-3\r\n- All files use LF line endings. DEC-MARKER-GLOBAL\r\n",
		);
		expect(ctx).not.toContain("DEC-MARKER-5");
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
		const repo = makeRepo("old-format-plan.md");
		const { r, text } = brief(repo, "1");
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
			repo,
			"--constraints-only",
			"docs/plan.md",
		]);
		expect(gc.stdout).toBe("## Global Constraints\n\n- OLD-GC-MARKER\n\n");
	});

	it("a same-titled heading inside a task is not the plan's section", () => {
		const { r, text } = brief(makeRepo("task-coverage-plan.md"), "1");
		expect(r.status).toBe(0);
		expect(text.split("\n")[0]).toBe(
			"> Plan sections not found: Coverage, Plan decisions, Spec",
		);
		expect(text).not.toContain("## Coverage rows");
		const ctx = text.slice(text.indexOf("# Plan context for Task 1"));
		expect(ctx).not.toContain("TASK-COVERAGE-ROW");
		expect(ctx).toContain("- TC-GC-MARKER");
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

	it("a closed tilde fence keeps a task-like heading inside the task", () => {
		const tilde = plan.replace(/^```/gm, "~~~");
		expect(tilde).toContain("~~~ts\n### Task 99");
		const { r, text } = brief(planRepo(tilde), "3");
		expect(r.status).toBe(0);
		expect(text.startsWith(taskText(tilde, "3", "3b"))).toBe(true);
		expect(text).toContain('const trailing = "two spaces follow";  \n~~~\n');
	});

	const T2 = "\n### Task 2\n\nB2\n";
	it.each([
		["a closed fence indented two spaces", "  ```ts\n### Task 99\n  ```\n"],
		[
			"a longer fence around a shorter one",
			"````md\n```\n### Task 99\n```\n````\n",
		],
		["a tilde fence around backticks", "~~~\n```\n### Task 99\n~~~\n"],
		["a closing fence with trailing spaces", "```\n### Task 99\n```  \n"],
	])("%s hides its heading and ends before the next task", (_n, fence) => {
		const text = `### Task 1\n\nB1\n\n${fence}\nAFTER-FENCE\n${T2}`;
		const r = brief(planRepo(text), "1");
		expect(r.r.status).toBe(0);
		// line 1 is the notice for the sections this small plan lacks
		const rest = r.text.slice(r.text.indexOf("\n") + 1);
		expect(rest.startsWith(`${text.slice(0, text.indexOf(T2) + 1)}---\n`)).toBe(
			true,
		);
		expect(r.text).not.toContain("B2");
	});

	it.each([
		["an unclosed tilde fence", "~~~ts\nopen\n"],
		["an unclosed fence indented two spaces", "  ```ts\nopen\n"],
		["a fence closed only by a shorter one", "````\nopen\n```\n"],
		["a fence closed only by the other character", "```\nopen\n~~~\n"],
	])("%s that hides a heading is refused", (_n, fence) => {
		const { r, out } = brief(
			planRepo(`### Task 1\n\nB1\n\n${fence}${T2}`),
			"1",
		);
		expect(r.status).toBe(4);
		expect(existsSync(out)).toBe(false);
	});

	it("a same-length nested fence is refused with a hint; a longer outer fence is briefed", () => {
		const nested = (outer: string) =>
			`### Task 1\n\nB1\n\n${outer}md\n\`\`\`ts\nx\n\`\`\`\n${outer}\n\nAFTER\n${T2}`;
		const bad = brief(planRepo(nested("```")), "1");
		expect(bad.r.status).toBe(4);
		expect(bad.r.stderr).toContain("a code fence that is never closed");
		expect(bad.r.stderr).toContain(
			"a fence nested inside another needs a longer outer fence",
		);
		const good = nested("````");
		const ok = brief(planRepo(good), "1");
		expect(ok.r.status).toBe(0);
		expect(ok.text).toContain(good.slice(0, good.indexOf(T2) + 1));
		expect(ok.text).not.toContain("B2");
	});

	it.each([
		["indented four spaces", "    ```\n"],
		["a backtick info string with a backtick", "``` a`b\n"],
	])("a line %s opens no fence", (_n, line) => {
		const r = brief(planRepo(`### Task 1\n\nB1\n\n${line}${T2}`), "1");
		expect(r.r.status).toBe(0);
		expect(r.text).toContain(line);
		expect(r.text).not.toContain("B2");
	});

	it("section and spec lookups skip tilde-fenced samples", () => {
		const text = plan
			.replace(
				"**Spec:** `docs/spec.md`",
				"~~~md\n**Spec:** fake.md\n## Plan decisions\n- Task 3 FAKE-DEC\n~~~\n\n**Spec:** `docs/spec.md`",
			)
			.replace(/## Plan decisions\n\n[^]*?\n---\n/, "---\n");
		expect(text).toContain("FAKE-DEC");
		const { r, text: b } = brief(planRepo(text), "3");
		expect(r.status).toBe(0);
		expect(b.split("\n")[0]).toBe("> Plan sections not found: Plan decisions");
		expect(b).toContain("Path: docs/spec.md");
		expect(b).not.toContain("FAKE-DEC");
	});

	it("unknown task and missing task argument fail", () => {
		const repo = makeRepo();
		const { r, out } = brief(repo, "99");
		expect(r.status).toBe(3);
		expect(existsSync(out)).toBe(false);
		expect(run("task-brief", ["-C", repo, "docs/plan.md"]).status).toBe(2);
	});

	it.each([
		["the plan, unknown task", "42", "./docs/plan.md", "docs/plan.md"],
		["the plan, valid task", "3", "docs/plan.md", "docs/plan.md"],
		["the plan, absolute", "3", "ABS/docs/plan.md", "docs/plan.md"],
		["a symlink to the plan", "3", "link.md", "docs/plan.md"],
		["the spec", "3", "docs/../docs/spec.md", "docs/spec.md"],
	])(
		"refuses an OUTFILE that is %s and leaves it unchanged",
		(_name, n, outArg, input) => {
			const repo = makeRepo();
			symlinkSync("docs/plan.md", join(repo, "link.md"));
			const before = read(join(repo, input));
			const r = run("task-brief", [
				"-C",
				repo,
				"docs/plan.md",
				n,
				outArg.replace("ABS", repo),
			]);
			expect(r.status).toBe(2);
			expect(r.stderr).toMatch(/OUTFILE .* is the plan or its spec/);
			expect(read(join(repo, input))).toBe(before);
			expect(lstatSync(join(repo, "link.md")).isSymbolicLink()).toBe(true);
		},
	);

	it("a failed run never deletes an explicit OUTFILE", () => {
		const repo = makeRepo();
		const out = join(repo, "mine.md");
		writeFileSync(out, "KEEP-ME\n");
		const r = run("task-brief", ["-C", repo, "docs/plan.md", "42", out]);
		expect(r.status).toBe(3);
		expect(read(out)).toBe("KEEP-ME\n");
		// the default brief path is still cleaned of a stale brief
		const stale = brief(repo, "3").out;
		expect(existsSync(stale)).toBe(true);
		writeFileSync(join(repo, "docs/plan.md"), "# empty plan\n");
		expect(brief(repo, "3").r.status).toBe(3);
		expect(existsSync(stale)).toBe(false);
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

	// File modes do not bind root, so the spec stays readable there.
	it.skipIf(process.getuid?.() === 0).each([
		["the spec's path", "docs/spec.md"],
		["a dotted path to the spec", "./docs/../docs/spec.md"],
		["a symlink to the spec", "spec-link.md"],
	])(
		"refuses an OUTFILE that is %s when the spec cannot be read",
		(_n, outArg) => {
			const repo = makeRepo();
			const spec = join(repo, "docs/spec.md");
			symlinkSync("docs/spec.md", join(repo, "spec-link.md"));
			const before = read(spec);
			chmodSync(spec, 0o000);
			try {
				const r = run("task-brief", ["-C", repo, "docs/plan.md", "3", outArg]);
				expect(r.status).toBe(2);
				expect(r.stderr).toMatch(/OUTFILE .* is the plan or its spec/);
				// an unrelated OUTFILE still gets the path-and-labels fallback
				const ok = run("task-brief", ["-C", repo, "docs/plan.md", "3", "x.md"]);
				expect(ok.status).toBe(0);
				expect(read(join(repo, "x.md"))).toContain(
					"Spec text was not extracted for:",
				);
			} finally {
				chmodSync(spec, 0o644);
			}
			expect(read(spec)).toBe(before);
		},
	);

	it("refuses an OUTFILE at the path of a spec that does not exist", () => {
		const repo = makeRepo();
		rmSync(join(repo, "docs/spec.md"));
		for (const outArg of ["docs/spec.md", "./docs/../docs/spec.md"]) {
			const r = run("task-brief", ["-C", repo, "docs/plan.md", "3", outArg]);
			expect(r.status, outArg).toBe(2);
			expect(existsSync(join(repo, "docs/spec.md"))).toBe(false);
		}
	});

	it("--spec-path prints every path the Spec line may mean, or nothing", () => {
		const repo = makeRepo();
		const spec = (r: string) =>
			run("task-brief", ["-C", r, "--spec-path", "docs/plan.md"]);
		const all = {
			status: 0,
			// repo-root-relative, plan-directory-relative, as written
			stdout: `${join(repo, "docs/spec.md")}\ndocs/docs/spec.md\ndocs/spec.md\n`,
			stderr: "",
		};
		expect(spec(repo)).toEqual(all);
		// a Spec line whose file is missing still names its paths
		rmSync(join(repo, "docs/spec.md"));
		expect(spec(repo)).toEqual(all);
		// a plan with no Spec line
		expect(spec(makeRepo("old-format-plan.md"))).toEqual({
			status: 0,
			stdout: "",
			stderr: "",
		});
		const usage = run("task-brief", ["-C", repo, "--spec-path"]);
		expect(usage.status).toBe(2);
		expect(usage.stderr).toContain("--spec-path PLAN_FILE");
	});
});

describe("task-brief coverage matching", () => {
	const repo = planRepo(read(join(fixtures, "task-column-forms-plan.md")));
	const reqs = (text: string) =>
		text
			.slice(text.indexOf("## Coverage rows for Task"))
			.split("\n")
			.filter((l) => l.startsWith("| R-"))
			.map((l) => l.split("|")[1]!.trim());

	it.each([
		"R-BARE",
		"R-WORD",
		"R-RANGE",
		"R-LIST",
		"R-BOLD",
		"R-BARE-LIST",
		"R-TICK",
		"R-UNDER",
		"R-BOLD-BARE",
	])("coverage rows match each allowed form of the Task column (%s)", (req) =>
		expect(reqs(brief(repo, "3").text)).toContain(req),
	);
	it("task 3 gets exactly its nine rows, in table order", () => {
		expect(reqs(brief(repo, "3").text)).toEqual([
			"R-BARE",
			"R-WORD",
			"R-RANGE",
			"R-LIST",
			"R-BOLD",
			"R-BARE-LIST",
			"R-TICK",
			"R-UNDER",
			"R-BOLD-BARE",
		]);
	});
	it("tasks 30, 3b, 5 and 2 get only their own rows", () => {
		expect(reqs(brief(repo, "30").text)).toEqual(["R-THIRTY", "R-THIRTY-WORD"]);
		expect(reqs(brief(repo, "3b").text)).toEqual([
			"R-THREE-B",
			"R-BARE-THREE-B",
		]);
		expect(reqs(brief(repo, "5").text)).toEqual([
			"R-LIST",
			"R-BARE-LIST",
			"R-FIVE",
		]);
		expect(reqs(brief(repo, "2").text)).toEqual(["R-RANGE"]);
	});
});

describe("task-brief empty-coverage warning", () => {
	const WARNING =
		"WARNING: the plan has a Coverage table, but no row names Task 7. Find this task's rows by hand, or record in the ledger that it has none.";
	const fixturePlan = read(join(fixtures, "task-column-forms-plan.md"));

	it("a task no coverage row names gets the same warning on both channels", () => {
		const { r, text } = brief(planRepo(fixturePlan), "7");
		expect(r.status).toBe(0);
		expect(r.stderr.split("\n").filter((l) => l !== "")).toEqual([WARNING]);
		expect(text.split("\n")[0]).toBe(WARNING);
		expect(text.split("\n")[1]).toBe("### Task 7");
	});
	it("--context-only puts the same warning first and on stderr", () => {
		const r = run("task-brief", [
			"-C",
			planRepo(fixturePlan),
			"--context-only",
			"docs/plan.md",
			"7",
		]);
		expect(r.status).toBe(0);
		expect(r.stderr.split("\n").filter((l) => l !== "")).toEqual([WARNING]);
		expect(r.stdout.split("\n")[0]).toBe(WARNING);
	});
	it("a task with rows gets no warning", () => {
		const { r, text } = brief(planRepo(fixturePlan), "3");
		expect(r.stderr).toBe("");
		expect(text).not.toContain("WARNING:");
	});
	it("a plan with no Coverage section gets the notice and no warning", () => {
		const repo = makeRepo("old-format-plan.md");
		const { r, text } = brief(repo, "1");
		expect(r.stderr).toBe("");
		expect(text.split("\n")[0]).toMatch(/^> Plan sections not found: /);
		expect(text).not.toContain("WARNING:");
	});
	it("the warning comes before the sections-not-found notice", () => {
		const plan = fixturePlan.replace(
			/## Plan decisions\n\n.*\n\n---\n/,
			"---\n",
		);
		expect(plan).not.toContain("## Plan decisions");
		const lines = brief(planRepo(plan), "7").text.split("\n");
		expect(lines[0]).toBe(WARNING);
		expect(lines[1]).toMatch(/^> Plan sections not found: Plan decisions$/);
	});
});

describe("task-brief Coverage table forms", () => {
	const fixturePlan = read(join(fixtures, "task-column-forms-plan.md"));
	const WARNING_7 =
		"WARNING: the plan has a Coverage table, but no row names Task 7. Find this task's rows by hand, or record in the ledger that it has none.";
	/** The fixture with the optional outer pipes of every table line removed. */
	const bare = fixturePlan.replace(/^\| (.*) \|$/gm, "$1");
	const reqs = (text: string) =>
		text
			.slice(text.indexOf("## Coverage rows for Task"))
			.split("\n")
			.filter((l) => /^\|? ?R-/.test(l))
			.map((l) => l.replace(/^\| /, "").split("|")[0]!.trim());

	it("a table without outer pipes gives task 3 its rows", () => {
		expect(bare).toContain(
			"\nRequirement | Task | Test | Rejects\n--- | --- | --- | ---\n",
		);
		const { r, text } = brief(planRepo(bare), "3");
		expect(r.stderr).toBe("");
		expect(text).toContain(
			"Requirement | Task | Test | Rejects\n--- | --- | --- | ---\nR-BARE | 3 | t | r\n",
		);
		expect(reqs(text)).toEqual([
			"R-BARE",
			"R-WORD",
			"R-RANGE",
			"R-LIST",
			"R-BOLD",
			"R-BARE-LIST",
			"R-TICK",
			"R-UNDER",
			"R-BOLD-BARE",
		]);
	});

	it("a table without outer pipes still warns a task no row names", () => {
		const { r, text } = brief(planRepo(bare), "7");
		expect(r.status).toBe(0);
		expect(r.stderr.split("\n").filter((l) => l !== "")).toEqual([WARNING_7]);
		expect(text.split("\n")[0]).toBe(WARNING_7);
	});

	it.each([
		["a blank line", "\n\n"],
		["no blank line", "\n"],
	])(
		"a prose line with a pipe above the table is not the table (%s)",
		(_, gap) => {
			const plan = fixturePlan.replace(
				"## Coverage\n\n",
				`## Coverage\n\nRows read \`Task 3 | Task 5\` when a row has two tasks.${gap}`,
			);
			expect(plan).toContain("Task 5` when a row has two tasks.");
			expect(reqs(brief(planRepo(plan), "3").text)).toHaveLength(9);
			const seven = brief(planRepo(plan), "7");
			expect(seven.text.split("\n")[0]).toBe(WARNING_7);
		},
	);

	it("a prose line with a pipe over a horizontal rule is not a table", () => {
		const plan = fixturePlan.replace(
			/## Coverage\n\n[\s\S]*?\n\n## Plan decisions/,
			"## Coverage\n\nSee a | b below.\n---\n\n## Plan decisions",
		);
		const { r, text } = brief(planRepo(plan), "7");
		expect(r.stderr).toBe("");
		expect(text).not.toContain("WARNING:");
	});
});

describe("task-brief with unusual paths", () => {
	/** A repo with a copy of the fixture plan at `name`. */
	function namedPlan(name: string, at?: string) {
		const repo = makeRepo(undefined, at);
		const path = join(repo, name);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, read(join(repo, "docs/plan.md")));
		return { repo, path, before: read(path) };
	}

	it.each([
		["a newline in the file name", "a\nb.md"],
		["a newline in a directory name", "docs/x\ny/plan.md"],
		["a backslash in the file name", "docs/a\\b.md"],
		["a leading dash in the file name", "-p.md"],
		["an awk assignment shape", "a=b.md"],
	])("refuses OUTFILE = the plan with %s and keeps its bytes", (_n, name) => {
		const { repo, path, before } = namedPlan(name);
		const r = run("task-brief", ["-C", repo, name, "3", name]);
		expect(r.status).toBe(2);
		expect(r.stderr).toMatch(/OUTFILE [^]* is the plan or its spec/);
		// the guard review-package asks answers the same, path whole
		const own = (out: string, ...extra: string[]) =>
			run("task-brief", ["-C", repo, "--is-input", name, out, ...extra]).status;
		expect(own(name)).toBe(0);
		expect(own("other.md")).toBe(1);
		// an extra INPUT path, compared whole (here by its normalised path)
		expect(own(`${name}.out`, "x", `./${name}.out`)).toBe(0);
		expect(read(path)).toBe(before);
	});

	it.each([
		["a backslash in the file name", "docs/a\\b.md"],
		["a leading dash in the file name", "-p.md"],
		["an awk assignment shape", "a=b.md"],
	])("briefs a plan with %s", (_n, name) => {
		const { repo } = namedPlan(name);
		const r = run("task-brief", ["-C", repo, name, "3", "out.md"]);
		expect(r.status, r.stderr).toBe(0);
		expect(read(join(repo, "out.md"))).toContain("BODY-MARKER-3");
	});

	it("refuses OUTFILE = the spec when the repo path holds a newline", () => {
		const parent = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-nl-")));
		const { repo } = namedPlan("docs/plan.md", join(parent, "r\ns"));
		mkdirSync(join(repo, "sub"));
		const spec = join(repo, "docs/spec.md");
		const before = read(spec);
		const r = run("task-brief", [
			"-C",
			join(repo, "sub"),
			"../docs/plan.md",
			"3",
			"../docs/spec.md",
		]);
		expect(r.status).toBe(2);
		expect(read(spec)).toBe(before);
		// --spec-path cannot carry such a path in its line list
		const s = run("task-brief", ["-C", repo, "--spec-path", "docs/plan.md"]);
		expect(s.status).toBe(2);
		expect(s.stderr).toContain("newline");
		// the default brief path goes through workspace, which refuses it
		const w = run("task-brief", ["-C", repo, "docs/plan.md", "3"]);
		expect(w.status).toBe(2);
		expect(w.stderr).toContain("paths containing a newline are not supported");
	});
});
