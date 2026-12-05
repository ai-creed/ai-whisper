import { afterEach, describe, expect, it } from "vitest";
import { connect } from "node:net";
import { mkdtempSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createTurnEventListener,
	sweepOrphanSockets,
} from "../packages/cli/src/runtime/mount-turn-event-listener.ts";
import type { PermissionObservation } from "../packages/cli/src/runtime/permission-observation.ts";
import type { TurnEvent } from "../packages/cli/src/runtime/turn-event.ts";

function sendEnvelope(socketPath: string, envelope: unknown): Promise<void> {
	return new Promise((resolve, reject) => {
		const c = connect(socketPath, () =>
			c.write(JSON.stringify(envelope), () => c.end()),
		);
		c.on("close", () => resolve());
		c.on("error", reject);
	});
}

describe("mount-turn-event-listener", () => {
	let close: (() => Promise<void>) | undefined;
	afterEach(async () => {
		if (close) await close();
		close = undefined;
	});

	it("runs the claude EventReceiver on the raw envelope — reading inputMessages from the transcript mount-side — and unlinks on close", async () => {
		const socketsDir = mkdtempSync(join(tmpdir(), "aiw-listen-"));
		// A REAL transcript JSONL with a user message. The receiver reads it
		// mount-side (the shim never parses transcripts) → inputMessages populated.
		const transcript = join(
			mkdtempSync(join(tmpdir(), "aiw-tr-")),
			"t.jsonl",
		);
		writeFileSync(
			transcript,
			JSON.stringify({ role: "user", message: { content: "produce the matrix" } }) +
				"\n",
		);

		const got: TurnEvent[] = [];
		const listener = await createTurnEventListener({
			socketsDir,
			workspaceId: "ws9",
			provider: "claude",
			onEvent: (e) => got.push(e),
		});
		close = listener.close;
		expect(existsSync(listener.socketPath)).toBe(true);

		const rawClaude = JSON.stringify({
			session_id: "s",
			cwd: "/r",
			last_assistant_message: "the answer",
			transcript_path: transcript,
		});
		await sendEnvelope(listener.socketPath, {
			provider: "claude",
			raw: rawClaude,
			receivedAt: "2026-06-11T00:00:00.000Z",
		});
		await new Promise((r) => setTimeout(r, 50));

		expect(got).toHaveLength(1);
		expect(got[0]!.message).toBe("the answer");
		// The KEY assertion: transcript-first correlation works in the REAL path.
		expect(got[0]!.inputMessages).toEqual(["produce the matrix"]);
		expect(got[0]!.receivedAt).toBe("2026-06-11T00:00:00.000Z");

		await listener.close();
		close = undefined;
		expect(existsSync(listener.socketPath)).toBe(false);
	});

	it("routeStop:false drops Stop but still reports permission observations", async () => {
		const socketsDir = mkdtempSync(join(tmpdir(), "aiw-listen-perm-"));
		const events: TurnEvent[] = [];
		const perms: PermissionObservation[] = [];
		const listener = await createTurnEventListener({
			socketsDir,
			workspaceId: "wsp1",
			provider: "claude",
			routeStop: false,
			permissionsMode: "deny",
			onEvent: (e) => events.push(e),
			onPermission: (o) => perms.push(o),
		});
		close = listener.close;
		await sendEnvelope(listener.socketPath, {
			provider: "claude",
			event: "Stop",
			raw: JSON.stringify({ cwd: "/r", last_assistant_message: "x" }),
			receivedAt: "2026-06-11T00:00:00.000Z",
		});
		await sendEnvelope(listener.socketPath, {
			provider: "claude",
			event: "PermissionRequest",
			raw: JSON.stringify({ tool_name: "Bash", tool_input: { command: "rm x" } }),
			receivedAt: "2026-06-11T00:00:01.000Z",
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(events).toHaveLength(0);
		expect(perms).toHaveLength(1);
		expect(perms[0]).toMatchObject({ kind: "denied", tool: "Bash", subject: "rm x" });
	});

	it("routeStop default still routes Stop and legacy envelopes, never permission envelopes", async () => {
		const socketsDir = mkdtempSync(join(tmpdir(), "aiw-listen-stop-"));
		const events: TurnEvent[] = [];
		const listener = await createTurnEventListener({
			socketsDir,
			workspaceId: "wsp2",
			provider: "claude",
			onEvent: (e) => events.push(e),
		});
		close = listener.close;
		await sendEnvelope(listener.socketPath, {
			provider: "claude",
			event: "Stop",
			raw: JSON.stringify({ cwd: "/r", last_assistant_message: "one" }),
			receivedAt: "2026-06-11T00:00:00.000Z",
		});
		await sendEnvelope(listener.socketPath, {
			provider: "claude",
			raw: JSON.stringify({ cwd: "/r", last_assistant_message: "legacy" }),
			receivedAt: "2026-06-11T00:00:01.000Z",
		});
		await sendEnvelope(listener.socketPath, {
			provider: "claude",
			event: "PermissionRequest",
			// cwd + last_assistant_message make this parseable as a turn event, so
			// only the classifier keeps it out of onEvent.
			raw: JSON.stringify({
				cwd: mkdtempSync(join(tmpdir(), "aiw-perm-cwd-")),
				last_assistant_message: "perm",
				tool_name: "Bash",
				tool_input: { command: "ls" },
			}),
			receivedAt: "2026-06-11T00:00:02.000Z",
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(events.map((e) => e.message)).toEqual(["one", "legacy"]);
	});

	it("dispatches agy envelopes through AgyEventReceiver (turn-end → onEvent, heartbeat → onActivity)", async () => {
		const socketsDir = mkdtempSync(join(tmpdir(), "aiw-listen-agy-"));
		const events: TurnEvent[] = [];
		const activity: Array<{ toolInFlight: boolean }> = [];
		const listener = await createTurnEventListener({
			socketsDir,
			workspaceId: "wsAgy",
			provider: "agy",
			onEvent: (e) => events.push(e),
			onActivity: (a) => activity.push(a),
			// workspace = the runtime's wired default; the first event adopts c-1.
			agy: { mode: "workspace", mountCwd: "/ws" },
		});
		close = listener.close;

		const send = (raw: string, event: string) =>
			sendEnvelope(listener.socketPath, {
				provider: "agy",
				raw,
				receivedAt: "2026-06-27T00:00:00.000Z",
				event,
			});

		// First event adopts c-1 (heartbeat), then a gated turn-end (parent Stop).
		await send(JSON.stringify({ conversationId: "c-1", invocationNum: 1 }), "PreInvocation");
		await send(JSON.stringify({ conversationId: "c-1", fullyIdle: true }), "Stop");
		// A foreign Stop must be dropped entirely.
		await send(JSON.stringify({ conversationId: "other", fullyIdle: true }), "Stop");
		await new Promise((r) => setTimeout(r, 60));

		expect(events).toHaveLength(1);
		expect(events[0]!.provider).toBe("agy");
		expect(events[0]!.sessionOrThreadId).toBe("c-1");
		expect(activity.length).toBeGreaterThanOrEqual(1);
	});

	it("sweepOrphanSockets removes a stale socket file with no live listener", () => {
		const socketsDir = mkdtempSync(join(tmpdir(), "aiw-orphan-"));
		const orphan = join(socketsDir, "deadws-claude.sock");
		writeFileSync(orphan, "");
		const removed = sweepOrphanSockets(socketsDir);
		expect(removed).toContain(orphan);
		expect(existsSync(orphan)).toBe(false);
	});
});
