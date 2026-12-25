import {
	closeSync,
	copyFileSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	statSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	AUTO_RUN_AGENTS,
	readRunEvents,
	runDir,
	type AutoRunAgent,
	type RunEvent,
	type RunEventType,
	type RunRecord,
} from "./run-store.js";
import { isHostAlive, runHostAlive } from "./wait.js";

export interface TimelineEntry {
	at: string;
	actor: "ai-whisper" | "supervisor" | AutoRunAgent;
	to?: AutoRunAgent;
	kind: "event" | "message" | "tool" | "block";
	text: string;
	/** The handoff or phase run a workflow entry stands for; never printed. */
	ref?: { handoffId: string; part: "header" | "request" | "handback" } | { phaseRunId: string };
	/**
	 * Where the entry was read from; never printed. Of two entries with the same time, the one whose
	 * source is the smaller string comes first in the timeline.
	 */
	source?: string;
}

/** What the `source` of an entry starts with, by the kind of its source. */
export const SOURCE_KIND = { workflow: "0", runEvents: "1", transcript: "2" } as const;

const MAX_ARGS_LENGTH = 120;
const TRANSCRIPTS_DIR = "transcripts";

function parseJson(line: string): Record<string, unknown> | null {
	if (!line.trim()) return null;
	try {
		const value: unknown = JSON.parse(line);
		return value !== null && typeof value === "object" && !Array.isArray(value)
			? (value as Record<string, unknown>)
			: null;
	} catch {
		return null;
	}
}

function oneLine(text: string): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > MAX_ARGS_LENGTH ? `${flat.slice(0, MAX_ARGS_LENGTH - 1)}…` : flat;
}

/** Arguments on one line; a JSON object with command/file_path/path shows that value alone. */
function formatArgs(args: unknown): string {
	let value = args;
	if (typeof value === "string") {
		const parsed = parseJson(value);
		if (parsed) value = parsed;
	}
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		for (const key of ["command", "file_path", "path"]) {
			const picked = obj[key];
			if (typeof picked === "string") return oneLine(picked);
			if (Array.isArray(picked)) return oneLine(picked.join(" "));
		}
		return oneLine(JSON.stringify(obj));
	}
	return oneLine(typeof value === "string" ? value : JSON.stringify(value ?? ""));
}

function timestampOf(record: Record<string, unknown>): string | null {
	return typeof record.timestamp === "string" && record.timestamp ? record.timestamp : null;
}

export function parseClaudeTranscript(lines: Iterable<string>, agent: AutoRunAgent): TimelineEntry[] {
	const entries: TimelineEntry[] = [];
	for (const line of lines) {
		const record = parseJson(line);
		if (!record || record.type !== "assistant" || record.isSidechain === true) continue;
		const at = timestampOf(record);
		const content = (record.message as { content?: unknown } | undefined)?.content;
		if (!at || !Array.isArray(content)) continue;
		for (const item of content as Record<string, unknown>[]) {
			if (item?.type === "text" && typeof item.text === "string" && item.text.trim()) {
				entries.push({ at, actor: agent, kind: "message", text: item.text });
			} else if (item?.type === "tool_use" && typeof item.name === "string") {
				entries.push({ at, actor: agent, kind: "tool", text: `Run ${item.name}(${formatArgs(item.input)})` });
			}
		}
	}
	return entries;
}

export function parseCodexRollout(lines: Iterable<string>, agent: AutoRunAgent): TimelineEntry[] {
	const entries: TimelineEntry[] = [];
	for (const line of lines) {
		const record = parseJson(line);
		if (!record || record.type !== "response_item") continue;
		const at = timestampOf(record);
		const payload = record.payload as Record<string, unknown> | undefined;
		if (!at || !payload) continue;
		if (payload.type === "message" && payload.role === "assistant" && Array.isArray(payload.content)) {
			const text = (payload.content as Record<string, unknown>[])
				.filter((part) => typeof part?.text === "string")
				.map((part) => part.text as string)
				.join("\n");
			if (text.trim()) entries.push({ at, actor: agent, kind: "message", text });
		} else if (payload.type === "custom_tool_call" && typeof payload.name === "string") {
			entries.push({ at, actor: agent, kind: "tool", text: `Run ${payload.name}(${formatArgs(payload.input)})` });
		} else if (payload.type === "function_call" && typeof payload.name === "string") {
			entries.push({ at, actor: agent, kind: "tool", text: `Run ${payload.name}(${formatArgs(payload.arguments)})` });
		}
	}
	return entries;
}

