import { readFileSync } from "node:fs";
import { resolveRun } from "../../auto-run/run-store.js";
import type { WorkflowHistoryReader } from "../../auto-run/state-reader.js";
import { rebuildTimeline } from "../../auto-run/timeline.js";

/** Rebuilds the run's timeline and returns its text, or only its path when `path` is set. */
export function runAutoRunLog(input: {
	run: string;
	path?: boolean;
	reader: WorkflowHistoryReader;
	home?: string;
}): string {
	const record = resolveRun(input.run);
	const file = rebuildTimeline(record.runId, {
		reader: input.reader,
		...(input.home === undefined ? {} : { home: input.home }),
	});
	return input.path ? file : readFileSync(file, "utf8").replace(/\n$/, "");
}
