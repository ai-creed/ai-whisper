import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	selectBranch,
	type WorkflowEvaluatorInput,
} from "../packages/cli/src/runtime/relay-orchestrator-evaluator.ts";
import {
	BLOCKED_MARKER,
	BLOCKED_REASON,
	classifyEvaluatorRequest,
	startFakeEvaluatorServer,
	type FakeEvaluatorServer,
} from "./fixtures/auto-run/fake-evaluator-server.mjs";

function payload(
	over: Partial<WorkflowEvaluatorInput>,
): WorkflowEvaluatorInput {
	return {
		rootRequestText: "root request",
		requestText: "request",
		handbackText: "Two sentences of handback. The work is complete.",
		senderAgent: "codex",
		targetAgent: "claude",
		roundNumber: 1,
		maxRounds: 5,
		captureStatus: null,
		evaluatorPromptKey: "review-loop",
		workflowId: "wf_test",
		phaseRunId: "pr_test",
		phaseName: "spec-refining",
		handoffStep: "review",
		...over,
	};
}

/** The request body the evaluator's openai provider sends for this payload. */
function requestBody(input: WorkflowEvaluatorInput) {
	const branch = selectBranch(input);
	return {
		model: "fake",
		messages: [
			{ role: "system", content: branch.systemPrompt },
			{ role: "user", content: JSON.stringify(input) },
		],
		response_format: {
			type: "json_schema",
			json_schema: { name: "verdict", schema: branch.jsonSchema },
		},
		temperature: 0.3,
	};
}

async function post(
	server: FakeEvaluatorServer,
	body: unknown,
): Promise<Response> {
	return fetch(`${server.url}/chat/completions`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
}

describe("fake evaluator server", () => {
	let server: FakeEvaluatorServer;

	beforeEach(async () => {
		server = await startFakeEvaluatorServer();
	});

	afterEach(async () => {
		await server.close();
	});

	const cases: Array<{
		name: string;
		input: WorkflowEvaluatorInput;
		branch: string;
		verdict: string;
	}> = [
		{
			name: "review",
			input: payload({ handoffStep: "review" }),
			branch: "review",
			verdict: "approve",
		},
		{
			name: "delivered (implement)",
			input: payload({ phaseName: "plan-writing", handoffStep: "implement" }),
			branch: "delivered",
			verdict: "delivered",
		},
		{
			name: "delivered (fix)",
			input: payload({ phaseName: "plan-writing", handoffStep: "fix" }),
			branch: "delivered",
			verdict: "delivered",
		},
		{
			name: "execution",
			input: payload({
				phaseName: "plan-execution",
				handoffStep: "execute",
				evaluatorPromptKey: "execution-gate",
			}),
			branch: "execution",
			verdict: "execution-pass",
		},
	];

	for (const c of cases) {
		it(`answers the ${c.name} branch with a verdict that branch's real parser accepts`, async () => {
			const body = requestBody(c.input);
			expect(classifyEvaluatorRequest(body)).toBe(c.branch);

			const response = await post(server, body);
			expect(response.status).toBe(200);
			const json = (await response.json()) as {
				choices: Array<{ message: { content: string } }>;
			};
			const verdict = selectBranch(c.input).parse(
				json.choices[0]!.message.content,
			);

			expect(verdict.verdict).toBe(c.verdict);
			expect(server.log).toEqual([
				expect.objectContaining({
					branch: c.branch,
					verdict: c.verdict,
					status: 200,
				}),
			]);
		});
	}

	for (const c of cases) {
		it(`escalates a blocked handback on the ${c.name} branch with a verdict its real parser accepts`, async () => {
			const input = {
				...c.input,
				handbackText: `I cannot proceed: a required input is missing. ${BLOCKED_MARKER}`,
			};

			const response = await post(server, requestBody(input));
			expect(response.status).toBe(200);
			const json = (await response.json()) as {
				choices: Array<{ message: { content: string } }>;
			};
			const verdict = selectBranch(input).parse(
				json.choices[0]!.message.content,
			);

			expect(verdict).toMatchObject({ verdict: "escalate", reason: BLOCKED_REASON });
			expect(server.log).toEqual([
				expect.objectContaining({ branch: c.branch, verdict: "escalate", status: 200 }),
			]);
		});
	}

	it("refuses an unrelated prompt with HTTP 500", async () => {
		const response = await post(server, {
			model: "fake",
			messages: [
				{ role: "system", content: "You are a helpful assistant." },
				{ role: "user", content: "hello" },
			],
		});

		expect(response.status).toBe(500);
		expect(server.log).toEqual([
			expect.objectContaining({ branch: null, status: 500 }),
		]);
	});
});