const SUBAGENTS_DIR = "subagents";
/** A file's cwd is decided from this much of its head; a transcript states it in its first lines. */
const HEAD_BYTES = 64 * 1024;
/** A run's session written this long after its host exited is still copied. */
const AFTER_EXIT_MS = 5 * 60_000;

/** A span when one of the run's hosts was alive; no end while it is (or may still be) running. */
export interface HostInterval {
	startMs: number;
	endMs?: number;
	/**
	 * For a host that died without an exit event: the restart that replaced it. Its sessions may have
	 * been written until then, though it is only known to have been alive until `endMs`.
	 */
	lastWriteMs?: number;
}

/**
 * Called when something that may hold a transcript exists but cannot be read, so what was found may
 * lack the newest one. A missing file or folder is not reported: it holds nothing.
 */
export type OnUnreadable = () => void;

export function reportUnlessMissing(error: unknown, onUnreadable: OnUnreadable | undefined): void {
	const code = (error as NodeJS.ErrnoException).code;
	if (code !== "ENOENT" && code !== "ENOTDIR") onUnreadable?.();
}

/** The transcripts below one root; `complete` is false when a folder there could not be read. */
export interface TranscriptWalk {
	files: string[];
	complete: boolean;
}

function walk(dir: string, accept: (name: string) => boolean, out: TranscriptWalk): void {
	let dirents;
	try {
		dirents = readdirSync(dir, { withFileTypes: true });
	} catch (error) {
		reportUnlessMissing(error, () => {
			out.complete = false;
		});
		return;
	}
	for (const dirent of dirents) {
		const full = path.join(dir, dirent.name);
		if (dirent.isDirectory()) {
			// A subagent's transcript is part of its parent session, not a session of its own.
			if (dirent.name !== SUBAGENTS_DIR) walk(full, accept, out);
		} else if (dirent.isFile() && accept(dirent.name)) out.files.push(full);
	}
}

/** The complete lines within the first HEAD_BYTES of a file; a line cut off at the limit is dropped. */
export function headLines(file: string): string[] {
	const buffer = Buffer.alloc(HEAD_BYTES);
	const fd = openSync(file, "r");
	let length: number;
	try {
		length = readSync(fd, buffer, 0, HEAD_BYTES, 0);
	} finally {
		closeSync(fd);
	}
	const lines = buffer.subarray(0, length).toString("utf8").split("\n");
	if (length === HEAD_BYTES) lines.pop();
	return lines;
}

/** What a transcript's head says about the session; `createdMs` is null when it does not say. */
interface SessionHead {
	cwd: string | null;
	createdMs: number | null;
	/** A Codex rollout of a subagent the session spawned, not a session of its own. */
	child: boolean;
}

function parseTime(value: unknown): number | null {
	if (typeof value !== "string") return null;
	const ms = Date.parse(value);
	return Number.isNaN(ms) ? null : ms;
}

interface CodexHead extends SessionHead {
	id: string | null;
	/** The session that spawned a child rollout. */
	parentId: string | null;
}

function stringAt(value: unknown, ...keys: string[]): string | null {
	for (const key of keys) {
		if (value === null || typeof value !== "object") return null;
		value = (value as Record<string, unknown>)[key];
	}
	return typeof value === "string" && value !== "" ? value : null;
}

export function claudeHead(lines: string[]): SessionHead {
	let cwd: string | null = null;
	let createdMs: number | null = null;
	for (const line of lines) {
		const record = parseJson(line);
		if (!record) continue;
		if (cwd === null && typeof record.cwd === "string") cwd = record.cwd;
		createdMs ??= parseTime(record.timestamp);
		if (cwd !== null && createdMs !== null) break;
	}
	return { cwd, createdMs, child: false };
}

