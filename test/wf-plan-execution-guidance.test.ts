import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// Direct module-path import (matches existing registry tests; these symbols are
// NOT on the broker package index).
import {
	COMPLEX_BUG_FIXING,
	DELIBERATION,
	PLAN_EXECUTION_FIX_ROUND_GUIDANCE,
	PLAN_EXECUTION_SKILL_GUIDANCE,
	QUICK_TASK,
	RALPH_LOOP,
	SPEC_DRIVEN_DEVELOPMENT,
	WORKFLOW_OPERATOR_CONTROL,
	getWorkflowDefinition,
	listWorkflowTypes,
} from "../packages/broker/src/runtime/workflow-registry.ts";
import { createBrokerRuntime } from "../packages/broker/src/index.ts";
import { withHandbackFragment } from "../packages/broker/src/control/handback-fragment.ts";

function phase(def: typeof SPEC_DRIVEN_DEVELOPMENT, name: string) {
	const p = def.phases.find((ph) => ph.name === name);
	if (!p) throw new Error(`no phase ${name}`);
	return p;
}

describe("PLAN_EXECUTION_SKILL_GUIDANCE fragment", () => {
	it("names the skill", () => {
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).toContain(
			"ai-whisper-plan-execution",
		);
	});

	it("keeps the handback contract authoritative and demands mode disclosure", () => {
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).toMatch(
			/handback contract above remains authoritative/i,
		);
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).toMatch(
			/which execution mode you used/i,
		);
	});

	it("fragment drops the harness wording and asks for departures", () => {
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).not.toContain(
			"where your harness supports it",
		);
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).not.toMatch(/harness/i);
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).toContain("subagent tool");
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).toContain(
			"list every departure from the plan, or say there were none",
		);
	});
});

describe("SDD code-review fix template", () => {
	const fix =
		phase(SPEC_DRIVEN_DEVELOPMENT, "code-review").stepTemplates.fix ?? "";

	// Literals written here, not derived from the registry, so a change to an
	// exported fragment cannot pass by being compared with itself.
	const EXPECTED_POINTER =
		"Use the ai-whisper-plan-execution skill's fix-round section for HOW to handle these findings: check each one against the code, fix it in new commits on top of the reviewed head, run the affected checks and the full suite, and have the whole fix diff reviewed before you hand back. If a fix needs a new design that neither the plan nor the spec covers, hand back that you CANNOT PROCEED and say what design question is open. The handback contract above remains authoritative.";
	const EXPECTED_TASK =
		"Apply the reviewer's findings to commits {commitRange} now (add new commits on top; do not amend or rebase the reviewed commits). The plan is {planPath}; the spec is {specPath}. This is an autonomous workflow — no human will respond. Do the work yourself and hand back the updated commit SHAs and verification output; never ask for confirmation, permission, or clarification. End your handback with a 1-2 sentence summary of what you changed; your reply must be at least two sentences, well over 100 characters — never hand back only a single word.";

	it("SDD code-review fix template carries the fix-round pointer after the task statement", () => {
		expect(PLAN_EXECUTION_FIX_ROUND_GUIDANCE).toBe(EXPECTED_POINTER);
		expect(fix).toBe(EXPECTED_TASK + "\n\n" + EXPECTED_POINTER);
		// the wording the spec says the template keeps
		expect(fix).toContain(
			"This is an autonomous workflow — no human will respond.",
		);
		expect(fix).toContain(
			"your reply must be at least two sentences, well over 100 characters — never hand back only a single word.",
		);
	});

	it("the execution fragment equals its expected text", () => {
		expect(PLAN_EXECUTION_SKILL_GUIDANCE).toBe(
			"Use the ai-whisper-plan-execution skill for HOW you execute this plan: its task loop, its checks and its reviews, with subagents when your session has a subagent tool and inline when it does not. The handback contract above remains authoritative — settle all delegated work before handing back, state which execution mode you used, and list every departure from the plan, or say there were none.",
		);
		const exec = phase(SPEC_DRIVEN_DEVELOPMENT, "plan-execution");
		for (const t of [exec.kickoffTemplate, exec.stepTemplates.execute ?? ""]) {
			expect(
				t.startsWith(
					"Execute the plan at {planPath} now: make all changes it specifies, run the verification command the plan or spec defines and ensure it passes, then commit.",
				),
			).toBe(true);
			expect(
				t.endsWith(
					"never hand back only a single word.\n\n" +
						PLAN_EXECUTION_SKILL_GUIDANCE,
				),
			).toBe(true);
		}
	});

	it("the code-review review template does not gain a pointer", () => {
		const cr = phase(SPEC_DRIVEN_DEVELOPMENT, "code-review");
		expect(cr.kickoffTemplate).not.toContain("ai-whisper-plan-execution");
		expect(cr.stepTemplates.review ?? "").not.toContain(
			"ai-whisper-plan-execution",
		);
	});
});

