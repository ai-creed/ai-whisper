export type FakeEvaluatorBranch = "review" | "delivered" | "execution";

export interface FakeEvaluatorLogEntry {
	branch: FakeEvaluatorBranch | null;
	verdict: string | null;
	status: number;
	workflowId: string | null;
	phaseName: string | null;
	handoffStep: string | null;
	handbackText: string | null;
}

export interface FakeEvaluatorServer {
	port: number;
	url: string;
	log: FakeEvaluatorLogEntry[];
	close(): Promise<void>;
}

export function classifyEvaluatorRequest(
	body: unknown,
): FakeEvaluatorBranch | null;

export function startFakeEvaluatorServer(): Promise<FakeEvaluatorServer>;
