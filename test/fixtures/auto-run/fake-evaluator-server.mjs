// Local stand-in for the evaluator's OpenAI chat-completions endpoint. It answers
// by evaluator branch (relay-orchestrator-evaluator.ts selectBranch): a verdict that
// is valid for one branch is a parse error for another, so a request whose branch
// it cannot recognise gets HTTP 500 and is never answered with a guess.
// A handback carrying BLOCKED_MARKER is judged "escalate" (valid on every branch),
// the way a real evaluator reads an agent that says it is blocked.
import { createServer } from "node:http";

/** Marker strings taken from each branch's own system prompt. */
const BRANCH_MARKERS = [
	[
		"review",
		"You are a neutral judge evaluating a reviewer's verdict on a deliverable inside a multi-phase workflow.",
	],
	[
		"delivered",
		"You are a neutral judge evaluating whether an implementer has completed a unit of work inside a multi-phase workflow.",
	],
	[
		"execution",
		"You are a neutral judge evaluating an execution attempt inside a multi-phase workflow",
	],
];

/** A scripted reply carrying this says the agent is blocked. */
export const BLOCKED_MARKER = "[[auto-run-test:blocked]]";
/** The reason the evaluator gives for that escalation; the workflow's halt reason. */
export const BLOCKED_REASON = "fake evaluator: the agent reports it is blocked";

const BRANCH_VERDICT = {
	review: "approve",
	delivered: "delivered",
	execution: "execution-pass",
};

/** @returns {"review" | "delivered" | "execution" | null} */
export function classifyEvaluatorRequest(body) {
	const system = body?.messages?.find?.(
		(message) => message.role === "system",
	)?.content;
	if (typeof system !== "string") return null;
	for (const [branch, marker] of BRANCH_MARKERS) {
		if (system.startsWith(marker)) return branch;
	}
	return null;
}

function userPayload(body) {
	try {
		return JSON.parse(
			body.messages.find((message) => message.role === "user").content,
		);
	} catch {
		return null;
	}
}

/**
 * Starts the server on an ephemeral 127.0.0.1 port. `log` holds one entry per
 * answered or refused request, in arrival order.
 */
export async function startFakeEvaluatorServer() {
	const log = [];
	const server = createServer((req, res) => {
		let raw = "";
		req.setEncoding("utf8");
		req.on("data", (chunk) => {
			raw += chunk;
		});
		req.on("end", () => {
			let body = null;
			try {
				body = JSON.parse(raw);
			} catch {
				// Unparseable bodies are unclassifiable.
			}
			const branch =
				req.method === "POST" && req.url?.endsWith("/chat/completions")
					? classifyEvaluatorRequest(body)
					: null;
			const payload = body ? userPayload(body) : null;
			const context = {
				workflowId: payload?.workflowId ?? null,
				phaseName: payload?.phaseName ?? null,
				handoffStep: payload?.handoffStep ?? null,
				handbackText: payload?.handbackText ?? null,
			};
			if (branch === null) {
				log.push({ branch: null, verdict: null, status: 500, ...context });
				res.writeHead(500, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						error: { message: "fake evaluator: unclassifiable request" },
					}),
				);
				return;
			}
			const blocked =
				typeof context.handbackText === "string" &&
				context.handbackText.includes(BLOCKED_MARKER);
			const verdict = blocked ? "escalate" : BRANCH_VERDICT[branch];
			log.push({ branch, verdict, status: 200, ...context });
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					id: `chatcmpl-fake-${log.length}`,
					object: "chat.completion",
					created: Math.floor(Date.now() / 1000),
					model: body?.model ?? "fake",
					choices: [
						{
							index: 0,
							message: {
								role: "assistant",
								content: JSON.stringify({
									verdict,
									confidence: 0.9,
									reason: blocked ? BLOCKED_REASON : `fake evaluator: ${branch}`,
								}),
							},
							finish_reason: "stop",
						},
					],
					usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
				}),
			);
		});
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	return {
		port: address.port,
		url: `http://127.0.0.1:${address.port}`,
		log,
		close: () =>
			new Promise((resolve) => {
				server.closeAllConnections?.();
				server.close(() => resolve());
			}),
	};
}
