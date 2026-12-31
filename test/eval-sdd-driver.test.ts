import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { runSingleSdd, RunLimitError, type SddHost, type TurnRequest } from "../eval/runner/arms/single-sdd.ts";
import { OPERATOR_REPLY } from "../eval/runner/sdd/prompts.ts";
import { SPEC_DRIVEN_DEVELOPMENT, WORKFLOW_OPERATOR_CONTROL } from "../packages/broker/src/runtime/workflow-registry.ts";

const APPROVED = "Approved. Every row passes.";
const FINDINGS = "Findings:\n- F-one is missing.";
type Script = (req: TurnRequest) => string;

function fakeHost(script: Script, options: { sameReviewer?: boolean; commits?: boolean } = {}): { host: SddHost; calls: Array<TurnRequest & { sessionId: string }>; tags: Record<string, string> } {
	const calls: Array<TurnRequest & { sessionId: string }> = [];
	const tags: Record<string, string> = {};
	let commits = 0;
	return {
		calls, tags,
		host: {
			turn: (req) => {
				const text = script(req);
				if (req.role === "builder" && options.commits !== false && (req.phase === "plan-execution" || req.phase === "code-review")) commits++;
				const sessionId = req.resume ?? (options.sameReviewer && req.role === "reviewer" ? "again" : randomUUID());
				calls.push({ ...req, sessionId });
				return Promise.resolve({ sessionId, text });
			},
			head: () => `c${commits}`,
			tag: (name) => { tags[name] = `c${commits}`; },
			reviewDone: () => undefined,
			log: () => undefined,
		},
	};
}
const run = (host: SddHost) => runSingleSdd({ specPath: "docs/superpowers/specs/2026-01-02-thing-design.md", planDate: "2026-01-02", modelNote: null, host });
const reviews = (calls: TurnRequest[], phase: string) => calls.filter((c) => c.role === "reviewer" && c.phase === phase);
const findingsOnce: Script = (r) => (r.role === "builder" ? "Fixed it. See the diff." : r.round === 1 ? FINDINGS : APPROVED);

