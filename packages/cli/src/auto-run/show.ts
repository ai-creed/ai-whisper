import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { createActivityLookup, type ActivityLookup } from "./activity.js";
import { MOUNT_SCREEN } from "./mount-screen.js";
import {
	AUTO_RUN_AGENTS,
	resolveRun,
	runDir,
	type AutoRunAgent,
	type RunEvent,
} from "./run-store.js";
import {
	readRunDetail,
	type RunView,
	type RunViewDeps,
	type RunViewDetail,
} from "./run-view.js";
import {
	isBusy,
	type LifecycleRow,
	type WorkflowHistory,
} from "./state-reader.js";
import { readRunTimeline } from "./timeline.js";
import {
	readTranscriptEntries,
	runIntervals,
	type TimelineEntry,
} from "./transcripts.js";
import { groupTimeline, type PhaseItem } from "./turns.js";

const LAST_MESSAGES = 3;
const MESSAGE_CUT = 600;

export type HistoryItem =
	| { kind: "halt"; at: string; reason: string | null }
	| {
			kind: "judgement_resume";
			at: string;
			reason: string;
			message: string;
			number: number;
			origin: string | null;
	  }
	| {
			kind: "operator_resume";
			at: string;
			message: string;
			origin: string | null;
	  }
	| { kind: "restart"; at: string; origin: string | null }
	| { kind: "parked"; at: string; reason: string; origin: string | null }
	| {
			kind:
				| "limit_wait"
				| "limit_resumed"
				| "limit_wait_expired"
				| "limit_wait_abandoned";
			at: string;
	  };

export interface RunTimelineData {
	detail: RunViewDetail;
	busy: boolean;
	entries: TimelineEntry[];
	/** Agents with a transcript that could not be read, so `entries` may lack their newest ones. */
	partlyRead: ReadonlySet<AutoRunAgent>;
	phases: PhaseItem[];
	history: WorkflowHistory | null;
}

export interface ShowAgent {
	agent: AutoRunAgent;
	role: "implementer" | "reviewer";
	alive: boolean;
	exitedAt: string | null;
	lastEntryAt: string | null;
	lastOutputAt: string | null;
	lastMessages: Array<{ at: string; text: string }>;
	sessionLog: string | null;
	screen: { cols: number; rows: number };
}

export interface ShowTurn {
	id: string;
	agent: AutoRunAgent | "ai-whisper";
	role: "implementer" | "reviewer" | null;
	round: number | null;
	startedAt: string;
	endedAt: string | null;
	entryCount: number;
	summary: string | null;
}

export interface ShowPhase {
	name: string | null;
	startedAt: string | null;
	endedAt: string | null;
	outcome: string | null;
	turns: ShowTurn[];
}

export interface ShowData {
	run: RunView;
	agents: ShowAgent[];
	phases: ShowPhase[];
	history: HistoryItem[];
}

/**
 * A restart halts the workflow itself before resuming it. That halt is the restart's own, also when
 * its host died before the resume, so `restart_resumed` is not required after it.
 */
function isRecoveryHalt(row: LifecycleRow, events: RunEvent[]): boolean {
	const haltedMs = Date.parse(row.at);
	const restart = events
		.filter(
			(event) => event.type === "restart" && Date.parse(event.at) <= haltedMs,
		)
		.at(-1);
	if (!restart || restart.resume !== true || restart.reason !== row.reason)
		return false;
	const restartMs = Date.parse(restart.at);
	return !events.some(
		(event) =>
			event.type === "restart_resumed" &&
			Date.parse(event.at) >= restartMs &&
			Date.parse(event.at) < haltedMs,
	);
}

function textOf(value: unknown): string {
	return typeof value === "string" ? value : "";
}

