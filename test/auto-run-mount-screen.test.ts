import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { writeRunRecord } from "../packages/cli/src/auto-run/run-store.ts";
import {
	spawnMount,
	type SpawnMountCollaborators,
} from "../packages/cli/src/commands/auto-run/host.ts";
import { runAutoRunShow } from "../packages/cli/src/commands/auto-run/show.ts";
import { viewDeps } from "./helpers/auto-run-view-deps.ts";
import { createFakePty } from "./helpers/fake-pty.ts";

vi.mock("../packages/cli/src/auto-run/mount-screen.ts", () => ({
	MOUNT_SCREEN: { cols: 97, rows: 31 },
}));

describe("mount screen size", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "mount-screen-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});

	afterEach(() => {
		if (originalEnv === undefined) delete process.env.AI_WHISPER_STATE_ROOT;
		else process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		rmSync(root, { recursive: true, force: true });
	});

	it("with the shared size mocked to 97 by 31, spawnMount spawns at 97 by 31 and show prints 97 by 31", () => {
		const spawn = vi.fn<SpawnMountCollaborators["spawn"]>(
			() => createFakePty() as never,
		);
		spawnMount("claude", "/work", {}, { ensureSpawnHelper: () => null, spawn });
		expect(spawn.mock.calls[0]![2]).toMatchObject({ cols: 97, rows: 31 });

		writeRunRecord({
			runId: "ar_20261129100000_a1b2c3",
			name: "running",
			repoRoot: "/repo",
			worktree: path.join(root, "wt"),
			branch: "feat/running",
			baseCommit: "abc",
			specPath: "spec.md",
			specSha256: "sha",
			implementer: "claude",
			reviewer: "codex",
			maxJudgementResumes: 2,
			setupCommand: null,
			createdAt: "2026-11-29T10:00:00.000Z",
			host: { pid: 100, startTime: "t0" },
			collabId: null,
			workflowId: null,
		});
		const deps = viewDeps({
			reader: {
				readCollabForWorkspace: () => null,
				readBoundAgents: () => [],
				readBinding: () => null,
				readWorkflow: () => null,
			},
			home: path.join(root, "home"),
		});
		const shown = JSON.parse(
			runAutoRunShow({ run: "running", json: true, deps }),
		) as {
			agents: Array<{ screen: unknown }>;
		};
		expect(shown.agents.map((a) => a.screen)).toEqual([
			{ cols: 97, rows: 31 },
			{ cols: 97, rows: 31 },
		]);
	});
});
