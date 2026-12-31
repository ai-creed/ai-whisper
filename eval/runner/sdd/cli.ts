import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createCampaign, loadCampaign, pinDrift, PURPOSES, readPins, readRows, runKey, SDD_ARMS, uncommittedInputs, vendorOf, type SddArm, type SddCampaign, type SddRow, type Seats } from "./campaign.ts";
import { preflight, resolveMachine } from "./machine.ts";
import { loadRepoTask, type RepoTask } from "./repo-task.ts";
import { describeGrade, recordBaseline, runNext, verifyTask, type RunContext } from "./run.ts";
import type { Login } from "./run-host.ts";
import type { Vendor } from "./transcripts.ts";

const repoRoot = join(import.meta.dirname, "..", "..", "..");
const USAGE = `usage: pnpm eval:sdd <command> --git-dir <folder with git 2.46+> [options]     (Linux, root, in a container)
  preflight --arm <arm>...           check the machine and the sandbox
  verify-task --task <slug>          grade the builds that already exist; no agent runs
  baseline --task <slug>             record which earlier tests a build must keep passing (runs the suite three times)
  dry-run                            one run per arm with fake agents on auto-run-remove; no API use
  init --campaign <id> --task <slug> --purpose <smoke|pilot|scored> --trials <n> --seat <arm>.<builder|reviewer>=<model id>[:<effort>]...
  run --campaign <id> [--key <arm>/<trial>] [--all]     the next run, one named run, or every run that is left
  status --campaign <id>
options:
  --run-root <dir>                   workspaces (default /var/lib/whisper-eval)
  --seed <n>                         run order (default 1)
  --claude-token-file <file>         an OAuth token from \`claude setup-token\`; a value starting with sk-ant-api is used as an API key
  --codex-auth-file <file>           a Codex auth.json; it is updated when Codex renews it
arms: ${SDD_ARMS.join(", ")}`;

class UsageError extends Error {}
const { values: opt, positionals } = parseArgs({
	args: process.argv.slice(2).filter((a, i) => !(i === 0 && a === "--")),
	allowPositionals: true,
	options: {
		campaign: { type: "string" }, task: { type: "string" }, arm: { type: "string", multiple: true }, purpose: { type: "string" }, trials: { type: "string" }, seed: { type: "string", default: "1" },
		seat: { type: "string", multiple: true }, key: { type: "string" }, all: { type: "boolean", default: false }, "git-dir": { type: "string" }, "run-root": { type: "string", default: "/var/lib/whisper-eval" },
		"claude-token-file": { type: "string" }, "codex-auth-file": { type: "string" },
	},
});
const need = (name: "campaign" | "task" | "purpose" | "trials" | "git-dir"): string => { const v = opt[name]; if (!v) throw new UsageError(`--${name} is required`); return v; };
const campaignDir = (id: string): string => join(repoRoot, "eval", "results", id);
const task = (slug: string): RepoTask => loadRepoTask(join(repoRoot, "eval", "repo-tasks", slug));
const print = (line: string): void => { console.log(`${new Date().toISOString().slice(11, 19)} ${line}`); };
const arm = (s: string): SddArm => { const a = SDD_ARMS.find((x) => x === s); if (!a) throw new UsageError(`unknown arm ${s}`); return a; };
const machineFor = (vendors: Vendor[]): ReturnType<typeof resolveMachine> => resolveMachine({ repoRoot, runRoot: opt["run-root"], gitDir: need("git-dir"), vendors });
const NO_LOGIN: Login = { claudeToken: null, codexAuthFile: null };

function parseSeats(list: string[]): Partial<Record<SddArm, Seats>> {
	const found: Partial<Record<SddArm, Partial<Seats>>> = {};
	for (const s of list) {
		const m = /^([\w-]+)\.(builder|reviewer)=([^:]+)(?::(\w+))?$/.exec(s);
		if (!m) throw new UsageError(`cannot read --seat ${s}`);
		(found[arm(m[1]!)] ??= {})[m[2] as "builder" | "reviewer"] = { model: m[3]!, effort: m[4] ?? null };
	}
	for (const [a, seats] of Object.entries(found)) if (!seats.builder || !seats.reviewer) throw new UsageError(`${a} needs a builder and a reviewer seat`);
	return found as Partial<Record<SddArm, Seats>>;
}