/** Newest first. */
export function buildHistory(
	events: RunEvent[],
	lifecycle: LifecycleRow[],
): HistoryItem[] {
	const items: HistoryItem[] = [];
	for (const row of lifecycle) {
		if (row.name === "halted" && !isRecoveryHalt(row, events)) {
			items.push({ kind: "halt", at: row.at, reason: row.reason });
		}
	}
	let judgements = 0;
	for (const event of events) {
		const { at } = event;
		const origin = typeof event.origin === "string" ? event.origin : null;
		switch (event.type) {
			case "judgement_resume":
				items.push({
					kind: event.type,
					at,
					reason: textOf(event.reason),
					message: textOf(event.message),
					number: ++judgements,
					origin,
				});
				break;
			case "operator_resume":
				items.push({
					kind: event.type,
					at,
					message: textOf(event.message),
					origin,
				});
				break;
			case "restart":
				items.push({ kind: event.type, at, origin });
				break;
			case "parked":
				items.push({
					kind: event.type,
					at,
					reason: textOf(event.reason),
					origin,
				});
				break;
			case "limit_wait":
			case "limit_resumed":
			case "limit_wait_expired":
			case "limit_wait_abandoned":
				items.push({ kind: event.type, at });
				break;
		}
	}
	// Reversed after a stable sort, so equal times come out in the reverse of the order `log` prints.
	return items.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).reverse();
}

function load(
	run: string,
	deps: RunViewDeps,
	lookup: ActivityLookup,
): RunTimelineData {
	const record = resolveRun(run);
	const detail = readRunDetail(record, deps, lookup);
	const { events } = detail.observation;

	let busy = detail.busy;
	let history: WorkflowHistory | null = null;
	if (!busy && record.workflowId !== null) {
		try {
			history = deps.facts.readWorkflowHistoryStrict(record.workflowId, events);
		} catch (error) {
			if (!isBusy(error)) throw error;
			busy = true;
		}
	}

	const intervals = runIntervals(
		record.runId,
		record,
		(host) => deps.isHostAlive(host),
		deps.nowMs,
	);
	const partlyRead = new Set<AutoRunAgent>();
	const transcripts = AUTO_RUN_AGENTS.flatMap((agent) =>
		readTranscriptEntries(
			lookup.files(record.runId, record, agent),
			agent,
			intervals,
			() => partlyRead.add(agent),
		),
	);
	const entries = readRunTimeline(record.runId, record, {
		history,
		events,
		transcripts,
	});
	// Without the history the entries cannot be split, and one null phase would pass for the answer.
	const phases = busy ? [] : groupTimeline({ entries, history, record });
	return { detail, busy, entries, partlyRead, phases, history };
}

function lookupFor(deps: RunViewDeps): ActivityLookup {
	return createActivityLookup({
		...(deps.home === undefined ? {} : { home: deps.home }),
		isHostAlive: (host) => deps.isHostAlive(host),
		nowMs: deps.nowMs,
	});
}

/** Writes nothing: transcripts are read where they are, never copied first. */
export function loadRunTimeline(
	run: string,
	deps: RunViewDeps,
): RunTimelineData {
	return load(run, deps, lookupFor(deps));
}

function fileStat(file: string): { mtimeMs: number } | null {
	try {
		const stat = statSync(file);
		return stat.isFile() ? stat : null;
	} catch {
		return null;
	}
}

function latestTime(times: Array<string | null>): string | null {
	return times.reduce<string | null>(
		(max, at) =>
			at !== null && (max === null || Date.parse(at) > Date.parse(max))
				? at
				: max,
		null,
	);
}

function showAgent(
	data: RunTimelineData,
	agent: AutoRunAgent,
	lookup: ActivityLookup,
): ShowAgent {
	const { record, events, hostAlive } = data.detail.observation;
	const boundAt = events.map((event) => event.type).lastIndexOf("pair_bound");
	const exit =
		boundAt < 0
			? undefined
			: events
					.slice(boundAt + 1)
					.find(
						(event) => event.type === "agent_exited" && event.agent === agent,
					);
	const own = data.entries.filter((entry) => entry.actor === agent);
	const log = path.resolve(runDir(record.runId), `mount-${agent}.log`);
	const logStat = fileStat(log);
	const subagents = lookup.newestSubagent(record.runId, record, agent);
	const known = !data.busy && subagents.known && !data.partlyRead.has(agent);
	return {
		agent,
		role: agent === record.implementer ? "implementer" : "reviewer",
		alive: hostAlive && boundAt >= 0 && exit === undefined,
		exitedAt: exit?.at ?? null,
		lastEntryAt: known
			? latestTime([...own.map((entry) => entry.at), subagents.at])
			: null,
		lastOutputAt: logStat ? new Date(logStat.mtimeMs).toISOString() : null,
		lastMessages: own
			.filter((entry) => entry.kind === "message")
			.slice(-LAST_MESSAGES)
			.reverse()
			.map((entry) => ({
				at: entry.at,
				text: entry.text.slice(0, MESSAGE_CUT),
			})),
		sessionLog: logStat ? log : null,
		screen: { cols: MOUNT_SCREEN.cols, rows: MOUNT_SCREEN.rows },
	};
}

