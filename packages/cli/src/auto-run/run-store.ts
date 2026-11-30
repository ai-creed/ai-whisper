import {
	appendFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { AgentType } from "@ai-whisper/shared";
import { getStateRoot } from "../runtime/state-root.js";

export const AUTO_RUN_AGENTS = ["claude", "codex"] as const satisfies readonly AgentType[];
export type AutoRunAgent = (typeof AUTO_RUN_AGENTS)[number];

export interface RunRecord {
	runId: string;
	name: string;
	repoRoot: string;
	worktree: string;
	branch: string;
	baseCommit: string;
	specPath: string;
	specSha256: string;
	implementer: AutoRunAgent;
	reviewer: AutoRunAgent;
	maxJudgementResumes: number;
	setupCommand: string | null;
	createdAt: string;
	host: { pid: number; startTime: string } | null;
	collabId: string | null;
	workflowId: string | null;
}

export type RunEventType =
	| "host_started"
	| "setup_failed"
	| "pair_bound"
	| "workflow_started"
	| "workflow_status"
	| "agent_exited"
	| "host_exited"
	| "parked"
	| "judgement_resume"
	| "operator_resume"
	| "restart"
	| "restart_resumed"
	| "restart_failed"
	| "stopped"
	| "limit_wait"
	| "limit_resumed"
	| "limit_wait_abandoned"
	| "limit_wait_expired"
	| "limit_nudge"
	| "limit_agent_continued"
	| "limit_progress";

export interface RunEvent {
	at: string;
	type: RunEventType;
	[field: string]: unknown;
}

const RUN_FILE = "run.json";
const EVENTS_FILE = "events.jsonl";

export function getAutoRunsDir(): string {
	return path.join(getStateRoot(), "auto-runs");
}

const RUN_ID_PATTERN = /^ar_\d{14}_[0-9a-f]+$/;

/** True for an id `newRunId` can produce; only such an id is ever joined into a path. */
export function isRunId(value: string): boolean {
	return RUN_ID_PATTERN.test(value);
}

export function runDir(runId: string): string {
	if (!isRunId(runId)) throw new Error(`Invalid auto-run id: ${JSON.stringify(runId)}`);
	return path.join(getAutoRunsDir(), runId);
}

export function newRunId(now: Date, randomHex: () => string): string {
	const stamp = now
		.toISOString()
		.replace(/\.\d+Z$/, "")
		.replace(/[-:T]/g, "");
	return `ar_${stamp}_${randomHex()}`;
}

export function writeRunRecord(record: RunRecord): void {
	const dir = runDir(record.runId);
	mkdirSync(dir, { recursive: true });
	const target = path.join(dir, RUN_FILE);
	const tmp = `${target}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
	renameSync(tmp, target);
}

export function readRunRecord(runId: string): RunRecord | null {
	if (!isRunId(runId)) return null;
	try {
		return JSON.parse(readFileSync(path.join(runDir(runId), RUN_FILE), "utf8")) as RunRecord;
	} catch {
		return null;
	}
}

export function patchRunRecord(runId: string, patch: Partial<RunRecord>): RunRecord {
	const current = readRunRecord(runId);
	if (!current) throw new Error(`No auto-run record for ${runId}`);
	const next = { ...current, ...patch };
	writeRunRecord(next);
	return next;
}

export function appendRunEvent(runId: string, event: RunEvent): void {
	mkdirSync(runDir(runId), { recursive: true });
	appendFileSync(path.join(runDir(runId), EVENTS_FILE), `${JSON.stringify(event)}\n`);
}

/** Changes whenever an event is appended (size and modification time); null when there is no file. */
export function runEventsStamp(runId: string): string | null {
	try {
		const { size, mtimeMs } = statSync(path.join(runDir(runId), EVENTS_FILE));
		return `${size}:${mtimeMs}`;
	} catch {
		return null;
	}
}

export function readRunEvents(runId: string): RunEvent[] {
	let text: string;
	try {
		text = readFileSync(path.join(runDir(runId), EVENTS_FILE), "utf8");
	} catch {
		return [];
	}
	const events: RunEvent[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try {
			events.push(JSON.parse(line) as RunEvent);
		} catch {
			// A truncated or corrupt line is skipped.
		}
	}
	return events;
}

export function listRunRecords(): RunRecord[] {
	let entries: string[];
	try {
		entries = readdirSync(getAutoRunsDir());
	} catch {
		return [];
	}
	const records: RunRecord[] = [];
	for (const entry of entries) {
		if (!isRunId(entry)) continue;
		const record = readRunRecord(entry);
		if (record) records.push(record);
	}
	return records.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** A run by id, or else by name; a name is only compared, never joined into a path. */
export function resolveRun(idOrName: string): RunRecord {
	const byId = isRunId(idOrName) ? readRunRecord(idOrName) : null;
	if (byId) return byId;
	const byName = listRunRecords().find((record) => record.name === idOrName);
	if (!byName) throw new Error(`No auto-run named ${idOrName}`);
	return byName;
}
