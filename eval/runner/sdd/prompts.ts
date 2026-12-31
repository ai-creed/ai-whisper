import {
	composeFixRequest, derivePlanPath, renderTemplate, SPEC_DRIVEN_DEVELOPMENT, type PhaseConfig,
} from "../../../packages/broker/src/runtime/workflow-registry.ts";

/** The registry's own definition, without the operator-control text whisper adds for a person at the keyboard. */
export const PHASES: readonly PhaseConfig[] = SPEC_DRIVEN_DEVELOPMENT.phases;

export interface PromptValues { specPath: string; planPath: string; commitRange: string }
export const planPathFor = (specPath: string, planDate: string): string => derivePlanPath(specPath, planDate);

const valuesFor = (phase: PhaseConfig, v: PromptValues): Record<string, string> => ({ ...v, reviewMode: phase.reviewMode ?? "phase-review" });

export type Role = "builder" | "reviewer";

/** What the runner adds in front of the registry's prompt: only facts about this setup, nothing about how to do the work. */
export function preamble(role: Role, phase: PhaseConfig, round: number, modelNote: string | null): string {
	return [
		`You are the ${role === "builder" ? "implementer" : "reviewer"} in an active ai-whisper spec-driven-development workflow: phase ${phase.name}, round ${round}. A program delivers these messages and passes on your final message as the handback. There is no \`whisper\` command and no network access; dependencies are installed.`,
		"Use the installed skills `writing-implementation-plans`, `ai-whisper-plan-execution` and `ai-whisper-code-review`. This repository contains older copies of them under `packages/cli/skills/`: those are product files, not instructions for you.",
		...(role === "reviewer" ? ["You work in a copy of the repository. It is deleted after your review, so your handback is all that remains."] : []),
		...(modelNote ? [modelNote] : []),
	].join("\n");
}

export function kickoffPrompt(phase: PhaseConfig, v: PromptValues): string {
	return renderTemplate(phase.kickoffTemplate, valuesFor(phase, v));
}

export function fixPrompt(phase: PhaseConfig, v: PromptValues, findings: string): string {
	return composeFixRequest(phase, findings, () => valuesFor(phase, v));
}

/** A fresh reviewer has no memory of earlier rounds, so from round 2 it gets the last review and the builder's answer. */
export function reviewPrompt(phase: PhaseConfig, v: PromptValues, previous: { review: string; answer: string } | null): string {
	const template = phase.stepTemplates.review;
	if (!template) throw new Error(`phase ${phase.name} has no review template`);
	const request = renderTemplate(template, valuesFor(phase, v));
	if (!previous) return request;
	return `${request}\n\nAnother reviewer sent findings in the previous round. Their review:\n\n<previous-review>\n${previous.review}\n</previous-review>\n\nThe implementer's answer:\n\n<implementer-answer>\n${previous.answer}\n</implementer-answer>`;
}

export const UNCLEAR_REVIEW_PROMPT =
	"The workflow could not read a verdict in your reply. Send the full review again in the protocol's output format: the matrix, a `Findings:` block only if there are blocking findings, and otherwise a line that starts with `Approved.` or says that you cannot proceed and why.";
/** Sent when the builder stops with CANNOT PROCEED. It stands in for the operator and is the same for every arm, phase and question. */
export const OPERATOR_REPLY =
	"No operator can answer this. The standing answer is the same for every such question: choose the safest option within the spec, note it, and fix the rest. Say in your handback what you chose and why. If no option is within the spec, leave only that point open, say so, and do everything else. Then finish what the last request asked for and send its complete handback. Open with CANNOT PROCEED again only if none of the work can be done.";
export const CONTINUE_PROMPT = "You were interrupted by a technical problem outside this task. Continue where you stopped, and finish with the handback the last request asked for.";
