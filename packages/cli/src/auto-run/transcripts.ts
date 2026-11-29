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

export interface TimelineEntry {
	at: string;
	actor: "ai-whisper" | "supervisor" | AutoRunAgent;
	to?: AutoRunAgent;
	kind: "event" | "message" | "tool" | "block";
	text: string;
}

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
/** Transcripts written this long after the run's host exited still belong to the run. */
const AFTER_EXIT_MS = 5 * 60_000;

function walk(dir: string, accept: (name: string) => boolean, out: string[]): void {
	let dirents;
	try {
		dirents = readdirSync(dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const dirent of dirents) {
		const full = path.join(dir, dirent.name);
		if (dirent.isDirectory()) {
			// A subagent's transcript is part of its parent session, not a session of its own.
			if (dirent.name !== SUBAGENTS_DIR) walk(full, accept, out);
		} else if (dirent.isFile() && accept(dirent.name)) out.push(full);
	}
}

/** The complete lines within the first HEAD_BYTES of a file; a line cut off at the limit is dropped. */
function headLines(file: string): string[] {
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

function claudeCwd(lines: string[]): string | null {
	for (const line of lines) {
		const record = parseJson(line);
		if (record && typeof record.cwd === "string") return record.cwd;
	}
	return null;
}

function codexCwd(lines: string[]): string | null {
	for (const line of lines) {
		const record = parseJson(line);
		if (record?.type !== "session_meta") continue;
		const cwd = (record.payload as { cwd?: unknown } | undefined)?.cwd;
		return typeof cwd === "string" ? cwd : null;
	}
	return null;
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

export function findTranscriptFiles(input: {
	home?: string;
	agent: AutoRunAgent;
	cwd: string;
	sinceMs: number;
	/** Files modified after this are not the run's; no end while the run's host is alive. */
	untilMs?: number;
}): string[] {
	const home = input.home ?? os.homedir();
	const files: string[] = [];
	if (input.agent === "claude") {
		const projects = path.join(home, ".claude", "projects");
		const own = path.join(projects, claudeProjectFolder(input.cwd));
		walk(isDirectory(own) ? own : projects, (name) => name.endsWith(".jsonl"), files);
	} else {
		walk(
			path.join(home, ".codex", "sessions"),
			(name) => name.startsWith("rollout-") && name.endsWith(".jsonl"),
			files,
		);
	}
	const cwdOf = input.agent === "claude" ? claudeCwd : codexCwd;
	const matches: string[] = [];
	for (const file of files.sort()) {
		try {
			const { mtimeMs } = statSync(file);
			if (mtimeMs < input.sinceMs) continue;
			if (input.untilMs !== undefined && mtimeMs > input.untilMs) continue;
			if (cwdOf(headLines(file)) === input.cwd) matches.push(file);
		} catch {
			continue;
		}
	}
	return matches;
}

const HOST_EVENTS: readonly RunEventType[] = ["host_started", "host_exited", "restart"];

/**
 * The end of the run's transcript window: five minutes after its host exited, or none while a host
 * is (or is about to be) running, that is when the latest host event is not an exit.
 */
export function transcriptWindowEnd(events: RunEvent[]): number | undefined {
	const last = events.filter((e) => HOST_EVENTS.includes(e.type)).at(-1);
	if (last?.type !== "host_exited") return undefined;
	const exitedAt = Date.parse(last.at);
	return Number.isNaN(exitedAt) ? undefined : exitedAt + AFTER_EXIT_MS;
}

export function copyTranscripts(input: {
	runId: string;
	home?: string;
	record: RunRecord;
}): { agent: AutoRunAgent; files: string[] }[] {
	const destDir = path.join(runDir(input.runId), TRANSCRIPTS_DIR);
	const sinceMs = Date.parse(input.record.createdAt);
	const untilMs = transcriptWindowEnd(readRunEvents(input.runId));
	return AUTO_RUN_AGENTS.map((agent) => {
		const copied: string[] = [];
		try {
			const found = findTranscriptFiles({
				...(input.home === undefined ? {} : { home: input.home }),
				agent,
				cwd: input.record.worktree,
				sinceMs: Number.isNaN(sinceMs) ? 0 : sinceMs,
				...(untilMs === undefined ? {} : { untilMs }),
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

export function readCopiedTranscripts(
	runId: string,
	_record: RunRecord,
): { entries: TimelineEntry[]; unavailable: AutoRunAgent[] } {
	const dir = path.join(runDir(runId), TRANSCRIPTS_DIR);
	let names: string[];
	try {
		names = readdirSync(dir).sort();
	} catch {
		names = [];
	}
	const entries: TimelineEntry[] = [];
	const unavailable: AutoRunAgent[] = [];
	for (const agent of AUTO_RUN_AGENTS) {
		const parse = agent === "claude" ? parseClaudeTranscript : parseCodexRollout;
		let produced = 0;
		for (const name of names.filter((n) => n.startsWith(`${agent}-`))) {
			try {
				const found = parse(readFileSync(path.join(dir, name), "utf8").split("\n"), agent);
				produced += found.length;
				entries.push(...found);
			} catch {
				continue;
			}
		}
		if (produced === 0) unavailable.push(agent);
	}
	return { entries, unavailable };
}
