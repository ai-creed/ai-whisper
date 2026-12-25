import { closeSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import path from "node:path";
import { runDir, type AutoRunAgent, type RunRecord } from "./run-store.js";
import {
	claudeHead,
	codexHead,
	findTranscriptFiles,
	headLines,
	parseClaudeTranscript,
	parseCodexRollout,
	reportUnlessMissing,
	runIntervals,
	within,
	type HostInterval,
	type OnUnreadable,
	type TranscriptWalk,
} from "./transcripts.js";

/** `known` is false when a newer time may exist that could not be read; `at` is then null, never an older time. */
export interface NewestTime {
	at: string | null;
	known: boolean;
}

export interface ActivityLookup {
	/**
	 * Newest transcript entry or subagent record of this agent in this run; handbacks are not included.
	 * It is unknown when a transcript, or a folder that may hold one, cannot be read, or when a file's
	 * newest entry may lie beyond the read budget.
	 */
	newest(runId: string, record: RunRecord, agent: AutoRunAgent): NewestTime;
	/** The run's session transcripts, one per session, ordered by copy name. */
	files(runId: string, record: RunRecord, agent: AutoRunAgent): Array<{ name: string; path: string }>;
	/**
	 * Newest subagent record of this agent in this run, read with no budget. It is also unknown when
	 * `files` may lack a session.
	 */
	newestSubagent(runId: string, record: RunRecord, agent: AutoRunAgent): NewestTime;
}

export const TAIL_BYTES = 1024 * 1024;
export const SUBAGENT_TAIL_BYTES = 64 * 1024;
export const TAIL_BUDGET_BYTES = 8 * 1024 * 1024;

/** The complete lines within the last `bytes` of a file, and whether that reached its start. */
function tailLines(file: string, bytes: number): { lines: string[]; fromStart: boolean } {
	const fd = openSync(file, "r");
	try {
		const { size } = fstatSync(fd);
		const start = Math.max(0, size - bytes);
		// One byte early, so that a line beginning exactly at `start` is not taken for a partial one.
		const from = Math.max(0, start - 1);
		const buffer = Buffer.alloc(size - from);
		const length = readSync(fd, buffer, 0, buffer.length, from);
		const lines = buffer.subarray(0, length).toString("utf8").split("\n");
		if (start > 0) lines.shift();
		return { lines, fromStart: start === 0 };
	} finally {
		closeSync(fd);
	}
}

/** The newest time `timeOf` finds in a file's tail; `undefined` when it may lie before what was read. */
function newestInTail(
	file: string,
	firstBytes: number,
	timeOf: (lines: string[]) => number | null,
): number | null | undefined {
	try {
		for (const bytes of [firstBytes, TAIL_BUDGET_BYTES]) {
			const { lines, fromStart } = tailLines(file, bytes);
			const ms = timeOf(lines);
			if (ms !== null || fromStart) return ms;
		}
	} catch {
		return undefined;
	}
	return undefined;
}

function latest(times: number[]): number | null {
	return times.reduce<number | null>((max, ms) => (max === null || ms > max ? ms : max), null);
}

function entryTime(agent: AutoRunAgent): (lines: string[]) => number | null {
	const parse = agent === "claude" ? parseClaudeTranscript : parseCodexRollout;
	return (lines) =>
		latest(
			parse(lines, agent)
				.map((entry) => Date.parse(entry.at))
				.filter((ms) => !Number.isNaN(ms)),
		);
}

/** The time of the last record that has one: a subagent's records count whatever their type. */
function recordTime(lines: string[]): number | null {
	for (let i = lines.length - 1; i >= 0; i--) {
		try {
			const value = JSON.parse(lines[i]!) as { timestamp?: unknown } | null;
			const ms = typeof value?.timestamp === "string" ? Date.parse(value.timestamp) : NaN;
			if (!Number.isNaN(ms)) return ms;
		} catch {
			continue;
		}
	}
	return null;
}

const UNKNOWN_TIME: Readonly<NewestTime> = { at: null, known: false };

function newestTime(times: number[]): NewestTime {
	const ms = latest(times);
	return { at: ms === null ? null : new Date(ms).toISOString(), known: true };
}

function listNames(dir: string, onUnreadable: OnUnreadable, recursive = false): string[] {
	try {
		return readdirSync(dir, { recursive, encoding: "utf8" });
	} catch (error) {
		reportUnlessMissing(error, onUnreadable);
		return [];
	}
}

function claudeSubagentFiles(session: string, onUnreadable: OnUnreadable): string[] {
	const dir = path.join(session.slice(0, -".jsonl".length), "subagents");
	return listNames(dir, onUnreadable, true)
		.filter((name) => name.endsWith(".jsonl"))
		.map((name) => path.join(dir, name));
}

/** The run's copies of an agent's sessions, checked as `readCopiedTranscripts` checks them. */
function copiedSessions(
	runId: string,
	agent: AutoRunAgent,
	intervals: HostInterval[],
	onUnreadable: OnUnreadable,
): string[] {
	const dir = path.join(runDir(runId), "transcripts");
	const headOf = agent === "claude" ? claudeHead : codexHead;
	return listNames(dir, onUnreadable)
		.filter((name) => name.startsWith(`${agent}-`) && name.endsWith(".jsonl"))
		.map((name) => path.join(dir, name))
		.filter((file) => {
			try {
				const head = headOf(headLines(file));
				return !head.child && (head.createdMs === null || within(head.createdMs, intervals, 0));
			} catch (error) {
				reportUnlessMissing(error, onUnreadable);
				return false;
			}
		});
}

export function createActivityLookup(
	deps: {
		home?: string;
		isHostAlive?: (host: NonNullable<RunRecord["host"]>) => boolean;
		nowMs?: number;
	} = {},
): ActivityLookup {
	const walkCache = new Map<string, TranscriptWalk>();
	const intervalsByRun = new Map<string, HostInterval[]>();

	function intervalsOf(runId: string, record: RunRecord): HostInterval[] {
		let intervals = intervalsByRun.get(runId);
		if (!intervals) {
			intervals = runIntervals(runId, record, deps.isHostAlive, deps.nowMs);
			intervalsByRun.set(runId, intervals);
		}
		return intervals;
	}

	function originals(
		runId: string,
		record: RunRecord,
		agent: AutoRunAgent,
		kind: "session" | "child",
		onUnreadable: OnUnreadable,
	): string[] {
		return findTranscriptFiles({
			...(deps.home === undefined ? {} : { home: deps.home }),
			agent,
			cwd: record.worktree,
			intervals: intervalsOf(runId, record),
			kind,
			walkCache,
			onUnreadable,
		});
	}

	/** Child rollouts descended from the run's own Codex sessions, however deep. */
	function codexChildren(
		runId: string,
		record: RunRecord,
		sessions: string[],
		onUnreadable: OnUnreadable,
	): string[] {
		const headOf = (file: string) => {
			try {
				return codexHead(headLines(file));
			} catch (error) {
				reportUnlessMissing(error, onUnreadable);
				return null;
			}
		};
		const lineage = new Set(sessions.map((file) => headOf(file)?.id));
		let pending = originals(runId, record, "codex", "child", onUnreadable).map((file) => ({
			file,
			head: headOf(file),
		}));
		const accepted: string[] = [];
		let added = true;
		while (added) {
			added = false;
			pending = pending.filter(({ file, head }) => {
				if (!head?.parentId || !lineage.has(head.parentId)) return true;
				accepted.push(file);
				if (head.id) lineage.add(head.id);
				added = true;
				return false;
			});
		}
		return accepted;
	}

	function subagentFiles(
		runId: string,
		record: RunRecord,
		agent: AutoRunAgent,
		sessions: string[],
		onUnreadable: OnUnreadable,
	): string[] {
		if (agent === "claude") {
			return sessions.flatMap((session) => claudeSubagentFiles(session, onUnreadable));
		}
		return sessions.length > 0 ? codexChildren(runId, record, sessions, onUnreadable) : [];
	}

	function sessionFiles(
		runId: string,
		record: RunRecord,
		agent: AutoRunAgent,
		onUnreadable: OnUnreadable,
	): Array<{ name: string; path: string }> {
		const byName = new Map<string, string>();
		for (const file of copiedSessions(runId, agent, intervalsOf(runId, record), onUnreadable)) {
			byName.set(path.basename(file), file);
		}
		for (const file of originals(runId, record, agent, "session", onUnreadable)) {
			byName.set(`${agent}-${path.basename(file)}`, file);
		}
		return [...byName.keys()].sort().map((name) => ({ name, path: byName.get(name)! }));
	}

	return {
		newest(runId, record, agent) {
			let complete = true;
			const onUnreadable = (): void => {
				complete = false;
			};
			const sessions = sessionFiles(runId, record, agent, onUnreadable).map((file) => file.path);
			const subagents = subagentFiles(runId, record, agent, sessions, onUnreadable);
			if (!complete) return UNKNOWN_TIME;
			const times = [
				...sessions.map((file) => newestInTail(file, TAIL_BYTES, entryTime(agent))),
				...subagents.map((file) => newestInTail(file, SUBAGENT_TAIL_BYTES, recordTime)),
			];
			if (times.includes(undefined)) return UNKNOWN_TIME;
			return newestTime(times.filter((time): time is number => typeof time === "number"));
		},

		files: (runId, record, agent) => sessionFiles(runId, record, agent, () => {}),

		newestSubagent(runId, record, agent) {
			let complete = true;
			const onUnreadable = (): void => {
				complete = false;
			};
			const sessions = sessionFiles(runId, record, agent, onUnreadable).map((file) => file.path);
			const times = subagentFiles(runId, record, agent, sessions, onUnreadable).map((file) => {
				try {
					const tail = tailLines(file, SUBAGENT_TAIL_BYTES);
					const ms = recordTime(tail.lines);
					if (ms !== null || tail.fromStart) return ms;
					return recordTime(tailLines(file, Number.POSITIVE_INFINITY).lines);
				} catch (error) {
					reportUnlessMissing(error, onUnreadable);
					return null;
				}
			});
			if (!complete) return UNKNOWN_TIME;
			return newestTime(times.filter((time): time is number => time !== null));
		},
	};
}