function login(vendors: Vendor[]): Login {
	const out: Login = { ...NO_LOGIN };
	if (vendors.includes("claude")) {
		if (!opt["claude-token-file"]) throw new UsageError("--claude-token-file is required");
		const value = readFileSync(opt["claude-token-file"], "utf8").trim();
		out.claudeToken = { name: value.startsWith("sk-ant-api") ? "ANTHROPIC_API_KEY" : "CLAUDE_CODE_OAUTH_TOKEN", value };
	}
	if (vendors.includes("codex")) {
		if (!opt["codex-auth-file"] || !existsSync(opt["codex-auth-file"])) throw new UsageError("--codex-auth-file is required");
		out.codexAuthFile = opt["codex-auth-file"];
	}
	return out;
}

const describeRow = (r: SddRow): string => [
	`${runKey(r)} attempt ${r.attempt}: ${r.valid ? "" : `NOT VALID (${r.invalid.join("; ")}) `}${r.stop}${r.stopReason ? ` (${r.stopReason})` : ""}, ${Math.round(r.seconds / 60)} min, ${r.costUsd === null ? "cost unknown" : `$${r.costUsd.toFixed(2)}`}`,
	`  rounds: ${r.phases.map((p) => `${p.name} ${p.reviews} (${p.findings} findings${p.limitReached ? ", limit reached" : ""}${p.operatorReplies ? `, fixed reply sent ${p.operatorReplies} time(s)` : ""})`).join(", ")}`,
	`  after execution ${r.afterExecution ? describeGrade(r.afterExecution) : "not reached"}`,
	`  final           ${describeGrade(r.final)}`,
].join("\n");

async function dryRun(): Promise<boolean> {
	const t = task("auto-run-remove");
	const m = machineFor([]);
	const id = `dry-run-sdd-${Date.now()}`;
	const fakes = join(m.runRoot, "dry-run", id);
	mkdirSync(join(fakes, "solutions"), { recursive: true });
	const agent = join(fakes, "agent.mjs");
	copyFileSync(join(repoRoot, "eval/runner/fakes/fake-sdd-agent.mjs"), agent);
	const [, first, merged] = t.knownBuilds;
	if (!first || !merged) throw new Error("the dry run needs the task's finished builds");
	for (const [name, b] of [["execution", first], ["fix", merged]] as const) execFileSync("git", ["archive", "--format=tar", "-o", join(fakes, "solutions", `${name}.tar`), b.commit], { cwd: repoRoot });
	m.sandbox.own(fakes);
	const machine = { ...m, commands: { claude: agent, codex: agent }, commandBinds: [...m.commandBinds, { from: fakes, to: fakes }] };
	const problems: string[] = [];
	try {
		const seat = (model: string): { model: string; effort: null } => ({ model, effort: null });
		const pins = readPins({ repoRoot, task: t, arms: [...SDD_ARMS], commands: { claude: agent, codex: agent }, gitDir: m.gitDir });
		createCampaign(campaignDir(id), { id, task: t.slug, purpose: "dry-run", seed: 1, pins, trials: 1, seats: Object.fromEntries(SDD_ARMS.map((a) => [a, { builder: seat("fake-builder-1"), reviewer: seat("fake-reviewer-1") }])) });
		const ctx: RunContext = { repoRoot, task: t, machine, login: NO_LOGIN, print };
		for (let row = await runNext(ctx, campaignDir(id), null); row; row = row.valid ? await runNext(ctx, campaignDir(id), null) : null) {
			print(describeRow(row));
			const expect = (what: string, ok: boolean): void => { if (!ok) problems.push(`${row.arm}: ${what}`); };
			expect("the run is valid", row.valid);
			expect("the run completed", row.stop === "completed");
			// The fake Codex reviewer never approves the plan, so that arm takes the run past the round limit.
			const planReviews = row.arm === "gpt-only" ? 5 : 2;
			expect(`reviews per phase are 2, ${planReviews}, 0, 2`, row.phases.map((p) => p.reviews).join() === `2,${planReviews},0,2`);
			expect("only the plan of gpt-only reached the limit", row.phases.every((p) => p.limitReached === (row.arm === "gpt-only" && p.name === "plan-writing")));
			// The fake Claude builder stops once with a question in code review.
			expect("only the code review of claude-only needed the fixed reply, once", row.phases.every((p) => p.operatorReplies === (row.arm === "claude-only" && p.name === "code-review" ? 1 : 0)));
			expect("one builder session and one per review", row.sessions === 5 + planReviews);
			expect(`the first build scores ${first.requirementsPassed}`, row.afterExecution?.requirements?.passed === first.requirementsPassed);
			expect(`the merged build scores ${merged.requirementsPassed}`, row.final.requirements?.passed === merged.requirementsPassed);
			expect("no earlier test is broken", [row.afterExecution, row.final].every((g) => !g?.regressions?.broken.length));
			expect("all gates pass", !Object.values(row.final.gates).includes("fail"));
		}
		if (readRows(campaignDir(id)).length !== 2) problems.push("expected two ledger rows");
	} finally { rmSync(fakes, { recursive: true, force: true }); }
	for (const p of problems) print(`NOT OK ${p}`);
	print(problems.length === 0 ? `DRY RUN OK: ${campaignDir(id)}` : "DRY RUN FAILED");
	return problems.length === 0;
}