export function codexHead(lines: string[]): CodexHead {
	for (const line of lines) {
		const record = parseJson(line);
		if (record?.type !== "session_meta") continue;
		const payload = (record.payload ?? {}) as Record<string, unknown>;
		const source = payload.source;
		const child =
			(source !== null && typeof source === "object" && "subagent" in source) ||
			payload.thread_source === "subagent" ||
			(typeof payload.parent_thread_id === "string" && payload.parent_thread_id !== "");
		return {
			cwd: typeof payload.cwd === "string" ? payload.cwd : null,
			createdMs: parseTime(payload.timestamp) ?? parseTime(record.timestamp),
			child,
			id: stringAt(payload, "id"),
			parentId:
				stringAt(payload, "parent_thread_id") ??
				stringAt(source, "subagent", "thread_spawn", "parent_thread_id"),
		};
	}
	return { cwd: null, createdMs: null, child: false, id: null, parentId: null };
}

/** Claude Code's project folder name for a working directory: every character other than a letter, digit or dash becomes a dash. */
export function claudeProjectFolder(cwd: string): string {
	return cwd.replace(/[^A-Za-z0-9-]/g, "-");
}

function isDirectory(dir: string): boolean {
	try {
		return statSync(dir).isDirectory();
	} catch {
		return false;
	}
}

export function within(ms: number,intervals: HostInterval[], graceMs: number): boolean {
	return intervals.some((i) => ms >= i.startMs && (i.endMs === undefined || ms <= i.endMs + graceMs));
}

/** True when a write at `ms` can be a host's: within its life, the grace after it, or before its restart. */
function writtenWithin(ms: number, intervals: HostInterval[]): boolean {
	return (
		within(ms, intervals, AFTER_EXIT_MS) ||
		intervals.some((i) => i.lastWriteMs !== undefined && ms >= i.startMs && ms <= i.lastWriteMs)
	);
}

/**
 * Finds the run's own sessions: transcripts in `cwd` that were created while one of the run's hosts
 * was alive. A session created in a host's lifetime keeps being copied while it is written to, up to
 * five minutes after a host exits; a later write (someone reopening it) leaves the earlier copy as is.
 */
export function findTranscriptFiles(input: {
	home?: string;
	agent: AutoRunAgent;
	cwd: string;
	intervals: HostInterval[];
	/**
	 * `child` selects the Codex rollouts of spawned subagents; Claude keeps its own beside the session.
	 * A subagent can work in any directory, so `cwd` does not narrow children: the caller must check
	 * that their parent is one of the run's sessions.
	 */
	kind?: "session" | "child";
	/** Walks by their root, so several searches can share one. */
	walkCache?: Map<string, TranscriptWalk>;
	onUnreadable?: OnUnreadable;
}): string[] {
	const wantChild = input.kind === "child";
	if (wantChild && input.agent === "claude") return [];
	const home = input.home ?? os.homedir();
	let root: string;
	let accept: (name: string) => boolean;
	if (input.agent === "claude") {
		const projects = path.join(home, ".claude", "projects");
		const own = path.join(projects, claudeProjectFolder(input.cwd));
		root = isDirectory(own) ? own : projects;
		accept = (name) => name.endsWith(".jsonl");
	} else {
		root = path.join(home, ".codex", "sessions");
		accept = (name) => name.startsWith("rollout-") && name.endsWith(".jsonl");
	}
	let walked = input.walkCache?.get(root);
	if (!walked) {
		walked = { files: [], complete: true };
		walk(root, accept, walked);
		walked.files.sort();
		input.walkCache?.set(root, walked);
	}
	if (!walked.complete) input.onUnreadable?.();
	const headOf = input.agent === "claude" ? claudeHead : codexHead;
	const matches: string[] = [];
	for (const file of walked.files) {
		try {
			const { mtimeMs, birthtimeMs } = statSync(file);
			if (!writtenWithin(mtimeMs, input.intervals)) continue;
			const head = headOf(headLines(file));
			if (head.child !== wantChild || (!wantChild && head.cwd !== input.cwd)) continue;
			// Without a stated creation time the file's birth decides; where the file system has none, its mtime.
			const createdMs = head.createdMs ?? (birthtimeMs > 0 ? birthtimeMs : mtimeMs);
			if (within(createdMs, input.intervals, 0)) matches.push(file);
		} catch (error) {
			reportUnlessMissing(error, input.onUnreadable);
		}
	}
	return matches;
}

