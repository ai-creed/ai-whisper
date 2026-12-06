import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, upsertSessionAttachment } from "@ai-whisper/broker";
import { runCollabMount } from "../packages/cli/src/commands/collab/mount.ts";
import { getSharedSqlitePath } from "../packages/cli/src/runtime/state-root.ts";
import { seedActiveCollab, seedBoundBinding } from "./helpers/seed-mount-collab.ts";

function tempStateRoot(): string {
	return mkdtempSync(join(tmpdir(), "aiw-mount-stale-"));
}

/** Seed a mounted session_attachment for codex with a chosen pid. */
function seedMountedAttachment(collabId: string, pid: number): void {
	const now = new Date().toISOString();
	const db = openDatabase(getSharedSqlitePath());
	try {
		upsertSessionAttachment(db, {
			collabId,
			agentType: "codex",
			attachmentKind: "mounted",
			sessionId: "session_codex_seed",
			providerId: null,
			launchMode: null,
			ttyPath: "/dev/ttys001",
			pid,
			windowLabel: null,
			attachedAt: now,
		});
	} finally {
		db.close();
	}
}

const okBroker = async () =>
	({ pidAlive: true, httpReachable: true, ok: true }) as never;

describe("runCollabMount stale binding reclaim", () => {
	let prevStateRoot: string | undefined;

	beforeEach(() => {
		prevStateRoot = process.env.AI_WHISPER_STATE_ROOT;
	});

	afterEach(() => {
		if (prevStateRoot === undefined) {
			delete process.env.AI_WHISPER_STATE_ROOT;
		} else {
			process.env.AI_WHISPER_STATE_ROOT = prevStateRoot;
		}
	});

	it("reclaims a stale binding whose owning pid is dead", async () => {
		const stateRoot = tempStateRoot();
		process.env.AI_WHISPER_STATE_ROOT = stateRoot;
		const workspaceRoot = join(stateRoot, "ws-dead");
		mkdirSync(workspaceRoot, { recursive: true });
		const collabId = seedActiveCollab(workspaceRoot);
		seedBoundBinding(collabId);
		seedMountedAttachment(collabId, 999999);

		const fakeRuntime = { start: vi.fn(async () => undefined) };

		await runCollabMount({
			workspaceRoot,
			target: "codex",
			now: new Date().toISOString(),
			resolveCurrentTty: () => "/dev/null",
			createRuntime: () => fakeRuntime as never,
			assessBroker: okBroker,
			isPidAlive: () => false,
		});

		expect(fakeRuntime.start).toHaveBeenCalledTimes(1);
	});

	it("still errors when the bound session has a live owner", async () => {
		const stateRoot = tempStateRoot();
		process.env.AI_WHISPER_STATE_ROOT = stateRoot;
		const workspaceRoot = join(stateRoot, "ws-live");
		mkdirSync(workspaceRoot, { recursive: true });
		const collabId = seedActiveCollab(workspaceRoot);
		seedBoundBinding(collabId);
		seedMountedAttachment(collabId, 12345);

		const fakeRuntime = { start: vi.fn(async () => undefined) };

		await expect(
			runCollabMount({
				workspaceRoot,
				target: "codex",
				now: new Date().toISOString(),
				resolveCurrentTty: () => "/dev/null",
				createRuntime: () => fakeRuntime as never,
				assessBroker: okBroker,
				isPidAlive: () => true,
			}),
		).rejects.toThrow(/already bound/);

		expect(fakeRuntime.start).not.toHaveBeenCalled();
	});

	it("reclaims a bound binding with no attachment row", async () => {
		const stateRoot = tempStateRoot();
		process.env.AI_WHISPER_STATE_ROOT = stateRoot;
		const workspaceRoot = join(stateRoot, "ws-noattach");
		mkdirSync(workspaceRoot, { recursive: true });
		const collabId = seedActiveCollab(workspaceRoot);
		seedBoundBinding(collabId);
		// No session_attachment row inserted.

		const fakeRuntime = { start: vi.fn(async () => undefined) };

		await runCollabMount({
			workspaceRoot,
			target: "codex",
			now: new Date().toISOString(),
			resolveCurrentTty: () => "/dev/null",
			createRuntime: () => fakeRuntime as never,
			assessBroker: okBroker,
			isPidAlive: () => true,
		});

		expect(fakeRuntime.start).toHaveBeenCalledTimes(1);
	});
});