async function main(): Promise<number> {
	switch (positionals[0]) {
		case "preflight": {
			const vendors = (opt.arm ?? []).map((a) => vendorOf(arm(a)));
			const problems = await preflight(machineFor(vendors), vendors, repoRoot);
			for (const p of problems) print(`NOT OK ${p}`);
			print(problems.length === 0 ? "machine OK" : `${problems.length} problem(s)`);
			return problems.length === 0 ? 0 : 2;
		}
		case "verify-task": {
			const problems = verifyTask({ repoRoot, task: task(need("task")), machine: machineFor([]), login: NO_LOGIN, print });
			for (const p of problems) print(`NOT OK ${p}`);
			print(problems.length === 0 ? "task OK" : "task NOT OK");
			return problems.length === 0 ? 0 : 2;
		}
		case "baseline": {
			const b = recordBaseline({ repoRoot, task: task(need("task")), machine: machineFor([]), login: NO_LOGIN, print });
			print(`baseline: ${b.tests} tests; ${b.flaky.length} left out as flaky, ${b.changedBySpec.length} because the spec changes them`);
			return 0;
		}
		case "dry-run": return (await dryRun()) ? 0 : 2;
		case "init": {
			const purpose = PURPOSES.find((p) => p === need("purpose") && p !== "dry-run");
			if (!purpose) throw new UsageError("--purpose is smoke, pilot or scored");
			const t = task(need("task")), seats = parseSeats(opt.seat ?? []), arms = Object.keys(seats) as SddArm[], id = need("campaign"), trials = Number(need("trials"));
			if (arms.length === 0) throw new UsageError("--seat is required");
			if (!Number.isInteger(trials) || trials < 1) throw new UsageError("--trials must be a positive whole number");
			if (purpose !== "smoke" && !t.scored) throw new UsageError(`${t.slug} is a smoke task`);
			const m = machineFor(arms.map(vendorOf));
			const c = createCampaign(campaignDir(id), { id, task: t.slug, purpose, seed: Number(opt.seed), seats, trials, pins: readPins({ repoRoot, task: t, arms, commands: m.commands, gitDir: m.gitDir }) });
			print(`${id}: ${c.runs.map(runKey).join(", ")}`);
			return 0;
		}
		case "run": {
			const dir = campaignDir(need("campaign"));
			const c: SddCampaign = loadCampaign(dir);
			const t = task(c.task), arms = Object.keys(c.seats) as SddArm[], vendors = arms.map(vendorOf), m = machineFor(vendors);
			const problems = [
				...uncommittedInputs(repoRoot).map((f) => `not committed: ${f}`),
				...pinDrift(c.pins, readPins({ repoRoot, task: t, arms, commands: m.commands, gitDir: m.gitDir })),
				...(await preflight(m, vendors, repoRoot)),
			];
			if (problems.length > 0) { for (const p of problems) print(`NOT OK ${p}`); return 3; }
			const ctx: RunContext = { repoRoot, task: t, machine: m, login: login(vendors), print };
			for (;;) {
				const row = await runNext(ctx, dir, opt.key ?? null);
				if (row) print(describeRow(row));
				if (!row?.valid) return row ? 2 : 0;
				if (!opt.all || opt.key) return 0;
			}
		}
		case "status": {
			const dir = campaignDir(need("campaign")), c = loadCampaign(dir);
			console.log(`${c.id}: ${c.purpose} runs of ${c.task}`);
			for (const r of c.runs) console.log(`${runKey(r)}: ${r.status}, ${r.attempts} attempt(s)`);
			for (const r of readRows(dir)) console.log(describeRow(r));
			return 0;
		}
		default: throw new UsageError("unknown command");
	}
}

main().then((code) => process.exit(code), (e: unknown) => {
	console.error(e instanceof UsageError ? `${e.message}\n\n${USAGE}` : e);
	process.exit(1);
});
