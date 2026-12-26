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
			message: string | null;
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

/**
 * The resumes no event of the run accounts for. The broker records auto-run's own resumes too, each
 * just before the run's event for it, so every such event claims the newest record up to its time.
 */
function outsideResumes(
	events: RunEvent[],
	lifecycle: LifecycleRow[],
): LifecycleRow[] {
	const left = lifecycle.filter((row) => row.name === "resumed");
	const claim = (event: RunEvent, since?: RunEvent): void => {
		const row = left
			.filter(({ at }) => Date.parse(at) <= Date.parse(event.at))
			.at(-1);
		if (!row) return;
		if (since && Date.parse(row.at) < Date.parse(since.at)) return;
		left.splice(left.indexOf(row), 1);
	};
	let restart: RunEvent | undefined;
	let limitWait: RunEvent | undefined;
	for (const event of events) {
		if (event.type === "restart") restart = event;
		else if (event.type === "limit_wait") limitWait = event;
		else if (
			event.type === "judgement_resume" ||
			event.type === "operator_resume"
		)
			claim(event);
		else if (event.type === "restart_resumed") claim(event, restart);
		else if (
			event.type === "limit_resumed" &&
			// In both cases the host resumed nothing: someone else already had, or the pause was theirs.
			event.by !== "external" &&
			limitWait?.workflowWas !== "paused"
		)
			claim(event, limitWait);
	}
	return left;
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
	for (const { at, message } of outsideResumes(events, lifecycle)) {
		items.push({
			kind: "operator_resume",
			at,
			message: message ?? null,
			origin: null,
		});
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

function shortHash(text: string): string {
	return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

const sourceOf = (entry: TimelineEntry): string => entry.source ?? "";

/**
 * Names the oldest entry served: its time, its source, and which of the source's entries of that
 * time it is. A position in the item would not do, because entries of an older time or of another
 * source can reach the timeline after the page was read; within one source, new entries come last.
 * The last part ties the cursor to its run and item.
 */
function cursorOf(
	scope: string,
	entries: TimelineEntry[],
	index: number,
): string {
	const ms = Date.parse(entries[index]!.at);
	const source = sourceOf(entries[index]!);
	const nth = entries
		.slice(0, index + 1)
		.filter((e) => sourceOf(e) === source && Date.parse(e.at) === ms).length;
	const place = `${ms}.${nth}.${Buffer.from(source).toString("base64url")}`;
	return `c${place}.${shortHash(`${scope}\n${place}`)}`;
}

/**
 * How many entries are older than the one a cursor names. Its place follows from the order of the
 * timeline, so it is known also when the entry is gone, for example with its session's transcript.
 */
function cursorIndex(
	scope: string,
	entries: TimelineEntry[],
	cursor: string,
): number {
	const [, place, time, nth, encoded, tag] =
		/^c((-?\d+)\.(\d+)\.([\w-]*))\.([0-9a-f]{12})$/.exec(cursor) ?? [];
	if (place === undefined || tag !== shortHash(`${scope}\n${place}`)) {
		throw new Error(`Not a cursor of this run and turn: ${cursor}`);
	}
	const ms = Number(time);
	const source = Buffer.from(encoded!, "base64url").toString();
	let left = Number(nth);
	for (const [index, entry] of entries.entries()) {
		const entryMs = Date.parse(entry.at);
		if (entryMs < ms) continue;
		if (entryMs > ms || sourceOf(entry) > source) return index;
		if (sourceOf(entry) === source && --left === 0) return index;
	}
	return entries.length;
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

	const scope = `${record.runId}\n${turnId}`;
	const end =
		before === undefined
			? item.entries.length
			: cursorIndex(scope, item.entries, before);
	const start = Math.max(0, end - limit);
	return {
		turnId,
		entries: item.entries
			.slice(start, end)
			.reverse()
			.map(({ at, actor, kind, text }) => ({ at, actor, kind, text })),
		nextCursor: start > 0 ? cursorOf(scope, item.entries, start) : null,
	};
}