/**
 * The database can lock after the workflow itself was read. A phase or a turn beside empty `phases`
 * would then contradict them, so a busy answer looks the same whichever read was busy.
 */
function withoutLiveFacts(view: RunView): RunView {
	return {
		...view,
		phase: null,
		round: null,
		lastEntryAt: null,
		turn: null,
		quiet: null,
		progress: null,
		stateSince: null,
	};
}

export function buildShow(run: string, deps: RunViewDeps): ShowData {
	const lookup = lookupFor(deps);
	const data = load(run, deps, lookup);
	const { record, events } = data.detail.observation;
	const { view } = data.detail;
	return {
		run: data.busy ? withoutLiveFacts(view) : view,
		agents: [record.implementer, record.reviewer].map((agent) =>
			showAgent(data, agent, lookup),
		),
		phases: data.phases
			.map(({ name, startedAt, endedAt, outcome, items }) => ({
				name,
				startedAt,
				endedAt,
				outcome,
				turns: items
					.map(({ entries, summary, ...turn }) => ({
						...turn,
						entryCount: entries.length,
						summary,
					}))
					.reverse(),
			}))
			.reverse(),
		history: data.busy
			? []
			: buildHistory(events, data.history?.lifecycle ?? []),
	};
}

const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 500;

export interface TurnPage {
	turnId: string;
	entries: Array<Pick<TimelineEntry, "at" | "actor" | "kind" | "text">>;
	nextCursor: string | null;
}

function cursorTag(runId: string, itemId: string): string {
	return createHash("sha256")
		.update(`${runId}\n${itemId}`)
		.digest("hex")
		.slice(0, 12);
}

/**
 * A cursor counts from the item's oldest entry, so it stays on the same entry as newer ones are
 * appended, and its tag keeps it from being read against another run or item.
 */
function cursorIndex(cursor: string, tag: string, count: number): number {
	const match = /^c([1-9]\d*)\.([0-9a-f]{12})$/.exec(cursor);
	const index = Number(match?.[1]);
	if (match?.[2] !== tag || index < 2 || index > count) {
		throw new Error(`Not a cursor of this run and turn: ${cursor}`);
	}
	return index;
}

/** One item's entries, newest first. */
export function buildTurnPage(
	run: string,
	opts: { turnId: string; before?: string; limit?: number },
	deps: RunViewDeps,
): TurnPage {
	const { turnId, before, limit = DEFAULT_PAGE_LIMIT } = opts;
	if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE_LIMIT) {
		throw new Error(
			`--limit must be a whole number from 1 to ${MAX_PAGE_LIMIT}.`,
		);
	}
	const data = loadRunTimeline(run, deps);
	// A busy database leaves no items, which would read as an unknown turn.
	if (data.busy) throw new Error("The database is busy; try again.");
	const item = data.phases
		.flatMap((phase) => phase.items)
		.find((candidate) => candidate.id === turnId);
	const { record } = data.detail.observation;
	if (!item) throw new Error(`Unknown turn ${turnId} in run ${record.name}.`);

	const tag = cursorTag(record.runId, turnId);
	const end =
		before === undefined
			? item.entries.length
			: cursorIndex(before, tag, item.entries.length) - 1;
	const start = Math.max(0, end - limit);
	return {
		turnId,
		entries: item.entries
			.slice(start, end)
			.reverse()
			.map(({ at, actor, kind, text }) => ({ at, actor, kind, text })),
		nextCursor: start > 0 ? `c${start + 1}.${tag}` : null,
	};
}
