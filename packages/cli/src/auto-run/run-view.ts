import { statSync } from "node:fs";
import { createActivityLookup, type ActivityLookup } from "./activity.js";
import { readTaskProgress, type TaskProgress } from "./progress.js";
import { isLive, isQuiet, runEndTime, stateSince } from "./run-facts.js";
import {
	countEvents,
	deriveRunState,
	rawOutcome,
	type RunObservation,
	type RunState,
} from "./run-state.js";
import {
	listRunRecords,
	runWorkflowType,
	type AutoRunAgent,
	type RunEvent,
	type RunRecord,
} from "./run-store.js";
import {
	isBusy,
	type RunFactsReader,
	type StateReader,
	type WorkflowFacts,
} from "./state-reader.js";
import { observeRun } from "./wait.js";
import { readSupervisor, type WaiterAlive } from "./waiters.js";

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
	lastEntryAt: string | null;
	turn: { agent: AutoRunAgent; role: "implementer" | "reviewer"; round: number; since: string } | null;
	quiet: boolean | null;
	progress: TaskProgress | null;
	supervisor: { origin: string | null; since: string } | null;
	startedBy: { origin: string | null } | null;
	worktreePresent: boolean;
	stateSince: string | null;
}

export interface RunViewDeps {
	reader: StateReader;
	facts: RunFactsReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
	isWaiterAlive: WaiterAlive;
	noticeCapMs: number;
	home?: string;
}

export interface RunViewDetail {
	view: RunView;
	observation: RunObservation;
	busy: boolean;
	facts: WorkflowFacts | null;
	/** Not read for an ended run or a busy database, and `known` is then false. */
	activity: Record<AutoRunAgent, { at: string | null; known: boolean }>;
	endTime: string | null;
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

function isDirectory(dir: string): boolean {
	try {
		return statSync(dir).isDirectory();
	} catch {
		return false;
	}
}

export function readRunDetail(
	record: RunRecord,
	deps: RunViewDeps,
	lookup: ActivityLookup,
): RunViewDetail {
	let busy = false;
	const unlessBusy = <T>(read: () => T): T | null => {
		try {
			return read();
		} catch (error) {
			if (!isBusy(error)) throw error;
			busy = true;
			return null;
		}
	};
	const observation = observeRun(record.runId, {
		reader: {
			...deps.reader,
			readWorkflow: (workflowId) => unlessBusy(() => deps.facts.readWorkflowStrict(workflowId)),
		},
		nowMs: deps.nowMs,
		isHostAlive: (host) => deps.isHostAlive(host),
	});
	const state = deriveRunState(observation);
	let reason: string | null = null;
	if (state === "parked") reason = lastParkedReason(observation.events);
	else if (OUTCOME_STATES.includes(state)) reason = rawOutcome(observation)?.detail ?? null;

	const live = isLive(state);
	const facts =
		live && !busy && record.workflowId !== null
			? unlessBusy(() => deps.facts.readWorkflowFacts(record.workflowId!))
			: null;

	const activity: RunViewDetail["activity"] = {
		claude: { at: null, known: false },
		codex: { at: null, known: false },
	};
	let lastEntryAt: string | null = null;
	let turn: RunView["turn"] = null;
	let quiet: boolean | null = null;
	let progress: TaskProgress | null = null;
	if (live && !busy) {
		for (const agent of ["claude", "codex"] as const) {
			const newest = lookup.newest(record.runId, record, agent);
			const handback = facts?.lastHandbackAt[agent];
			if (
				newest.known &&
				handback !== undefined &&
				(newest.at === null || Date.parse(handback) > Date.parse(newest.at))
			) {
				newest.at = handback;
			}
			activity[agent] = newest;
		}
		const { claude, codex } = activity;
		if (claude.known && codex.known) {
			lastEntryAt =
				[claude.at, codex.at]
					.filter((at): at is string => at !== null)
					.sort((a, b) => Date.parse(a) - Date.parse(b))
					.at(-1) ?? null;
		}
		const open = facts?.openTurn ?? null;
		if (open) {
			turn = {
				agent: open.agent,
				role: open.agent === record.implementer ? "implementer" : "reviewer",
				round: open.round,
				since: open.since,
			};
		}
		if (facts && observation.workflow) {
			quiet = isQuiet({
				state,
				workflowStatus: observation.workflow.status,
				turnSince: open?.since ?? null,
				holderActivity: open ? activity[open.agent] : { at: null, known: true },
				nowMs: deps.nowMs,
				capMs: deps.noticeCapMs,
			});
		}
		if (observation.workflow?.phaseName === "plan-execution") {
			progress = readTaskProgress(record.worktree);
		}
	}

	const view: RunView = {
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
		lastEntryAt,
		turn,
		quiet,
		progress,
		supervisor: live ? readSupervisor(record.runId, deps.isWaiterAlive) : null,
		startedBy: record.startedBy ? { origin: record.startedBy.origin } : null,
		worktreePresent: isDirectory(record.worktree),
		stateSince: busy ? null : stateSince(state, observation, facts?.resumes ?? []),
	};
	return { view, observation, busy, facts, activity, endTime: runEndTime(state, observation) };
}

function readRunDetails(deps: RunViewDeps): RunViewDetail[] {
	const lookup = createActivityLookup({
		...(deps.home === undefined ? {} : { home: deps.home }),
		isHostAlive: (host) => deps.isHostAlive(host),
		nowMs: deps.nowMs,
	});
	return listRunRecords().map((record) => readRunDetail(record, deps, lookup));
}

export function readRunViews(deps: RunViewDeps): RunView[] {
	return readRunDetails(deps).map((detail) => detail.view);
}

/** Both filters narrow ended runs only: a live run is always kept. */
export function readFilteredViews(
	deps: RunViewDeps,
	filter: { live: boolean; sinceMs: number | "all" },
): { views: RunView[]; hidden: number } {
	const all = readRunDetails(deps);
	const views = all
		.filter(({ view, endTime }) => {
			if (isLive(view.state)) return true;
			if (filter.live && !view.worktreePresent) return false;
			if (filter.sinceMs === "all") return true;
			return endTime !== null && Date.parse(endTime) >= deps.nowMs - filter.sinceMs;
		})
		.map((detail) => detail.view);
	return { views, hidden: all.length - views.length };
}
