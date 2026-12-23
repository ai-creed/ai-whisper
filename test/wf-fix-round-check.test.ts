import { describe, expect, it } from "vitest";
import {
	COMPLEX_BUG_FIXING,
	FIX_ROUND_CHECK_GUIDANCE,
	QUICK_TASK,
	RALPH_LOOP,
	SPEC_DRIVEN_DEVELOPMENT,
} from "../packages/broker/src/runtime/workflow-registry.ts";

type Definition = typeof SPEC_DRIVEN_DEVELOPMENT;

function fixTemplate(def: Definition, name: string): string {
	const p = def.phases.find((ph) => ph.name === name);
	if (!p) throw new Error(`no phase ${name}`);
	return p.stepTemplates.fix ?? "";
}

// Written out here, not derived from the registry, so a change to the exported
// fragment cannot pass by being compared with itself.
const EXPECTED =
	"Before you change anything, check each finding against the code and against this task's input (the brief, bug report, goal file or approved diagnosis). Apply the findings that hold. If a finding is wrong, do not apply it: name it in your handback and say what the code shows, so the reviewer can rule on it. Keep each fix to what its finding names: add no behavior the input does not ask for, and touch no file the finding does not require. If a fix needs a new design that the input does not cover, do not invent one: hand back that you CANNOT PROCEED and say what design question is open, leaving out any completion marker. The handback contract above remains authoritative.";

describe("FIX_ROUND_CHECK_GUIDANCE", () => {
	it("equals its expected text", () => {
		expect(FIX_ROUND_CHECK_GUIDANCE).toBe(EXPECTED);
	});

	it.each([
		["ralph-loop", RALPH_LOOP, "ralph-iteration"],
		["complex-bug-fixing", COMPLEX_BUG_FIXING, "fix-and-verify"],
		["quick-task", QUICK_TASK, "implement-and-review"],
	] as const)(
		"%s code-fix template ends with the guidance after its task statement",
		(_type, def, phaseName) => {
			const fix = fixTemplate(def, phaseName);
			expect(fix.startsWith("Apply the reviewer's findings")).toBe(true);
			expect(fix.endsWith("\n\n" + EXPECTED)).toBe(true);
			expect(fix.split(EXPECTED)).toHaveLength(2);
		},
	);

	it("ralph keeps its delivered marker instruction ahead of the guidance", () => {
		const fix = fixTemplate(RALPH_LOOP, "ralph-iteration");
		expect(fix.indexOf("[[RALPH:ITEM-DELIVERED]]")).toBeGreaterThan(0);
		expect(fix.indexOf("[[RALPH:ITEM-DELIVERED]]")).toBeLessThan(
			fix.indexOf(EXPECTED),
		);
	});

	it("SDD code review keeps its own fix-round pointer and does not get this one", () => {
		expect(fixTemplate(SPEC_DRIVEN_DEVELOPMENT, "code-review")).not.toContain(
			EXPECTED,
		);
	});

	it.each([
		["spec-refining", SPEC_DRIVEN_DEVELOPMENT],
		["plan-writing", SPEC_DRIVEN_DEVELOPMENT],
		["diagnosis", COMPLEX_BUG_FIXING],
		["post-mortem", COMPLEX_BUG_FIXING],
	] as const)("document-fix template %s is unchanged", (phaseName, def) => {
		expect(fixTemplate(def, phaseName)).not.toContain(EXPECTED);
	});
});
