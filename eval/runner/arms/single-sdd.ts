// The phase driver for a single-vendor spec-driven-development run. It decides when a review happens; the agent does not.
import { randomUUID } from "node:crypto";
import type { PhaseConfig } from "../../../packages/broker/src/runtime/workflow-registry.ts";
import { fixPrompt, kickoffPrompt, OPERATOR_REPLY, PHASES, planPathFor, preamble, reviewPrompt, UNCLEAR_REVIEW_PROMPT, type PromptValues, type Role } from "../sdd/prompts.ts";
import { builderCannotProceed, parseReview, type ReviewVerdict } from "../sdd/verdict.ts";

export interface TurnRequest {
	role: Role;
	/** Names this session's home, logs and reviewer copy; one label is one session. */
	label: string;
	phase: string;
	round: number;
	prompt: string;
	/** Null starts a session; otherwise the id to resume. */
	resume: string | null;
}
export interface TurnReply { sessionId: string; text: string }

/** The driver's view of the outside world. `turn` throws RunLimitError on a time limit and HarnessFailure on a broken session. */
export interface SddHost {
	turn(req: TurnRequest): Promise<TurnReply>;
	/** The builder workspace's current commit. */
	head(): string;
	tag(name: string): void;
	/** Called once per review, after the last turn of that reviewer. */
	reviewDone(label: string): void;
	log(event: Record<string, unknown>): void;
}

export class RunLimitError extends Error {}

export type SddStop = "completed" | "escalated" | "time_limit";
/** `limitReached`: the last allowed review still had findings. `operatorReplies`: how often the builder stopped and got the fixed reply. */
export interface PhaseRecord { name: string; reviews: number; findings: number; verdicts: ReviewVerdict[]; limitReached: boolean; operatorReplies: number }
export interface SddOutcome {
	stop: SddStop;
	stopReason: string | null;
	phases: PhaseRecord[];
	builderSession: string | null;
	reviewerSessions: string[];
	/** The commit after plan execution; null when the run stopped before that. */
	afterExecution: string | null;
	/** The commit the run ended on. */
	final: string;
}

class Halt extends Error {}

export async function runSingleSdd(input: { specPath: string; planDate: string; modelNote: string | null; host: SddHost; phases?: readonly PhaseConfig[] }): Promise<SddOutcome> {
	const { host } = input;
	const values: PromptValues = { specPath: input.specPath, planPath: planPathFor(input.specPath, input.planDate), commitRange: "HEAD" };
	const outcome: SddOutcome = { stop: "completed", stopReason: null, phases: [], builderSession: null, reviewerSessions: [], afterExecution: null, final: host.head() };

	const builderTurn = async (phase: PhaseConfig, round: number, prompt: string): Promise<string> => {
		const reply = await host.turn({ role: "builder", label: "builder", phase: phase.name, round, resume: outcome.builderSession, prompt: `${preamble("builder", phase, round, input.modelNote)}\n\n${prompt}` });
		if (outcome.builderSession !== null && reply.sessionId !== outcome.builderSession) throw new Error(`the builder session changed from ${outcome.builderSession} to ${reply.sessionId}`);
		outcome.builderSession = reply.sessionId;
		return reply.text;
	};
	/** A builder that stops gets the fixed reply once per request. A second stop ends the run. */
	const build = async (phase: PhaseConfig, record: PhaseRecord, round: number, prompt: string): Promise<string> => {
		const first = await builderTurn(phase, round, prompt);
		if (!builderCannotProceed(first)) return first;
		record.operatorReplies++;
		host.log({ event: "operator-reply", phase: phase.name, round, stop: first });
		const second = await builderTurn(phase, round, OPERATOR_REPLY);
		if (builderCannotProceed(second)) throw new Halt(`${phase.name}: the builder cannot proceed`);
		return second;
	};

	const review = async (phase: PhaseConfig, round: number, previous: { review: string; answer: string } | null): Promise<{ verdict: ReviewVerdict; findings: number; text: string }> => {
		const label = `review-${phase.name}-${round}-${randomUUID().slice(0, 8)}`;
		const req = { role: "reviewer" as const, label, phase: phase.name, round };
		let reply = await host.turn({ ...req, resume: null, prompt: `${preamble("reviewer", phase, round, null)}\n\n${reviewPrompt(phase, values, previous)}` });
		if (reply.sessionId === outcome.builderSession || outcome.reviewerSessions.includes(reply.sessionId)) throw new Error(`review session ${reply.sessionId} is not fresh`);
		outcome.reviewerSessions.push(reply.sessionId);
		let parsed = parseReview(reply.text);
		if (parsed.verdict === "unclear") {
			host.log({ event: "unclear-verdict", label });
			reply = await host.turn({ ...req, resume: reply.sessionId, prompt: UNCLEAR_REVIEW_PROMPT });
			parsed = parseReview(reply.text);
		}
		host.reviewDone(label);
		return { ...parsed, text: reply.text };
	};

	const runPhase = async (phase: PhaseConfig, record: PhaseRecord): Promise<void> => {
		let previous: { review: string; answer: string } | null = null;
		if (phase.initialHandoffStep !== "review") await build(phase, record, 1, kickoffPrompt(phase, values));
		if (phase.reviewerRole === null) return;
		for (let round = 1; ; round++) {
			const r = await review(phase, round, previous);
			record.reviews++;
			record.findings += r.findings;
			record.verdicts.push(r.verdict);
			host.log({ event: "review", phase: phase.name, round, verdict: r.verdict, findings: r.findings });
			if (r.verdict === "approve") return;
			if (r.verdict === "halt") throw new Halt(`${phase.name}: the reviewer cannot proceed`);
			if (r.verdict === "unclear") throw new Halt(`${phase.name}: no readable verdict after asking twice`);
			record.limitReached = round >= phase.maxRounds;
			if (record.limitReached) host.log({ event: "limit-reached", phase: phase.name, round, findings: r.findings });
			// Whisper hands over to the operator here. Once there is code, the run ends and is graded as it stands. Before
			// that the operator is played by a fixed rule: the builder answers the last review and the run goes on.
			if (record.limitReached && outcome.afterExecution !== null) throw new Halt(`${phase.name}: ${phase.maxRounds} rounds reached with findings open`);
			previous = { review: r.text, answer: await build(phase, record, round, fixPrompt(phase, values, r.text)) };
			if (record.limitReached) return;
		}
	};

	try {
		for (const phase of input.phases ?? PHASES) {
			const record: PhaseRecord = { name: phase.name, reviews: 0, findings: 0, verdicts: [], limitReached: false, operatorReplies: 0 };
			outcome.phases.push(record);
			const executes = phase.initialHandoffStep === "execute";
			const base = host.head();
			if (executes) values.commitRange = `${base}..HEAD`;
			host.log({ event: "phase", phase: phase.name, head: base });
			await runPhase(phase, record);
			if (executes) {
				if (host.head() === base) throw new Halt(`${phase.name}: nothing was committed`);
				outcome.afterExecution = host.head();
				host.tag("eval-after-execution");
			}
		}
	} catch (e) {
		if (e instanceof Halt) outcome.stop = "escalated";
		else if (e instanceof RunLimitError) outcome.stop = "time_limit";
		else throw e;
		outcome.stopReason = e.message;
	}
	outcome.final = host.head();
	host.tag("eval-final");
	host.log({ event: "stop", stop: outcome.stop, reason: outcome.stopReason, head: outcome.final });
	return outcome;
}