describe("SDD plan-execution templates request the skill", () => {
	const planExec = phase(SPEC_DRIVEN_DEVELOPMENT, "plan-execution");

	it.each([
		["kickoffTemplate", planExec.kickoffTemplate],
		["stepTemplates.execute", planExec.stepTemplates.execute ?? ""],
	])("%s contains the fragment AFTER the task statement", (_name, tmpl) => {
		const taskIdx = tmpl.indexOf("Execute the plan at {planPath}");
		const fragIdx = tmpl.indexOf(PLAN_EXECUTION_SKILL_GUIDANCE);
		expect(taskIdx).toBe(0);
		expect(fragIdx).toBeGreaterThan(taskIdx);
	});

	it("keeps the handback-contract sentence intact", () => {
		expect(planExec.kickoffTemplate).toContain(
			"Hand back the commit SHAs and the verification output",
		);
		expect(planExec.stepTemplates.execute ?? "").toContain(
			"Hand back the commit SHAs and the verification output",
		);
	});

	it("registry-wrapped kickoff has the fragment and still ends with operator control", () => {
		const wrapped = getWorkflowDefinition("spec-driven-development");
		const p = wrapped?.phases.find((ph) => ph.name === "plan-execution");
		expect(p?.kickoffTemplate).toContain(PLAN_EXECUTION_SKILL_GUIDANCE);
		expect(p?.kickoffTemplate.endsWith(WORKFLOW_OPERATOR_CONTROL)).toBe(true);
	});
});

describe("every other workflow template is unchanged", () => {
	const sha = (s: string) => createHash("sha256").update(s).digest("hex");
	const CHANGED = new Set([
		"spec-driven-development/plan-execution/kickoff",
		"spec-driven-development/plan-execution/step:execute",
		"spec-driven-development/code-review/step:fix",
	]);
	const all = new Map<string, string>();
	const definitions = [
		SPEC_DRIVEN_DEVELOPMENT,
		RALPH_LOOP,
		COMPLEX_BUG_FIXING,
		DELIBERATION,
		QUICK_TASK,
	];
	for (const def of definitions) {
		for (const p of def.phases) {
			const base = `${def.type}/${p.name}`;
			all.set(`${base}/kickoff`, p.kickoffTemplate);
			for (const [step, t] of Object.entries(p.stepTemplates)) {
				all.set(`${base}/step:${step}`, t ?? "");
			}
			if (p.acceptanceReviewTemplate) {
				all.set(`${base}/acceptance`, p.acceptanceReviewTemplate);
			}
		}
	}
	const others = [...all]
		.filter(([k]) => !CHANGED.has(k))
		.sort(([a], [b]) => (a < b ? -1 : 1));

	it("this test covers every workflow the registry lists", () => {
		// The registry's own type list must equal this list, so a new workflow
		// cannot slip past the digest.
		expect(definitions.length).toBe(5);
		expect(listWorkflowTypes().sort()).toEqual(
			definitions.map((d) => d.type).sort(),
		);
	});

	it("every other template is byte-identical to its pre-change text", () => {
		for (const k of CHANGED) expect(all.has(k), k).toBe(true);
		expect(all.size).toBe(49);
		expect(others.length).toBe(46);
		const canon = others.map(([k, t]) => `${k} ${sha(t)}\n`).join("");
		expect(sha(canon), canon).toBe(
			"1b2bd81329bd13773d9bd557266c553afc12e1c9618000bda7beb42ab54b1490",
		);
	});

	it.each(others)("no other template names the skill (%s)", (_key, tmpl) => {
		expect(tmpl).not.toContain("ai-whisper-plan-execution");
	});
});

