import { WAIT_EXIT_CODES } from "../../auto-run/run-state.js";
import { resolveRun, type RunRecord } from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { formatWaitResult, waitForRun } from "../../auto-run/wait.js";

export async function runAutoRunWait(input: {
	run: string;
	reader: StateReader;
	now(): number;
	sleep(ms: number): Promise<void>;
	isHostAlive(host: RunRecord["host"]): boolean;
}): Promise<{ text: string; exitCode: number }> {
	const record = resolveRun(input.run);
	const result = await waitForRun({
		runId: record.runId,
		reader: input.reader,
		now: () => input.now(),
		sleep: (ms) => input.sleep(ms),
		isHostAlive: (host) => input.isHostAlive(host),
	});
	return {
		text: formatWaitResult(record, result),
		exitCode: WAIT_EXIT_CODES[result.outcome],
	};
}
