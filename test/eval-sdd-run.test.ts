import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runSingleSdd } from "../eval/runner/arms/single-sdd.ts";
import { campaignSchema, createCampaign, pinDrift, type SddPins } from "../eval/runner/sdd/campaign.ts";
import { Grader, scoreRequirements } from "../eval/runner/sdd/grade.ts";
import type { RepoTask } from "../eval/runner/sdd/repo-task.ts";
import { RunHost, SESSION_HOME, type RunHostInput } from "../eval/runner/sdd/run-host.ts";
import { noSandbox, startFilterProxy } from "../eval/runner/sdd/sandbox.ts";
import type { Vendor } from "../eval/runner/sdd/transcripts.ts";
import { createWorkspace, SKILLS } from "../eval/runner/sdd/workspace.ts";
import { HarnessFailure } from "../eval/runner/types.ts";

const FAKE = join(import.meta.dirname, "../eval/runner/fakes/fake-sdd-agent.mjs");
const SPEC = "docs/superpowers/specs/2026-01-02-thing-design.md";
const git = (cwd: string, ...a: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...a], { cwd, encoding: "utf8" }).trim();

let root: string, repoRoot: string, task: RepoTask;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "eval-sdd-"));
	repoRoot = join(root, "repo");
	mkdirSync(join(repoRoot, "src"), { recursive: true });
	git(repoRoot, "init", "-q", "-b", "main");
	git(repoRoot, "remote", "add", "origin", "https://example.invalid/x.git");
	writeFileSync(join(repoRoot, ".gitignore"), "ignored/\n");
	mkdirSync(join(repoRoot, "ignored"));
	writeFileSync(join(repoRoot, "ignored", "but-tracked.txt"), "x");
	writeFileSync(join(repoRoot, "src", "run.sh"), "#!/bin/sh\n");
	chmodSync(join(repoRoot, "src", "run.sh"), 0o755);
	symlinkSync("run.sh", join(repoRoot, "src", "link"));
	for (const s of SKILLS) for (const f of ["SKILL.md", "evals/evals.json"]) { mkdirSync(join(repoRoot, "packages/cli/skills", s, "evals"), { recursive: true }); writeFileSync(join(repoRoot, "packages/cli/skills", s, f), s); }
	git(repoRoot, "add", "-Af"); git(repoRoot, "commit", "-qm", "base");
	const baseCommit = git(repoRoot, "rev-parse", "HEAD");
	writeFileSync(join(repoRoot, "solution.txt"), "later"); git(repoRoot, "add", "-A"); git(repoRoot, "commit", "-qm", "solution");
	const dir = join(root, "task");
	mkdirSync(dir); writeFileSync(join(dir, "spec.md"), "# Spec\n");
	task = { slug: "thing", baseCommit, specPath: SPEC, planDate: "2026-01-02", scored: false, limits: { runSeconds: 60, sessionSeconds: 30 }, hiddenSha256: null, knownBuilds: [], dir };
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function host(vendor: Vendor, over: Partial<RunHostInput> = {}): { host: RunHost; runDir: string } {
	const runDir = join(root, "run");
	mkdirSync(runDir, { recursive: true });
	const h = new RunHost({
		task, vendor, seats: { builder: { model: "b-1", effort: null }, reviewer: { model: "r-1", effort: "high" } }, repoRoot, work: join(root, "work"), runDir,
		sandbox: noSandbox, path: process.env.PATH ?? "", command: FAKE, commandBinds: [], proxySocket: null, caFile: null, login: { claudeToken: null, codexAuthFile: null }, pricing: {}, install: () => undefined, ...over,
	});
	return { host: h, runDir };
}
const drive = (h: RunHost) => runSingleSdd({ specPath: SPEC, planDate: "2026-01-02", modelNote: null, host: h });
/** A CLI that fails the way `body` says for its first `times` calls, then behaves like the fake. */
function flaky(times: number, body: string): string {
	const p = join(root, "flaky.mjs");
	writeFileSync(p, `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
const n = ${JSON.stringify(join(root, "count"))};
const seen = existsSync(n) ? readFileSync(n, "utf8").length : 0;
if (seen < ${times}) { appendFileSync(n, "x"); ${body} } else await import(${JSON.stringify(FAKE)});`);
	chmodSync(p, 0o755);
	return p;
}

