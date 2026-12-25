import type { AutoRunAgent, RunRecord } from "./run-store.js";
import type { HandoffRow, PhaseRunRow, WorkflowHistory } from "./state-reader.js";
import type { TimelineEntry } from "./transcripts.js";

const SUMMARY_CUT = 300;
const OPEN_STATUSES = ["pending", "deferred", "accepted"];

export interface TurnItem {
	id: string;
	agent: AutoRunAgent | "ai-whisper";
	role: "implementer" | "reviewer" | null;
	round: number | null;
	startedAt: string;
	endedAt: string | null;
	entries: TimelineEntry[];
	summary: string | null;
}

export interface PhaseItem {
	name: string | null;
	startedAt: string | null;
	endedAt: string | null;
	outcome: string | null;
	items: TurnItem[];
}

/** A handoff's range of timeline positions, both ends included. */
interface Turn {
	handoff: HandoffRow;
	start: number;
	end: number;
	endedAt: string | null;
}

interface Placed {
	phaseRunId: string | null;
	item: TurnItem;
}

/** When a turn without a handback ended, or null while it is open. */
function closedAt(handoff: HandoffRow, history: WorkflowHistory): string | null {
	if (!OPEN_STATUSES.includes(handoff.status)) return handoff.resolvedAt ?? handoff.lastActivityAt;
	const run = history.phaseRuns.find((r) => r.phaseRunId === handoff.phaseRunId);
	if (run && run.endedAt !== null) return run.endedAt;
	const { status, updatedAt } = history.workflow;
	return status === "done" || status === "canceled" ? updatedAt : null;
}

/** The turns in the order they start, none reaching into the next. */
function turnRanges(entries: TimelineEntry[], history: WorkflowHistory): Turn[] {
	const own = new Map<string, { first: number; last: number; handedBack: boolean }>();
	entries.forEach((entry, position) => {
		if (!entry.ref || !("handoffId" in entry.ref)) return;
		const { handoffId, part } = entry.ref;
		const known = own.get(handoffId) ?? { first: position, last: position, handedBack: false };
		known.last = position;
		known.handedBack ||= part === "handback";
		own.set(handoffId, known);
	});

	const turns: Turn[] = [];
	for (const handoff of history.handoffs) {
		const mine = own.get(handoff.handoffId);
		if (!mine) continue;
		let end = mine.last;
		let endedAt = handoff.handedBackAt;
		if (!mine.handedBack) {
			endedAt = closedAt(handoff, history);
			if (endedAt === null) {
				end = entries.length - 1;
			} else {
				const endMs = Date.parse(endedAt);
				// Entries are in time order, so those before the end time are a prefix.
				const before = entries.filter((entry) => Date.parse(entry.at) < endMs).length;
				end = Math.max(mine.last, before - 1);
			}
		}
		turns.push({ handoff, start: mine.first, end, endedAt });
	}
	turns.sort((a, b) => a.start - b.start);
	// The later turn takes what two ranges share. An earlier turn also stops there when it would
	// outlast the later one, because every item must stay one unbroken range.
	turns.forEach((turn, index) => {
		const next = turns[index + 1];
		if (next) turn.end = Math.min(turn.end, next.start - 1);
	});
	return turns;
}

function turnItem(turn: Turn, entries: TimelineEntry[], record: RunRecord): TurnItem {
	const { handoff } = turn;
	const range = entries.slice(turn.start, turn.end + 1);
	const last = range.filter((e) => e.kind === "message" && e.actor === handoff.target).at(-1);
	return {
		id: `t-${handoff.handoffId}`,
		agent: handoff.target,
		role: handoff.target === record.implementer ? "implementer" : "reviewer",
		round: handoff.round,
		startedAt: handoff.createdAt,
		endedAt: turn.endedAt,
		entries: range,
		summary: last ? last.text.slice(0, SUMMARY_CUT) : null,
	};
}

/**
 * Splits the timeline into phases, each holding the agents' turns and the `ai-whisper` items
 * between them, oldest first. Entries are assigned by their position, never by comparing times,
 * since several often share a timestamp.
 */
export function groupTimeline(input: {
	entries: TimelineEntry[];
	history: WorkflowHistory | null;
	record: RunRecord;
}): PhaseItem[] {
	const { entries, history, record } = input;
	const phaseRuns: PhaseRunRow[] = history?.phaseRuns ?? [];
	const turns = history ? turnRanges(entries, history) : [];

	// The phase run each position lies in; positions before the first start belong to the first.
	let firstRun: string | null = null;
	for (const entry of entries) {
		if (entry.ref && "phaseRunId" in entry.ref) {
			firstRun = entry.ref.phaseRunId;
			break;
		}
	}
	let current = firstRun;
	const runAt = entries.map((entry) => {
		if (entry.ref && "phaseRunId" in entry.ref) current = entry.ref.phaseRunId;
		return current;
	});

	const placed: Placed[] = [];
	let turnIndex = 0;
	let previousTurn = "start";
	let gap: Placed | null = null;
	let position = 0;
	while (position < entries.length) {
		const turn = turns[turnIndex];
		if (turn && position === turn.start) {
			const known = phaseRuns.some((r) => r.phaseRunId === turn.handoff.phaseRunId);
			placed.push({
				phaseRunId: known ? turn.handoff.phaseRunId : runAt[position]!,
				item: turnItem(turn, entries, record),
			});
			previousTurn = turn.handoff.handoffId;
			gap = null;
			turnIndex++;
			position = turn.end + 1;
			continue;
		}
		const entry = entries[position]!;
		const phaseRunId = runAt[position]!;
		if (gap === null || gap.phaseRunId !== phaseRunId) {
			// The item a run opens with exists before any phase does, so its id cannot name the first one.
			const beforeFirstPhase: boolean =previousTurn === "start" && phaseRunId === firstRun;
			gap = {
				phaseRunId,
				item: {
					id: beforeFirstPhase ? "g-start" : `g-${previousTurn}-${phaseRunId ?? "none"}`,
					agent: "ai-whisper",
					role: null,
					round: null,
					startedAt: entry.at,
					endedAt: entry.at,
					entries: [],
					summary: null,
				},
			};
			placed.push(gap);
		}
		gap.item.entries.push(entry);
		gap.item.endedAt = entry.at;
		position++;
	}

	if (phaseRuns.length === 0) {
		return [{ name: null, startedAt: null, endedAt: null, outcome: null, items: placed.map((p) => p.item) }];
	}
	return phaseRuns.map((run) => ({
		name: run.phaseName,
		startedAt: run.startedAt,
		endedAt: run.endedAt,
		outcome: run.outcome,
		items: placed.filter((p) => p.phaseRunId === run.phaseRunId).map((p) => p.item),
	}));
}
