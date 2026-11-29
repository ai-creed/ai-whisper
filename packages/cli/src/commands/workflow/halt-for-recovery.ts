export interface WorkflowHaltForRecoveryDeps {
	broker: {
		control: {
			haltWorkflowForRecovery: (input: { workflowId: string; reason: string; now: string }) => {
				halted: boolean;
			};
		};
	};
	workflowId: string;
	reason: string;
	now: string;
}

// haltWorkflowForRecovery is synchronous; async wrapper kept so callers can uniformly
// await workflow commands and catch thrown errors via Promise rejection.
// eslint-disable-next-line @typescript-eslint/require-await
export async function runWorkflowHaltForRecovery(
	deps: WorkflowHaltForRecoveryDeps,
): Promise<{ halted: boolean }> {
	const { halted } = deps.broker.control.haltWorkflowForRecovery({
		workflowId: deps.workflowId,
		reason: deps.reason,
		now: deps.now,
	});
	return { halted };
}
