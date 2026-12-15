import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	FOREIGN_SPELLINGS,
	git,
	LEDGER_TITLE,
	makeRepo,
	OWN_SPELLINGS,
	pkgPath,
	read,
	run,
	spell,
	workspaceOf,
} from "./helpers/plan-execution.ts";

describe("workspace script", () => {
	it("creates the workspace and keeps git status clean", () => {
		const repo = makeRepo();
		writeFileSync(join(repo, ".gitignore"), "node_modules\n");
		git(repo, "add", ".gitignore");
		git(repo, "commit", "-q", "-m", "ignore");
		const r = run("workspace", ["-C", repo, "docs/plan.md"]);
		expect(r.status).toBe(0);
		const dir = join(repo, ".ai-whisper", "plan-execution", "plan");
		expect(r.stdout.trim()).toBe(dir);
		expect(existsSync(dir)).toBe(true);
		expect(read(join(dir, "plan-path"))).toBe("docs/plan.md\n");
		writeFileSync(join(dir, "progress.md"), "x\n");
		expect(git(repo, "status", "--porcelain")).toBe("");
		expect(read(join(repo, ".gitignore"))).toBe("node_modules\n");
	});

	it("leaves an existing ignore file alone", () => {
		const repo = makeRepo();
		const base = join(repo, ".ai-whisper", "plan-execution");
		mkdirSync(base, { recursive: true });
		writeFileSync(join(base, ".gitignore"), "*\n!keep\n");
		expect(run("workspace", ["-C", repo, "docs/plan.md"]).status).toBe(0);
		expect(read(join(base, ".gitignore"))).toBe("*\n!keep\n");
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
		const repo = makeRepo(undefined, undefined, {
			"sub/docs/plan.md": "# a different file\n",
		});
		const ws = workspaceOf(repo);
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
			const from: [string, string][] = [
				[repo, "docs/plan.md"],
				[join(repo, "sub"), "../docs/plan.md"],
			];
			for (const [cwd, planArg] of from) {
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

	it.each(["docs/plan.md", "./docs/plan.md", "`docs/plan.md`", "ABS"])(
		"a CRLF ledger naming this plan as %s keeps its workspace",
		(named) => {
			const repo = makeRepo();
			const ws = workspaceOf(repo);
			const title = named.replace("ABS", join(repo, "docs/plan.md"));
			writeFileSync(join(ws, "progress.md"), `${LEDGER_TITLE}${title}\r\n`);
			expect(run("workspace", ["-C", repo, "docs/plan.md"]).stdout.trim()).toBe(
				ws,
			);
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

describe("workspace ledger ownership", () => {
	const GATE = "Final: gate red — x — y — LEDGER-GATE";
	// Other plan files that sit next to docs/plan.md in every case's repo.
	const OTHERS = ["old/docs/plan.md", "sub/docs/plan.md", "plan.md"];
	type Case = {
		plan?: string; // repo-relative plan path, default docs/plan.md
		at?: (parent: string) => string; // where the repo goes
		title: (repo: string) => string; // the ledger's whole first line
		cwd?: (repo: string) => [string, string]; // -C dir and plan argument
		env?: (repo: string) => Record<string, string | undefined>;
		others?: string[]; // other plan files, default OTHERS
		pkg?: boolean; // also run the review-package leg for an own case
		marker?: boolean; // run only with (true) or without (false) a marker
	};
	const when = (cases: [string, Case][], marker: boolean) =>
		cases.filter(([, c]) => c.marker === undefined || c.marker === marker);
	/** A repo with the case's plan and its workspace, holding a ledger and (optionally) a marker. */
	function setup(c: Case, marker: boolean) {
		const parent = realpathSync(mkdtempSync(join(tmpdir(), "aiw-pe-own-")));
		const plan = c.plan ?? "docs/plan.md";
		const extra: Record<string, string> = {};
		for (const f of [...(c.others ?? OTHERS), plan]) {
			if (f !== "docs/plan.md") extra[f] = `# a plan at ${f}\n`;
		}
		const repo = makeRepo(
			undefined,
			c.at?.(parent) ?? join(parent, "repo"),
			extra,
		);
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
		/** run-check, then a final package over one new commit; returns its text. */
		const pkg = () => {
			git(repo, "commit", "-q", "--allow-empty", "-m", "task");
			expect(call("run-check", [planArg, "final", "true"]).status).toBe(0);
			const p = call("review-package", [
				"--checks",
				"final",
				planArg,
				"HEAD~1",
				"HEAD",
			]);
			expect(p.status).toBe(0);
			return read(pkgPath(p.stdout));
		};
		return { repo, planArg, ws, snapshot, before: snapshot(), call, pkg };
	}
	const title = (p: string) => `# Plan-execution ledger — plan: ${p}`;
	const named = (p: string): Case => ({ title: () => title(p) });
	const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	/** A repo at parent/repo, with another docs/plan.md in parent, outside it. */
	const outsideDocsPlan = (parent: string) => {
		mkdirSync(join(parent, "docs"));
		writeFileSync(join(parent, "docs/plan.md"), "# outside the repo\n");
		return join(parent, "repo");
	};

	const FOREIGN: [string, Case][] = [
		["old/docs/plan.md", named("old/docs/plan.md")],
		["sub/docs/plan.md", named("sub/docs/plan.md")],
		["../../old/docs/plan.md", named("../../old/docs/plan.md")],
		["/elsewhere/docs/plan.md", named("/elsewhere/docs/plan.md")],
		["plan.md (a different file)", named("plan.md")],
		[
			// no directory from old/x/ up to the root holds docs/plan.md as the
			// plan, and the root's docs/plan.md is another file
			"docs/plan.md, for plan old/x/plan.md",
			{
				plan: "old/x/plan.md",
				title: () => title("docs/plan.md"),
			},
		],
		// With no marker nothing says the ledger was written from a
		// subdirectory, and the root's docs/plan.md is another file.
		[
			"docs/plan.md, for plan old/docs/plan.md",
			{
				plan: "old/docs/plan.md",
				title: () => title("docs/plan.md"),
				marker: false,
			},
		],
		[
			"docs/plan.md, for plan sub/docs/plan.md",
			{
				plan: "sub/docs/plan.md",
				title: () => title("docs/plan.md"),
				marker: false,
			},
		],
		// From sub/ the same name resolves to the plan too, but also to the
		// root's docs/plan.md: ambiguous, so nothing vouches for adopting it.
		[
			"docs/plan.md, for plan sub/docs/plan.md, run from sub/",
			{
				plan: "sub/docs/plan.md",
				title: () => title("docs/plan.md"),
				cwd: (repo) => [join(repo, "sub"), "docs/plan.md"],
				marker: false,
			},
		],
		// Without a marker the current directory is never used, so a path
		// relative to the subdirectory it was written from ties to nothing.
		[
			"../docs/plan.md, run from a subdirectory",
			{
				title: () => title("../docs/plan.md"),
				cwd: (repo) => [join(repo, "sub"), "../docs/plan.md"],
				marker: false,
			},
		],
		// ../docs/plan.md exists outside the repo; dropping ../ must not alias
		// it to the plan without a marker.
		[
			"../docs/plan.md, which exists outside the repo",
			{
				at: outsideDocsPlan,
				title: () => title("../docs/plan.md"),
				marker: false,
			},
		],
		[
			"a path from the repo's parent that exists nowhere (rule 5)",
			{
				title: (repo) => title(`${repo.split("/").pop()}/docs/plan.md`),
				marker: false,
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
		// relative paths that exist nowhere and end in the plan's own path
		["zzz/docs/plan.md", named("zzz/docs/plan.md")],
		["otherrepo/docs/plan.md", named("otherrepo/docs/plan.md")],
		[
			"a ~/ path with HOME unset",
			{
				title: (repo) => title(`~/${repo.split("/").pop()}/docs/plan.md`),
				env: () => ({ HOME: undefined }),
			},
		],
	];
	const OWN: [string, Case][] = [
		["docs/plan.md", { ...named("docs/plan.md"), pkg: true }],
		[
			"../docs/plan.md from a subdirectory",
			{
				title: () => title("../docs/plan.md"),
				cwd: (repo) => [join(repo, "sub"), "../docs/plan.md"],
				marker: true,
			},
		],
		[
			// run from sub/, whose own docs/plan.md the current directory would
			// reach; without a marker only the root resolution counts
			"docs/plan.md from a subdirectory with its own docs/",
			{
				title: () => title("docs/plan.md"),
				cwd: (repo) => [join(repo, "sub"), "../docs/plan.md"],
			},
		],
		[
			"../docs/plan.md, which exists outside the repo",
			{
				at: outsideDocsPlan,
				title: () => title("../docs/plan.md"),
				marker: true,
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
				marker: true,
			},
		],
		// The marker says this directory is the plan's, so the ledger may name
		// it relative to a directory between the plan and the root.
		[
			"docs/plan.md, written from sub/, for plan sub/docs/plan.md",
			{
				plan: "sub/docs/plan.md",
				title: () => title("docs/plan.md"),
				marker: true,
			},
		],
		[
			"docs/plan.md, written from old/, for plan old/docs/plan.md",
			{
				plan: "old/docs/plan.md",
				title: () => title("docs/plan.md"),
				marker: true,
			},
		],
	];

	for (const marker of [true, false]) {
		const m = marker ? "with a matching marker" : "with no marker";
		it.each(when(FOREIGN, marker))(
			`a ledger naming %s is foreign (${m})`,
			(_n, c) => {
				const t = setup(c, marker);
				const r = t.call("workspace", [t.planArg]);
				expect(r.status).toBe(0);
				expect(r.stdout.trim()).not.toBe(t.ws);
				expect(r.stderr).toMatch(
					new RegExp(
						`^workspace: skipping ${escape(t.ws)}: its ledger names another plan \\(.*\\)\\n$`,
					),
				);
				expect(t.snapshot()).toEqual(t.before);
				expect(t.pkg()).not.toContain("LEDGER-GATE");
				expect(t.snapshot()).toEqual(t.before);
			},
		);
		it.each(when(OWN, marker))(
			`a ledger naming the plan as %s is its own (${m})`,
			(_n, c) => {
				const t = setup(c, marker);
				const r = t.call("workspace", [t.planArg]);
				expect(r.stdout.trim()).toBe(t.ws);
				expect(r.stderr).toBe("");
				expect(readdirSync(join(t.ws, "..")).sort()).toEqual(
					[".gitignore", t.ws.split("/").pop()].sort(),
				);
				if (c.pkg) expect(t.pkg()).toContain(`\n${GATE}\n`);
			},
		);
	}

	it.each(["sub", "old"])(
		"a marked plan under %s/ keeps one workspace from the root, from %s/ and with -C",
		(d) => {
			const plan = `${d}/docs/plan.md`;
			const t = setup({ plan, title: () => title("docs/plan.md") }, true);
			const dir = join(t.repo, d);
			const calls = [
				run("workspace", ["-C", t.repo, plan]),
				run("workspace", ["docs/plan.md"], dir),
				run("workspace", ["-C", dir, "docs/plan.md"]),
			];
			for (const r of calls) {
				expect(r.stdout.trim()).toBe(t.ws);
				expect(r.stderr).toBe("");
			}
			expect(readdirSync(join(t.ws, "..")).sort()).toEqual([
				".gitignore",
				"plan",
			]);
		},
	);

	it("--ledger-owner reads the ledger directory's marker the way workspace does", () => {
		const t = setup(
			{ plan: "old/docs/plan.md", title: () => title("docs/plan.md") },
			true,
		);
		const owner = () =>
			run("workspace", [
				"-C",
				t.repo,
				"--ledger-owner",
				"old/docs/plan.md",
				join(t.ws, "progress.md"),
			]).stdout;
		expect(owner()).toBe("own\n");
		writeFileSync(join(t.ws, "plan-path"), "sub/docs/plan.md\n");
		expect(owner()).toBe("foreign docs/plan.md\n");
		rmSync(join(t.ws, "plan-path"));
		expect(owner()).toBe("foreign docs/plan.md\n");
	});

	it("an unmarked root-plan workspace is foreign to sub/docs/plan.md from every directory", () => {
		const repo = makeRepo(undefined, undefined, {
			"sub/docs/plan.md": "# the sub plan\n",
		});
		const base = join(repo, ".ai-whisper", "plan-execution");
		const rootWs = join(base, "plan");
		mkdirSync(rootWs, { recursive: true });
		writeFileSync(
			join(rootWs, "progress.md"),
			`${title("docs/plan.md")}\nFinal: gate red — x — y — FOREIGN-EXEMPTION\n`,
		);
		const snapshot = () =>
			readdirSync(rootWs)
				.sort()
				.map((f) => [f, read(join(rootWs, f))]);
		const before = snapshot();
		const sub = join(repo, "sub");
		const ledger = join(rootWs, "progress.md");
		const ownerFromRoot = run("workspace", [
			"-C",
			repo,
			"--ledger-owner",
			"sub/docs/plan.md",
			ledger,
		]);
		const ownerFromSub = run("workspace", [
			"-C",
			sub,
			"--ledger-owner",
			"docs/plan.md",
			ledger,
		]);
		expect(ownerFromRoot.stdout).toBe("foreign docs/plan.md\n");
		expect(ownerFromSub.stdout).toBe("foreign docs/plan.md\n");
		const skip = `workspace: skipping ${rootWs}: its ledger names another plan (docs/plan.md)\n`;
		for (const r of [
			run("workspace", ["-C", repo, "sub/docs/plan.md"]),
			run("workspace", ["docs/plan.md"], sub),
			run("workspace", ["-C", sub, "docs/plan.md"]),
		]) {
			expect(r.status).toBe(0);
			expect(r.stdout.trim()).toBe(join(base, "plan-docs"));
			expect(r.stderr).toBe(skip);
		}
		expect(snapshot()).toEqual(before);
		git(repo, "commit", "-q", "--allow-empty", "-m", "task");
		expect(
			run("run-check", ["-C", sub, "docs/plan.md", "final", "true"]).status,
		).toBe(0);
		const p = run("review-package", [
			"-C",
			sub,
			"--checks",
			"final",
			"docs/plan.md",
			"HEAD~1",
			"HEAD",
		]);
		expect(p.status).toBe(0);
		expect(read(pkgPath(p.stdout))).not.toContain("FOREIGN-EXEMPTION");
		expect(snapshot()).toEqual(before);
	});

	it("an unmarked ledger written from a sibling directory is foreign to both plans from everywhere", () => {
		const repo = makeRepo(undefined, undefined, {
			"a/docs/plan.md": "# the a plan\n",
			"sub/docs/plan.md": "# the sub plan\n",
		});
		rmSync(join(repo, "docs/plan.md")); // only a/ and sub/ hold docs/plan.md
		const rootWs = join(repo, ".ai-whisper", "plan-execution", "plan");
		mkdirSync(rootWs, { recursive: true });
		const ledger = join(rootWs, "progress.md");
		writeFileSync(
			ledger,
			`${title("docs/plan.md")}\nFinal: gate red — x — y — FOREIGN-EXEMPTION\n`,
		);
		const snapshot = () =>
			readdirSync(rootWs)
				.sort()
				.map((f) => [f, read(join(rootWs, f))]);
		const before = snapshot();
		const skip = `workspace: skipping ${rootWs}: its ledger names another plan (docs/plan.md)\n`;
		for (const d of ["sub", "a"]) {
			const dir = join(repo, d);
			for (const [cwd, args] of [
				[repo, ["-C", repo, `${d}/docs/plan.md`]],
				[dir, ["docs/plan.md"]],
				[repo, ["-C", dir, "docs/plan.md"]],
			] as [string, string[]][]) {
				const r = run("workspace", args, cwd);
				expect(r.status, `${d} ${args.join(" ")}`).toBe(0);
				expect(r.stdout.trim()).not.toBe(rootWs);
				expect(r.stderr).toBe(skip);
				const plan = args[args.length - 1] ?? "";
				const o = run(
					"workspace",
					[...args.slice(0, -1), "--ledger-owner", plan, ledger],
					cwd,
				);
				expect(o.stdout, `${d} ${args.join(" ")}`).toBe(
					"foreign docs/plan.md\n",
				);
			}
		}
		expect(snapshot()).toEqual(before);
		const sub = join(repo, "sub");
		git(repo, "commit", "-q", "--allow-empty", "-m", "task");
		expect(
			run("run-check", ["-C", sub, "docs/plan.md", "final", "true"]).status,
		).toBe(0);
		const p = run("review-package", [
			"-C",
			sub,
			"--checks",
			"final",
			"docs/plan.md",
			"HEAD~1",
			"HEAD",
		]);
		expect(p.status).toBe(0);
		expect(read(pkgPath(p.stdout))).not.toContain("FOREIGN");
		expect(snapshot()).toEqual(before);
	});

	it("an unmarked ledger's verdict is the same from the root, the plan's directory and another one", () => {
		const repo = makeRepo(undefined, undefined, {
			"sub/docs/plan.md": "# a different file\n",
		});
		const ws = join(repo, ".ai-whisper", "plan-execution", "plan");
		mkdirSync(ws, { recursive: true });
		const ledger = join(ws, "progress.md");
		const plan = join(repo, "docs/plan.md");
		for (const s of [...OWN_SPELLINGS, ...FOREIGN_SPELLINGS]) {
			writeFileSync(ledger, `${LEDGER_TITLE}${spell(repo, s)}\n`);
			const verdicts = [repo, join(repo, "docs"), join(repo, "sub")].map(
				(d) =>
					run("workspace", ["-C", d, "--ledger-owner", plan, ledger]).stdout,
			);
			expect(new Set(verdicts).size, `${s}: ${verdicts.join(" | ")}`).toBe(1);
		}
	});

	// File modes do not bind root, so the ledger stays readable there.
	it.skipIf(process.getuid?.() === 0)(
		"a ledger that cannot be read stops workspace with one message",
		() => {
			const repo = makeRepo();
			const ws = workspaceOf(repo);
			const ledger = join(ws, "progress.md");
			writeFileSync(ledger, `${title("docs/plan.md")}\n`);
			chmodSync(ledger, 0o000);
			try {
				const r = run("workspace", ["-C", repo, "docs/plan.md"]);
				expect(r.status).toBe(1);
				expect(r.stderr).toBe(`workspace: cannot read ${ledger}\n`);
				const o = run("workspace", [
					"-C",
					repo,
					"--ledger-owner",
					"docs/plan.md",
					ledger,
				]);
				expect(o.status).toBe(1);
				expect(o.stdout).toBe("");
			} finally {
				chmodSync(ledger, 0o644);
			}
		},
	);
});
