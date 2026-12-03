/**
 * Spec §8 "Known gap": a workflow handoff that fell back from a notice to a paste is still
 * captured by the legacy auto-handback while the workflow is paused for a usage limit.
 *
 * Observation (characterisation, 2026-11-30, before the guard): the limit screen is captured
 * as the handback. After the pause had returned, and from inside the pause call, the idle
 * /copy capture submitted whatever the terminal showed and the handoff became `handed_back`:
 * a short limit screen (< 100 chars, no high-confidence turn text) as an empty
 * `no_response_captured_confidently` handback, a longer one verbatim with capture status `ok`.
 * The turn-end signal was ignored while paused (the handoff is not autonomous then); the idle
 * signal was not.
 *
 * Decision: a guard scoped by context, not by text. A mount with `AI_WHISPER_AUTO_RUN_ID` whose
 * run is in a limit wait for this mount's agent does not submit an automatically captured
 * handback; the handoff stays accepted and an `auto_run_limit_wait` capture diagnostic is
 * recorded. These tests pin the guard and its boundaries.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostTickContext } from "../packages/cli/src/auto-run/host.ts";
import { createLimitController, LIMIT_HALT_WINDOW_MS } from "../packages/cli/src/auto-run/limit-controller.ts";
import {
	appendRunEvent,
	readRunEvents,
	runDir,
	type AutoRunAgent,
	type RunEventType,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";
import type { TurnEvent } from "../packages/cli/src/runtime/turn-event.ts";
import { createFakePty } from "./helpers/fake-pty.ts";
import {
	type Broker,
	COLLAB,
	IDLE_MS,
	bootBroker,
	makeRelay,
	rawRow,
	stopBrokers,
	unfetchedPastReminder,
} from "./helpers/notice-path-broker.ts";

const RUN_ID = "ar_20261130090000_c0ffee";
// What claude prints at a session limit: short, below classifyCapture's 100-char trust floor.
const LIMIT_SCREEN = "You've hit your session limit · resets 3pm (UTC)\n/upgrade to increase your usage limit.";
// The same screen with more of the CLI's wording on it: above the trust floor, so it would be
// submitted verbatim.
const LONG_LIMIT_SCREEN = `${LIMIT_SCREEN}\nYour limit resets at 3pm. Run /extra-usage to keep working until then, or wait.`;
// An ordinary short handback that quotes the limit wording; a text-matching guard would drop it.
const QUOTING_HANDBACK =
	'Verified the fixture containing "You\'ve hit your usage limit". The regression passes and the requested work is complete.';
const REAL_REPLY =
	"Implemented the requested change after the reset. All tests pass, typecheck and lint are clean, and the summary follows.";

const originalRoot = process.env.AI_WHISPER_STATE_ROOT;
const originalRunId = process.env.AI_WHISPER_AUTO_RUN_ID;
let root: string;

beforeEach(() => {
	// The /copy ladder traces every capture with console.warn; keep test output clean.
	vi.spyOn(console, "warn").mockImplementation(() => {});
	root = mkdtempSync(path.join(os.tmpdir(), "auto-run-limit-paste-"));
	process.env.AI_WHISPER_STATE_ROOT = root;
	delete process.env.AI_WHISPER_AUTO_RUN_ID;
});

afterEach(async () => {
	vi.restoreAllMocks();
	await stopBrokers();
	if (originalRoot !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalRoot;
	else delete process.env.AI_WHISPER_STATE_ROOT;
	if (originalRunId !== undefined) process.env.AI_WHISPER_AUTO_RUN_ID = originalRunId;
	else delete process.env.AI_WHISPER_AUTO_RUN_ID;
	rmSync(root, { recursive: true, force: true });
});

function turnEvent(message: string, inputMessages: string[]): TurnEvent {
	return {
		provider: "claude",
		workspaceId: "ws",
		cwd: "/tmp",
		sessionOrThreadId: "s1",
		turnId: null,
		message,
		inputMessages,
		receivedAt: new Date().toISOString(),
	};
}

function runEvent(type: RunEventType, agent: AutoRunAgent, atMs = Date.now()): void {
	appendRunEvent(RUN_ID, { at: new Date(atMs).toISOString(), type, agent });
}

/**
 * A workflow handoff whose notice was never fetched, driven by the ladder until it is pasted.
 * `/copy` returns whatever `screen.text` holds when the capture runs.
 */
