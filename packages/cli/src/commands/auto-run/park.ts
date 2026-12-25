import { conditionKey, deriveRunState, rawOutcome } from "../../auto-run/run-state.js";
import { appendRunEvent, resolveRun, type RunRecord } from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";

export function runAutoRunPark(input: {
	run: string;
	reason: string;
	origin: string | null;
	reader: StateReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
}): string {
	const record = resolveRun(input.run);
	const reason = input.reason.trim();
	if (reason === "") throw new Error("A non-empty --reason is required to park a run.");
	const observation = observeRun(record.runId, input);
	const raw = rawOutcome(observation);
	if (!raw) {
		throw new Error(
			`auto-run ${record.name} is ${deriveRunState(observation)}; there is nothing to park.`,
		);
	}
	appendRunEvent(record.runId, {
		at: new Date(input.nowMs).toISOString(),
		type: "parked",
		reason,
		outcome: raw.outcome,
		condition: conditionKey(observation, raw.outcome),
		origin: input.origin,
	});
	return `Parked auto-run ${record.name}: ${reason}`;
}
