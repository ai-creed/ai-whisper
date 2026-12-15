import { createHash } from "node:crypto";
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
} from "../packages/broker/src/runtime/workflow-registry.ts";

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
		"Apply the reviewer's findings to commits {commitRange} now (add new commits on top; do not amend or rebase the reviewed commits). This is an autonomous workflow — no human will respond. Do the work yourself and hand back the updated commit SHAs and verification output; never ask for confirmation, permission, or clarification. End your handback with a 1-2 sentence summary of what you changed; your reply must be at least two sentences, well over 100 characters — never hand back only a single word.";

	it("SDD code-review fix template carries the fix-round pointer after the task statement", () => {
		expect(PLAN_EXECUTION_FIX_ROUND_GUIDANCE).toBe(EXPECTED_POINTER);
		expect(fix).toBe(EXPECTED_TASK + "\n\n" + EXPECTED_POINTER);
		// the wording the spec says the template keeps
		expect(EXPECTED_TASK).toContain(
			"This is an autonomous workflow — no human will respond.",
		);
		expect(EXPECTED_TASK).toContain(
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
	for (const def of [
		SPEC_DRIVEN_DEVELOPMENT,
		RALPH_LOOP,
		COMPLEX_BUG_FIXING,
		DELIBERATION,
		QUICK_TASK,
	]) {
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
