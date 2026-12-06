import type { InteractiveSessionController } from "@ai-whisper/shared";

/**
 * Deliver relayed/injected agent input to the interactive session.
 *
 * This is the ONLY path agent-originated (relayed/injected) input takes into
 * the session, and it deliberately does just one thing: submit the value as a
 * turn via `writeUserInput`. A relayed line that happens to start with `/` is
 * real turn content, never an operator slash command.
 */
export function injectedWrite(
	session: Pick<InteractiveSessionController, "writeUserInput">,
	value: string,
): void {
	session.writeUserInput(value);
}