// ---------------------------------------------------------------------------
// Control path: a `findings` verdict really sends the SDD code-review fix
// template. Broker harness mirrors test/complex-bug-fixing-control.test.ts.
// ---------------------------------------------------------------------------

const COLLAB_ID = "collab_sdd_fix";
const WS_ROOT = "/tmp/sdd-fix-ws";
const NOW = "2026-05-24T00:00:00.000Z";

function makeBroker() {
	const dir = mkdtempSync(join(tmpdir(), "aiw-sdd-fix-"));
	return createBrokerRuntime({
		sqlitePath: join(dir, "x.sqlite"),
		host: "127.0.0.1",
		port: 4732,
		runWorkflowDriver: false,
		runDiagnosticsSweep: false,
		runDaemonHeartbeat: false,
		runBrokerDaemonSweep: false,
	});
}

function seedSddWorkflow(broker: ReturnType<typeof makeBroker>) {
	broker.control.startCollab({
		collabId: COLLAB_ID,
		workspaceRoot: WS_ROOT,
		displayName: "sdd",
		orchestratorEnabled: true,
		orchestratorMaxRounds: 5,
		now: NOW,
	});
	for (const agent of ["codex", "claude"] as const) {
		broker.control.setSessionBinding({
			collabId: COLLAB_ID,
			agentType: agent,
			sessionId: `session_${agent}_sdd`,
			bindingSource: "adopted",
			now: NOW,
		});
	}
	return broker.control.createWorkflow({
		collabId: COLLAB_ID,
		workflowType: "spec-driven-development",
		specPath: `${WS_ROOT}/spec.md`,
		roleBindings: { implementer: "claude", reviewer: "codex" },
		now: NOW,
	}).workflowId;
}

function verdict(
	broker: ReturnType<typeof makeBroker>,
	handoffId: string,
	v: "approve" | "delivered" | "execution-pass",
	extra: Record<string, unknown> = {},
) {
	broker.control.applyOrchestratorVerdict({
		handoffId,
		verdict: v,
		confidence: 0.9,
		reason: "ok",
		now: NOW,
		...extra,
	});
}

function latestHandoff(
	broker: ReturnType<typeof makeBroker>,
	workflowId: string,
	step: string,
): string {
	const row = broker.db
		.prepare(
			"SELECT handoff_id FROM relay_handoff WHERE workflow_id = ? AND handoff_step = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
		)
		.get(workflowId, step) as { handoff_id: string };
	return row.handoff_id;
}

/** Drive the SDD workflow through the real control path up to the review
 *  handoff of `target`. plan-writing's approve carries the workspace HEAD,
 *  which the plan-execution kickoff anchors as baseBeforeExecution. */
function driveSddTo(
	broker: ReturnType<typeof makeBroker>,
	workflowId: string,
	target: "spec-refining" | "plan-writing" | "code-review",
): string {
	const specReview = broker.control.beginPhaseRun({
		workflowId,
		phaseIndex: 0,
		phaseName: "spec-refining",
		initialHandoffStep: "review",
		kickoffText: "Review the spec.",
		sender: "claude",
		target: "codex",
		maxRounds: 5,
		now: NOW,
	}).handoffId;
	if (target === "spec-refining") return specReview;
	verdict(broker, specReview, "approve");
	verdict(broker, latestHandoff(broker, workflowId, "implement"), "delivered");
	const planReview = latestHandoff(broker, workflowId, "review");
	if (target === "plan-writing") return planReview;
	verdict(broker, planReview, "approve", { workspaceHeadSha: "deadbeef" });
	verdict(
		broker,
		latestHandoff(broker, workflowId, "execute"),
		"execution-pass",
		{
			extractedCommitShas: ["abc1234"],
		},
	);
	return latestHandoff(broker, workflowId, "review");
}

