import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../packages/broker/src/storage/open-database.ts";
import { runCollabTell } from "../packages/cli/src/commands/collab/tell.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";
import { waitForReply } from "../packages/cli/src/runtime/reply-wait.ts";
import { getSharedSqlitePath } from "../packages/cli/src/runtime/state-root.ts";
import { registerLaunchedBindings } from "./helpers/register-launched-bindings.ts";
import { startCollabForTest } from "./helpers/start-collab-for-test.ts";

// Runs the real timeout path without the 60-second default wait.
vi.mock("../packages/cli/src/runtime/reply-wait.ts", async (importOriginal) => {
	const actual =
		await importOriginal<
			typeof import("../packages/cli/src/runtime/reply-wait.ts")
		>();
	return {
		...actual,
		waitForReply: vi.fn((input: Parameters<typeof actual.waitForReply>[0]) =>
			actual.waitForReply({ ...input, timeoutMs: 50 }),
		),
	};
});

async function setUpCollab(): Promise<{
	workspaceRoot: string;
	planPath: string;
}> {
	const workspaceRoot = mkdtempSync(
		join(tmpdir(), "ai-whisper-tell-no-reply-"),
	);
	const planPath = join(workspaceRoot, "plan.md");
	writeFileSync(planPath, "# Plan\n");

	await startCollabForTest({
		workspaceRoot,
		now: "2026-04-03T00:00:00.000Z",
		launchMode: "terminals",
	});
	await registerLaunchedBindings({
		workspaceRoot,
		now: "2026-04-03T00:00:00.500Z",
	});

	return { workspaceRoot, planPath };
}

function tellCodex(workspaceRoot: string, planPath: string) {
	return runCollabTell({
		cwd: workspaceRoot,
		target: "codex",
		instruction: "review this plan",
		explicitAction: "review_plan",
		artifactPaths: [planPath],
		now: "2026-04-03T00:00:01.000Z",
	});
}

describe("cli collab tell without a reply", () => {
	let previousStateRoot: string | undefined;

	beforeEach(() => {
		previousStateRoot = process.env.AI_WHISPER_STATE_ROOT;
	});

	afterEach(() => {
		vi.restoreAllMocks();
		if (previousStateRoot === undefined) {
			delete process.env.AI_WHISPER_STATE_ROOT;
		} else {
			process.env.AI_WHISPER_STATE_ROOT = previousStateRoot;
		}
	});

	it("resolves to null and keeps the queued work item when no reply arrives in time", async () => {
		const { workspaceRoot, planPath } = await setUpCollab();

		await expect(tellCodex(workspaceRoot, planPath)).resolves.toBeNull();

		const db = openDatabase(getSharedSqlitePath());
		try {
			const rows = db
				.prepare("SELECT instruction, requested_action FROM work_item")
				.all();
			expect(rows).toEqual([
				{ instruction: "review this plan", requested_action: "review_plan" },
			]);
		} finally {
			db.close();
		}
	});

	it("still rejects when the work item fails without a reply", async () => {
		const { workspaceRoot, planPath } = await setUpCollab();
		vi.mocked(waitForReply).mockRejectedValueOnce(
			new Error("Work item work_1 failed without a reply payload."),
		);

		await expect(tellCodex(workspaceRoot, planPath)).rejects.toThrow(
			"failed without a reply payload",
		);
	});

	it("prints that the instruction was sent when the CLI command gets no reply", async () => {
		const { workspaceRoot, planPath } = await setUpCollab();
		vi.spyOn(process, "cwd").mockReturnValue(workspaceRoot);
		const log = vi.spyOn(console, "log").mockImplementation(() => {});

		await createCli().parseAsync([
			"node",
			"whisper",
			"collab",
			"tell",
			"--target",
			"codex",
			"--action",
			"review_plan",
			"--artifact",
			planPath,
			"review this plan",
		]);

		expect(log).toHaveBeenCalledWith("Instruction sent; no reply yet.");
	});
});
