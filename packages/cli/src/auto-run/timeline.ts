import { cpSync, lstatSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
	AUTO_RUN_AGENTS,
	readRunEvents,
	readRunRecord,
	runDir,
	type AutoRunAgent,
	type RunEvent,
	type RunEventType,
	type RunRecord,
	runWorkflowType,
	workflowTypeLabel,
} from "./run-store.js";
import { permissionEventDetail } from "./permission-controller.js";
import type { WorkflowHistory, WorkflowHistoryReader } from "./state-reader.js";
import {
	copyTranscripts,
	readCopiedTranscripts,
	SOURCE_KIND,
	type TimelineEntry,
} from "./transcripts.js";

export const HANDOFF_CUT = 4000;

const TIMELINE_FILE = "timeline.md";
const INDENT = "    ";

const INPUT_NOUN: Record<string, string> = {
	"spec-driven-development": "spec",
	"quick-task": "brief",
	"complex-bug-fixing": "bug report",
	"ralph-loop": "goal",
};

/**
 * Order of workflow entries that share a timestamp, following cause and effect: a handback is
 * judged, the verdict closes the phase run, which halts or finishes the workflow or opens the next
 * phase and its handoff.
 */
const TIE_RANK = {
	created: 0,
	handback: 1,
	verdict: 2,
	phaseEnded: 3,
	stopped: 4,
	resumed: 5,
	phaseStarted: 6,
	handoff: 7,
} as const;

function pad(n: number): string {
	return String(n).padStart(2, "0");
}