/** Written by `auto-run restart`, `resume`, `park` or `stop`: no sign that a host was alive. */
const NOT_HOST_EVENTS: readonly RunEventType[] = [
	"restart",
	"judgement_resume",
	"operator_resume",
	"parked",
	"stopped",
];

function writtenByHost(event: RunEvent): boolean {
	// The restart's own abandoned wait names no agent; the host's names the limited agent.
	if (event.type === "limit_wait_abandoned") return event.agent !== undefined;
	return !NOT_HOST_EVENTS.includes(event.type);
}

/**
 * When the run's hosts were alive, from `events.jsonl`: each host start (or the restart that launches
 * it) to its exit. A host that died without an exit event is taken to have been alive until the last
 * event it wrote, and its sessions to have been written until the restart that replaced it. With
 * `deadHost`, the last host, still open in the events, is known dead: it ends at its last event too,
 * and its sessions may have been written until `deadHost.lastActivityMs`. A run with no host event yet
 * is taken to be running since it was created, unless `deadHost` says that launch is dead: then it
 * owns no interval.
 */
export function hostIntervals(
	events: RunEvent[],
	createdAt: string,
	deadHost?: { lastActivityMs: number | null },
): HostInterval[] {
	const intervals: HostInterval[] = [];
	let open: HostInterval | null = null;
	let lastHostMs = 0;
	let sawHost = false;
	for (const event of events) {
		const ms = parseTime(event.at);
		if (ms === null) continue;
		if (event.type === "restart" && open !== null) {
			open.endMs = Math.max(open.startMs, lastHostMs);
			open.lastWriteMs = ms;
			open = null;
		}
		if (event.type === "host_started" || event.type === "restart") {
			sawHost = true;
			if (open === null) {
				open = { startMs: ms };
				intervals.push(open);
				lastHostMs = ms;
			}
		} else if (event.type === "host_exited" && open !== null) {
			open.endMs = ms;
			open = null;
		}
		if (open !== null && writtenByHost(event)) lastHostMs = Math.max(lastHostMs, ms);
	}
	if (open !== null && deadHost) {
		open.endMs = Math.max(open.startMs, lastHostMs);
		if (deadHost.lastActivityMs !== null && deadHost.lastActivityMs > open.endMs) {
			open.lastWriteMs = deadHost.lastActivityMs;
		}
	}
	// No host event at all: still launching from creation, or a launch known dead that owns nothing.
	if (!sawHost) return deadHost ? [] : [{ startMs: parseTime(createdAt) ?? 0 }];
	return intervals;
}

/** How a recorded host's liveness is checked; `isHostAlive` from wait.ts unless a test injects one. */
type HostAliveCheck = (host: NonNullable<RunRecord["host"]>) => boolean;

function lastMountWriteMs(runId: string): number | null {
	const times = AUTO_RUN_AGENTS.map((agent) => {
		try {
			return statSync(path.join(runDir(runId), `mount-${agent}.log`)).mtimeMs;
		} catch {
			return null;
		}
	}).filter((ms): ms is number => ms !== null);
	return times.length > 0 ? Math.max(...times) : null;
}

/**
 * The run's host intervals, with the last host closed when it is no longer alive (`runHostAlive`:
 * a recorded host by `alive`, a host not recorded yet by its launch grace). A null host is judged by
 * the grace only while no host has started since the launch; once one has, it recorded itself first,
 * so a null host beside its `host_started` is no evidence either way and is left open.
 */
