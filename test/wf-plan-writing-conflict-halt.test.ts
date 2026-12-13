import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createBrokerRuntime } from "../packages/broker/src/index.ts";
import {
	selectBranch,
	type WorkflowEvaluatorInput,
} from "../packages/cli/src/runtime/relay-orchestrator-evaluator.ts";
import {
	BLOCKED_MARKER,
	startFakeEvaluatorServer,
	type FakeEvaluatorServer,
} from "./fixtures/auto-run/fake-evaluator-server.mjs";

// The plan-writing prompts tell the writer to hand back CANNOT PROCEED when the
// spec cannot be met as written. Whether that halts the run is the evaluator's
// call (an LLM in production). This test fakes the evaluator, so it proves only
// the half the broker owns: an escalate verdict on a plan-writing handback halts
// the workflow and no review handoff is created for it.

const COLLAB_ID = "collab_c1";
const CONFLICT_HANDBACK = `I CANNOT PROCEED. The spec requires "exit 0 on every run" and "exit 2 when a job failed"; both cannot hold. ${BLOCKED_MARKER}`;

type Broker = ReturnType<typeof createBrokerRuntime>;
type Step = "implement" | "review" | "fix";

function setup(): { broker: Broker; workflowId: string } {
	const broker = createBrokerRuntime({
		sqlitePath: ":memory:",
		host: "127.0.0.1",
		port: 4321,
	});
	broker.control.startCollab({
		collabId: COLLAB_ID,
		workspaceRoot: "/tmp",
		displayName: "c1",
		orchestratorEnabled: true,
		orchestratorMaxRounds: 3,
		now: "2026-04-21T00:00:00Z",
	});
	for (const agent of ["claude", "codex"] as const) {
		broker.control.setSessionBinding({
			collabId: COLLAB_ID,
			agentType: agent,
			sessionId: `session_${agent}`,
			bindingSource: "adopted",
			now: "2026-04-21T00:00:00Z",
		});
	}
	const { workflowId } = broker.control.createWorkflow({
		collabId: COLLAB_ID,
		workflowType: "spec-driven-development",
		specPath: "docs/spec.md",
		roleBindings: { implementer: "claude", reviewer: "codex" },
		now: "2026-04-21T00:00:00Z",
	});
	const { handoffId } = broker.control.beginPhaseRun({
		workflowId,
		phaseIndex: 0,
		phaseName: "spec-refining",
		initialHandoffStep: "review",
		kickoffText: "Review the spec at docs/spec.md.",
		sender: "claude",
		target: "codex",
		maxRounds: 5,
		now: "2026-04-21T00:01:00Z",
	});
	// spec-refining approve → plan-writing starts on its implement step.
	broker.control.applyOrchestratorVerdict({
		handoffId,
		verdict: "approve",
		confidence: 0.9,
		reason: "spec good",
		now: "2026-04-21T00:10:00Z",
	});
	return { broker, workflowId };
}

/** Handoff ids of one step in the plan-writing phase, oldest first. */
function planWritingHandoffs(
	broker: Broker,
	workflowId: string,
	step: Step,
): string[] {
	const rows = broker.db
		.prepare(
			"SELECT handoff_id FROM relay_handoff WHERE workflow_id = ? AND handoff_step = ? AND phase_run_id IN (SELECT phase_run_id FROM workflow_phases WHERE phase_index = 1) ORDER BY created_at",
		)
		.all(workflowId, step) as Array<{ handoff_id: string }>;
	return rows.map((row) => row.handoff_id);
}

