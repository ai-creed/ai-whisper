import { spawn } from "node:child_process";
import { validateTaskBrief } from "@ai-whisper/broker";
import { renderAutoRunJson } from "../../auto-run/json-output.js";
import { deriveRunState } from "../../auto-run/run-state.js";
import {
	DEFAULT_AUTO_RUN_WORKFLOW_TYPE,
	listRunRecords,
	newRunId,
	parseAutoRunWorkflowType,
	readRunRecord,
	writeRunRecord,
	type AutoRunAgent,
	type RunRecord,
} from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";
import {
	prepareWorktree,
	resolveSpec,
	validateRunName,
} from "../../auto-run/worktree.js";

const DEFAULT_IMPLEMENTER: AutoRunAgent = "claude";
const DEFAULT_REVIEWER: AutoRunAgent = "codex";
const DEFAULT_MAX_JUDGEMENT_RESUMES = 2;
const FINISHED_STATES: readonly string[] = ["done", "canceled"];

export interface AutoRunStartInput {
	cwd: string;
	spec: string;
	name: string;
	workflowType?: string;
	branch?: string;
	base?: string;
	implementer?: AutoRunAgent;
	reviewer?: AutoRunAgent;
	setup?: string;
	maxJudgementResumes?: number;
	origin: string | null;
	reader: StateReader;
	isHostAlive(host: RunRecord["host"]): boolean;
	launchHost(runId: string): void;
	now(): Date;
	randomHex(): string;
}

export interface AutoRunStartResult {
	runId: string;
	name: string;
	workflowType: string;
	repoRoot: string;
	worktree: string;
	branch: string;
	baseCommit: string;
}

// The start steps are synchronous; async keeps the command interface uniform.
// eslint-disable-next-line @typescript-eslint/require-await
export async function runAutoRunStart(input: AutoRunStartInput): Promise<AutoRunStartResult> {
	validateRunName(input.name);
	const workflowType = parseAutoRunWorkflowType(
		input.workflowType ?? DEFAULT_AUTO_RUN_WORKFLOW_TYPE,
	);

	let earlier: RunRecord | null = null;
	for (const existing of listRunRecords()) {
		if (existing.name !== input.name) continue;
		earlier ??= existing;
		const state = deriveRunState(
			observeRun(existing.runId, {
				reader: input.reader,
				nowMs: input.now().getTime(),
				isHostAlive: (host) => input.isHostAlive(host),
			}),
		);
		if (!FINISHED_STATES.includes(state)) {
			throw new Error(
				`auto-run ${input.name} is already ${state} (${existing.runId}); stop it or pick another name.`,
			);
		}
	}

	const spec = resolveSpec({ cwd: input.cwd, spec: input.spec });
	if (workflowType === "quick-task") {
		const { ok, violations } = validateTaskBrief(spec.bytes.toString("utf8"));
		if (!ok) {
			throw new Error(
				[
					"Task brief failed the quick-task scope gate:",
					...violations.map((violation) => `  - ${violation}`),
					"No worktree was created. Fix the brief, split the task, or use spec-driven-development.",
				].join("\n"),
			);
		}
	}
	const implementer = input.implementer ?? DEFAULT_IMPLEMENTER;
	const reviewer = input.reviewer ?? DEFAULT_REVIEWER;
	if (implementer === reviewer) {
		throw new Error(
			`Implementer and reviewer must be different agents (both are ${implementer}).`,
		);
	}

	const branch = input.branch ??
		`${workflowType === "complex-bug-fixing" ? "fix" : "feat"}/${input.name}`;
	let prepared: ReturnType<typeof prepareWorktree>;
	try {
		prepared = prepareWorktree({
			repoRoot: spec.repoRoot,
			name: input.name,
			branch,
			base: input.base ?? "HEAD",
			specPath: spec.specPath,
			specBytes: spec.bytes,
		});
	} catch (error) {
		// A finished run keeps its worktree and branch, so its name cannot simply be reused.
		const leftover =
			error instanceof Error &&
			(error.message.startsWith("Worktree folder already exists") ||
				error.message.startsWith("Branch already exists"));
		if (earlier && leftover) {
			throw new Error(
				`auto-run ${input.name}: the earlier run ${earlier.runId} left its worktree ${earlier.worktree} and branch ${earlier.branch}; pick another name, or remove that worktree and branch first.`,
			);
		}
		throw error;
	}

	const runId = newRunId(input.now(), () => input.randomHex());
	writeRunRecord({
		runId,
		name: input.name,
		repoRoot: spec.repoRoot,
		worktree: prepared.worktree,
		branch,
		baseCommit: prepared.baseCommit,
		workflowType,
		specPath: spec.specPath,
		specSha256: spec.sha256,
		implementer,
		reviewer,
		maxJudgementResumes: input.maxJudgementResumes ?? DEFAULT_MAX_JUDGEMENT_RESUMES,
		setupCommand: input.setup ?? null,
		createdAt: input.now().toISOString(),
		host: null,
		collabId: null,
		workflowId: null,
		startedBy: { origin: input.origin },
	});
	input.launchHost(runId);
	return {
		runId,
		name: input.name,
		workflowType,
		repoRoot: spec.repoRoot,
		worktree: prepared.worktree,
		branch,
		baseCommit: prepared.baseCommit,
	};
}

export function formatAutoRunStartJson(result: AutoRunStartResult, pretty = false): string {
	return renderAutoRunJson(
		{
			id: result.runId,
			name: result.name,
			type: result.workflowType,
			repoRoot: result.repoRoot,
			worktree: result.worktree,
			branch: result.branch,
			baseCommit: result.baseCommit,
		},
		pretty,
	);
}

export function formatAutoRunStart(result: {
	runId: string;
	worktree: string;
	branch: string;
}): string {
	return [
		`Auto-run started: ${result.runId}`,
		`worktree: ${result.worktree}`,
		`branch: ${result.branch}`,
	].join("\n");
}

/** Spawns the detached run host for a run whose record is already written. */
export function launchAutoRunHost(runId: string, mode: "start" | "restart" = "start"): void {
	const record = readRunRecord(runId);
	if (!record) throw new Error(`No auto-run record for ${runId}`);
	const args = [process.argv[1]!, "auto-run", "host", runId];
	if (mode === "restart") args.push("--restart");
	spawn(process.execPath, args, {
		detached: true,
		stdio: "ignore",
		cwd: record.worktree,
	}).unref();
}
