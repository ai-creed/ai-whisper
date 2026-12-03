import { deriveRunState } from "../../auto-run/run-state.js";
import {
	listRunRecords,
	type RunEvent,
	runWorkflowType,
	workflowTypeLabel,
	type RunRecord,
} from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";

export function formatAge(createdAt: string, nowMs: number): string {
	const seconds = Math.max(0, Math.floor((nowMs - Date.parse(createdAt)) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

function lastParkedReason(events: RunEvent[]): string | null {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		if (event.type === "parked") {
			return typeof event.reason === "string" ? event.reason : null;
		}
	}
	return null;
}

export function runAutoRunList(deps: {
	reader: StateReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
}): string {
	const records = listRunRecords();
	if (records.length === 0) return "No auto-runs.";
	return records
		.map((record) => {
			const observation = observeRun(record.runId, deps);
			const state = deriveRunState(observation);
			const phase = observation.workflow?.phaseName ?? "-";
			const round = observation.workflow?.round ?? "-";
			let line = `${record.name}  ${workflowTypeLabel(runWorkflowType(record))}  ${state}  ${phase} r${round}  ${record.worktree}  ${formatAge(record.createdAt, deps.nowMs)}`;
			if (state === "parked") {
				const reason = lastParkedReason(observation.events);
				if (reason) line += ` — ${reason}`;
			}
			return line;
		})
		.join("\n");
}
