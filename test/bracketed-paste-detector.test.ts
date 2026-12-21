import { describe, expect, it } from "vitest";
import { createBracketedPasteDetector } from "../packages/cli/src/runtime/bracketed-paste-detector.ts";

describe("bracketed-paste detector", () => {
	it("defaults to disabled before any output is observed", () => {
		const d = createBracketedPasteDetector();
		expect(d.enabled).toBe(false);
	});

	it("enables when codex emits the DECSET 2004 enable sequence", () => {
		const d = createBracketedPasteDetector();
		d.observe("some chrome\x1b[?2004hmore");
		expect(d.enabled).toBe(true);
	});

	it("disables when codex emits the DECSET 2004 reset sequence", () => {
		const d = createBracketedPasteDetector();
		d.observe("\x1b[?2004h");
		d.observe("\x1b[?2004l");
		expect(d.enabled).toBe(false);
	});

	it("uses the last toggle within a single chunk (enable then reset → disabled)", () => {
		const d = createBracketedPasteDetector();
		d.observe("\x1b[?2004h ... \x1b[?2004l");
		expect(d.enabled).toBe(false);
	});

	it("uses the last toggle within a single chunk (reset then enable → enabled)", () => {
		const d = createBracketedPasteDetector();
		d.observe("\x1b[?2004l ... \x1b[?2004h");
		expect(d.enabled).toBe(true);
	});

	// pty output is chunked at arbitrary byte offsets, so a toggle can straddle
	// two observe() calls.
	it("sees an enable split across two chunks", () => {
		const d = createBracketedPasteDetector();
		d.observe("chrome\x1b[?200");
		d.observe("4h more");
		expect(d.enabled).toBe(true);
	});

	it("sees a reset split across two chunks", () => {
		const d = createBracketedPasteDetector();
		d.observe("\x1b[?2004h");
		d.observe("\x1b[?20");
		d.observe("04l");
		expect(d.enabled).toBe(false);
	});

	it("sees a toggle split one byte at a time", () => {
		const d = createBracketedPasteDetector();
		for (const ch of "\x1b[?2004h") d.observe(ch);
		expect(d.enabled).toBe(true);
		for (const ch of "\x1b[?2004l") d.observe(ch);
		expect(d.enabled).toBe(false);
	});

	it("does not re-apply an old toggle from the carried tail", () => {
		const d = createBracketedPasteDetector();
		d.observe("\x1b[?2004h\x1b[?2004l");
		d.observe("plain");
		d.observe("\x1b[?2004h");
		d.observe("x");
		expect(d.enabled).toBe(true);
	});

	it("leaves state unchanged on a chunk with no toggle", () => {
		const d = createBracketedPasteDetector();
		d.observe("\x1b[?2004h");
		d.observe("ordinary output with no paste-mode toggle");
		expect(d.enabled).toBe(true);
	});
});