describe("the workspace", () => {
	it("is one commit with the base files and the spec, and nothing that leads back", () => {
		const dest = join(root, "ws");
		createWorkspace({ repoRoot, task, dest });
		expect(git(dest, "rev-list", "--count", "--all")).toBe("1");
		expect(git(dest, "remote")).toBe("");
		expect(git(dest, "branch", "--show-current")).not.toMatch(/^(?:main|master)$/);
		const base = git(repoRoot, "ls-tree", "-r", "--name-only", task.baseCommit).split("\n");
		expect(git(dest, "ls-files").split("\n").sort()).toEqual([...base, SPEC].sort());
		expect(existsSync(join(dest, "solution.txt"))).toBe(false);
		expect(git(dest, "ls-files", "-s", "src/run.sh", "src/link").split("\n").map((l) => l.slice(0, 6)).sort()).toEqual(["100755", "120000"]);
	});
	it("refuses to be inside the repository", () => {
		expect(() => createWorkspace({ repoRoot, task, dest: join(repoRoot, "ws") })).toThrow(/outside the repository/);
	});
});

describe("a run with a fake agent", () => {
	// The fake Codex reviewer never approves the plan: five plan reviews instead of two, and the run goes on.
	// The fake Claude builder stops once in code review and goes on after the fixed reply.
	it.each<[Vendor, number]>([["claude", 2], ["codex", 5]])("%s: all phases with %i plan reviews, sessions, usage and transcripts", async (vendor, planReviews) => {
		const { host: h, runDir } = host(vendor);
		h.prepare();
		const o = await drive(h);
		const facts = h.finish();
		expect(o.stop).toBe("completed");
		expect(o.phases.map((p) => p.reviews)).toEqual([2, planReviews, 0, 2]);
		expect(o.phases.map((p) => p.limitReached)).toEqual([false, vendor === "codex", false, false]);
		expect(o.phases.map((p) => p.operatorReplies)).toEqual([0, 0, 0, vendor === "claude" ? 1 : 0]);
		expect(facts.invalid).toEqual([]);
		expect(facts.sessions).toBe(5 + planReviews);
		expect(facts.usage["r-1"]?.outputTokens).toBe((4 + planReviews) * 50);
		expect(git(h.workspace, "rev-parse", "eval-after-execution")).toBe(o.afterExecution);
		expect(git(h.workspace, "rev-parse", "eval-final")).toBe(o.final);
		expect(o.final).not.toBe(o.afterExecution);
		expect(readdirSync(join(runDir, "transcripts"))).toHaveLength(5 + planReviews);
		expect(readdirSync(join(root, "work", "homes"))).toEqual([]); // they hold the login
		expect(readdirSync(join(root, "work", "reviews"))).toEqual([]);
	});

	it("gives an agent a home with three skills and without their evals", () => {
		const { host: h } = host("claude");
		h.prepare();
		const skills = join(root, "work/homes/builder/.claude/skills");
		expect(readdirSync(skills).sort()).toEqual([...SKILLS].sort());
		expect(readdirSync(join(skills, SKILLS[0]))).toEqual(["SKILL.md"]);
	});

	it("shows each session its own home at one short path", async () => {
		const homes: Array<[string, string | undefined]> = [];
		const { host: h } = host("codex", { sandbox: { ...noSandbox, wrap: (c) => { if (c.env.HOME === SESSION_HOME) homes.push([c.env.HOME, c.binds.find((b) => b.to === SESSION_HOME)?.from]); return noSandbox.wrap(c); } } });
		h.prepare();
		await drive(h);
		expect(new Set(homes.map(([, from]) => from)).size).toBe(10);
		expect(SESSION_HOME.length).toBeLessThan(20);
	});

	it("a reviewer's changes never reach the build", async () => {
		const p = join(root, "writer.mjs");
		cpSync(FAKE, p);
		writeFileSync(p, readFileSync(p, "utf8").replace("function reply() {", 'function reply() {\n\tif (role === "reviewer") writeFileSync("reviewer-was-here.txt", "x");'));
		const { host: h } = host("claude", { command: p });
		h.prepare();
		await drive(h);
		expect(existsSync(join(h.workspace, "reviewer-was-here.txt"))).toBe(false);
	});

	it("a run on another model is not valid", async () => {
		const p = join(root, "other.mjs");
		cpSync(FAKE, p);
		writeFileSync(p, readFileSync(p, "utf8").replace('const model = after("--model");', 'const model = "z-9";'));
		const { host: h } = host("claude", { command: p });
		h.prepare();
		await drive(h);
		expect(h.finish().invalid.length).toBeGreaterThan(0);
	});

	it("waits out an account limit and does not count the wait as run time", async () => {
		let clock = 0, slept = 0;
		const { host: h } = host("claude", {
			command: flaky(2, "console.log(JSON.stringify({ type: \"result\", subtype: \"success\", is_error: true, result: \"You've hit your session limit · resets 3pm\" })); process.exit(1);"),
			now: () => clock, sleep: (ms) => { clock += ms; slept++; return Promise.resolve(); },
		});
		h.prepare();
		expect((await drive(h)).stop).toBe("completed");
		expect(slept).toBe(2);
		expect(h.finish().limitWaitSeconds).toBe(2 * 20 * 60);
	});

	it("retries a broken session twice, then gives the run up as a harness failure", async () => {
		const { host: ok } = host("claude", { command: flaky(2, "console.error(\"529 overloaded\"); process.exit(1);") });
		ok.prepare();
		expect((await drive(ok)).stop).toBe("completed");
		rmSync(join(root, "work"), { recursive: true }); rmSync(join(root, "count"));
		const { host: bad } = host("claude", { command: flaky(3, "console.error(\"529 overloaded\"); process.exit(1);") });
		bad.prepare();
		await expect(drive(bad)).rejects.toThrow(HarnessFailure);
	});

	it("stops a session at its time limit and reports the run as it stands", async () => {
		task = { ...task, limits: { runSeconds: 60, sessionSeconds: 1 } };
		const { host: h } = host("claude", { command: flaky(1, "setInterval(() => undefined, 1000); await new Promise(() => undefined);") });
		h.prepare();
		expect(await drive(h)).toMatchObject({ stop: "time_limit", afterExecution: null });
	});
});

