import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { seededShuffle } from "../random.ts";
import type { RepoTask } from "./repo-task.ts";
import type { Vendor } from "./transcripts.ts";
import { SKILLS } from "./workspace.ts";

export const SDD_ARMS = ["claude-only", "gpt-only"] as const;
export type SddArm = (typeof SDD_ARMS)[number];
export const vendorOf = (arm: SddArm): Vendor => (arm === "claude-only" ? "claude" : "codex");
/** Only `scored` runs may be compared; the report must never mix them. */
export const PURPOSES = ["dry-run", "smoke", "pilot", "scored"] as const;

// `sonnet` and `opus` can move to a newer model in the middle of a campaign.
const exactId = z.string().regex(/\d/, "give the exact model id, not an alias");
const seatSchema = z.object({ model: exactId, effort: z.string().nullable() });
export const seatsSchema = z.object({ builder: seatSchema, reviewer: seatSchema });
export type Seats = z.infer<typeof seatsSchema>;

const pinsSchema = z.object({
	cli: z.record(z.string()),
	node: z.string(),
	git: z.string(),
	hiddenSha256: z.string().nullable(),
	/** Git tree ids of everything that shapes a run. */
	trees: z.record(z.string()),
});
export type SddPins = z.infer<typeof pinsSchema>;

const runSchema = z.object({
	arm: z.enum(SDD_ARMS), trial: z.number().int().positive(),
	status: z.enum(["pending", "running", "done"]), attempts: z.number().int().nonnegative(),
});
export type SddRunEntry = z.infer<typeof runSchema>;
export const campaignSchema = z.object({
	id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/), createdAt: z.string(), task: z.string(), purpose: z.enum(PURPOSES), seed: z.number().int(),
	seats: z.record(z.enum(SDD_ARMS), seatsSchema), pins: pinsSchema, runs: z.array(runSchema),
});
export type SddCampaign = z.infer<typeof campaignSchema>;

export const runKey = (r: { arm: SddArm; trial: number }): string => `${r.arm}/${r.trial}`;

const PINNED_TREES = ["eval/runner", "packages/broker/src/runtime/workflow-registry.ts", ...SKILLS.map((s) => `packages/cli/skills/${s}`)];
const out = (cmd: string, args: string[], cwd?: string): string => execFileSync(cmd, args, { encoding: "utf8", ...(cwd ? { cwd } : {}), stdio: ["ignore", "pipe", "pipe"] }).trim();

export function readPins(input: { repoRoot: string; task: RepoTask; arms: readonly SddArm[]; commands: Record<Vendor, string>; gitDir: string }): SddPins {
	const { repoRoot } = input;
	return {
		cli: Object.fromEntries(input.arms.map((a) => [vendorOf(a), out(input.commands[vendorOf(a)], ["--version"])])),
		node: process.version,
		git: out(join(input.gitDir, "git"), ["--version"]),
		hiddenSha256: input.task.hiddenSha256,
		trees: Object.fromEntries(PINNED_TREES.map((p) => [p, out("git", ["rev-parse", `HEAD:${p}`], repoRoot)])),
	};
}

/** Files that shape a run but are not committed: their content would not be in the pins. */
export function uncommittedInputs(repoRoot: string): string[] {
	return out("git", ["status", "--porcelain", "--", ...PINNED_TREES, "eval/repo-tasks"], repoRoot).split("\n").filter(Boolean);
}

export function pinDrift(pinned: SddPins, live: SddPins): string[] {
	const flat = (p: SddPins): Record<string, string | null> => ({ node: p.node, git: p.git, hidden: p.hiddenSha256, ...Object.fromEntries(Object.entries(p.cli).map(([k, v]) => [`cli.${k}`, v])), ...p.trees });
	const a = flat(pinned), b = flat(live);
	return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).map((k) => `${k}: pinned ${a[k] ?? "nothing"}, now ${b[k] ?? "nothing"}`);
}

export const campaignPath = (dir: string): string => join(dir, "campaign.json");
export function saveCampaign(dir: string, c: SddCampaign): void {
	const tmp = `${campaignPath(dir)}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(campaignSchema.parse(c), null, "\t")}\n`);
	renameSync(tmp, campaignPath(dir));
}
export const loadCampaign = (dir: string): SddCampaign => campaignSchema.parse(JSON.parse(readFileSync(campaignPath(dir), "utf8")));

export function createCampaign(dir: string, input: Omit<SddCampaign, "createdAt" | "runs"> & { trials: number }): SddCampaign {
	if (existsSync(campaignPath(dir))) throw new Error(`${campaignPath(dir)} already exists; pick another --campaign`);
	const { trials, ...rest } = input;
	const arms = Object.keys(input.seats) as SddArm[];
	const runs = arms.flatMap((arm) => Array.from({ length: trials }, (_, i): SddRunEntry => ({ arm, trial: i + 1, status: "pending", attempts: 0 })));
	const c = campaignSchema.parse({ ...rest, createdAt: new Date().toISOString(), runs: seededShuffle(runs, input.seed) });
	mkdirSync(dir, { recursive: true });
	saveCampaign(dir, c);
	return c;
}

const gateSchema = z.enum(["pass", "fail"]);
const gradeSchema = z.object({
	commit: z.string(),
	gates: z.object({ build: gateSchema, typecheck: gateSchema, lint: gateSchema }),
	requirements: z.object({ passed: z.number(), total: z.number(), failed: z.array(z.string()), failedDataLoss: z.array(z.string()), undecided: z.array(z.string()) }).nullable(),
	regressions: z.object({ checked: z.number(), broken: z.array(z.string()), unstable: z.array(z.string()) }).nullable(),
});
export const sddRowSchema = z.object({
	campaign: z.string(), purpose: z.enum(PURPOSES), task: z.string(), arm: z.enum(SDD_ARMS), trial: z.number(), attempt: z.number(),
	/** False: the run does not count and is repeated; `invalid` says why. */
	valid: z.boolean(), invalid: z.array(z.string()),
	stop: z.enum(["completed", "escalated", "time_limit"]), stopReason: z.string().nullable(),
	/** `limitReached` is missing in rows from before 2026-12-31, when a reached limit always ended the run; `operatorReplies` in rows from before the fixed reply, when a builder's stop did. */
	phases: z.array(z.object({ name: z.string(), reviews: z.number(), findings: z.number(), verdicts: z.array(z.string()), limitReached: z.boolean().optional(), operatorReplies: z.number().optional() })),
	/** Seconds the run took, without waits for an account limit. */
	seconds: z.number(), limitWaitSeconds: z.number(), sessions: z.number(),
	usage: z.record(z.object({ inputTokens: z.number(), outputTokens: z.number(), cacheWriteTokens: z.number(), cacheReadTokens: z.number() })),
	costUsd: z.number().nullable(),
	/** The two snapshots: what plan execution delivered, and what the workflow ended on. */
	afterExecution: gradeSchema.nullable(), final: gradeSchema,
	uncommitted: z.array(z.string()), deniedHosts: z.record(z.number()), finishedAt: z.string(),
	seats: seatsSchema, pins: pinsSchema,
});
export type SddRow = z.infer<typeof sddRowSchema>;
const ledger = (dir: string): string => join(dir, "ledger.jsonl");
export function appendRow(dir: string, row: SddRow): void { appendFileSync(ledger(dir), `${JSON.stringify(sddRowSchema.parse(row))}\n`); }
export function readRows(dir: string): SddRow[] {
	return existsSync(ledger(dir)) ? readFileSync(ledger(dir), "utf8").split("\n").filter(Boolean).map((l) => sddRowSchema.parse(JSON.parse(l))) : [];
}
