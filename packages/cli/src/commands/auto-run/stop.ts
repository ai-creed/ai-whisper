import { deriveRunState } from "../../auto-run/run-state.js";
import { appendRunEvent, resolveRun, type RunRecord } from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";

const CANCELABLE_STATUSES: readonly string[] = ["running", "paused", "halted"];

export async function runAutoRunStop(input: {
	run: string;
	reader: StateReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
	cancelWorkflow(record: RunRecord): Promise<void>;
	killHost(host: NonNullable<RunRecord["host"]>): void;
}): Promise<string> {
	const record = resolveRun(input.run);
	const observation = observeRun(record.runId, input);
	const state = deriveRunState(observation);
	if (state === "done" || state === "canceled") {
		return `auto-run ${record.name} is already ${state}.`;
	}

	appendRunEvent(record.runId, { at: new Date(input.nowMs).toISOString(), type: "stopped" });

	const notes: string[] = [];
	const status = observation.workflow?.status;
	if (status && CANCELABLE_STATUSES.includes(status)) {
		try {
			await input.cancelWorkflow(record);
		} catch (error) {
			notes.push(
				`could not cancel the workflow (${error instanceof Error ? error.message : String(error)})`,
			);
		}
	}
	if (record.host) {
		try {
			input.killHost(record.host);
		} catch (error) {
			notes.push(
				`could not signal the host (${error instanceof Error ? error.message : String(error)})`,
			);
		}
	}

	const lines = [
		`Stopped auto-run ${record.name}. Worktree and branch kept: ${record.worktree} (${record.branch})`,
	];
	if (notes.length > 0) lines.push(`Note: ${notes.join("; ")}.`);
	return lines.join("\n");
}
