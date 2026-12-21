import { describe, expect, it, vi } from "vitest";
import { mountWithRelaySeams } from "./helpers/mount-relay-seams.ts";

// The lease and the clipboard are host-wide resources: stub them so the test
// drives only the mount's own wiring of the /copy trigger.
vi.mock("../packages/cli/src/runtime/capture-handback-text.ts", () => ({
	captureHandbackText: (input: { runCapture: () => Promise<unknown> }) => input.runCapture(),
}));
vi.mock("../packages/cli/src/runtime/clipboard-handback-capture.ts", () => ({
	captureClipboardHandback: async (input: { triggerCopy: () => Promise<void> }) => {
		await input.triggerCopy();
		return { status: "captured", text: "copied reply" };
	},
}));

// Issue #3: on a claude mount with paste mode on, the capture's /copy is a
// command for the TUI and is typed, while request content is pasted, even when
// that content is the same five characters.
describe("mount session runtime — /copy capture trigger on a claude mount", () => {
	it("types /copy raw, and frames identical text submitted as a request", async () => {
		vi.useFakeTimers();
		const mount = await mountWithRelaySeams("claude");
		try {
			mount.emitProviderOutput("\x1b[?2004h");

			const captured = mount.relayInput.captureHandbackText?.("the turn text");
			await vi.advanceTimersByTimeAsync(200);
			await captured;
			expect(mount.writes).toEqual(["/copy", "\r"]);

			mount.writes.length = 0;
			const submitted = mount.relayInput.submitUserInput?.("/copy");
			await vi.advanceTimersByTimeAsync(200);
			await submitted;
			expect(mount.writes).toEqual(["\x1b[200~/copy\x1b[201~", "\r"]);
		} finally {
			vi.useRealTimers();
			mount.restore();
		}
	});
});
