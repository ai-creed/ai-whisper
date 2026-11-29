import { execFileSync } from "node:child_process";
import { buildMountEnv } from "../../auto-run/mount-env.js";
import { deriveRunState } from "../../auto-run/run-state.js";
import { appendRunEvent, resolveRun, type RunRecord } from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";

const CANCELABLE_STATUSES: readonly string[] = ["running", "paused", "halted"];
const COLLAB_STOP_TIMEOUT_MS = 60_000;

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function runAutoRunStop(input: {
	run: string;
	reader: StateReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
	/** Strict identity (`isConfirmedHost`): only a confirmed host is ever signalled. */
	isHostConfirmed(host: NonNullable<RunRecord["host"]>): boolean;
	cancelWorkflow(record: RunRecord): Promise<void>;
	killHost(host: NonNullable<RunRecord["host"]>): void;
	/** Ends the mounts the run's collab still records (only `collab mount` processes for its worktree). */
	killStrayMounts(record: RunRecord): Promise<void>;
	/** Runs `whisper collab stop` for the run's recorded collab; never called without one. */
	stopCollab(record: RunRecord & { collabId: string }): void;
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
			notes.push(`could not cancel the workflow (${errorText(error)})`);
		}
	}
	if (observation.hostAlive) {
		// The host's own teardown stops the pair and the collab. A host whose identity cannot be
		// confirmed is not signalled: if it is really this run's, it sees the stopped event itself.
		if (record.host && !input.isHostConfirmed(record.host)) {
			notes.push(`could not confirm host pid ${record.host.pid} is this run's host; no signal sent`);
		} else if (record.host) {
			try {
				input.killHost(record.host);
			} catch (error) {
				notes.push(`could not signal the host (${errorText(error)})`);
			}
		}
	} else {
		// No host is left to tear down: a lost pair, a failed restart or a crashed host keeps its
		// collab on purpose, so `stop` ends what is left itself.
		try {
			await input.killStrayMounts(record);
		} catch (error) {
			notes.push(`could not end the run's mounts (${errorText(error)})`);
		}
		// Without a recorded collab id there is no collab known to be the run's: one the operator
		// started by hand in the worktree must not be stopped.
		if (record.collabId !== null) {
			try {
				input.stopCollab({ ...record, collabId: record.collabId });
			} catch (error) {
				notes.push(`could not stop the collab (${errorText(error)})`);
			}
		}
	}

	const lines = [
		`Stopped auto-run ${record.name}. Worktree and branch kept: ${record.worktree} (${record.branch})`,
	];
	if (notes.length > 0) lines.push(`Note: ${notes.join("; ")}.`);
	return lines.join("\n");
}

/** `whisper collab stop` for the run's collab, run in its worktree without the caller's seat variables. */
export function stopRunCollab(record: RunRecord & { collabId: string }): void {
	execFileSync(process.execPath, [process.argv[1]!, "collab", "stop", "--collab", record.collabId], {
		cwd: record.worktree,
		env: buildMountEnv(process.env, record.runId),
		stdio: ["ignore", "pipe", "pipe"],
		timeout: COLLAB_STOP_TIMEOUT_MS,
	});
}