describe("grading and records", () => {
	it("a requirement with a failed data-loss check is listed separately; an undecided one is not a pass", () => {
		expect(scoreRequirements({
			requirements: [{ id: "a", status: "PASS", checks: ["1"] }, { id: "b", status: "FAIL", checks: ["1", "2"] }, { id: "c", status: "FAIL", checks: ["3"] }, { id: "d", status: "ERROR", checks: ["4"] }],
			checks: { 1: { status: "PASS", class: "data-loss" }, 2: { status: "FAIL", class: "data-loss" }, 3: { status: "FAIL", class: "contract" }, 4: { status: "ERROR", class: "scope" } },
		})).toEqual({ passed: 1, total: 4, failed: ["b", "c"], failedDataLoss: ["b"], undecided: ["d"] });
	});

	const pins: SddPins = { cli: { claude: "1" }, node: "v22", git: "2.56", hiddenSha256: null, trees: { "eval/runner": "a" } };
	it("a campaign needs exact model ids and a new folder", () => {
		const seats = (m: string) => ({ "claude-only": { builder: { model: m, effort: null }, reviewer: { model: "o-1", effort: null } } });
		const make = (m: string) => createCampaign(join(root, "c"), { id: "c", task: "thing", purpose: "pilot", seed: 1, pins, seats: seats(m), trials: 2 });
		expect(() => make("sonnet")).toThrow(/exact model id/);
		expect(campaignSchema.parse(make("s-1")).runs).toHaveLength(2);
		expect(() => make("s-1")).toThrow(/already exists/);
	});
	it("names every pin that moved", () => {
		expect(pinDrift(pins, pins)).toEqual([]);
		expect(pinDrift(pins, { ...pins, cli: { claude: "2" }, trees: { "eval/runner": "b" } })).toHaveLength(2);
	});
});

describe("the filter proxy", () => {
	it("refuses hosts that are not listed and counts them", async () => {
		const p = await startFilterProxy(join(root, "p.sock"), ["api.example.com"]);
		try {
			const status = await new Promise<number>((done, fail) => {
				http.request({ socketPath: p.socket, method: "CONNECT", path: "github.com:443" }).on("connect", (res, s) => { s.destroy(); done(res.statusCode ?? 0); }).on("error", fail).end();
			});
			expect(status).toBe(403);
			expect(p.denied).toEqual({ "github.com:443": 1 });
		} finally { p.close(); }
	});
});

describe("earlier tests", () => {
	it("calls a test broken only if it fails every retry", () => {
		const template = join(root, "template"), dir = join(root, "grade");
		mkdirSync(join(template, "test"), { recursive: true });
		writeFileSync(join(template, "test", "a.test.ts"), `import { expect, it } from "vitest";
import { existsSync, writeFileSync } from "node:fs";
it("passes", () => undefined);
it("is flaky", () => { const seen = existsSync("seen"); writeFileSync("seen", ""); expect(seen).toBe(true); });
it("is broken", () => expect(1).toBe(2));
`);
		const g = new Grader({ task, commit: "HEAD", source: { kind: "workspace", dir: repoRoot }, template, dir, sandbox: noSandbox, path: process.env.PATH ?? "", gitDir: "", baseline: null, log: () => undefined });
		symlinkSync(join(import.meta.dirname, "../node_modules"), join(dir, "build", "node_modules"));
		const id = (n: string): string => `test/a.test.ts > ${n}`;
		expect(g.regressions([id("passes"), id("is flaky"), id("is broken")])).toEqual({ checked: 3, broken: [id("is broken")], unstable: [id("is flaky")] });
	}, 60_000);
});
