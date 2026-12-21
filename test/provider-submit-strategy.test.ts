import { describe, expect, it, vi } from "vitest";
import {
	frameInjectedProviderInput,
	submitInjectedProviderInput,
} from "../packages/cli/src/runtime/provider-submit-strategy.ts";
import { computeContainment } from "../packages/cli/src/runtime/mounted-turn-owned-relay.ts";

describe("provider submit strategy", () => {
	it("types Codex input as a short keystream before submitting (default fallback)", async () => {
		const writes: string[] = [];
		const sleep = vi.fn(() => Promise.resolve());

		await submitInjectedProviderInput({
			target: "codex",
			text: "hi",
			writeUserInput: (text) => { writes.push(text); },
			sleep,
		});

		expect(writes).toEqual(["h", "i", "\r"]);
		expect(sleep).toHaveBeenCalledTimes(3);
		expect(sleep).toHaveBeenNthCalledWith(1, 5);
		expect(sleep).toHaveBeenNthCalledWith(2, 5);
		expect(sleep).toHaveBeenNthCalledWith(3, 100);
	});

	it("writes Claude input in one chunk before submitting", async () => {
		const writes: string[] = [];
		const sleep = vi.fn(() => Promise.resolve());

		await submitInjectedProviderInput({
			target: "claude",
			text: "tell me a joke",
			writeUserInput: (text) => { writes.push(text); },
			sleep,
		});

		expect(writes).toEqual(["tell me a joke", "\r"]);
		expect(sleep).toHaveBeenCalledTimes(1);
		expect(sleep).toHaveBeenCalledWith(75);
	});

	// Issue #3: a raw write longer than one pty read reaches claude in 1022-byte
	// chunks on macOS, and claude 2.1.293 kept only the last chunk in 33 of 49
	// real injections, with or without newlines in the text (a 1000ms submit
	// delay did not help); framed as a bracketed paste it arrived whole in 35 of 35.
	describe("claude — bracketed paste (when enabled)", () => {
		const handoff = [
			"You are the implementer in an autonomous workflow.",
			"x".repeat(2400),
			"--- end operator control ---",
		].join("\n");

		it("frames a multi-line handoff as ONE bracketed paste, then submits with \\r", async () => {
			const writes: string[] = [];

			await submitInjectedProviderInput({
				target: "claude",
				text: handoff,
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes).toEqual([`\x1b[200~${handoff}\x1b[201~`, "\r"]);
		});

		it("frames a long single-line request too (loss does not depend on newlines)", async () => {
			const writes: string[] = [];
			const oneLine = `@@claude ${"x".repeat(2700)} end of request`;

			await submitInjectedProviderInput({
				target: "claude",
				text: oneLine,
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes).toEqual([`\x1b[200~${oneLine}\x1b[201~`, "\r"]);
		});

		// Removing one end-marker can join the text around it into another:
		// "ESC[" + "ESC[201~" + "201~" → "ESC[201~". A leftover marker closes the
		// paste early (seen live on claude 2.1.293: 1022 bytes of the request lost).
		it("leaves no end-marker inside the frame, even one formed by removing another", async () => {
			const writes: string[] = [];
			const nested = "a\x1b[\x1b[201~201~b\x1b[\x1b[\x1b[201~201~201~c";

			await submitInjectedProviderInput({
				target: "claude",
				text: nested,
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes).toEqual(["\x1b[200~abc\x1b[201~", "\r"]);
		});

		it("frames a short one-line notice and waits 100ms before submitting", async () => {
			const writes: string[] = [];
			const sleep = vi.fn(() => Promise.resolve());

			await submitInjectedProviderInput({
				target: "claude",
				text: "[ai-whisper] Next task: run `whisper handoff show ho_1`",
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep,
			});

			expect(writes).toEqual([
				"\x1b[200~[ai-whisper] Next task: run `whisper handoff show ho_1`\x1b[201~",
				"\r",
			]);
			expect(sleep).toHaveBeenCalledTimes(1);
			expect(sleep).toHaveBeenCalledWith(100);
		});

		it("types control input (a slash command) raw even when paste mode is on", async () => {
			const writes: string[] = [];
			const sleep = vi.fn(() => Promise.resolve());

			await submitInjectedProviderInput({
				target: "claude",
				text: "/copy",
				control: true,
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep,
			});

			expect(writes).toEqual(["/copy", "\r"]);
			expect(sleep).toHaveBeenCalledWith(75);
		});

		it("falls back to the raw write when paste mode is NOT advertised", async () => {
			const writes: string[] = [];

			await submitInjectedProviderInput({
				target: "claude",
				text: handoff,
				bracketedPasteEnabled: false,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes).toEqual([handoff, "\r"]);
		});

		it("ignores the codex strategy override", async () => {
			const writes: string[] = [];

			await submitInjectedProviderInput({
				target: "claude",
				text: "hi",
				bracketedPasteEnabled: true,
				strategyOverride: "keystream",
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes).toEqual(["\x1b[200~hi\x1b[201~", "\r"]);
		});

		it("strips any embedded end-marker so the paste cannot be closed early", async () => {
			const writes: string[] = [];

			await submitInjectedProviderInput({
				target: "claude",
				text: "a\x1b[201~b\nc",
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes[0]).toBe("\x1b[200~ab\nc\x1b[201~");
		});
	});

	// Bracketed paste (codex). Spike-validated against codex v0.135.0
	// (docs/superpowers/specs/2026-05-30-codex-bracketed-paste-injection-design.md):
	// a single atomic write of ESC[200~ <text> ESC[201~ delivers the whole
	// (possibly multi-line) prompt as one pasted block — newlines stay literal,
	// no premature submit — and a single \r on a separate beat submits it.
	describe("codex — bracketed paste (when enabled)", () => {
		it("writes the payload wrapped in paste markers in ONE write, then submits with \\r", async () => {
			const writes: string[] = [];
			const sleep = vi.fn(() => Promise.resolve());

			await submitInjectedProviderInput({
				target: "codex",
				text: "hi",
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep,
			});

			expect(writes).toEqual(["\x1b[200~hi\x1b[201~", "\r"]);
			expect(sleep).toHaveBeenCalledTimes(1);
			expect(sleep).toHaveBeenCalledWith(100);
		});

		it("delivers a multi-line payload literally in one write and submits with \\r (corrected Mode B)", async () => {
			const writes: string[] = [];
			const sleep = vi.fn(() => Promise.resolve());
			const text = ["line 1: do the work", "line 2: verify it", "line 3: report back"].join("\n");

			await submitInjectedProviderInput({
				target: "codex",
				text,
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep,
			});

			// One atomic write carries the full multi-line payload, newlines intact.
			expect(writes[0]).toBe(`\x1b[200~${text}\x1b[201~`);
			// Unlike the original (disproven) Mode B assumption, a single \r DOES
			// submit a bracketed paste — the tail IS \r and it works.
			expect(writes).toHaveLength(2);
			expect(writes[1]).toBe("\r");
		});

		it("strips any embedded end-marker so the paste cannot be closed early", async () => {
			const writes: string[] = [];
			const sleep = vi.fn(() => Promise.resolve());

			await submitInjectedProviderInput({
				target: "codex",
				text: "a\x1b[201~b",
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep,
			});

			expect(writes[0]).toBe("\x1b[200~ab\x1b[201~");
		});

		it("leaves no end-marker inside the frame, even one formed by removing another", async () => {
			const writes: string[] = [];

			await submitInjectedProviderInput({
				target: "codex",
				text: "a\x1b[\x1b[201~201~b",
				bracketedPasteEnabled: true,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});

			expect(writes[0]).toBe("\x1b[200~ab\x1b[201~");
		});

		it("falls back to the keystream drip when bracketed paste is NOT enabled", async () => {
			const writes: string[] = [];
			const sleep = vi.fn(() => Promise.resolve());

			await submitInjectedProviderInput({
				target: "codex",
				text: "hi",
				bracketedPasteEnabled: false,
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep,
			});

			expect(writes).toEqual(["h", "i", "\r"]);
		});
	});

	describe("codex — strategy override", () => {
		it("strategyOverride=keystream wins over an enabled detector", async () => {
			const writes: string[] = [];
			await submitInjectedProviderInput({
				target: "codex",
				text: "hi",
				bracketedPasteEnabled: true,
				strategyOverride: "keystream",
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});
			expect(writes).toEqual(["h", "i", "\r"]);
		});

		it("strategyOverride=bracketed wins even when the detector is disabled", async () => {
			const writes: string[] = [];
			await submitInjectedProviderInput({
				target: "codex",
				text: "hi",
				bracketedPasteEnabled: false,
				strategyOverride: "bracketed",
				writeUserInput: (chunk) => { writes.push(chunk); },
				sleep: () => Promise.resolve(),
			});
			expect(writes).toEqual(["\x1b[200~hi\x1b[201~", "\r"]);
		});
	});

	it("keeps codex control input on the codex strategy (the flag is claude-only)", async () => {
		const writes: string[] = [];
		await submitInjectedProviderInput({
			target: "codex",
			text: "/copy",
			control: true,
			bracketedPasteEnabled: true,
			writeUserInput: (chunk) => { writes.push(chunk); },
			sleep: () => Promise.resolve(),
		});
		expect(writes).toEqual(["\x1b[200~/copy\x1b[201~", "\r"]);
	});

	it("keeps agy on the raw write even when paste mode is on", async () => {
		const writes: string[] = [];
		await submitInjectedProviderInput({
			target: "agy",
			text: "line 1\nline 2",
			bracketedPasteEnabled: true,
			writeUserInput: (chunk) => { writes.push(chunk); },
			sleep: () => Promise.resolve(),
		});
		expect(writes).toEqual(["line 1\nline 2", "\r"]);
	});

	// The operator-amended request is written into claude's composer WITHOUT a
	// submit (the operator presses Enter), so it needs the framing on its own.
	describe("frameInjectedProviderInput (write without submit)", () => {
		it("frames claude text when paste mode is on, stripping an embedded end-marker", () => {
			expect(
				frameInjectedProviderInput({ target: "claude", text: "a\x1b[201~b\nc", bracketedPasteEnabled: true }),
			).toBe("\x1b[200~ab\nc\x1b[201~");
		});

		it("leaves no end-marker inside the frame, even one formed by removing another", () => {
			const framed = frameInjectedProviderInput({
				target: "claude",
				text: "a\x1b[\x1b[201~201~b",
				bracketedPasteEnabled: true,
			});
			expect(framed).toBe("\x1b[200~ab\x1b[201~");
			expect(framed.indexOf("\x1b[201~")).toBe(framed.length - "\x1b[201~".length);
		});

		it("returns claude text unchanged when paste mode is off", () => {
			expect(
				frameInjectedProviderInput({ target: "claude", text: "a\nb", bracketedPasteEnabled: false }),
			).toBe("a\nb");
		});

		it("returns other providers' text unchanged", () => {
			for (const target of ["codex", "agy"] as const) {
				expect(
					frameInjectedProviderInput({ target, text: "a\nb", bracketedPasteEnabled: true }),
				).toBe("a\nb");
			}
		});
	});

	it("writes agy input in one chunk before submitting (claude-style)", async () => {
		const writes: string[] = [];
		const sleep = vi.fn(() => Promise.resolve());
		await submitInjectedProviderInput({
			target: "agy",
			text: "do the thing",
			writeUserInput: (text) => { writes.push(text); },
			sleep,
		});
		expect(writes).toEqual(["do the thing", "\r"]);
		expect(sleep).toHaveBeenCalledTimes(1);
		expect(sleep).toHaveBeenCalledWith(75);
	});

	// The turn-event relevance gate matches the request against the user message
	// claude recorded (containment >= 0.9). A framed request is recorded as ONE
	// <pasted_content> block around the whole text (shape observed on claude
	// 2.1.293 and 2.1.347), which must still correlate fully.
	it("a framed request still correlates with what claude records for it", () => {
		const request = [
			"You are the implementer in an autonomous workflow.",
			"Filler requirement: this line only pads the request to a realistic size.",
			"--- end operator control ---",
		].join("\n");
		const recorded = `\n\n<pasted_content id="28ee">\n${request}\n</pasted_content>`;

		expect(computeContainment(request, recorded)).toBe(1);
	});
});