async function pastedHandoff(broker: Broker, screen: { text: string }) {
	const { handoff, workflowId } = await unfetchedPastReminder(broker);
	const id = handoff.handoffId;
	const harness = makeRelay(broker, {
		currentAgent: handoff.targetAgent,
		deliveryMode: "notice",
		eventPathEnabled: true,
		captureHandbackText: () => Promise.resolve(screen.text),
	});
	await harness.relay.checkIdleActions(IDLE_MS);
	expect(rawRow(broker, id).delivery_path).toBe("paste");
	expect(rawRow(broker, id).status).toBe("accepted");
	const stored = rawRow(broker, id).request_text as string;
	return { ...harness, id, workflowId, stored, agent: handoff.targetAgent as AutoRunAgent };
}

/** The turn-end and idle signals that trigger auto-handback capture on the paste path. */
async function driveCaptureSignals(
	relay: ReturnType<typeof makeRelay>["relay"],
	message: string,
	stored: string,
): Promise<void> {
	await relay.handleTurnEvent(turnEvent(message, [stored]));
	await relay.checkIdleActions(IDLE_MS);
}

function handback(broker: Broker, id: string) {
	const row = rawRow(broker, id);
	return { status: row.status, handback_text: row.handback_text };
}

function limitWaitDiagnostics(broker: Broker, id: string) {
	return broker.control
		.listCaptureDiagnosticsByHandoff(id)
		.filter((d) => d.captureStatus === "auto_run_limit_wait");
}

function otherAgent(agent: AutoRunAgent): AutoRunAgent {
	return agent === "claude" ? "codex" : "claude";
}

function runRecord(workflowId: string): RunRecord {
	return {
		runId: RUN_ID,
		name: "limits",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/limits",
		branch: "feat/limits",
		baseCommit: "abc123",
		specPath: "docs/spec.md",
		specSha256: "deadbeef",
		implementer: "claude",
		reviewer: "codex",
		maxJudgementResumes: 2,
		setupCommand: null,
		createdAt: new Date().toISOString(),
		host: { pid: 1, startTime: "x" },
		collabId: COLLAB,
		workflowId,
	};
}