function clockTime(date: Date): string {
	return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function localDate(date: Date): string {
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function cutBlock(text: string, handoffId: string): string {
	if (text.length <= HANDOFF_CUT) return text;
	return `${text.slice(0, HANDOFF_CUT)}\n… (cut; run whisper handoff show ${handoffId} for the rest)`;
}

export function workflowEntries(record: RunRecord, history: WorkflowHistory): TimelineEntry[] {
	const ranked: Array<{ entry: TimelineEntry; rank: number }> = [];
	const add = (rank: number, at: string, text: string, extra: Partial<TimelineEntry> = {}): void => {
		const source = `${SOURCE_KIND.workflow}${rank}`;
		ranked.push({ rank, entry: { at, actor: "ai-whisper", kind: "event", text, source, ...extra } });
	};

	const type = runWorkflowType(record);
	for (const row of history.lifecycle) {
		switch (row.name) {
			case "created":
				add(
					TIE_RANK.created,
					row.at,
					`kickoff ${workflowTypeLabel(type)} · ${INPUT_NOUN[type] ?? "input"} ${record.specPath} · ${record.implementer} implements, ${record.reviewer} reviews`,
				);
				break;
			case "halted":
				add(TIE_RANK.stopped, row.at, row.reason ? `halted: ${row.reason}` : "halted");
				break;
			case "paused":
				add(TIE_RANK.stopped, row.at, "workflow paused");
				break;
			case "resumed":
				add(TIE_RANK.resumed, row.at, "workflow resumed");
				break;
			case "done":
				add(TIE_RANK.stopped, row.at, "workflow done");
				break;
			case "canceled":
				add(TIE_RANK.stopped, row.at, "workflow canceled");
				break;
		}
	}
	for (const run of history.phaseRuns) {
		add(TIE_RANK.phaseStarted, run.startedAt, `phase ${run.phaseName} started`, {
			ref: { phaseRunId: run.phaseRunId },
		});
		if (run.endedAt !== null) {
			add(TIE_RANK.phaseEnded, run.endedAt, `phase ${run.phaseName} ended: ${run.outcome ?? "unknown"}`);
		}
	}
	for (const handoff of history.handoffs) {
		add(
			TIE_RANK.handoff,
			handoff.createdAt,
			`handoff ${handoff.sender} → ${handoff.target} · ${handoff.phaseName}, round ${handoff.round}`,
			{ ref: { handoffId: handoff.handoffId, part: "header" } },
		);
		add(TIE_RANK.handoff, handoff.createdAt, cutBlock(handoff.requestText, handoff.handoffId), {
			kind: "block",
			to: handoff.target,
			ref: { handoffId: handoff.handoffId, part: "request" },
		});
		if (handoff.handbackText !== null && handoff.handedBackAt !== null) {
			add(TIE_RANK.handback, handoff.handedBackAt, cutBlock(handoff.handbackText, handoff.handoffId), {
				kind: "block",
				actor: handoff.target,
				ref: { handoffId: handoff.handoffId, part: "handback" },
			});
		}
		if (handoff.verdict !== null && handoff.verdictAt !== null) {
			add(TIE_RANK.verdict, handoff.verdictAt, `verdict: ${handoff.verdict}`);
		}
	}

	return ranked
		.map((item, index) => ({ ...item, index, ms: Date.parse(item.entry.at) }))
		.sort((a, b) => a.ms - b.ms || a.rank - b.rank || a.index - b.index)
		.map((item) => item.entry);
}

function resetTime(value: unknown): string | null {
	const ms = typeof value === "number" ? value : typeof value === "string" ? Date.parse(value) : NaN;
	if (Number.isNaN(ms)) return null;
	const date = new Date(ms);
	return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

const PLAIN_EVENTS: readonly RunEventType[] = [
	"restart",
	"stopped",
	"setup_failed",
	"host_started",
	"host_exited",
];

function runEventEntry(event: RunEvent): TimelineEntry | null {
	const text = (value: unknown): string => (typeof value === "string" ? value : "");
	const plain = (line: string): TimelineEntry => ({ at: event.at, actor: "ai-whisper", kind: "event", text: line });
	const supervisor = (line: string): TimelineEntry => ({
		at: event.at,
		actor: "supervisor",
		kind: "event",
		text: line,
	});
	switch (event.type) {
		case "limit_wait": {
			const reset = resetTime(event.resetAt);
			return plain(
				`limit wait: ${text(event.agent)} hit its usage limit, ${reset ? `resets ${reset}` : "reset time unknown"}`,
			);
		}
		case "limit_resumed":
			return plain(
				event.by === "external"
					? "limit wait ended: the workflow was already running"
					: "resumed after limit reset",
			);
		case "limit_wait_expired":
			return plain("limit wait expired after 24 hours");
		case "limit_wait_abandoned":
			return plain(
				typeof event.reason === "string"
					? `limit wait abandoned: ${event.reason}`
					: "limit wait abandoned (host restarted)",
			);
		case "limit_nudge":
			return plain(`limit nudge: typed the continue line to ${text(event.agent)}`);
		case "judgement_resume":
			return supervisor(
				`halted: "${text(event.haltReason)}". ${text(event.reason)} Resumed with: "${text(event.message)}"`,
			);
		case "operator_resume":
			return supervisor(`operator decision passed on: "${text(event.message)}"`);
		case "parked":
			return supervisor(`parked for the operator: ${text(event.reason)}`);
		case "restart_failed":
			return plain(`restart failed: ${text(event.detail)}`);
		case "agent_exited":
			return plain(`${text(event.agent)} exited`);
		case "permission_denied":
			return plain(`permission denied: ${permissionEventDetail(event)}`);
		case "permission_prompt_waiting":
			return plain(`permission prompt waiting: ${permissionEventDetail(event)}`);
		case "permission_halt":
			// Each halt writes `pending` first; only its outcome is shown.
			if (event.status === "done") return plain(`halted: ${text(event.reason)}`);
			if (event.status === "failed") return plain(`halt failed: ${text(event.reason)}`);
			return null;
		default:
			return PLAIN_EVENTS.includes(event.type) ? plain(event.type.replace(/_/g, " ")) : null;
	}
}

export function runEventEntries(events: RunEvent[]): TimelineEntry[] {
	const entries: TimelineEntry[] = [];
	for (const event of events) {
		const entry = runEventEntry(event);
		if (entry) entries.push({ ...entry, source: SOURCE_KIND.runEvents });
	}
	return entries;
}

/** Concatenates the sources and sorts by time; equal times keep source order. */
export function mergeTimeline(sources: TimelineEntry[][]): TimelineEntry[] {
	return sources
		.flat()
		.map((entry, index) => ({ entry, index, ms: Date.parse(entry.at) }))
		.sort((a, b) => a.ms - b.ms || a.index - b.index)
		.map((item) => item.entry);
}

/** A run's ordered timeline, as `log` prints it. */
export function readRunTimeline(
	runId: string,
	record: RunRecord,
	deps: { history: WorkflowHistory | null; events: RunEvent[]; transcripts: TimelineEntry[] },
): TimelineEntry[] {
	return mergeTimeline([
		deps.history ? workflowEntries(record, deps.history) : [],
		runEventEntries(deps.events),
		deps.transcripts,
	]);
}

function renderEntry(entry: TimelineEntry, date: Date): string {
	const who = entry.to ? `${entry.actor} → ${entry.to}` : entry.actor;
	const [first = "", ...rest] = entry.text.split("\n");
	const lines = [`${clockTime(date)} [${who}] ${first}`];
	for (const line of rest) lines.push(`${INDENT}${line}`);
	return lines.join("\n");
}

export function renderTimeline(entries: TimelineEntry[], notes: string[]): string {
	const out: string[] = [...notes];
	if (notes.length > 0) out.push("");
	let day: string | null = null;
	for (const entry of entries) {
		const date = new Date(entry.at);
		const thisDay = localDate(date);
		if (day !== null && thisDay !== day) out.push(`── ${thisDay} ──`);
		day = thisDay;
		out.push(renderEntry(entry, date));
	}
	return `${out.join("\n")}\n`;
}

function unavailableNote(agent: AutoRunAgent): string {
	return `note: ${agent}'s transcript is unavailable; its turns are not shown.`;
}

const HISTORY_NOTE = "note: the workflow's history could not be read; its entries are not shown.";

export const WORKSPACE_COPY_DIR = "plan-execution";
export const LAST_REVIEW_FILE = "last-review.md";
export const WORKSPACE_COPY_NOTE =
	"note: the plan-execution workspace could not be copied; an earlier copy, if any, is unchanged.";

/** False for a missing path or a non-directory; any other lookup error, such as EACCES, throws. */
function isRealDirectory(dir: string): boolean {
	try {
		return lstatSync(dir).isDirectory();
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return false;
		throw error;
	}
}

/**
 * Copies the worktree's plan-execution workspace into the run folder, so it outlives the worktree.
 * Never deletes: a file removed from the worktree stays in the copy. A missing source counts as
 * success; any other error, including a source that cannot be looked up, returns false.
 */
export function copyPlanWorkspace(runId: string, record: RunRecord): boolean {
	const base = path.join(record.worktree, ".ai-whisper");
	const src = path.join(base, "plan-execution");
	try {
		// A symlinked source folder, or a copied symlink, would let a later copy write outside the run folder.
		if (!isRealDirectory(base) || !isRealDirectory(src)) return true;
		cpSync(src, path.join(runDir(runId), WORKSPACE_COPY_DIR), {
			recursive: true,
			force: true,
			filter: (entry) => !lstatSync(entry).isSymbolicLink(),
		});
		return true;
	} catch {
		return false;
	}
}

/**
 * Writes the newest review reply whole to `last-review.md`: the timeline cuts long handoffs, and
 * the owner checks sit at the end of the reply. Writes nothing when no review has been answered.
 */
export function writeLastReview(runId: string, history: WorkflowHistory): void {
	const last = [...history.handoffs]
		.reverse()
		.find((h) => h.step === "review" && h.handbackText !== null);
	if (!last) return;
	const target = path.join(runDir(runId), LAST_REVIEW_FILE);
	const tmp = `${target}.${process.pid}.tmp`;
	try {
		writeFileSync(
			tmp,
			`# Last review — handoff ${last.handoffId} · ${last.phaseName}, round ${last.round}\n\n${last.handbackText}\n`,
		);
		renameSync(tmp, target);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

/**
 * Copies the transcripts and the plan-execution workspace, writes `last-review.md`, merges the
 * three sources and writes `timeline.md`. A transcript, workspace or database problem never
 * throws: what is available is written, with note lines for the rest. It runs only for an
 * auto-run record, so a foreground workflow copies nothing.
 */
export function rebuildTimeline(
	runId: string,
	deps: { reader: WorkflowHistoryReader; home?: string },
): string {
	const record = readRunRecord(runId);
	if (!record) throw new Error(`No auto-run record for ${runId}`);
	const notes: string[] = [];

	try {
		copyTranscripts({ runId, record, ...(deps.home === undefined ? {} : { home: deps.home }) });
	} catch {
		// Whatever was copied before is still read below.
	}
	if (!copyPlanWorkspace(runId, record)) notes.push(WORKSPACE_COPY_NOTE);

	const events = readRunEvents(runId);
	let history: WorkflowHistory | null = null;
	if (record.workflowId !== null) {
		try {
			history = deps.reader.readWorkflowHistory(record.workflowId, events);
		} catch {
			history = null;
		}
		if (history === null) notes.push(HISTORY_NOTE);
	}

	if (history !== null) {
		try {
			writeLastReview(runId, history);
		} catch {
			// An earlier last-review.md, if any, stays.
		}
	}

	let transcripts: { entries: TimelineEntry[]; unavailable: AutoRunAgent[] };
	try {
		transcripts = readCopiedTranscripts(runId, record);
	} catch {
		transcripts = { entries: [], unavailable: [...AUTO_RUN_AGENTS] };
	}
	notes.unshift(...transcripts.unavailable.map(unavailableNote));

	const entries = readRunTimeline(runId, record, { history, events, transcripts: transcripts.entries });
	const target = path.join(runDir(runId), TIMELINE_FILE);
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(tmp, renderTimeline(entries, notes));
	renameSync(tmp, target);
	return target;
}
