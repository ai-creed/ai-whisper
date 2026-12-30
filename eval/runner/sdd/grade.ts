// Black-box grading of one commit: gates, hidden checks and the tests that passed before the change.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import type { RepoTask } from "./repo-task.ts";
import { execIn, type Bind, type Sandbox } from "./sandbox.ts";
import { dependencyFolders, exportCommit } from "./workspace.ts";

export type Gate = "pass" | "fail";
export interface RequirementScore { passed: number; total: number; failed: string[]; failedDataLoss: string[]; /** ERROR or SKIP: says nothing about the build. */ undecided: string[] }
export interface Regressions { checked: number; broken: string[]; /** Failed, then passed on a retry. */ unstable: string[] }
export interface CommitGrade {
	commit: string;
	gates: { build: Gate; typecheck: Gate; lint: Gate };
	requirements: RequirementScore | null;
	regressions: Regressions | null;
}

export type BuildSource = { kind: "workspace"; dir: string } | { kind: "repository"; dir: string };

export interface GradeInput {
	task: RepoTask;
	commit: string;
	source: BuildSource;
	/** The base commit, installed: grading reuses its dependencies because there is no network. */
	template: string;
	/** A new folder for this grading. */
	dir: string;
	sandbox: Sandbox;
	/** PATH for the graded code; git 2.46 or later must come first. */
	path: string;
	gitDir: string;
	/** Test ids to hold the build to; null skips the regression run. */
	baseline: readonly string[] | null;
	log: (text: string) => void;
}

/** The parts of `run-all.mjs --json` the score needs. */
interface HiddenReport { requirements: Array<{ id: string; status: string; checks: string[] }>; checks: Record<string, { status: string; class: string }> }

export function scoreRequirements(report: HiddenReport): RequirementScore {
	const by = (s: string[]): string[] => report.requirements.filter((r) => s.includes(r.status)).map((r) => r.id);
	return {
		passed: by(["PASS"]).length, total: report.requirements.length, failed: by(["FAIL"]), undecided: by(["ERROR", "SKIP"]),
		failedDataLoss: report.requirements.filter((r) => r.checks.some((c) => report.checks[c]?.status === "FAIL" && report.checks[c].class === "data-loss")).map((r) => r.id),
	};
}

/** Retries of an earlier test that failed. One base test fails about half its attempts on any code, so the test config's own two retries still leave a failure in about one suite run of eight. */
const RETRIES = 9;

export class Grader {
	readonly build: string;
	private readonly out: string;
	private readonly env: Record<string, string>;
	private readonly binds: Bind[];
	constructor(private readonly input: GradeInput) {
		const { dir, sandbox } = input;
		this.build = join(dir, "build");
		this.out = join(dir, "out");
		mkdirSync(join(dir, "home"), { recursive: true });
		mkdirSync(this.out);
		if (input.source.kind === "repository") exportCommit(input.source.dir, input.commit, this.build);
		else mkdirSync(this.build);
		if (input.task.hiddenSha256 !== null) cpSync(join(input.task.dir, "hidden"), join(dir, "hidden"), { recursive: true });
		sandbox.own(dir);
		this.env = { PATH: input.path, HOME: join(dir, "home"), USER: "eval", LANG: "C.UTF-8", TERM: "xterm-256color", FORCE_COLOR: "3", CI: "1" };
		this.binds = [{ from: dir, to: dir }];
	}

	private exec(label: string, cmd: string, args: string[], cwd: string, timeoutSeconds: number, extraBinds: Bind[] = []): boolean {
		const r = execIn(this.input.sandbox, { cmd, args, cwd, env: this.env, binds: [...this.binds, ...extraBinds], proxySocket: null }, timeoutSeconds);
		this.input.log(`$ ${label}: ${r.timedOut ? "timed out" : `exit ${r.status}`}\n${r.stdout.slice(-20_000)}${r.stderr.slice(-20_000)}\n`);
		return r.status === 0;
	}

	private must(label: string, ...rest: [string, string[], string, number, Bind[]?]): void {
		if (!this.exec(label, ...rest)) throw new Error(`grading ${this.input.commit}: ${label} failed; see the grading log`);
	}

