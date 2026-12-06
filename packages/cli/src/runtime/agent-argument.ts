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
 * `skill install --target` parser. Commander's argParser replaces the
 * `.choices()` parser, so the choices check is repeated here with
 * commander's own wording.
 */
export function parseSkillTargetArgument(value: string): string {
	parseAgentArgument(value);
	if (!SKILL_TARGET_CHOICES.includes(value)) {
		throw new InvalidArgumentError(
			`Allowed choices are ${SKILL_TARGET_CHOICES.join(", ")}.`,
		);
	}
	return value;
}

export function parseCompanionAgentArg(arg: string | undefined): AgentType {
	if (arg !== undefined) rejectRemovedAgent(arg);
	if (arg === undefined || !(agentTypes as readonly string[]).includes(arg)) {
		throw new Error(
			"companion-agent requires a target argument: codex, claude, agy, or cursor",
		);
	}
	return arg as AgentType;
}
