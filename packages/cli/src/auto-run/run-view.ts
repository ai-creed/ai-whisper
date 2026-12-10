import { countEvents, deriveRunState, rawOutcome, type RunState } from "./run-state.js";
import {
	listRunRecords,
	runWorkflowType,
	type RunEvent,
	type RunRecord,
} from "./run-store.js";
import type { StateReader } from "./state-reader.js";
import { observeRun } from "./wait.js";

export interface RunView {
	id: string;
	name: string;
	type: string;
	state: RunState;
	phase: string | null;
	round: number | null;
	reason: string | null;
	repoRoot: string;
	worktree: string;
	branch: string;
	baseCommit: string;
	createdAt: string;
	restarts: number;
	judgementResumes: number;
	operatorResumes: number;
	maxJudgementResumes: number;
}

export interface RunViewDeps {
	reader: StateReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
}

const OUTCOME_STATES: readonly RunState[] = [
	"halted",
	"pair_lost",
	"stalled",
	"setup_failed",
	"canceled",
];

function lastParkedReason(events: RunEvent[]): string | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		if (event.type === "parked") {
			return typeof event.reason === "string" ? event.reason : null;
		}
	}
	return null;
}

export function readRunViews(deps: RunViewDeps): RunView[] {
	return listRunRecords().map((record) => {
		const observation = observeRun(record.runId, deps);
		const state = deriveRunState(observation);
		let reason: string | null = null;
		if (state === "parked") reason = lastParkedReason(observation.events);
		else if (OUTCOME_STATES.includes(state)) reason = rawOutcome(observation)?.detail ?? null;
		return {
			id: record.runId,
			name: record.name,
			type: runWorkflowType(record),
			state,
			phase: observation.workflow?.phaseName ?? null,
			round: observation.workflow?.round ?? null,
			reason: reason === "" ? null : reason,
			repoRoot: record.repoRoot,
			worktree: record.worktree,
			branch: record.branch,
			baseCommit: record.baseCommit,
			createdAt: record.createdAt,
			restarts: countEvents(observation.events, "restart"),
			judgementResumes: countEvents(observation.events, "judgement_resume"),
			operatorResumes: countEvents(observation.events, "operator_resume"),
			maxJudgementResumes: record.maxJudgementResumes,
		};
	});
}
