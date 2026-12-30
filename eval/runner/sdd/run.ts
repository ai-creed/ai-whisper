// One campaign run from start to ledger row, plus the checks of the task itself.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runSingleSdd, type SddOutcome } from "../arms/single-sdd.ts";
import { loadPricing } from "../pricing.ts";
import { appendRow, loadCampaign, runKey, saveCampaign, vendorOf, type SddArm, type SddRow } from "./campaign.ts";
import { gradeCommit, Grader, type BuildSource, type CommitGrade } from "./grade.ts";
import type { Machine } from "./machine.ts";
import type { RepoTask } from "./repo-task.ts";
import { RunHost, type Login } from "./run-host.ts";
import { API_HOSTS, startFilterProxy } from "./sandbox.ts";
import { createWorkspace, installAndBuild } from "./workspace.ts";

export interface RunContext { repoRoot: string; task: RepoTask; machine: Machine; login: Login; print: (line: string) => void; sleep?: (ms: number) => Promise<void> }

const baselineFile = (m: Machine, task: RepoTask): string => join(m.runRoot, "baselines", `${task.slug}.json`);
export function readBaseline(m: Machine, task: RepoTask): string[] | null {
	const f = baselineFile(m, task);
	return existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as { tests: string[] }).tests : null;
}

/** An installed checkout of the base commit, for grading something the runner did not just build. */
function makeTemplate(ctx: RunContext, dir: string): string {
	const template = join(dir, "template");
	rmSync(dir, { recursive: true, force: true });
	createWorkspace({ repoRoot: ctx.repoRoot, task: ctx.task, dest: template });
	installAndBuild(template, () => undefined);
	ctx.machine.sandbox.own(template);
	return template;
}

function grade(ctx: RunContext, o: { commit: string; source: BuildSource; template: string; dir: string; baseline: string[] | null; logFile: string }): CommitGrade {
	mkdirSync(dirname(o.logFile), { recursive: true });
	rmSync(o.dir, { recursive: true, force: true });
	const { sandbox, path, gitDir } = ctx.machine;
	const g = gradeCommit({ task: ctx.task, commit: o.commit, source: o.source, template: o.template, dir: o.dir, sandbox, path, gitDir, baseline: o.baseline, log: (t) => appendFileSync(o.logFile, t) });
	rmSync(o.dir, { recursive: true, force: true });
	return g;
}

export const describeGrade = (g: CommitGrade): string =>
	`${g.commit.slice(0, 7)}: ${g.requirements ? `${g.requirements.passed}/${g.requirements.total} requirements${g.requirements.failed.length ? ` (failed: ${g.requirements.failed.join(", ")})` : ""}` : "no hidden checks"}; build ${g.gates.build}, typecheck ${g.gates.typecheck}, lint ${g.gates.lint}; ${g.regressions ? `${g.regressions.broken.length} of ${g.regressions.checked} earlier tests broken${g.regressions.unstable.length ? ` (unstable: ${g.regressions.unstable.join(", ")})` : ""}` : "earlier tests not run"}`;

export async function runNext(ctx: RunContext, campaignDir: string, key: string | null): Promise<SddRow | null> {
	let campaign = loadCampaign(campaignDir);
	const run = key === null ? campaign.runs.find((r) => r.status !== "done") : campaign.runs.find((r) => runKey(r) === key);
	if (!run) { if (key !== null) throw new Error(`no run ${key}`); return null; }
	if (run.status === "done") throw new Error(`${runKey(run)} is already done`);
	const seats = campaign.seats[run.arm];
	if (!seats) throw new Error(`the campaign has no models for ${run.arm}`);
	const vendor = vendorOf(run.arm);
	const baseline = readBaseline(ctx.machine, ctx.task);
	if (baseline === null && (campaign.purpose === "scored" || campaign.purpose === "pilot")) throw new Error(`no test baseline for ${ctx.task.slug} on this machine; run the baseline command first`);

	const attempt = run.attempts + 1;
	const setStatus = (status: "pending" | "running" | "done"): void => {
		campaign = loadCampaign(campaignDir);
		campaign.runs = campaign.runs.map((r) => (runKey(r) === runKey(run) ? { ...r, status, attempts: attempt } : r));
		saveCampaign(campaignDir, campaign);
	};
	const name = `${run.arm}-${run.trial}-${attempt}`;
	const work = join(ctx.machine.runRoot, "runs", campaign.id, name);
	const runDir = join(campaignDir, "runs", name);
	if (existsSync(work)) throw new Error(`${work} already exists`);
	mkdirSync(runDir, { recursive: true });
	setStatus("running");

	const proxy = await startFilterProxy(join(ctx.machine.shared, `${name}.sock`), API_HOSTS[vendor]);
	const host = new RunHost({
		task: ctx.task, vendor, seats, repoRoot: ctx.repoRoot, work, runDir, sandbox: ctx.machine.sandbox, path: ctx.machine.path,
		command: ctx.machine.commands[vendor], commandBinds: ctx.machine.commandBinds, proxySocket: proxy.socket, caFile: ctx.machine.caFile, login: ctx.login, pricing: loadPricing(),
		...(ctx.sleep ? { sleep: ctx.sleep } : {}),
	});
	let finished = false;
	try {
		ctx.print(`${runKey(run)} attempt ${attempt}: preparing`);
		host.prepare();
		ctx.print(`${runKey(run)} attempt ${attempt}: running; follow ${join(runDir, "events.jsonl")}`);
		const started = Date.now();
		// The pins' ids by name: Codex subagents get their model from the skill's table as text.
		const modelNote = vendor === "codex" ? `Where a skill's table names a model tier, use exactly these: standard is ${seats.builder.model} with ${seats.builder.effort ?? "default"} reasoning, strongest is ${seats.reviewer.model} with ${seats.reviewer.effort ?? "default"} reasoning.` : null;
		const outcome: SddOutcome = await runSingleSdd({ specPath: ctx.task.specPath, planDate: ctx.task.planDate, modelNote, host });
		const elapsed = (Date.now() - started) / 1000;
		const facts = host.finish();
		writeFileSync(join(runDir, "outcome.json"), `${JSON.stringify({ outcome, facts }, null, "\t")}\n`);
		ctx.print(`${runKey(run)}: ${outcome.stop}${outcome.stopReason ? ` (${outcome.stopReason})` : ""}; grading`);

		const gradeOne = (commit: string): CommitGrade => grade(ctx, { commit, source: { kind: "workspace", dir: host.workspace }, template: host.template, dir: join(work, "grade"), baseline, logFile: join(runDir, `grade-${commit.slice(0, 7)}.log`) });
		const final = gradeOne(outcome.final);
		const afterExecution = outcome.afterExecution === null ? null : outcome.afterExecution === outcome.final ? final : gradeOne(outcome.afterExecution);
		const row: SddRow = {
			campaign: campaign.id, purpose: campaign.purpose, task: ctx.task.slug, arm: run.arm, trial: run.trial, attempt,
			valid: facts.invalid.length === 0, invalid: facts.invalid, stop: outcome.stop, stopReason: outcome.stopReason, phases: outcome.phases,
			seconds: Math.round(elapsed - facts.limitWaitSeconds), limitWaitSeconds: facts.limitWaitSeconds, sessions: facts.sessions, usage: facts.usage, costUsd: facts.costUsd,
			afterExecution, final, uncommitted: facts.uncommitted, deniedHosts: proxy.denied, finishedAt: new Date().toISOString(), seats, pins: campaign.pins,
		};
		appendRow(campaignDir, row);
		finished = row.valid;
		return row;
	} finally {
		proxy.close();
		// The homes hold the login. The project stays for a look by hand.
		for (const d of ["homes", "reviews", "template", "grade"]) rmSync(join(work, d), { recursive: true, force: true });
		setStatus(finished ? "done" : "pending");
	}
}