/** Ask the fake evaluator for its verdict on a plan-writing handback. */
async function fakeVerdict(
	server: FakeEvaluatorServer,
	handoffStep: Step,
	handbackText: string,
) {
	const input: WorkflowEvaluatorInput = {
		rootRequestText: "root request",
		requestText: "Write the implementation plan.",
		handbackText,
		senderAgent: "codex",
		targetAgent: "claude",
		roundNumber: 1,
		maxRounds: 5,
		captureStatus: null,
		evaluatorPromptKey: "review-loop",
		workflowId: "wf_test",
		phaseRunId: "pr_test",
		phaseName: "plan-writing",
		handoffStep,
	};
	const branch = selectBranch(input);
	const response = await fetch(`${server.url}/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			model: "fake",
			messages: [
				{ role: "system", content: branch.systemPrompt },
				{ role: "user", content: JSON.stringify(input) },
			],
		}),
	});
	const json = (await response.json()) as {
		choices: Array<{ message: { content: string } }>;
	};
	return branch.parse(json.choices[0]!.message.content);
}

describe("plan-writing — an escalate verdict on a CANNOT PROCEED handback halts the run", () => {
	let server: FakeEvaluatorServer;

	beforeEach(async () => {
		server = await startFakeEvaluatorServer();
	});

	afterEach(async () => {
		await server.close();
	});

	it("on the first plan handback: workflow halted, nothing sent to review", async () => {
		const { broker, workflowId } = setup();
		const [implementId] = planWritingHandoffs(broker, workflowId, "implement");
		if (!implementId) throw new Error("expected a plan-writing implement handoff");

		const verdict = await fakeVerdict(server, "implement", CONFLICT_HANDBACK);
		expect(verdict.verdict).toBe("escalate");

		const result = broker.control.applyOrchestratorVerdict({
			handoffId: implementId,
			verdict: "escalate",
			confidence: verdict.confidence,
			reason: verdict.reason,
			now: "2026-04-21T00:11:00Z",
		});

		expect(result.action).toBe("workflow-halted");
		expect(result.nextHandoffId).toBeUndefined();
		expect(broker.control.getWorkflow(workflowId)?.status).toBe("halted");
		expect(broker.control.getWorkflow(workflowId)?.currentPhaseIndex).toBe(1);
		expect(planWritingHandoffs(broker, workflowId, "review")).toEqual([]);
	});

	it("on a plan revision: workflow halted, no second review", async () => {
		const { broker, workflowId } = setup();
		const [implementId] = planWritingHandoffs(broker, workflowId, "implement");
		if (!implementId) throw new Error("expected a plan-writing implement handoff");
		broker.control.applyOrchestratorVerdict({
			handoffId: implementId,
			verdict: "delivered",
			confidence: 0.9,
			reason: "plan written",
			now: "2026-04-21T00:11:00Z",
		});
		const [reviewId] = planWritingHandoffs(broker, workflowId, "review");
		if (!reviewId) throw new Error("expected a plan-writing review handoff");
		const { nextHandoffId: fixId } = broker.control.applyOrchestratorVerdict({
			handoffId: reviewId,
			verdict: "findings",
			confidence: 0.9,
			reason: "the plan contradicts the spec",
			followUpMessage: "Task 2 cannot satisfy both exit-code rules.",
			now: "2026-04-21T00:12:00Z",
		});
		if (!fixId) throw new Error("expected a plan-writing fix handoff");

		const verdict = await fakeVerdict(server, "fix", CONFLICT_HANDBACK);
		expect(verdict.verdict).toBe("escalate");

		const result = broker.control.applyOrchestratorVerdict({
			handoffId: fixId,
			verdict: "escalate",
			confidence: verdict.confidence,
			reason: verdict.reason,
			now: "2026-04-21T00:13:00Z",
		});

		expect(result.action).toBe("workflow-halted");
		expect(result.nextHandoffId).toBeUndefined();
		expect(broker.control.getWorkflow(workflowId)?.status).toBe("halted");
		expect(planWritingHandoffs(broker, workflowId, "review")).toEqual([reviewId]);
	});

	it("control: a delivered verdict on the same handback step does send the plan to review", async () => {
		const { broker, workflowId } = setup();
		const [implementId] = planWritingHandoffs(broker, workflowId, "implement");
		if (!implementId) throw new Error("expected a plan-writing implement handoff");

		const verdict = await fakeVerdict(
			server,
			"implement",
			"The plan is written at docs/plan.md. Every requirement has a coverage row.",
		);
		expect(verdict.verdict).toBe("delivered");

		broker.control.applyOrchestratorVerdict({
			handoffId: implementId,
			verdict: "delivered",
			confidence: verdict.confidence,
			reason: verdict.reason,
			now: "2026-04-21T00:11:00Z",
		});

		expect(broker.control.getWorkflow(workflowId)?.status).toBe("running");
		expect(planWritingHandoffs(broker, workflowId, "review")).toHaveLength(1);
	});
});
