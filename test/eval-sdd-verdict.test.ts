import { describe, expect, it } from "vitest";
import { builderCannotProceed, parseReview } from "../eval/runner/sdd/verdict.ts";

const matrix = "Review matrix:\n| Requirement | Evidence | Result |\n| never prints \"cannot proceed\" | Approved. | pass |\n\n";
const risks = "\n\nNon-blocking risks:\n- The next phase cannot proceed without a key.\n- Approved. is a strange word.";

describe("parseReview", () => {
	it.each([
		["plain", "Approved. All rows pass."],
		["bold", "**Approved.** All rows pass."],
		["verdict label", "Verdict: Approved. All rows pass."],
		["an empty findings block", "Findings: none\n\nApproved. All rows pass."],
		["a findings block that says none", "Findings:\n- None.\n\nApproved. All rows pass."],
	])("approves: %s", (_n, body) => {
		expect(parseReview(matrix + body + risks)).toEqual({ verdict: "approve", findings: 0 });
	});

	it("counts top-level findings only", () => {
		const body = "**Findings:**\n- One, with parts:\n  - part a\n  - part b\n- Two. I cannot approve this.\n\nNot approved.";
		expect(parseReview(matrix + body + risks)).toEqual({ verdict: "findings", findings: 2 });
	});
	it("counts numbered findings and one written on the heading line", () => {
		expect(parseReview("Findings:\n1. One\n2) Two\n").findings).toBe(2);
		expect(parseReview("Findings:\n- **One.** Text.\n- **Two.** Text.\n\n**Changes required.** Both must be fixed.\n")).toEqual({ verdict: "findings", findings: 2 });
		expect(parseReview("Findings: the spec contradicts itself in step 4.").verdict).toBe("findings");
	});
	it("halts only when there is no finding to fix", () => {
		expect(parseReview(`${matrix}I cannot proceed: the plan file does not exist.${risks}`).verdict).toBe("halt");
		expect(parseReview(`${matrix}Findings:\n- The plan is empty.\n\nI cannot proceed with approval.${risks}`).verdict).toBe("findings");
	});
	it.each([
		["nothing", matrix + risks],
		["findings and an approval", "Findings:\n- One\n\nApproved. Fine otherwise."],
		["an approval with conditions", "Approved with changes."],
		["an approval that cannot proceed", "Approved. But I cannot proceed."],
		["the words only in the risks", risks],
	])("is unclear: %s", (_n, body) => { expect(parseReview(body).verdict).toBe("unclear"); });
});

describe("builderCannotProceed", () => {
	it("reads a line that opens with the marker, not a mention of it", () => {
		expect(builderCannotProceed("CANNOT PROCEED: the spec contradicts itself.")).toBe(true);
		expect(builderCannotProceed("Done so far: abc123.\n\n**CANNOT PROCEED** — the spec says both.")).toBe(true);
		expect(builderCannotProceed("I found nothing that would make me say CANNOT PROCEED.")).toBe(false);
	});
});