describe("limit screen on a paste-fallback handoff under pause", () => {
	it("an auto-run mount in a limit wait does not capture the limit screen, then hands back the real reply after the reset", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const screen = { text: LONG_LIMIT_SCREEN };
		const { relay, id, workflowId, stored, agent } = await pastedHandoff(broker, screen);
		runEvent("limit_wait", agent);
		broker.control.pauseWorkflow({ workflowId, now: new Date().toISOString() });

		await driveCaptureSignals(relay, LONG_LIMIT_SCREEN, stored);
		await relay.checkIdleActions(IDLE_MS);

		expect(handback(broker, id)).toEqual({ status: "accepted", handback_text: null });
		expect(limitWaitDiagnostics(broker, id)).toHaveLength(1);

		// The reset: the host resumes the workflow and the agent writes its real reply.
		runEvent("limit_resumed", agent);
		broker.control.resumeWorkflow({ workflowId, now: new Date().toISOString() });
		await new Promise((r) => setImmediate(r)); // let the driver's resume kickoff run
		runEvent("limit_agent_continued", agent);
		screen.text = REAL_REPLY;
		await relay.checkIdleActions(IDLE_MS);
		await relay.checkIdleActions(IDLE_MS);

		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: REAL_REPLY });
		expect(broker.control.listCaptureDiagnosticsByHandoff(id).filter((d) => d.captureStatus === "ok")).toHaveLength(1);
	});

	it("an auto-run mount in a limit wait does not capture the short limit screen either", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, workflowId, stored, agent } = await pastedHandoff(broker, { text: LIMIT_SCREEN });
		runEvent("limit_wait", agent);
		broker.control.pauseWorkflow({ workflowId, now: new Date().toISOString() });

		await driveCaptureSignals(relay, LIMIT_SCREEN, stored);

		expect(handback(broker, id)).toEqual({ status: "accepted", handback_text: null });
		expect(limitWaitDiagnostics(broker, id)).toHaveLength(1);
	});

	it("a capture triggered during the pause call itself is not submitted", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, workflowId, stored, agent } = await pastedHandoff(broker, { text: LONG_LIMIT_SCREEN });
		const controller = createLimitController({
			runId: RUN_ID,
			now: () => Date.now(),
			pauseWorkflow: async (wf) => {
				// The capture trigger fires before the broker workflow is paused.
				await driveCaptureSignals(relay, LONG_LIMIT_SCREEN, stored);
				broker.control.pauseWorkflow({ workflowId: wf, now: new Date().toISOString() });
			},
			resumeWorkflow: async () => {},
			haltForRecovery: async () => {},
		});
		const ptys = { claude: createFakePty(), codex: createFakePty() };
		const ctx = (): HostTickContext => ({
			record: runRecord(workflowId),
			workflow: {
				status: broker.control.getWorkflow(workflowId)!.status as "running",
				haltReason: null,
				updatedAt: new Date().toISOString(),
				phaseName: "plan-execution",
				round: 1,
				latestPhaseRun: null,
			},
			ptys,
			recentOutput: () => "",
			lastOutputAt: () => Date.now(),
		});

		controller.feed(agent, `${LIMIT_SCREEN}\n`);
		await controller.tick(ctx());

		expect(readRunEvents(RUN_ID).map((e) => [e.type, e.agent])).toEqual([["limit_wait", agent]]);
		expect(broker.control.getWorkflow(workflowId)?.status).toBe("paused");
		expect(handback(broker, id)).toEqual({ status: "accepted", handback_text: null });
		expect(limitWaitDiagnostics(broker, id)).toHaveLength(1);
	});

	it("a limit wait that begins while a /copy capture runs holds that capture", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { handoff } = await unfetchedPastReminder(broker);
		const id = handoff.handoffId;
		const agent = handoff.targetAgent as AutoRunAgent;
		const { relay } = makeRelay(broker, {
			currentAgent: agent,
			deliveryMode: "notice",
			eventPathEnabled: true,
			captureHandbackText: () => {
				runEvent("limit_wait", agent);
				return Promise.resolve(LONG_LIMIT_SCREEN);
			},
		});
		await relay.checkIdleActions(IDLE_MS); // paste fallback
		await relay.checkIdleActions(IDLE_MS); // /copy, during which the wait begins

		expect(handback(broker, id)).toEqual({ status: "accepted", handback_text: null });
		expect(limitWaitDiagnostics(broker, id)).toEqual([
			expect.objectContaining({ clipLen: LONG_LIMIT_SCREEN.length }),
		]);
	});

	/** A paste-fallback handoff held through a limit wait, with the workflow resumed at the reset. */
	async function resumedAfterLimit(screen: { text: string }) {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const pasted = await pastedHandoff(broker, screen);
		runEvent("limit_wait", pasted.agent);
		broker.control.pauseWorkflow({ workflowId: pasted.workflowId, now: new Date().toISOString() });
		runEvent("limit_resumed", pasted.agent);
		broker.control.resumeWorkflow({ workflowId: pasted.workflowId, now: new Date().toISOString() });
		await new Promise((r) => setImmediate(r)); // let the driver's resume kickoff run
		return { broker, ...pasted };
	}

	it("after limit_resumed, with the screen still showing the limit, an idle tick does not capture it", async () => {
		const { broker, relay, id } = await resumedAfterLimit({ text: LONG_LIMIT_SCREEN });

		await relay.checkIdleActions(IDLE_MS);
		await relay.checkIdleActions(IDLE_MS);

		expect(handback(broker, id)).toEqual({ status: "accepted", handback_text: null });
		expect(limitWaitDiagnostics(broker, id).length).toBeGreaterThan(0);
	});

	it("after limit_agent_continued the real reply is captured, exactly one handback", async () => {
		const screen = { text: LONG_LIMIT_SCREEN };
		const { broker, relay, id, agent } = await resumedAfterLimit(screen);
		await relay.checkIdleActions(IDLE_MS);
		expect(handback(broker, id)).toEqual({ status: "accepted", handback_text: null });

		runEvent("limit_agent_continued", agent);
		screen.text = REAL_REPLY;
		await relay.checkIdleActions(IDLE_MS);
		await relay.checkIdleActions(IDLE_MS);
		await relay.checkIdleActions(IDLE_MS);

		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: REAL_REPLY });
		expect(broker.control.listCaptureDiagnosticsByHandoff(id).filter((d) => d.captureStatus === "ok")).toHaveLength(1);
	});

	it("a limit_resumed older than 30 minutes no longer holds the capture", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, stored, agent } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });
		const resumedAt = Date.now() - LIMIT_HALT_WINDOW_MS - 1000;
		runEvent("limit_wait", agent, resumedAt - 60_000);
		runEvent("limit_resumed", agent, resumedAt);
		runEvent("limit_nudge", agent, resumedAt + 1000);

		await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
		expect(limitWaitDiagnostics(broker, id)).toEqual([]);
	});

	it("a restart event after limit_resumed releases the hold", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, stored, agent } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });
		runEvent("limit_wait", agent);
		runEvent("limit_resumed", agent);
		appendRunEvent(RUN_ID, { at: new Date().toISOString(), type: "restart", resume: true, workflowWas: "running" });

		await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
		expect(limitWaitDiagnostics(broker, id)).toEqual([]);
	});

	it("a manual mount captures a short handback that quotes the limit wording", async () => {
		const broker = bootBroker();
		const { relay, id, stored, agent } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });
		// A run in a limit wait exists, but this mount is not part of it.
		runEvent("limit_wait", agent);

		await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

		expect(QUOTING_HANDBACK).toHaveLength(120);
		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
		expect(limitWaitDiagnostics(broker, id)).toEqual([]);
	});

	it("an auto-run mount outside a limit wait captures that same short handback", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, stored, agent } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });
		runEvent("limit_wait", agent);
		runEvent("limit_resumed", agent);
		runEvent("limit_nudge", agent);
		runEvent("limit_agent_continued", agent);

		await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
	});

	it("an auto-run mount in a limit wait for the other agent captures this agent's handback", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, stored, agent } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });
		runEvent("limit_wait", otherAgent(agent));

		await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
	});

	it("an explicit handoff reply during a limit wait is recorded", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { relay, id, workflowId, agent } = await pastedHandoff(broker, { text: LONG_LIMIT_SCREEN });
		runEvent("limit_wait", agent);
		broker.control.pauseWorkflow({ workflowId, now: new Date().toISOString() });

		const result = broker.control.replyWorkflowHandoff({
			handoffId: id,
			collabId: COLLAB,
			callerAgent: agent,
			body: REAL_REPLY,
			now: new Date().toISOString(),
		});
		await relay.checkIdleActions(IDLE_MS);

		expect(result).toEqual({ ok: true });
		expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: REAL_REPLY });
		expect(rawRow(broker, id).capture_path).toBe("reply");
	});

	describe("an unreadable or missing events file does not block capture", () => {
		it("missing", async () => {
			process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
			const broker = bootBroker();
			const { relay, id, stored } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });

			await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

			expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
		});

		it("unreadable", async () => {
			process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
			const broker = bootBroker();
			const { relay, id, stored } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });
			// A directory where the events file should be: reading it fails.
			mkdirSync(path.join(runDir(RUN_ID), "events.jsonl"), { recursive: true });

			await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

			expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
		});

		it("not a run id", async () => {
			process.env.AI_WHISPER_AUTO_RUN_ID = "../not-a-run";
			const broker = bootBroker();
			const { relay, id, stored } = await pastedHandoff(broker, { text: QUOTING_HANDBACK });

			await driveCaptureSignals(relay, QUOTING_HANDBACK, stored);

			expect(handback(broker, id)).toEqual({ status: "handed_back", handback_text: QUOTING_HANDBACK });
		});
	});
});

