import { describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../packages/cli/src/auto-run/run-store.ts";
import type { PermissionObservation } from "../packages/cli/src/runtime/permission-observation.ts";
import { createPermissionSink } from "../packages/cli/src/runtime/permission-sink.ts";

const AT = "2026-12-06T10:00:00.000Z";

function obs(overrides: Partial<PermissionObservation> = {}): PermissionObservation {
	return { kind: "denied", tool: "Bash", agentId: null, subject: "rm x", receivedAt: AT, ...overrides };
}

function sinkFor(autoRunId: string | null, append?: (runId: string, event: RunEvent) => void) {
	const appended: Array<{ runId: string; event: RunEvent }> = [];
	const waiting: string[] = [];
	const sink = createPermissionSink({
		autoRunId,
		appendRunEvent: append ?? ((runId, event) => appended.push({ runId, event })),
		onForegroundWaiting: (reason) => waiting.push(reason),
	});
	return { sink, appended, waiting };
}

describe("createPermissionSink", () => {
	describe("in an auto-run", () => {
		it("appends one permission_denied event for a denied observation", () => {
			const { sink, appended, waiting } = sinkFor("ar_1");
			sink(obs());
			expect(appended).toHaveLength(1);
			expect(appended[0]!.runId).toBe("ar_1");
			expect(appended[0]!.event).toMatchObject({
				type: "permission_denied",
				tool: "Bash",
				agentId: null,
				subject: "rm x",
			});
			expect(appended[0]!.event.at).toBe(AT);
			expect(waiting).toEqual([]);
		});

		it("appends permission_prompt_waiting for a waiting observation", () => {
			const { sink, appended, waiting } = sinkFor("ar_1");
			sink(obs({ kind: "waiting", agentId: "ag1" }));
			expect(appended.map((a) => a.event)).toEqual([
				expect.objectContaining({
					type: "permission_prompt_waiting",
					tool: "Bash",
					agentId: "ag1",
					subject: "rm x",
				}),
			]);
			expect(waiting).toEqual([]);
		});

		it("appends nothing for a requested observation", () => {
			const { sink, appended } = sinkFor("ar_1");
			sink(obs({ kind: "requested" }));
			expect(appended).toEqual([]);
		});

		it("does not throw when appending fails, and logs the failure once", () => {
			const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
			try {
				const { sink } = sinkFor("ar_1", () => {
					throw new Error("disk full");
				});
				expect(() => sink(obs())).not.toThrow();
				expect(() => sink(obs({ kind: "waiting" }))).not.toThrow();
				expect(stderr).toHaveBeenCalledTimes(1);
			} finally {
				stderr.mockRestore();
			}
		});
	});

	it("never reports a waiting prompt to the foreground inside an auto-run", () => {
		const { sink, waiting } = sinkFor("ar_1");
		sink(obs({ kind: "waiting" }));
		expect(waiting).toEqual([]);
	});

	describe("outside an auto-run", () => {
		it("reports a waiting prompt to the foreground with its details", () => {
			const { sink, appended, waiting } = sinkFor(null);
			sink(obs({ kind: "waiting" }));
			expect(waiting).toEqual(["blocked on a Claude Code permission prompt (main: Bash: rm x)"]);
			expect(appended).toEqual([]);
		});

		it("reports a waiting prompt without details as details unavailable", () => {
			const { sink, waiting } = sinkFor(null);
			sink(obs({ kind: "waiting", tool: null, subject: null }));
			expect(waiting).toEqual(["blocked on a Claude Code permission prompt (details unavailable)"]);
		});

		it("does nothing for denied or requested observations", () => {
			const { sink, appended, waiting } = sinkFor(null);
			sink(obs());
			sink(obs({ kind: "requested" }));
			expect(waiting).toEqual([]);
			expect(appended).toEqual([]);
		});
	});
});
