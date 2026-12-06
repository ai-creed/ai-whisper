import {
	agentTypes,
	rejectRemovedAgent,
	RemovedAgentError,
	type AgentType,
} from "@ai-whisper/shared";
import { InvalidArgumentError } from "commander";

/**
 * Commander argParser for agent names: rejects the removed agent with its
 * removal message and passes every other value through unchanged, so the
 * downstream validation (and its error text) for unknown names is kept.
 */
export function parseAgentArgument(value: string): string {
	try {
		rejectRemovedAgent(value);
	} catch (err) {
		if (err instanceof RemovedAgentError) {
			throw new InvalidArgumentError(err.message);
		}
		throw err;
	}
	return value;
}

/** Same members as `[...agentTypes, "all"]`, in the order help text shows. */
export const SKILL_TARGET_CHOICES: readonly string[] = [
	"claude",
	"codex",
	"cursor",
	"agy",
	"all",
];

/**
 * argParser for an option limited to `choices`: rejects the removed agent
 * first, then repeats the choices check with commander's own wording, because
 * an argParser replaces the `.choices()` parser (help still lists the choices).
 */
export function agentChoiceParser(choices: readonly string[]): (value: string) => string {
	return (value) => {
		parseAgentArgument(value);
		if (!choices.includes(value)) {
			throw new InvalidArgumentError(`Allowed choices are ${choices.join(", ")}.`);
		}
		return value;
	};
}

/** `skill install --target` parser. */
export const parseSkillTargetArgument = agentChoiceParser(SKILL_TARGET_CHOICES);

export function parseCompanionAgentArg(arg: string | undefined): AgentType {
	if (arg !== undefined) rejectRemovedAgent(arg);
	if (arg === undefined || !(agentTypes as readonly string[]).includes(arg)) {
		throw new Error(
			"companion-agent requires a target argument: codex, claude, agy, or cursor",
		);
	}
	return arg as AgentType;
}
