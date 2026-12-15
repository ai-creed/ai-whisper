import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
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

export function makeRepo(
	planFixture = "new-format-plan.md",
	at?: string,
): string {
	let repo: string;
	if (at === undefined) {
		repo = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-")));
	} else {
		mkdirSync(at, { recursive: true });
		repo = realpathSync(at);
	}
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
	input?: string,
	timeout?: number,
	env?: Record<string, string>,
): { status: number; stdout: string; stderr: string } {
	const r = spawnSync("bash", [join(scriptsDir, script), ...args], {
		cwd,
		input,
		encoding: "utf8",
		timeout,
		env: env === undefined ? undefined : { ...process.env, ...env },
	});
	return {
		status: r.status ?? -1,
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? "",
	};
}

// Ledger first-line spellings of the plan path, shared by the workspace and
// review-package tests. ABS is the physical absolute path, LOGICAL the same
// path without the /private prefix macOS temp directories resolve through,
// HOME a ~/ spelling.
const OWN_SPELLINGS = [
	"docs/plan.md",
	"./docs/plan.md",
	"`docs/plan.md`",
	'"docs/plan.md"',
	"[docs/plan.md](docs/plan.md)",
	"docs/plan.md (spec: docs/spec.md)",
	"../docs/plan.md",
	"ABS",
	"LOGICAL",
	"HOME",
];
const FOREIGN_SPELLINGS = [
	"other/plan.md",
	"docs/plan2.md",
	"xdocs/plan.md",
	"/elsewhere/docs/plan2.md",
];
const LEDGER_TITLE = "# Plan-execution ledger — plan: ";
function spell(repo: string, s: string): string {
	const abs = join(repo, "docs/plan.md");
	if (s === "ABS") return abs;
	if (s === "LOGICAL") return abs.replace(/^\/private\//, "/");
	if (s === "HOME") return `~/${relative(homedir(), abs)}`;
	return s;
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

	/** A repo whose plan already has a workspace holding a ledger with the given title line. */
	function ledgerRepo(title: (repo: string) => string) {
		const repo = makeRepo();
		mkdirSync(join(repo, "sub/docs"), { recursive: true });
		writeFileSync(join(repo, "sub/docs/plan.md"), "# a different file\n");
		const ws = run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim();
		const ledger = `${title(repo)}\nTask 1: complete\n`;
		writeFileSync(join(ws, "progress.md"), ledger);
		return { repo, ws, ledger, base: join(ws, "..") };
	}

	it.each(OWN_SPELLINGS)(
		"a ledger naming the plan as %s keeps its workspace",
		(s) => {
			const { repo, ws, ledger, base } = ledgerRepo(
				(r) => LEDGER_TITLE + spell(r, s),
			);
			for (const [cwd, planArg] of [
				[repo, "docs/plan.md"],
				[join(repo, "sub"), "../docs/plan.md"],
			]) {
				const r = run("workspace", ["-C", cwd, planArg]);
				expect(r.stdout.trim(), `${s} from ${cwd}`).toBe(ws);
				expect(r.stderr).toBe("");
			}
			const owner = run("workspace", [
				"-C",
				repo,
				"--ledger-owner",
				"docs/plan.md",
				join(ws, "progress.md"),
			]);
			expect(owner.status).toBe(0);
			expect(owner.stdout).toBe("own\n");
			expect(readdirSync(base).sort()).toEqual([".gitignore", "plan"]);
			expect(read(join(ws, "progress.md"))).toBe(ledger);
		},
	);

	it.each(FOREIGN_SPELLINGS)(
		"a ledger naming another plan (%s) is skipped with a stderr line",
		(s) => {
			const { repo, ws, ledger, base } = ledgerRepo(() => LEDGER_TITLE + s);
			const r = run("workspace", ["-C", repo, "docs/plan.md"]);
			expect(r.status).toBe(0);
			expect(r.stdout.trim()).toBe(join(base, "plan-docs"));
			expect(r.stderr).toBe(
				`workspace: skipping ${ws}: its ledger names another plan (${s})\n`,
			);
			const owner = run("workspace", [
				"-C",
				repo,
				"--ledger-owner",
				"docs/plan.md",
				join(ws, "progress.md"),
			]);
			expect(owner.stdout).toBe(`foreign ${s}\n`);
			expect(read(join(ws, "progress.md"))).toBe(ledger);
		},
	);

	it("an unparseable ledger is kept under a matching marker, taken without one", () => {
		const { repo, ws, ledger } = ledgerRepo(() => "progress notes");
		expect(run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim()).toBe(
			ws,
		);
		expect(
			run("workspace", [
				"-C",
				repo,
				"--ledger-owner",
				"docs/plan.md",
				join(ws, "progress.md"),
			]).stdout,
		).toBe("none\n");
		rmSync(join(ws, "plan-path"));
		const r = run("workspace", ["-C", repo, "docs/plan.md"]);
		expect(r.stdout.trim()).toBe(join(ws, "..", "plan-docs"));
		expect(r.stderr).toBe(
			`workspace: skipping ${ws}: it has no plan-path marker and its ledger names no plan\n`,
		);
		expect(readdirSync(ws)).toEqual(["progress.md"]);
		expect(read(join(ws, "progress.md"))).toBe(ledger);
		const usage = run("workspace", [
			"-C",
			repo,
			"--ledger-owner",
			"docs/plan.md",
		]);
		expect(usage.status).toBe(2);
		expect(usage.stderr).toContain("--ledger-owner PLAN_FILE LEDGER_FILE");
	});

	it("stops with one message when every workspace name is taken", () => {
		const repo = makeRepo();
		const base = join(repo, ".ai-whisper", "plan-execution");
		const names = ["plan", "plan-docs"];
		for (let n = 2; n <= 99; n++) names.push(`plan-docs-${n}`);
		for (const name of names) {
			mkdirSync(join(base, name), { recursive: true });
			writeFileSync(join(base, name, "plan-path"), "elsewhere/plan.md\n");
		}
		const r = run(
			"workspace",
			["-C", repo, "docs/plan.md"],
			undefined,
			undefined,
			5000,
		);
		expect(r.status).toBe(1);
		expect(r.stderr.trim()).toBe(
			`workspace: no free workspace name for docs/plan.md under ${base}`,
		);
		expect(existsSync(join(base, "plan-docs-100"))).toBe(false);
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
/** A repo whose docs/plan.md holds the given text. */
function planRepo(text: string): string {
	const repo = makeRepo();
	writeFileSync(join(repo, "docs/plan.md"), text);
	return repo;
}

describe("workspace ledger ownership", () => {
	const GATE = "Final: gate red — x — y — LEDGER-GATE";
	// Other plan files that sit next to docs/plan.md in every case's repo.
	const OTHERS = ["old/docs/plan.md", "sub/docs/plan.md", "plan.md"];
	type Case = {
		plan?: string; // repo-relative plan path, default docs/plan.md
		at?: (parent: string) => string; // where the repo goes
		title: (repo: string) => string; // the ledger's whole first line
		cwd?: (repo: string) => [string, string]; // -C dir and plan argument
		env?: (repo: string) => Record<string, string>;
		others?: string[]; // other plan files, default OTHERS
	};
	/** A repo with the case's plan and its workspace, holding a ledger and (optionally) a marker. */
	function setup(c: Case, marker: boolean) {
		const parent = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-own-")));
		const repo = makeRepo(undefined, c.at?.(parent) ?? join(parent, "repo"));
		const plan = c.plan ?? "docs/plan.md";
		for (const f of [...(c.others ?? OTHERS), plan]) {
			if (f === "docs/plan.md") continue;
			mkdirSync(join(repo, f, ".."), { recursive: true });
			writeFileSync(join(repo, f), `# a plan at ${f}\n`);
		}
		git(repo, "add", "-A");
		git(repo, "commit", "-q", "-m", "plans");
		const base = git(repo, "rev-parse", "HEAD").trim();
		git(repo, "commit", "-q", "--allow-empty", "-m", "task");
		const slug = plan.slice(plan.lastIndexOf("/") + 1).replace(/\.md$/, "");
		const ws = join(repo, ".ai-whisper", "plan-execution", slug);
		mkdirSync(ws, { recursive: true });
		if (marker) writeFileSync(join(ws, "plan-path"), `${plan}\n`);
		writeFileSync(join(ws, "progress.md"), `${c.title(repo)}\n${GATE}\n`);
		const snapshot = () =>
			readdirSync(ws)
				.sort()
				.map((f) => [f, read(join(ws, f))]);
		const [cwd, planArg] = c.cwd?.(repo) ?? [repo, plan];
		const env = c.env?.(repo);
		const call = (script: string, args: string[]) =>
			run(script, ["-C", cwd, ...args], undefined, undefined, 10000, env);
		return {
			repo,
			plan,
			planArg,
			base,
			ws,
			snapshot,
			before: snapshot(),
			call,
		};
	}
	const title = (p: string) => `# Plan-execution ledger — plan: ${p}`;
	const named = (p: string): Case => ({ title: () => title(p) });

	const FOREIGN: [string, Case][] = [
		["old/docs/plan.md", named("old/docs/plan.md")],
		["sub/docs/plan.md", named("sub/docs/plan.md")],
		["../../old/docs/plan.md", named("../../old/docs/plan.md")],
		["/elsewhere/docs/plan.md", named("/elsewhere/docs/plan.md")],
		["plan.md (a different file)", named("plan.md")],
		[
			"docs/plan.md, for plan old/docs/plan.md",
			{
				plan: "old/docs/plan.md",
				title: () => title("docs/plan.md"),
			},
		],
		[
			"a gone absolute path ending in the plan",
			{
				title: (repo) =>
					title(`/gone/elsewhere/${repo.split("/").pop()}/docs/plan.md`),
			},
		],
		[
			"a bare file name that exists nowhere",
			{
				plan: "docs/x/plan.md",
				title: () => title("plan.md"),
				others: [],
			},
		],
	];
	const OWN: [string, Case][] = [
		["docs/plan.md", named("docs/plan.md")],
		[
			"../docs/plan.md from a subdirectory",
			{
				title: () => title("../docs/plan.md"),
				cwd: (repo) => [join(repo, "sub"), "../docs/plan.md"],
			},
		],
		[
			"docs/plan.md from a subdirectory with its own docs/",
			{
				title: () => title("docs/plan.md"),
				cwd: (repo) => [join(repo, "sub"), "../docs/plan.md"],
			},
		],
		[
			"~/ with HOME at the repo's parent",
			{
				title: (repo) => title(`~/${repo.split("/").pop()}/docs/plan.md`),
				env: (repo) => ({ HOME: join(repo, "..") }),
			},
		],
		['"docs/plan.md"', named('"docs/plan.md"')],
		["`docs/plan.md`", named("`docs/plan.md`")],
		["[docs/plan.md](docs/plan.md)", named("[docs/plan.md](docs/plan.md)")],
		[
			"docs/plan.md (spec: docs/spec.md)",
			named("docs/plan.md (spec: docs/spec.md)"),
		],
		[
			"the physical absolute path",
			{ title: (repo) => title(join(repo, "docs/plan.md")) },
		],
		[
			"the path through a symlink to the repo",
			{
				title: (repo) => {
					const link = join(repo, "..", "link");
					symlinkSync(repo, link);
					return title(join(link, "docs/plan.md"));
				},
			},
		],
		[
			"a directory name with a space",
			{
				plan: "docs/my dir/plan.md",
				title: () => title("docs/my dir/plan.md"),
			},
		],
		[
			"a file name with a space",
			{
				plan: "docs/my plan.md",
				title: () => title("docs/my plan.md"),
			},
		],
		[
			"an unquoted absolute path through a repo path with a space",
			{
				at: (p) => join(p, "my repo"),
				title: (repo) => title(join(repo, "docs/plan.md")),
			},
		],
		[
			"plan[1].md",
			{ plan: "docs/plan[1].md", title: () => title("docs/plan[1].md") },
		],
		["a+b.md", { plan: "docs/a+b.md", title: () => title("docs/a+b.md") }],
		[
			"an older title wording",
			{
				title: () => "# Plan execution ledger - plan: docs/plan.md",
			},
		],
		[
			"a trailing carriage return",
			{ title: () => `${title("docs/plan.md")}\r` },
		],
		[
			"a path from the repo's parent that exists nowhere (rule 5)",
			{
				title: (repo) => title(`${repo.split("/").pop()}/docs/plan.md`),
			},
		],
	];

	for (const marker of [true, false]) {
		const m = marker ? "with a matching marker" : "with no marker";
		it.each(FOREIGN)(`a ledger naming %s is foreign (${m})`, (_n, c) => {
			const t = setup(c, marker);
			const r = t.call("workspace", [t.planArg]);
			expect(r.status).toBe(0);
			expect(r.stdout.trim()).not.toBe(t.ws);
			expect(r.stderr).toMatch(
				new RegExp(
					`^workspace: skipping ${t.ws.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: its ledger names another plan \\(.*\\)\\n$`,
				),
			);
			expect(t.snapshot()).toEqual(t.before);
			expect(
				t.call("workspace", [
					"--ledger-owner",
					t.planArg,
					join(t.ws, "progress.md"),
				]).stdout,
			).toMatch(/^foreign /);
			expect(t.call("run-check", [t.planArg, "final", "true"]).status).toBe(0);
			const p = t.call("review-package", [
				"--checks",
				"final",
				t.planArg,
				t.base,
				"HEAD",
			]);
			expect(p.status).toBe(0);
			expect(read(pkgPath(p.stdout))).not.toContain("LEDGER-GATE");
			expect(t.snapshot()).toEqual(t.before);
		});
		it.each(OWN)(
			`a ledger naming the plan as %s is its own (${m})`,
			(_n, c) => {
				const t = setup(c, marker);
				const r = t.call("workspace", [t.planArg]);
				expect(r.stdout.trim()).toBe(t.ws);
				expect(r.stderr).toBe("");
				expect(readdirSync(join(t.ws, "..")).sort()).toEqual(
					[".gitignore", t.ws.split("/").pop()].sort(),
				);
				expect(
					t.call("workspace", [
						"--ledger-owner",
						t.planArg,
						join(t.ws, "progress.md"),
					]).stdout,
				).toBe("own\n");
				expect(t.call("run-check", [t.planArg, "final", "true"]).status).toBe(
					0,
				);
				const p = t.call("review-package", [
					"--checks",
					"final",
					t.planArg,
					t.base,
					"HEAD",
				]);
				expect(read(pkgPath(p.stdout))).toContain(`\n${GATE}\n`);
			},
		);
	}
});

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

	it("--spec-path prints the resolved spec file, or nothing", () => {
		const repo = makeRepo();
		const spec = (r: string) =>
			run("task-brief", ["-C", r, "--spec-path", "docs/plan.md"]);
		expect(spec(repo)).toEqual({
			status: 0,
			stdout: `${join(repo, "docs/spec.md")}\n`,
			stderr: "",
		});
		// a Spec line whose file is missing, and a plan with no Spec line
		rmSync(join(repo, "docs/spec.md"));
		expect(spec(repo)).toEqual({ status: 0, stdout: "", stderr: "" });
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

/** A repo with one task commit on top of the base; returns the pieces the tests need. */
function taskRepo(planFixture?: string) {
	const repo = makeRepo(planFixture);
	const base = git(repo, "rev-parse", "HEAD").trim();
	writeFileSync(join(repo, "a.txt"), "DIFF-MARKER-ONE\n");
	git(repo, "add", "a.txt");
	git(repo, "commit", "-m", "first task commit");
	writeFileSync(join(repo, "b.txt"), "DIFF-MARKER-TWO\n");
	git(repo, "add", "b.txt");
	git(repo, "commit", "-m", "second task commit");
	const ws = run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim();
	return { repo, base, ws };
}
function pkgPath(out: string): string {
	return /^wrote (.+): \d+ commit/.exec(out)?.[1] ?? "";
}

describe("run-check script", () => {
	it("run-check appends output and exit code", () => {
		const { repo, ws } = taskRepo();
		const ok = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"echo CHECK-ONE",
		]);
		expect(ok.status).toBe(0);
		const bad = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"echo CHECK-TWO >&2; exit 7",
		]);
		expect(bad.status).toBe(7);
		expect(bad.stdout).toContain("check exit 7: echo CHECK-TWO >&2; exit 7");
		expect(read(join(ws, "task-3-checks.log"))).toBe(
			"=== check: echo CHECK-ONE ===\nCHECK-ONE\n=== exit: 0 ===\n" +
				"=== check: echo CHECK-TWO >&2; exit 7 ===\nCHECK-TWO\n=== exit: 7 ===\n",
		);
	});

	it("labels pick the log file and a bad label is refused", () => {
		const { repo, ws } = taskRepo();
		for (const label of ["baseline", "final", "fix"]) {
			expect(
				run("run-check", ["-C", repo, "docs/plan.md", label, "true"]).status,
			).toBe(0);
			expect(existsSync(join(ws, `${label}-checks.log`))).toBe(true);
		}
		expect(
			run("run-check", ["-C", repo, "docs/plan.md", "nonsense", "true"]).status,
		).toBe(125);
		expect(existsSync(join(ws, "nonsense-checks.log"))).toBe(false);
		expect(run("run-check", ["-C", repo, "docs/plan.md", "3"]).status).toBe(
			125,
		);
	});

	it("an interrupted run leaves its check line with no exit line", () => {
		const { repo, ws } = taskRepo();
		const log = join(ws, "task-3-checks.log");
		// The command kills the run-check process that started it, partway.
		const cut = "echo PARTIAL-OUT; kill -TERM $PPID; sleep 5";
		const r = run("run-check", ["-C", repo, "docs/plan.md", "3", cut]);
		expect(r.status).not.toBe(0);
		expect(read(log)).toBe(`=== check: ${cut} ===\n`);
		expect(
			run("run-check", ["-C", repo, "docs/plan.md", "3", "echo AGAIN"]).status,
		).toBe(0);
		expect(read(log)).toBe(
			`=== check: ${cut} ===\n` +
				"=== check: echo AGAIN ===\nAGAIN\n=== exit: 0 ===\n",
		);
	});

	it("the command reads end-of-file from stdin", () => {
		const { repo, ws } = taskRepo();
		const r = run(
			"run-check",
			["-C", repo, "docs/plan.md", "3", "cat; echo READ-DONE"],
			undefined,
			"STDIN-LEAK\n",
		);
		expect(r.status).toBe(0);
		expect(read(join(ws, "task-3-checks.log"))).toBe(
			"=== check: cat; echo READ-DONE ===\nREAD-DONE\n=== exit: 0 ===\n",
		);
	});

	it("a workspace that cannot be created is one prompt setup error", () => {
		const repo = makeRepo();
		const base = git(repo, "rev-parse", "HEAD").trim();
		git(repo, "commit", "-q", "--allow-empty", "-m", "task");
		writeFileSync(join(repo, ".ai-whisper"), "a file, not a directory\n");
		const started = Date.now();
		const calls: [string, string[], number][] = [
			["workspace", ["docs/plan.md"], 1],
			["run-check", ["docs/plan.md", "final", "touch RAN"], 125],
			["task-brief", ["docs/plan.md", "3"], 2],
			["review-package", ["docs/plan.md", base, "HEAD"], 2],
		];
		for (const [script, args, code] of calls) {
			const r = run(script, ["-C", repo, ...args], undefined, undefined, 3000);
			expect(r.status, script).toBe(code);
			expect(r.stderr, script).toContain(
				"workspace: cannot create the workspace directory",
			);
			expect(r.stderr.trim().split("\n").length, script).toBeLessThanOrEqual(2);
		}
		expect(Date.now() - started).toBeLessThan(8000);
		expect(existsSync(join(repo, "RAN"))).toBe(false);
	});

	it("a log that cannot be written is a setup error, before or after the command", () => {
		const { repo, ws } = taskRepo();
		const log = join(ws, "task-3-checks.log");
		mkdirSync(log);
		const before = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			"touch RAN",
		]);
		expect(before.status).toBe(125);
		expect(before.stderr).toContain("run-check:");
		expect(existsSync(join(repo, "RAN"))).toBe(false);
		rmSync(log, { recursive: true });
		// the command runs and exits 0, but its result cannot be appended
		const after = run("run-check", [
			"-C",
			repo,
			"docs/plan.md",
			"3",
			`rm -f '${log}'; mkdir '${log}'; touch RAN`,
		]);
		expect(after.status).toBe(125);
		expect(after.stderr).toMatch(/run-check: .*exited 0.*not saved/);
		expect(existsSync(join(repo, "RAN"))).toBe(true);
	});

	// File modes do not bind root, so the workspace stays writable there.
	it.skipIf(process.getuid?.() === 0)(
		"a workspace with no room for a temporary file is a setup error",
		() => {
			const { repo, ws } = taskRepo();
			chmodSync(ws, 0o555);
			try {
				const r = run("run-check", [
					"-C",
					repo,
					"docs/plan.md",
					"3",
					"touch RAN",
				]);
				expect(r.status).toBe(125);
				expect(existsSync(join(repo, "RAN"))).toBe(false);
			} finally {
				chmodSync(ws, 0o755);
			}
		},
	);
});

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
		git(repo, "commit", "-m", "side");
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
			const base = git(repo, "rev-parse", "HEAD").trim();
			git(repo, "commit", "-q", "--allow-empty", "-m", "task");
			const taken = join(repo, ".ai-whisper", "plan-execution", "plan");
			mkdirSync(taken, { recursive: true });
			if (marker !== null) writeFileSync(join(taken, "plan-path"), marker);
			const foreign =
				"# Plan-execution ledger — plan: other/plan.md\nFinal: gate red — x — y — FOREIGN-EXEMPTION\n";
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
				base,
				"HEAD",
			]);
			expect(r.status).toBe(0);
			expect(read(pkgPath(r.stdout))).not.toContain("FOREIGN-EXEMPTION");
			expect(read(join(taken, "progress.md"))).toBe(foreign);
			expect(readdirSync(taken).sort()).toEqual(
				marker === null ? ["progress.md"] : ["plan-path", "progress.md"],
			);
		},
	);

	it.each(["docs/plan.md", "./docs/plan.md", "`docs/plan.md`", "ABS"])(
		"a ledger naming this plan as %s keeps its workspace",
		(named) => {
			const repo = makeRepo();
			const ws = run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim();
			const title = named.replace("ABS", join(repo, "docs/plan.md"));
			writeFileSync(
				join(ws, "progress.md"),
				`# Plan-execution ledger — plan: ${title}\r\n`,
			);
			expect(run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim()).toBe(
				ws,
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

	it.each([
		...OWN_SPELLINGS.map((s) => [s, true] as const),
		...FOREIGN_SPELLINGS.map((s) => [s, false] as const),
	])(
		"a ledger titled with %s: its gate lines reach the final package = %s",
		(s, own) => {
			const { repo, base, ws } = taskRepo();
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
				base,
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
