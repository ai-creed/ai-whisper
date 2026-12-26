import os from "node:os";
import path from "node:path";
import type { RunViewDeps } from "../../packages/cli/src/auto-run/run-view.ts";
import type { WorkflowFacts } from "../../packages/cli/src/auto-run/state-reader.ts";

export function workflowFacts(over: Partial<WorkflowFacts> = {}): WorkflowFacts {
	return { openTurn: null, lastHandbackAt: {}, resumes: [], ...over };
}

/** Completes a test's `RunViewDeps` around its own reader; any key in `over` replaces the default. */
export function viewDeps(
	over: Partial<RunViewDeps> & Pick<RunViewDeps, "reader">,
): RunViewDeps {
	return {
		facts: {
			readWorkflowStrict: (id) => over.reader.readWorkflow(id),
			readWorkflowFacts: () => workflowFacts(),
			readWorkflowHistoryStrict: () => null,
		},
		isHostAlive: () => true,
		isWaiterAlive: () => false,
		noticeCapMs: 15 * 60_000,
		nowMs: Date.now(),
		home: path.join(os.tmpdir(), "auto-run-view-absent-home"),
		...over,
	};
}