	/** Agent-written files are only ever unpacked and run inside the sandbox. */
	prepare(): void {
		const { source, commit, template } = this.input;
		if (source.kind === "workspace") {
			const tar = join(this.out, "build.tar");
			this.must("export the commit", "git", ["archive", "--format=tar", "-o", tar, commit], source.dir, 120, [{ from: source.dir, to: source.dir }]);
			this.must("unpack", "tar", ["-xf", tar, "-C", this.build], this.build, 120);
		}
		const copy = 'from=$1; shift; for d; do rm -rf "./$d"; if [ -d "$(dirname "$d")" ]; then cp -a "$from/$d" "$d"; fi; done';
		this.must("copy the dependencies", "sh", ["-c", copy, "copy", template, ...dependencyFolders(template)], this.build, 300, [{ from: template, to: template }]);
	}

	hidden(): RequirementScore {
		const json = join(this.out, "hidden.json");
		// Exit 1 only says that some requirement failed; a missing report is what matters.
		this.exec("hidden checks", "node", [join(this.input.dir, "hidden", "run-all.mjs"), "--cli", join(this.build, "packages/cli/dist/bin/whisper.js"), "--git-dir", this.input.gitDir, "--json", json], this.input.dir, 900);
		if (!existsSync(json)) throw new Error(`grading ${this.input.commit}: the hidden checks wrote no report; see the grading log`);
		return scoreRequirements(JSON.parse(readFileSync(json, "utf8")) as HiddenReport);
	}

	/** Holds the build to `baseline`. A test counts as broken only if it fails every retry. */
	regressions(baseline: readonly string[]): Regressions {
		const missing = (passed: string[]): string[] => { const p = new Set(passed); return baseline.filter((t) => !p.has(t)); };
		const failed = missing(this.baseTests());
		if (failed.length === 0) return { checked: baseline.length, broken: [], unstable: [] };
		const again = new Set(missing(this.runTests([`--retry=${RETRIES}`, ...new Set(failed.map((t) => t.slice(0, t.indexOf(" > "))))]) ?? []));
		return { checked: baseline.length, broken: failed.filter((t) => again.has(t)), unstable: failed.filter((t) => !again.has(t)) };
	}

	/** Runs the base commit's tests, not the build's own copies, and returns the ids of those that pass. */
	baseTests(): string[] {
		const tests = join(this.input.template, "test");
		this.must("use the base commit's tests", "sh", ["-c", 'rm -rf test && cp -a "$1" test', "copy", tests], this.build, 120, [{ from: tests, to: tests }]);
		const passed = this.runTests([]);
		if (passed === null) throw new Error(`grading ${this.input.commit}: the test run wrote no report; see the grading log`);
		return passed;
	}

	private runTests(args: string[]): string[] | null {
		const json = join(this.out, "tests.json");
		rmSync(json, { force: true });
		this.exec("base tests", "node", ["node_modules/vitest/vitest.mjs", "run", "--reporter=json", `--outputFile=${json}`, ...args], this.build, 3600);
		if (!existsSync(json)) return null;
		const report = JSON.parse(readFileSync(json, "utf8")) as { testResults: Array<{ name: string; assertionResults: Array<{ fullName: string; status: string }> }> };
		return report.testResults.flatMap((f) => f.assertionResults.filter((t) => t.status === "passed").map((t) => `${relative(this.build, f.name)} > ${t.fullName}`)).sort();
	}

	gate(name: "build" | "typecheck" | "lint"): Gate {
		return this.exec(name, "pnpm", ["run", name], this.build, 900) ? "pass" : "fail";
	}
}

export function gradeCommit(input: GradeInput): CommitGrade {
	const g = new Grader(input);
	g.prepare();
	const build = g.gate("build");
	const requirements = input.task.hiddenSha256 === null ? null : g.hidden();
	const gates = { build, typecheck: g.gate("typecheck"), lint: g.gate("lint") };
	return { commit: input.commit, gates, requirements, regressions: input.baseline === null ? null : g.regressions(input.baseline) };
}
