import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { vi } from "vitest";
import { createMountSessionRuntime } from "../../packages/cli/src/runtime/mount-session-main.ts";
import { createMountedTurnOwnedRelay } from "../../packages/cli/src/runtime/mounted-turn-owned-relay.ts";

// Full fake relay api (all methods createMountedTurnOwnedRelay returns), so a
// test can inject `createTurnRelay` and capture the relay INPUT.
export function fakeRelayApi(): ReturnType<typeof createMountedTurnOwnedRelay> {
	return {
		getWaitingGate: () => ({
			isBlocked: () => false,
			renderBlockedMessage: () => "",
			onCancel: () => {},
		}),
		refreshOwnerView: vi.fn(),
		checkIdleActions: vi.fn(() => Promise.resolve()),
		handbackResolvedContent: vi.fn(async () => {}),
		handleTurnEvent: vi.fn(async () => {}),
		settleHeldTurnEvent: vi.fn(),
		isCopyFallbackArmed: vi.fn(() => false),
		noEventFallbackDue: vi.fn(() => false),
		acceptPendingHandoff: vi.fn(),
		amendPendingHandoff: vi.fn(),
		declinePendingHandoff: vi.fn(),
		deferPendingHandoff: vi.fn(),
		handBackTo: vi.fn(),
		handleOwnerDisconnect: vi.fn(),
		handleOwnerInput: vi.fn(async () => false),
	} as unknown as ReturnType<typeof createMountedTurnOwnedRelay>;
}

/**
 * Mounts a runtime on fake sessions and returns the input the mount hands to
 * the turn relay, the bytes written to the provider pane, and a way to emit
 * provider output. Call under vi.useFakeTimers(); call restore() when done.
 */
export async function mountWithRelaySeams(target: "claude" | "codex") {
	const prevRoot = process.env["AI_WHISPER_STATE_ROOT"];
	process.env["AI_WHISPER_STATE_ROOT"] = mkdtempSync(join(tmpdir(), "aiw-mount-paste-"));
	const workspaceRoot = mkdtempSync(join(tmpdir(), "aiw-ws-paste-"));
	const writes: string[] = [];
	let emitProviderOutput: (data: string) => void = () => {};
	let relayInput: Parameters<typeof createMountedTurnOwnedRelay>[0] | undefined;
	const runtime = createMountSessionRuntime({
		target,
		ttyPath: "/dev/ttys034",
		workspaceRoot,
		claimId: "claim_paste",
		secret: "secret_paste",
		turnEventsEnablement: { claude: false, codex: false, agy: false },
		broker: {
			control: {
				completeAttachClaim: vi.fn(() => ({
					collabId: "collab_paste",
					sessionId: "session_paste",
					agentType: target,
				})),
				listSessionBindings: () => [],
				listSessions: () => [],
				markSessionDegraded: vi.fn(),
				getRelayTurnState: () => ({
					collabId: "collab_paste",
					turnOwner: "none" as const,
					waitingAgent: null,
					unresolvedHandoffId: null,
					handoffState: "idle" as const,
					handoffAgeMs: null,
				}),
				getRelayHandoff: () => null,
			},
			stop: () => Promise.resolve(),
		} as never,
		createInteractiveSession: () => ({
			start: () => Promise.resolve(),
			stop: () => Promise.resolve(),
			writeUserInput: (data: string) => {
				writes.push(data);
			},
			sendLocalMessage: vi.fn(),
			onProviderOutput: (handler: (data: string) => void) => {
				emitProviderOutput = handler;
			},
			onExit: vi.fn(),
		}),
		createProvider: () =>
			({
				getIdentity: () => ({ providerId: target, toolFamily: target, providerVersion: "1" }),
				getCapabilities: () => ({
					supportsDirectPackets: false,
					supportsNormalization: false,
					supportsRelayInterception: false,
					supportsLocalBuffering: false,
					supportsLaunchHooks: false,
					extensions: {},
				}),
			}) as never,
		createLiveSession: () =>
			({
				start: () => Promise.resolve(),
				stop: () => Promise.resolve(),
				withPausedInput: async <T>(fn: () => Promise<T>) => fn(),
				isPaused: () => false,
			}) as never,
		runLoop: () => Promise.resolve(() => Promise.resolve()),
		createTurnRelay: (input) => {
			relayInput = input;
			return fakeRelayApi();
		},
	});
	void runtime.start();
	await vi.advanceTimersByTimeAsync(1_100);
	if (!relayInput) throw new Error("relay was never created");
	return {
		writes,
		relayInput,
		emitProviderOutput: (data: string) => emitProviderOutput(data),
		restore: () => {
			if (prevRoot === undefined) delete process.env["AI_WHISPER_STATE_ROOT"];
			else process.env["AI_WHISPER_STATE_ROOT"] = prevRoot;
		},
	};
}
