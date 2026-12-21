const ENABLE = "\x1b[?2004h"; // DECSET 2004 — the provider enables bracketed paste
const RESET = "\x1b[?2004l"; // DECRST 2004 — the provider disables it
// One byte short of a toggle: enough to complete a sequence cut by a chunk
// boundary, too short to hold a whole one (which would be applied twice).
const CARRY = ENABLE.length - 1;

export interface BracketedPasteDetector {
	/** Feed a chunk of provider PTY output. Tracks the latest paste-mode toggle. */
	observe(data: string): void;
	/** True when the provider currently has bracketed-paste mode enabled. */
	readonly enabled: boolean;
}

/**
 * Observes provider PTY output (codex, claude) for the bracketed-paste mode
 * toggle. The provider emits `ESC[?2004h` when its composer is active/ready
 * (paste mode on) and `ESC[?2004l` when not. `enabled` therefore doubles as a
 * capability signal (does the provider support bracketed paste?) and a
 * readiness signal (is the composer focused?). If the provider never emits the
 * enable sequence, `enabled` stays false and callers fall back to their
 * unframed submit strategy — no code change required.
 */
export function createBracketedPasteDetector(): BracketedPasteDetector {
	let enabled = false;
	let tail = "";
	return {
		observe(data: string) {
			const seen = tail + data;
			const hi = seen.lastIndexOf(ENABLE);
			const lo = seen.lastIndexOf(RESET);
			if (hi > lo) enabled = true;
			else if (lo > hi) enabled = false;
			tail = seen.slice(-CARRY);
		},
		get enabled() {
			return enabled;
		},
	};
}
