import {
	appendFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { AgentType } from "@ai-whisper/shared";
import { getStateRoot } from "../runtime/state-root.js";

export const AUTO_RUN_AGENTS = ["claude", "codex"] as const satisfies readonly AgentType[];
export type AutoRunAgent = (typeof AUTO_RUN_AGENTS)[number];

export const AUTO_RUN_WORKFLOW_TYPES = [
	"spec-driven-development",
	"quick-task",
	"complex-bug-fixing",
	"ralph-loop",
] as const;
export type AutoRunWorkflowType = (typeof AUTO_RUN_WORKFLOW_TYPES)[number];
export const DEFAULT_AUTO_RUN_WORKFLOW_TYPE: AutoRunWorkflowType = "spec-driven-development";

export function parseAutoRunWorkflowType(value: string): AutoRunWorkflowType {
	const accepted = AUTO_RUN_WORKFLOW_TYPES.join(", ");
	if (value === "deliberation") {
		throw new Error(`auto-run does not run deliberation; use one of: ${accepted}.`);
	}
	const match = AUTO_RUN_WORKFLOW_TYPES.find((type) => type === value);
	if (!match) {
		throw new Error(`Unknown workflow type "${value}"; auto-run accepts: ${accepted}.`);
	}
	return match;
}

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
	/** Absent on records written before workflow types; typed string so an unknown stored value is carried through. */
	workflowType?: string;
	/** Absent on records written before origins were recorded. */
	startedBy?: { origin: string | null };
}

export function runWorkflowType(record: Pick<RunRecord, "workflowType">): string {
	return record.workflowType ?? DEFAULT_AUTO_RUN_WORKFLOW_TYPE;
}

export function workflowTypeLabel(type: string): string {
	return type === "spec-driven-development" ? "sdd" : type;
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
	| "permission_denied"
	| "permission_prompt_waiting"
	| "permission_halt";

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

/**
 * Deletes the run's folder and everything in it. Throws when it cannot, and then the run is
 * still listed, so the caller can try again.
 */
export function removeRunDir(runId: string): void {
	const dir = runDir(runId);
	// The record and the events decide whether the run is listed and what state it is in, so
	// they go last: everything that can fail to delete fails while the run is still listed.
	for (const entry of readdirSync(dir)) {
		if (entry === RUN_FILE || entry === EVENTS_FILE) continue;
		rmSync(path.join(dir, entry), { recursive: true });
	}
	// Moving the folder aside takes the run off the list in one step, and fails with the
	// record intact when the parent folder cannot be written.
	const aside = path.join(path.dirname(dir), `.removing-${runId}`);
	renameSync(dir, aside);
	try {
		rmSync(aside, { recursive: true });
	} catch (error) {
		try {
			renameSync(aside, dir);
		} catch {
			throw new Error(
				`Could not delete ${aside} and could not move it back to ${dir}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
		throw error;
	}
}

/** A run by id, or else by name; a name is only compared, never joined into a path. */
export function resolveRun(idOrName: string): RunRecord {
	const byId = isRunId(idOrName) ? readRunRecord(idOrName) : null;
	if (byId) return byId;
	const byName = listRunRecords().find((record) => record.name === idOrName);
	if (!byName) throw new Error(`No auto-run named ${idOrName}`);
	return byName;
}
