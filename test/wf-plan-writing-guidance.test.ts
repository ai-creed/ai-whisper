import { describe, expect, it } from "vitest";
// Direct module-path import (matches existing registry tests; these symbols are
// NOT on the broker package index).
import {
	COMPLEX_BUG_FIXING,
	PLAN_REVIEW_SKILL_GUIDANCE,
	PLAN_WRITING_CONFLICT_RULE,
	PLAN_WRITING_SKILL_GUIDANCE,
	RALPH_LOOP,
	SPEC_DRIVEN_DEVELOPMENT,
	WORKFLOW_OPERATOR_CONTROL,
	WORKFLOW_REVIEW_PROTOCOL,
	getWorkflowDefinition,
} from "../packages/broker/src/runtime/workflow-registry.ts";

const SKILL = "writing-implementation-plans";
const MIN_REPLY = "your reply must be at least two sentences";

function phase(def: typeof SPEC_DRIVEN_DEVELOPMENT, name: string) {
	const p = def.phases.find((ph) => ph.name === name);
	if (!p) throw new Error(`no phase ${name}`);
	return p;
}

const planWriting = phase(SPEC_DRIVEN_DEVELOPMENT, "plan-writing");
const writerTemplates: Array<[string, string, string]> = [
	[
		"kickoffTemplate",
		planWriting.kickoffTemplate,
		"Using the approved spec at {specPath}, write a complete implementation plan to {planPath}",
	],
	[
		"stepTemplates.implement",
		planWriting.stepTemplates.implement ?? "",
		"Using the approved spec at {specPath}, write a complete implementation plan to {planPath}",
	],
	[
		"stepTemplates.fix",
		planWriting.stepTemplates.fix ?? "",
		"Apply the reviewer's findings to {planPath} now.",
	],
];
const reviewTemplate = planWriting.stepTemplates.review ?? "";

describe("plan-writing guidance fragments", () => {
	it("both fragments name the skill", () => {
		expect(PLAN_WRITING_SKILL_GUIDANCE).toContain(SKILL);
		expect(PLAN_REVIEW_SKILL_GUIDANCE).toContain(SKILL);
	});

	it("the writer fragment keeps the handback contract authoritative", () => {
		expect(PLAN_WRITING_SKILL_GUIDANCE).toMatch(
			/handback contract above remains authoritative/i,
		);
	});

	it("the reviewer fragment points at the review procedure and defers to the protocol", () => {
		expect(PLAN_REVIEW_SKILL_GUIDANCE).toMatch(/review procedure/i);
		expect(PLAN_REVIEW_SKILL_GUIDANCE).toMatch(
			/review protocol below controls your output format/i,
		);
	});

	it("the conflict rule tells the writer to stop, not plan around the spec", () => {
		expect(PLAN_WRITING_CONFLICT_RULE).toContain("CANNOT PROCEED");
		expect(PLAN_WRITING_CONFLICT_RULE).toMatch(/cannot be met as written/i);
		expect(PLAN_WRITING_CONFLICT_RULE).toMatch(/do not plan around/i);
		expect(PLAN_WRITING_CONFLICT_RULE).toMatch(/halts the run/i);
	});
});

describe("SDD plan-writing writer templates", () => {
	it.each(writerTemplates)(
		"%s starts with its task statement, then the conflict rule, then the skill fragment",
		(_name, tmpl, task) => {
			const ruleIdx = tmpl.indexOf(PLAN_WRITING_CONFLICT_RULE);
			const fragIdx = tmpl.indexOf(PLAN_WRITING_SKILL_GUIDANCE);
			expect(tmpl.indexOf(task)).toBe(0);
			expect(ruleIdx).toBeGreaterThan(0);
			expect(fragIdx).toBeGreaterThan(ruleIdx);
		},
	);

	it.each(writerTemplates)(
		"%s keeps the no-human and minimum-reply rules",
		(_name, tmpl) => {
			expect(tmpl).toContain("no human will respond");
			expect(tmpl).toContain(
				"never ask for confirmation, permission, or clarification",
			);
			expect(tmpl).toContain(MIN_REPLY);
		},
	);

	it.each(writerTemplates)(
		"%s does not carry the reviewer fragment",
		(_name, tmpl) => {
			expect(tmpl).not.toContain(PLAN_REVIEW_SKILL_GUIDANCE);
		},
	);
});

describe("SDD plan-writing review template", () => {
	it("reviews against the spec and the code, not only the acceptance criteria", () => {
		expect(
			reviewTemplate.indexOf("Review the implementation plan at {planPath}"),
		).toBe(0);
		expect(reviewTemplate).toContain("against the spec at {specPath}");
		expect(reviewTemplate).toContain("the code the plan touches");
		expect(reviewTemplate).not.toContain(
			"against the spec's acceptance criteria",
		);
	});

	it("places the reviewer fragment BEFORE the review protocol", () => {
		const fragIdx = reviewTemplate.indexOf(PLAN_REVIEW_SKILL_GUIDANCE);
		const protocolIdx = reviewTemplate.indexOf(WORKFLOW_REVIEW_PROTOCOL);
		expect(fragIdx).toBeGreaterThan(0);
		expect(protocolIdx).toBeGreaterThan(fragIdx);
		expect(reviewTemplate.endsWith(WORKFLOW_REVIEW_PROTOCOL)).toBe(true);
	});

	it("does not carry the writer fragment or the conflict rule", () => {
		expect(reviewTemplate).not.toContain(PLAN_WRITING_SKILL_GUIDANCE);
		expect(reviewTemplate).not.toContain(PLAN_WRITING_CONFLICT_RULE);
	});
});

describe("registry-wrapped plan-writing phase", () => {
	it("kickoff has the fragment and still ends with operator control", () => {
		const wrapped = getWorkflowDefinition("spec-driven-development");
		const p = wrapped?.phases.find((ph) => ph.name === "plan-writing");
		expect(p?.kickoffTemplate).toContain(PLAN_WRITING_SKILL_GUIDANCE);
		expect(p?.kickoffTemplate.endsWith(WORKFLOW_OPERATOR_CONTROL)).toBe(true);
	});
});

describe("no other template names the plan-writing skill", () => {
	const others: Array<[string, string]> = [];
	for (const def of [SPEC_DRIVEN_DEVELOPMENT, RALPH_LOOP, COMPLEX_BUG_FIXING]) {
		for (const p of def.phases) {
			if (def === SPEC_DRIVEN_DEVELOPMENT && p.name === "plan-writing") {
				continue;
			}
			others.push([`${def.type}/${p.name}/kickoff`, p.kickoffTemplate]);
			for (const [step, tmpl] of Object.entries(p.stepTemplates)) {
				others.push([`${def.type}/${p.name}/${step}`, tmpl ?? ""]);
			}
			if (p.acceptanceReviewTemplate) {
				others.push([
					`${def.type}/${p.name}/acceptance`,
					p.acceptanceReviewTemplate,
				]);
			}
		}
	}

	it.each(others)("%s omits the skill", (_name, tmpl) => {
		expect(tmpl).not.toContain(SKILL);
	});
});