export function runIntervals(
	runId: string,
	record: RunRecord,
	alive: HostAliveCheck = (host) => isHostAlive(host),
	nowMs: number = Date.now(),
): HostInterval[] {
	const events = readRunEvents(runId);
	let startedSinceLaunch = false;
	for (const event of events) {
		if (event.type === "restart") startedSinceLaunch = false;
		else if (event.type === "host_started") startedSinceLaunch = true;
	}
	const dead =
		(record.host !== null || !startedSinceLaunch) && !runHostAlive(record, events, nowMs, alive);
	return hostIntervals(
		events,
		record.createdAt,
		dead ? { lastActivityMs: lastMountWriteMs(runId) } : undefined,
	);
}

export function copyTranscripts(input: {
	runId: string;
	home?: string;
	record: RunRecord;
	isHostAlive?: HostAliveCheck;
}): { agent: AutoRunAgent; files: string[] }[] {
	const destDir = path.join(runDir(input.runId), TRANSCRIPTS_DIR);
	const intervals = runIntervals(input.runId, input.record, input.isHostAlive);
	return AUTO_RUN_AGENTS.map((agent) => {
		const copied: string[] = [];
		try {
			const found = findTranscriptFiles({
				...(input.home === undefined ? {} : { home: input.home }),
				agent,
				cwd: input.record.worktree,
				intervals,
			});
			mkdirSync(destDir, { recursive: true });
			for (const file of found) {
				const dest = path.join(destDir, `${agent}-${path.basename(file)}`);
				copyFileSync(file, dest);
				copied.push(dest);
			}
		} catch {
			return { agent, files: [] };
		}
		return { agent, files: copied };
	});
}

/**
 * Reads the copied transcripts. Each copy is checked again against the run's host intervals, so a
 * copy that is not the run's own session (one made by an earlier, looser match) is never merged.
 */
export function readCopiedTranscripts(
	runId: string,
	record: RunRecord,
	deps: { isHostAlive?: HostAliveCheck } = {},
): { entries: TimelineEntry[]; unavailable: AutoRunAgent[] } {
	const dir = path.join(runDir(runId), TRANSCRIPTS_DIR);
	let names: string[];
	try {
		names = readdirSync(dir).sort();
	} catch {
		names = [];
	}
	const intervals = runIntervals(runId, record, deps.isHostAlive);
	const entries: TimelineEntry[] = [];
	const unavailable: AutoRunAgent[] = [];
	for (const agent of AUTO_RUN_AGENTS) {
		const files = names
			.filter((name) => name.startsWith(`${agent}-`))
			.map((name) => ({ name, path: path.join(dir, name) }));
		const found = readTranscriptEntries(files, agent, intervals);
		if (found.length === 0) unavailable.push(agent);
		// Spreading a long run's entries into one call overflows the argument limit.
		for (const entry of found) entries.push(entry);
	}
	return { entries, unavailable };
}

/**
 * The entries of one agent's session files, in the files' order; a file that cannot be read adds
 * none. `name` is the name the file has as a copy, and the files are in the order of their names.
 */
export function readTranscriptEntries(
	files: Array<{ name: string; path: string }>,
	agent: AutoRunAgent,
	intervals: HostInterval[],
	onUnreadable?: OnUnreadable,
): TimelineEntry[] {
	const parse = agent === "claude" ? parseClaudeTranscript : parseCodexRollout;
	const headOf = agent === "claude" ? claudeHead : codexHead;
	const entries: TimelineEntry[] = [];
	for (const file of files) {
		try {
			const lines = readFileSync(file.path, "utf8").split("\n");
			const head = headOf(lines);
			// A copy's own file times are the copy's; only a stated creation time can be checked.
			if (head.child || (head.createdMs !== null && !within(head.createdMs, intervals, 0))) continue;
			// The name is the copy's also for an original, so a session is one source wherever it is read.
			const source = `${SOURCE_KIND.transcript}${file.name}`;
			for (const entry of parse(lines, agent)) entries.push({ ...entry, source });
		} catch (error) {
			reportUnlessMissing(error, onUnreadable);
		}
	}
	return entries;
}
