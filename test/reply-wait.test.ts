import { afterEach, describe, expect, it, vi } from "vitest";
import {
	ReplyTimeoutError,
	waitForReply,
} from "../packages/cli/src/runtime/reply-wait.ts";

describe("waitForReply", () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it("waits long enough for a late broker reply by default", async () => {
		vi.useFakeTimers();

		const reply = {
			replyId: "reply_1",
			threadId: "thread_1",
			collabId: "collab_1",
			workItemId: "work_1",
			sourceSessionId: "session_1",
			turnIndex: 1,
			kind: "answer" as const,
			content: "ok",
			transitionIntent: "completed" as const,
			artifactManifestIds: [],
			createdAt: "2026-04-05T09:29:00.858Z",
		};

		let replies: typeof reply[] = [];
		setTimeout(() => {
			replies = [reply];
		}, 45_000);

		const broker = {
			control: {
				listReplies() {
					return replies;
				},
				getWorkItem() {
					return {
						deliveryState: "delivered",
					};
				},
			},
		};

		const pending = waitForReply({
			broker: broker as never,
			threadId: "thread_1",
			workItemId: "work_1",
		});

		await vi.advanceTimersByTimeAsync(45_000);

		await expect(pending).resolves.toEqual(reply);
	});

	it("rejects with ReplyTimeoutError when no reply arrives before the default timeout", async () => {
		vi.useFakeTimers();

		const pending = waitForReply({
			broker: fakeBroker("delivered") as never,
			threadId: "thread_1",
			workItemId: "work_1",
		});
		const rejection = expect(pending).rejects.toSatisfy(
			(error: unknown) =>
				error instanceof ReplyTimeoutError &&
				error.name === "ReplyTimeoutError" &&
				error.message === "Timed out waiting for reply to work item work_1.",
		);

		await vi.advanceTimersByTimeAsync(60_001);

		await rejection;
	});

	it("rejects with a plain error, not ReplyTimeoutError, when the work item failed", async () => {
		const error: unknown = await waitForReply({
			broker: fakeBroker("failed") as never,
			threadId: "thread_1",
			workItemId: "work_1",
		}).catch((caught: unknown) => caught);

		expect(error).toBeInstanceOf(Error);
		expect(error).not.toBeInstanceOf(ReplyTimeoutError);
		expect((error as Error).message).toContain(
			"failed without a reply payload",
		);
	});
});

function fakeBroker(deliveryState: "delivered" | "failed") {
	return {
		control: {
			listReplies() {
				return [];
			},
			getWorkItem() {
				return { deliveryState };
			},
		},
	};
}
