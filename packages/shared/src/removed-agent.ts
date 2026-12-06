import { agentTypes } from "./literals.js";

// The single place the removed agent's name is spelled. Every other module
// imports it from here.
export const REMOVED_AGENT_NAME = "ezio";

export const REMOVED_AGENT_MESSAGE =
	"ezio was removed in ai-whisper v0.20.0 (ai-ezio is sunset). Use claude, codex, cursor or agy.";

export const REMOVED_AGENT_HALT_REASON =
	"ezio was removed in ai-whisper v0.20.0; start a new workflow with claude, codex, cursor or agy";

export class RemovedAgentError extends Error {
	constructor(message: string = REMOVED_AGENT_MESSAGE) {
		super(message);
		this.name = "RemovedAgentError";
	}
}

export function isRemovedAgentName(value: string): boolean {
	return value.trim().toLowerCase() === REMOVED_AGENT_NAME;
}

export function rejectRemovedAgent(value: string): void {
	if (isRemovedAgentName(value)) {
		throw new RemovedAgentError(REMOVED_AGENT_MESSAGE);
	}
}

/** The first role whose bound value is not a supported agent type, or null. */
export function findRemovedRoleBinding(
	roleBindings: Record<string, string>,
): { role: string; value: string } | null {
	for (const [role, value] of Object.entries(roleBindings)) {
		if (!(agentTypes as readonly string[]).includes(value)) {
			return { role, value };
		}
	}
	return null;
}