function sendFindings(
	broker: ReturnType<typeof makeBroker>,
	handoffId: string,
	text: string,
) {
	broker.db
		.prepare("UPDATE relay_handoff SET handback_text = ? WHERE handoff_id = ?")
		.run("Findings.", handoffId);
	broker.control.applyOrchestratorVerdict({
		handoffId,
		verdict: "findings",
		confidence: 0.9,
		reason: "needs work",
		followUpMessage: text,
		now: NOW,
	});
}

function latestFixRequest(
	broker: ReturnType<typeof makeBroker>,
	workflowId: string,
): string {
	const row = broker.db
		.prepare(
			"SELECT request_text FROM relay_handoff WHERE workflow_id = ? AND handoff_step = 'fix' ORDER BY created_at DESC, rowid DESC LIMIT 1",
		)
		.get(workflowId) as { request_text: string };
	return row.request_text;
}

describe("SDD findings round through workflow-control", () => {
	const GENERIC = "Apply the following reviewer findings now";

	it("code-review findings send the fix template with the live range and findings", async () => {
		const broker = makeBroker();
		try {
			const workflowId = seedSddWorkflow(broker);
			const reviewId = driveSddTo(broker, workflowId, "code-review");
			sendFindings(broker, reviewId, "Fix the null check in parse().");

			const text = latestFixRequest(broker, workflowId);
			// The template as the renderer fills it: the live range, and the
			// plan and spec paths of this workflow (the spec is not named
			// *-design.md, so the plan is its .plan.md sibling).
			const rendered =
				"Apply the reviewer's findings to commits deadbeef..HEAD now (add new commits on top; do not amend or rebase the reviewed commits). The plan is /tmp/sdd-fix-ws/spec.plan.md; the spec is /tmp/sdd-fix-ws/spec.md. This is an autonomous workflow — no human will respond. Do the work yourself and hand back the updated commit SHAs and verification output; never ask for confirmation, permission, or clarification. End your handback with a 1-2 sentence summary of what you changed; your reply must be at least two sentences, well over 100 characters — never hand back only a single word.\n\n" +
				PLAN_EXECUTION_FIX_ROUND_GUIDANCE;
			expect(text.startsWith(rendered)).toBe(true);
			expect(text).toContain(PLAN_EXECUTION_FIX_ROUND_GUIDANCE);
			// The findings close the request body; the broker then appends the
			// handback fragment to every handoff it creates.
			const body =
				rendered + "\n\nReviewer findings:\nFix the null check in parse().";
			expect(text).toBe(
				withHandbackFragment(body, latestHandoff(broker, workflowId, "fix")),
			);
			expect(text).not.toContain(GENERIC);
			for (const p of ["{commitRange}", "{planPath}", "{specPath}"])
				expect(text).not.toContain(p);
		} finally {
			await broker.stop();
		}
	});

	it.each(["spec-refining", "plan-writing"] as const)(
		"%s findings keep the generic wrapper",
		async (name) => {
			const broker = makeBroker();
			try {
				const workflowId = seedSddWorkflow(broker);
				const reviewId = driveSddTo(broker, workflowId, name);
				sendFindings(broker, reviewId, "Tighten it.");
				const text = latestFixRequest(broker, workflowId);
				expect(text.startsWith(GENERIC)).toBe(true);
				expect(text).not.toContain("ai-whisper-plan-execution");
			} finally {
				await broker.stop();
			}
		},
	);
});
