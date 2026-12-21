import type { AgentType } from "@ai-whisper/shared";
export type CodexSubmitStrategy = "bracketed" | "keystream" | "chunk";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";

// Strip every embedded end-marker so the payload cannot close the paste early.
// Repeat until none is left: removing one can join the text around it into
// another ("ESC[" + "ESC[201~" + "201~").
function bracketedPaste(text: string): string {
	let safe = text;
	while (safe.includes(PASTE_END)) safe = safe.split(PASTE_END).join("");
	return PASTE_START + safe + PASTE_END;
}

/** Claude only: a raw write longer than one pty read reaches claude as several
 *  reads, and claude can keep just the last one. Paste markers state the
 *  payload's extent, so it no longer depends on read boundaries. */
function claudeFrames(input: {
	target: AgentType;
	bracketedPasteEnabled?: boolean | undefined;
}): boolean {
	return input.target === "claude" && input.bracketedPasteEnabled === true;
}

/**
 * The bytes to write for injected text that is NOT submitted here (the operator
 * presses Enter, e.g. an amended request placed in the composer). Applies the
 * same claude framing as `submitInjectedProviderInput`; other providers get the
 * text unchanged.
 */
export function frameInjectedProviderInput(input: {
	target: AgentType;
	text: string;
	bracketedPasteEnabled?: boolean | undefined;
}): string {
	return claudeFrames(input) ? bracketedPaste(input.text) : input.text;
}

export async function submitInjectedProviderInput(input: {
	target: AgentType;
	text: string;
	writeUserInput: (text: string) => void;
	sleep?: (ms: number) => Promise<void>;
	/** From the bracketed-paste detector: does the provider currently have paste
	 *  mode on? Doubles as a readiness signal (composer focused). Defaults to false. */
	bracketedPasteEnabled?: boolean | undefined;
	/** Operator pin (AI_WHISPER_CODEX_SUBMIT_STRATEGY). Overrides auto-detection
	 *  for codex only. */
	strategyOverride?: CodexSubmitStrategy | undefined;
	/** Claude only: the text is a command for the TUI itself (a slash command),
	 *  not content for the model, so it is typed rather than pasted. Named by the
	 *  caller, never inferred from the text: request content that happens to be
	 *  short or to start with "/" must still be framed. */
	control?: boolean | undefined;
}): Promise<void> {
	const sleep =
		input.sleep ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

	if (claudeFrames(input) && !input.control) {
		input.writeUserInput(bracketedPaste(input.text));
		await sleep(100);
		input.writeUserInput("\r");
		return;
	}

	if (input.target === "claude" || input.target === "agy") {
		input.writeUserInput(input.text);
		await sleep(75);
		input.writeUserInput("\r");
		return;
	}

	// codex: pick the strategy. Override wins; otherwise use bracketed paste when
	// codex advertises paste mode (ESC[?2004h), else fall back to the keystream
	// drip. If codex ever drops bracketed paste, the detector reports false and
	// this auto-falls back to keystream with no code change.
	const strategy: CodexSubmitStrategy =
		input.strategyOverride ??
		(input.bracketedPasteEnabled ? "bracketed" : "keystream");

	if (strategy === "bracketed") {
		// Atomic bracketed paste: codex ingests the whole (possibly multi-line)
		// payload as one pasted block (newlines literal, no premature submit), then
		// a single \r on a separate beat submits it.
		input.writeUserInput(bracketedPaste(input.text));
		await sleep(100);
		input.writeUserInput("\r");
		return;
	}

	if (strategy === "chunk") {
		input.writeUserInput(input.text);
		await sleep(75);
		input.writeUserInput("\r");
		return;
	}

	// keystream (legacy fallback): codex has been least reliable when large chunks
	// are written at once without bracketed paste, so type a short keystream and
	// submit on a separate beat.
	for (const char of input.text) {
		input.writeUserInput(char);
		await sleep(5);
	}
	await sleep(100);
	input.writeUserInput("\r");
}