describe("the single-vendor SDD driver", () => {
	it("goes through all phases; findings cause a fix and a new reviewer", async () => {
		const { host, calls, tags } = fakeHost(findingsOnce);
		const o = await run(host);
		expect(o.stop).toBe("completed");
		expect(calls.map((c) => `${c.phase}:${c.role}`)).toEqual([
			"spec-refining:reviewer", "spec-refining:builder", "spec-refining:reviewer",
			"plan-writing:builder", "plan-writing:reviewer", "plan-writing:builder", "plan-writing:reviewer",
			"plan-execution:builder",
			"code-review:reviewer", "code-review:builder", "code-review:reviewer",
		]);
		expect(o.phases.map((p) => [p.name, p.reviews, p.findings])).toEqual([["spec-refining", 2, 1], ["plan-writing", 2, 1], ["plan-execution", 0, 0], ["code-review", 2, 1]]);
		expect(tags).toEqual({ "eval-after-execution": "c1", "eval-final": "c2" });
		expect([o.afterExecution, o.final]).toEqual(["c1", "c2"]);
	});

	it("keeps one builder session and never reuses a reviewer's", async () => {
		const { host, calls } = fakeHost(findingsOnce);
		const o = await run(host);
		expect(new Set(calls.filter((c) => c.role === "builder").map((c) => c.sessionId))).toEqual(new Set([o.builderSession]));
		expect(new Set(o.reviewerSessions).size).toBe(6);
		expect(o.reviewerSessions).not.toContain(o.builderSession);
		expect(calls.filter((c) => c.role === "reviewer").every((c) => c.resume === null)).toBe(true);
	});

	it("refuses a reviewer session that is not new", async () => {
		await expect(run(fakeHost(findingsOnce, { sameReviewer: true }).host)).rejects.toThrow(/not fresh/);
	});

	it("sends the registry's prompts, without the operator-control text", async () => {
		const { host, calls } = fakeHost(findingsOnce);
		await run(host);
		const fill = (t: string, mode: string): string => t.replaceAll("{specPath}", "docs/superpowers/specs/2026-01-02-thing-design.md").replaceAll("{planPath}", "docs/superpowers/plans/2026-01-02-thing.md").replaceAll("{commitRange}", "c0..HEAD").replaceAll("{reviewMode}", mode);
		const [spec, plan, execution, code] = SPEC_DRIVEN_DEVELOPMENT.phases;
		const first = (phase: string, role: string): string => calls.find((c) => c.phase === phase && c.role === role)!.prompt;
		expect(first("spec-refining", "reviewer")).toContain(fill(spec!.kickoffTemplate, "phase-review"));
		expect(first("plan-writing", "builder")).toContain(fill(plan!.kickoffTemplate, "phase-review"));
		expect(first("plan-writing", "reviewer")).toContain(fill(plan!.stepTemplates.review!, "phase-review"));
		expect(first("plan-execution", "builder")).toContain(fill(execution!.kickoffTemplate, "phase-review"));
		expect(first("code-review", "reviewer")).toContain(fill(code!.stepTemplates.review!, "acceptance-review"));
		expect(first("code-review", "builder")).toContain(`${fill(code!.stepTemplates.fix!, "acceptance-review")}\n\nReviewer findings:\n${FINDINGS}`);
		expect(first("spec-refining", "builder")).toContain(`Findings:\n${FINDINGS}`);
		for (const c of calls) {
			expect(c.prompt).not.toContain(WORKFLOW_OPERATOR_CONTROL.slice(0, 40));
			expect(c.prompt).not.toMatch(/\{(?:specPath|planPath|commitRange|reviewMode)\}/);
		}
	});

	it("gives a later reviewer the last review and the answer, and the first one neither", async () => {
		const { host, calls } = fakeHost(findingsOnce);
		await run(host);
		const [one, two] = reviews(calls, "code-review");
		expect(one!.prompt).not.toContain("previous-review");
		expect(two!.prompt).toContain(FINDINGS);
		expect(two!.prompt).toContain("Fixed it. See the diff.");
	});

	it("asks the same reviewer once more for a readable verdict, then goes on", async () => {
		const { host, calls } = fakeHost((r) => (r.role === "builder" ? "Done. All good." : r.resume ? APPROVED : "Looks fine to me."));
		const o = await run(host);
		expect(o.stop).toBe("completed");
		expect(o.reviewerSessions).toHaveLength(3);
		expect(reviews(calls, "code-review").map((c) => c.resume !== null)).toEqual([false, true]);
	});

	it.each<[string, Script, RegExp]>([
		["a second unreadable verdict", (r) => (r.role === "builder" ? "Done. All good." : "Hm."), /spec-refining: no readable verdict/],
		["a reviewer that cannot proceed", (r) => (r.role === "builder" ? "Done. All good." : "I cannot proceed: the spec is missing."), /reviewer cannot proceed/],
		["a builder that cannot proceed", (r) => (r.role === "builder" ? "CANNOT PROCEED. The spec contradicts itself." : APPROVED), /plan-writing: the builder cannot proceed/],
		["a builder that cannot answer the last plan review", (r) => (r.role === "reviewer" ? (r.phase === "plan-writing" ? FINDINGS : APPROVED) : r.phase === "plan-writing" && r.round === 5 ? "CANNOT PROCEED. The spec contradicts itself." : "Done. All good."), /plan-writing: the builder cannot proceed/],
	])("escalates on %s and still reports a commit to grade", async (_n, script, reason) => {
		const { host, tags } = fakeHost(script);
		const o = await run(host);
		expect(o.stop).toBe("escalated");
		expect(o.stopReason).toMatch(reason);
		expect(o.afterExecution).toBeNull();
		expect(tags["eval-final"]).toBe(o.final);
	});

	it.each(["spec-refining", "plan-writing", "plan-execution", "code-review"])("answers a builder that stops in %s with the fixed reply, and goes on", async (phase) => {
		const stop = "CANNOT PROCEED. The spec leaves one point open.";
		const { host, calls } = fakeHost((r) => (r.role === "reviewer" ? (r.round === 1 ? FINDINGS : APPROVED) : r.phase !== phase ? "Done. All good." : r.prompt.includes(OPERATOR_REPLY) ? "I chose the safe option." : stop));
		const o = await run(host);
		expect(o).toMatchObject({ stop: "completed", stopReason: null });
		const asked = calls.filter((c) => c.prompt.includes(OPERATOR_REPLY));
		// Plan writing asks twice: once for the plan and once for the fix.
		expect(o.phases.map((p) => [p.name, p.operatorReplies])).toEqual(SPEC_DRIVEN_DEVELOPMENT.phases.map((p) => [p.name, p.name === phase ? asked.length : 0]));
		expect(asked).toHaveLength(phase === "plan-writing" ? 2 : 1);
		const builder = new Set(calls.filter((c) => c.role === "builder").map((c) => c.sessionId));
		expect([builder.size, asked.every((c) => builder.has(c.resume!))]).toEqual([1, true]);
		if (phase === "plan-execution") return;
		expect(reviews(calls, phase)[1]!.prompt).toContain("I chose the safe option.");
	});

	it.each(["spec-refining", "plan-writing"])("goes on after the last review of %s, once the builder has answered it", async (phase) => {
		const { host, calls } = fakeHost((r) => (r.role === "builder" ? "Done. All good." : r.phase === phase ? `${FINDINGS} Round ${r.round}.` : APPROVED));
		const o = await run(host);
		expect(o).toMatchObject({ stop: "completed", stopReason: null, afterExecution: "c1" });
		expect(o.phases.filter((p) => p.limitReached).map((p) => [p.name, p.reviews, p.findings])).toEqual([[phase, 5, 5]]);
		const last = calls.filter((c) => c.phase === phase).at(-1)!;
		expect([last.role, last.round]).toEqual(["builder", 5]);
		expect(last.prompt).toContain("Round 5.");
	});

	it("ends the run at the limit of the code review, after maxRounds reviews and one fix less", async () => {
		const { host, calls } = fakeHost((r) => (r.role === "builder" ? "Done. All good." : r.phase === "code-review" ? FINDINGS : APPROVED));
		const o = await run(host);
		expect(o).toMatchObject({ stop: "escalated", stopReason: "code-review: 5 rounds reached with findings open" });
		expect(o.phases.at(-1)).toMatchObject({ reviews: 5, findings: 5, limitReached: true });
		expect(calls.filter((c) => c.phase === "code-review" && c.role === "builder")).toHaveLength(4);
		expect(o.afterExecution).toBe("c1");
		expect(o.final).toBe("c5");
	});

	it("escalates when execution commits nothing", async () => {
		const o = await run(fakeHost((r) => (r.role === "builder" ? "Done. All good." : APPROVED), { commits: false }).host);
		expect(o.stopReason).toMatch(/nothing was committed/);
	});

	it("a time limit ends the run with what was built so far", async () => {
		const { host } = fakeHost((r) => { if (r.phase === "code-review") throw new RunLimitError("too long"); return r.role === "builder" ? "Done. All good." : APPROVED; });
		expect(await run(host)).toMatchObject({ stop: "time_limit", afterExecution: "c1", final: "c1" });
	});
});