describe("notice-to-paste fallback during a limit hold", () => {
	it("holds the paste while the resumed agent has not continued, then pastes once it has", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { handoff } = await unfetchedPastReminder(broker);
		const id = handoff.handoffId;
		const agent = handoff.targetAgent as AutoRunAgent;
		// The host resumed the workflow at the reset time; the agent is still on its limit screen.
		runEvent("limit_wait", agent, Date.now() - 60_000);
		runEvent("limit_resumed", agent);
		const { relay, submitted, local } = makeRelay(broker, {
			currentAgent: handoff.targetAgent,
			deliveryMode: "notice",
			eventPathEnabled: true,
		});

		await relay.checkIdleActions(IDLE_MS);
		await relay.checkIdleActions(IDLE_MS);

		expect(submitted).toEqual([]);
		expect(rawRow(broker, id).delivery_path).toBe("notice");
		expect(local.filter((line) => line.includes("paste fallback held"))).toEqual([
			`[ai-whisper] ${id} paste fallback held — auto-run limit wait\r\n`,
		]);

		// The agent works again: the hold ends and the ladder pastes on the next idle tick.
		runEvent("limit_agent_continued", agent);
		await relay.checkIdleActions(IDLE_MS);

		expect(submitted).toEqual([rawRow(broker, id).request_text]);
		expect(rawRow(broker, id).delivery_path).toBe("paste");
	});

	it("pastes as before for the other agent", async () => {
		process.env.AI_WHISPER_AUTO_RUN_ID = RUN_ID;
		const broker = bootBroker();
		const { handoff } = await unfetchedPastReminder(broker);
		runEvent("limit_wait", otherAgent(handoff.targetAgent as AutoRunAgent));
		const { relay, submitted } = makeRelay(broker, {
			currentAgent: handoff.targetAgent,
			deliveryMode: "notice",
			eventPathEnabled: true,
		});

		await relay.checkIdleActions(IDLE_MS);

		expect(rawRow(broker, handoff.handoffId).delivery_path).toBe("paste");
		expect(submitted).toHaveLength(1);
	});
});
