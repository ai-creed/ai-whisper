import { WAIT_EXIT_CODES } from "../../auto-run/run-state.js";
import { resolveRun, type RunRecord } from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { formatWaitResult, waitForRun } from "../../auto-run/wait.js";
import { pruneDeadWaiters, writeWaiter, type WaiterAlive } from "../../auto-run/waiters.js";

export async function runAutoRunWait(input: {
	run: string;
	reader: StateReader;
	now(): number;
	sleep(ms: number): Promise<void>;
	isHostAlive(host: RunRecord["host"]): boolean;
	origin: string | null;
	pid: number;
	/** "" when the process's start time cannot be read. */
	startTime: string;
	isWaiterAlive: WaiterAlive;
	onSignal?(handler: () => void): void;
}): Promise<{ text: string; exitCode: number }> {
	const record = resolveRun(input.run);
	pruneDeadWaiters(record.runId, input.isWaiterAlive);
	const removeWaiter = writeWaiter(record.runId, {
		pid: input.pid,
		startTime: input.startTime,
		origin: input.origin,
		at: new Date(input.now()).toISOString(),
	});
	input.onSignal?.(removeWaiter);
	let result: Awaited<ReturnType<typeof waitForRun>>;
	try {
		result = await waitForRun({
			runId: record.runId,
			reader: input.reader,
			now: () => input.now(),
			sleep: (ms) => input.sleep(ms),
			isHostAlive: (host) => input.isHostAlive(host),
		});
	} finally {
		removeWaiter();
	}
	return {
		text: formatWaitResult(record, result),
		exitCode: WAIT_EXIT_CODES[result.outcome],
	};
}
