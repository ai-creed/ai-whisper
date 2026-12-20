import { describe, expect, it } from "vitest";
import {
	EXECUTION_SYSTEM_PROMPT,
	REVIEW_SYSTEM_PROMPT,
} from "../packages/cli/src/runtime/relay-orchestrator-evaluator.ts";

const RULE =
	'- Reported non-green that still passes: a report that names every remaining full-run test failure as "validated in isolation" (the test passed when run alone, and the command is given), or that reports a gate as red only from failures present before task 1, is "execution-pass" when nothing else failed. A full-run failure reported without either is "execution-fail".';

describe("execution gate", () => {
	it("execution gate passes reported non-green of both kinds", () => {
		expect(EXECUTION_SYSTEM_PROMPT).toContain(RULE);
		expect(EXECUTION_SYSTEM_PROMPT.indexOf(RULE)).toBeGreaterThan(
			EXECUTION_SYSTEM_PROMPT.indexOf('- "execution-fail":'),
		);
	});
});

describe("review gate", () => {
	it("review evaluator treats owner checks as no finding", () => {
		expect(REVIEW_SYSTEM_PROMPT).toContain(
			'- An "Owner checks outstanding:" block lists steps only the owner can do. It is NOT a finding and does not prevent "approve"; classify only on the verdict line and any "Findings:" block.',
		);
	});
});