/** Grades the builds that already exist and compares them with what the task expects. */
export function verifyTask(ctx: RunContext): string[] {
	const problems: string[] = [];
	const dir = join(ctx.machine.runRoot, "verify", ctx.task.slug);
	const template = makeTemplate(ctx, dir);
	try {
		for (const b of ctx.task.knownBuilds) {
			const g = grade(ctx, { commit: b.commit, source: { kind: "repository", dir: ctx.repoRoot }, template, dir: join(dir, "grade"), baseline: null, logFile: join(ctx.machine.runRoot, "verify", `${ctx.task.slug}-${b.commit.slice(0, 7)}.log`) });
			ctx.print(`${b.name} ${describeGrade(g)}`);
			if (g.requirements?.passed !== b.requirementsPassed) problems.push(`${b.name}: ${g.requirements?.passed ?? 0} requirements pass, expected ${b.requirementsPassed}`);
			if (g.requirements?.undecided.length) problems.push(`${b.name}: undecided: ${g.requirements.undecided.join(", ")}`);
			if (Object.values(g.gates).includes("fail")) problems.push(`${b.name}: gates ${JSON.stringify(g.gates)}`);
		}
	} finally { rmSync(dir, { recursive: true, force: true }); }
	return problems;
}

/**
 * The base commit's tests that pass there every time and still pass on the finished build. A test the finished build
 * fails is one the spec changes, so a new build is not held to it.
 */
export function recordBaseline(ctx: RunContext): { tests: number; flaky: string[]; changedBySpec: string[] } {
	const dir = join(ctx.machine.runRoot, "verify", `${ctx.task.slug}-baseline`);
	const template = makeTemplate(ctx, dir);
	const file = baselineFile(ctx.machine, ctx.task);
	mkdirSync(dirname(file), { recursive: true });
	const passing = (commit: string): Set<string> => {
		const g = new Grader({ task: ctx.task, commit, source: { kind: "repository", dir: ctx.repoRoot }, template, dir: join(dir, "grade"), sandbox: ctx.machine.sandbox, path: ctx.machine.path, gitDir: ctx.machine.gitDir, baseline: null, log: (t) => appendFileSync(`${file}.log`, t) });
		g.prepare();
		if (g.gate("build") === "fail") throw new Error(`${commit} does not build`);
		const tests = new Set(g.baseTests());
		rmSync(join(dir, "grade"), { recursive: true, force: true });
		ctx.print(`${commit.slice(0, 7)}: ${tests.size} of the base commit's tests pass`);
		return tests;
	};
	try {
		const first = passing(ctx.task.baseCommit), second = passing(ctx.task.baseCommit);
		const finished = ctx.task.knownBuilds.at(-1);
		const done = finished && finished.commit !== ctx.task.baseCommit ? passing(finished.commit) : null;
		const flaky = [...new Set([...first, ...second])].filter((t) => !first.has(t) || !second.has(t));
		const stable = [...first].filter((t) => second.has(t));
		const changedBySpec = done ? stable.filter((t) => !done.has(t)) : [];
		const tests = stable.filter((t) => !changedBySpec.includes(t));
		writeFileSync(file, `${JSON.stringify({ task: ctx.task.slug, commit: ctx.task.baseCommit, recordedAt: new Date().toISOString(), flaky, changedBySpec, tests }, null, "\t")}\n`);
		return { tests: tests.length, flaky, changedBySpec };
	} finally { rmSync(dir, { recursive: true, force: true }); }
}

export type { SddArm };
