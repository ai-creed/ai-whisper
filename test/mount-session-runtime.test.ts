import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getInteractiveSessionExecArgsForTarget } from "../packages/cli/src/runtime/providers.ts";
import { createMountSessionRuntime } from "../packages/cli/src/runtime/mount-session-main.ts";
import { createMountedTurnOwnedRelay } from "../packages/cli/src/runtime/mounted-turn-owned-relay.ts";
import { createCli } from "../packages/cli/src/create-cli.ts";

// Full fake relay api (all methods createMountedTurnOwnedRelay returns), so a
// test can inject `createTurnRelay` and capture the relay INPUT.
function fakeRelayApi(): ReturnType<typeof createMountedTurnOwnedRelay> {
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

describe("mount session runtime", () => {
	it("starts the live session before completing the claim and records mounted session metadata", async () => {
		const callOrder: string[] = [];
		const completeAttachClaim = vi.fn(() => {
			callOrder.push("complete-claim");
			return {
				collabId: "collab_mount",
				sessionId: "session_codex_mount",
				agentType: "codex",
			};
		});
		const liveSession = {
			start: () => {
				callOrder.push("live-start");
				return Promise.resolve();
			},
			stop: () => Promise.resolve(),
		};
		const runtime = createMountSessionRuntime({
			target: "codex",
			ttyPath: "/dev/ttys031",
			workspaceRoot: "/tmp/workspace",
			claimId: "claim_mount_1",
			secret: "secret_mount",
			broker: {
				control: {
					completeAttachClaim,
					listSessionBindings: () => [],
					listSessions: () => [],
					markSessionDegraded: vi.fn(),
					getRelayTurnState: () => ({ collabId: "collab_mount", turnOwner: "none", waitingAgent: null, unresolvedHandoffId: null, handoffState: "idle", handoffAgeMs: null }),
					getRelayHandoff: () => null,
				},
				stop: () => Promise.resolve(),
			} as never,
			createInteractiveSession: () => ({
				start: () => Promise.resolve(),
				stop: () => Promise.resolve(),
				writeUserInput() {},
				sendLocalMessage() {},
				onExit() {},
			}),
			createLiveSession: () => liveSession as never,
			createProvider: () => ({
				getIdentity: () => ({ providerId: "codex-cli", toolFamily: "codex", providerVersion: "1.0.0" }),
				getCapabilities: () => ({
					supportsDirectPackets: true,
					supportsNormalization: false,
					supportsRelayInterception: true,
					supportsLocalBuffering: true,
					supportsLaunchHooks: false,
					extensions: {},
				}),
				getHealthState: () => "healthy" as const,
				handleWork: () => Promise.resolve({ kind: "answer" as const, content: "ok", transitionIntent: null }),
			}),
			runLoop: () => Promise.resolve(async () => {}),
		});

		await runtime.start();

		expect(callOrder).toEqual(["live-start", "complete-claim"]);
		expect(completeAttachClaim).toHaveBeenCalledWith(expect.objectContaining({ bindingSource: "mounted" }));
	});

	it("does not consume the claim when provider startup fails", async () => {
		const completeAttachClaim = vi.fn();
		const runtime = createMountSessionRuntime({
			target: "codex",
			ttyPath: "/dev/ttys031",
			workspaceRoot: "/tmp/workspace",
			claimId: "claim_mount_1",
			secret: "secret_mount",
			broker: {
				control: {
					completeAttachClaim,
				},
				stop: () => Promise.resolve(),
			} as never,
			createInteractiveSession: () => ({
				start: () => Promise.resolve(),
				stop: () => Promise.resolve(),
				writeUserInput() {},
				sendLocalMessage() {},
				onExit() {},
			}),
			createLiveSession: () => ({
				start: () => Promise.reject(new Error("provider failed to launch")),
				stop: () => Promise.resolve(),
			}) as never,
			createProvider: () => ({
				getIdentity: () => ({ providerId: "codex-cli", toolFamily: "codex", providerVersion: "1.0.0" }),
				getCapabilities: () => ({
					supportsDirectPackets: true,
					supportsNormalization: false,
					supportsRelayInterception: true,
					supportsLocalBuffering: true,
					supportsLaunchHooks: false,
					extensions: {},
				}),
				getHealthState: () => "healthy" as const,
				handleWork: () => Promise.resolve({ kind: "answer" as const, content: "ok", transitionIntent: null }),
			}),
			runLoop: () => Promise.resolve(async () => {}),
		});

		await expect(runtime.start()).rejects.toThrow("provider failed to launch");
		expect(completeAttachClaim).not.toHaveBeenCalled();
	});
});

describe("mount session runtime — degradation on exit", () => {
	it("marks session degraded in the broker when the provider exits unexpectedly", async () => {
		const completeAttachClaim = vi.fn(() => ({
			collabId: "collab_mount",
			sessionId: "session_codex_mount",
			agentType: "codex",
		}));
		const markSessionDegraded = vi.fn();

		let capturedOnExit: (() => void) | null = null;

		const processExitCalls: number[] = [];
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((code) => {
			processExitCalls.push(code as number);
			return undefined as never;
		});

		try {

			const runtime = createMountSessionRuntime({
				target: "codex",
				ttyPath: "/dev/ttys031",
				workspaceRoot: "/tmp/workspace",
				claimId: "claim_mount_1",
				secret: "secret_mount",
				broker: {
					control: {
						completeAttachClaim,
						listSessionBindings: () => [],
						listSessions: () => [],
						markSessionDegraded,
						getRelayTurnState: () => ({ collabId: "collab_mount", turnOwner: "none", waitingAgent: null, unresolvedHandoffId: null, handoffState: "idle", handoffAgeMs: null }),
						getRelayHandoff: () => null,
					},
					stop: () => Promise.resolve(),
				} as never,
				createInteractiveSession: () => ({
					start: () => Promise.resolve(),
					stop: () => Promise.resolve(),
					writeUserInput() {},
					sendLocalMessage() {},
					onExit(handler: () => void) { capturedOnExit = handler; },
				}),
				createLiveSession: () => ({ start: () => Promise.resolve(), stop: () => Promise.resolve() }) as never,
				createProvider: () => ({
					getIdentity: () => ({ providerId: "codex-cli", toolFamily: "codex", providerVersion: "1.0.0" }),
					getCapabilities: () => ({
						supportsDirectPackets: true,
						supportsNormalization: false,
						supportsRelayInterception: true,
						supportsLocalBuffering: true,
						supportsLaunchHooks: false,
						extensions: {},
					}),
					getHealthState: () => "healthy" as const,
					handleWork: () => Promise.resolve({ kind: "answer" as const, content: "ok", transitionIntent: null }),
				}),
				runLoop: () => Promise.resolve(async () => {}),
			});

			await runtime.start();
			expect(capturedOnExit).not.toBeNull();

			// Simulate provider process exit
			capturedOnExit!();
			// Allow microtasks to flush
			await new Promise<void>((resolve) => setTimeout(resolve, 0));

			expect(markSessionDegraded).toHaveBeenCalledWith(
				expect.objectContaining({ sessionId: "session_codex_mount" }),
			);
		} finally {
			exitSpy.mockRestore();
		}
	});
});

describe("mount session runtime — idle timer", () => {
	it("calls checkIdleActions when idle threshold is exceeded in the ownerRefreshTimer", async () => {
		vi.useFakeTimers();

		const checkIdleActions = vi.fn(() => Promise.resolve());
		const completeAttachClaim = vi.fn(() => ({
			collabId: "collab_idle_wire",
			sessionId: "session_idle",
			agentType: "codex",
		}));
		// Relay factory injection: return a fake relay that exposes our spy
		const createTurnRelay: typeof createMountedTurnOwnedRelay = (_relayInput) => ({
			getWaitingGate: () => ({
				isBlocked: () => false,
				renderBlockedMessage: () => "",
				onCancel: () => {},
			}),
			refreshOwnerView: vi.fn(),
			checkIdleActions,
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
			escalateForPermissionPrompt: vi.fn(async () => "no-handoff" as const),
			handleOwnerDisconnect: vi.fn(),
			handleOwnerInput: vi.fn(async () => false),
		});

		const runtime = createMountSessionRuntime({
			target: "codex",
			ttyPath: "/dev/ttys031",
			workspaceRoot: "/tmp/workspace",
			claimId: "claim_idle",
			secret: "secret_idle",
			broker: {
				control: {
					completeAttachClaim,
					listSessionBindings: () => [],
					listSessions: () => [],
					markSessionDegraded: vi.fn(),
					getRelayTurnState: () => ({
						collabId: "collab_idle_wire",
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
				writeUserInput: vi.fn(),
				sendLocalMessage: vi.fn(),
				onProviderOutput: vi.fn(),
				onExit: vi.fn(),
			}),
			createProvider: () =>
				({
					getIdentity: () => ({ providerId: "codex", toolFamily: "codex", providerVersion: "1" }),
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
			createTurnRelay,
		});

		void runtime.start();
		// Advance past the 30 000 ms default idle threshold + one timer tick
		await vi.advanceTimersByTimeAsync(31_000);

		expect(checkIdleActions).toHaveBeenCalled();

		vi.useRealTimers();
	});
});

describe("mount session runtime — turn-event production wiring", () => {
	it("event-enabled claude mount passes eventPathEnabled + suppressQuiescenceHandback to the relay and supplies idleElapsedMs", async () => {
		const prevRoot = process.env["AI_WHISPER_STATE_ROOT"];
		process.env["AI_WHISPER_STATE_ROOT"] = mkdtempSync(
			join(tmpdir(), "aiw-mount-wire-"),
		);
		const workspaceRoot = mkdtempSync(join(tmpdir(), "aiw-ws-evt-"));
		vi.useFakeTimers();
		try {
			let capturedRelayInput: Record<string, unknown> | undefined;
			const checkIdleActions = vi.fn((_idleElapsedMs?: number) =>
				Promise.resolve(),
			);
			const createTurnRelay: typeof createMountedTurnOwnedRelay = (relayInput) => {
				capturedRelayInput = relayInput as unknown as Record<string, unknown>;
				return { ...fakeRelayApi(), checkIdleActions };
			};
			const runtime = createMountSessionRuntime({
				target: "claude",
				ttyPath: "/dev/ttys032",
				workspaceRoot,
				claimId: "claim_evt",
				secret: "secret_evt",
				// Rollout enablement ON for claude — this is what production resolves
				// from the --turn-events flag / AI_WHISPER_TURN_EVENTS env.
				turnEventsEnablement: { claude: true, codex: false, agy: false },
				broker: {
					control: {
						completeAttachClaim: vi.fn(() => ({
							collabId: "collab_evt",
							sessionId: "session_evt",
							agentType: "claude",
						})),
						listSessionBindings: () => [],
						listSessions: () => [],
						markSessionDegraded: vi.fn(),
						getRelayTurnState: () => ({
							collabId: "collab_evt",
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
				// Suppression can only come from the event-path enablement, exactly
				// the bug under test.
				createInteractiveSession: () => ({
					start: () => Promise.resolve(),
					stop: () => Promise.resolve(),
					writeUserInput: vi.fn(),
					sendLocalMessage: vi.fn(),
					onProviderOutput: vi.fn(),
					onExit: vi.fn(),
				}),
				createProvider: () =>
					({
						getIdentity: () => ({
							providerId: "claude",
							toolFamily: "claude",
							providerVersion: "1",
						}),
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
				createTurnRelay,
				// Fake listener: avoid opening a real unix socket in the unit test.
				createTurnEventListener: (async () => ({
					socketPath: "/tmp/fake.sock",
					close: async () => {},
				})) as never,
			});

			void runtime.start();
			await vi.advanceTimersByTimeAsync(31_000); // past the 30s idle threshold

			// THE regression: production must enable suppression + the event path, or a
			// positive-mismatch turn could still trigger the unsuppressed /copy handback.
			expect(capturedRelayInput?.["eventPathEnabled"]).toBe(true);
			expect(capturedRelayInput?.["suppressQuiescenceHandback"]).toBe(true);
			expect(capturedRelayInput?.["workspaceId"]).toBeTruthy();
			// And the idle timer must pass a real elapsed clock (not the 0 default), so
			// the no-event grace fallback can actually fire in production.
			expect(checkIdleActions).toHaveBeenCalled();
			const elapsedArg = checkIdleActions.mock.calls[0]?.[0];
			expect(typeof elapsedArg).toBe("number");
			expect(elapsedArg).toBeGreaterThan(0);
		} finally {
			vi.useRealTimers();
			if (prevRoot === undefined) delete process.env["AI_WHISPER_STATE_ROOT"];
			else process.env["AI_WHISPER_STATE_ROOT"] = prevRoot;
		}
	});
});

describe("mount session runtime — claude permission wiring", () => {
	async function runMount(opts: {
		target: "claude" | "codex";
		turnEvents: boolean;
		env: NodeJS.ProcessEnv;
	}) {
		const prevRoot = process.env["AI_WHISPER_STATE_ROOT"];
		process.env["AI_WHISPER_STATE_ROOT"] = mkdtempSync(join(tmpdir(), "aiw-mount-perm-"));
		const workspaceRoot = mkdtempSync(join(tmpdir(), "aiw-ws-perm-"));
		vi.useFakeTimers();
		try {
			let listenerInput: Record<string, unknown> | undefined;
			let sessionInput: { turnEvents?: { claudeSettingsFile?: string } } | undefined;
			const runtime = createMountSessionRuntime({
				target: opts.target,
				ttyPath: "/dev/ttys033",
				workspaceRoot,
				claimId: "claim_perm",
				secret: "secret_perm",
				env: opts.env,
				turnEventsEnablement: {
					claude: opts.turnEvents && opts.target === "claude",
					codex: opts.turnEvents && opts.target === "codex",
					agy: false,
				},
				broker: {
					control: {
						completeAttachClaim: vi.fn(() => ({
							collabId: "collab_perm",
							sessionId: "session_perm",
							agentType: opts.target,
						})),
						listSessionBindings: () => [],
						listSessions: () => [],
						markSessionDegraded: vi.fn(),
						getRelayTurnState: () => ({
							collabId: "collab_perm",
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
				createInteractiveSession: ((i: unknown) => {
					sessionInput = i as typeof sessionInput;
					return {
						start: () => Promise.resolve(),
						stop: () => Promise.resolve(),
						writeUserInput: vi.fn(),
						sendLocalMessage: vi.fn(),
						onProviderOutput: vi.fn(),
						onExit: vi.fn(),
					};
				}) as never,
				createProvider: () =>
					({
						getIdentity: () => ({
							providerId: opts.target,
							toolFamily: opts.target,
							providerVersion: "1",
						}),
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
				createTurnRelay: () => fakeRelayApi(),
				createTurnEventListener: (async (i: unknown) => {
					listenerInput = i as Record<string, unknown>;
					return { socketPath: "/tmp/fake.sock", close: async () => {} };
				}) as never,
			});
			void runtime.start();
			await vi.advanceTimersByTimeAsync(1_000);
			const file = sessionInput?.turnEvents?.claudeSettingsFile;
			const settings = file
				? (JSON.parse(readFileSync(file, "utf8")) as { hooks: Record<string, unknown> })
				: undefined;
			return {
				listenerInput,
				settingsFile: file,
				settings,
				sessionTurnEvents: sessionInput?.turnEvents,
			};
		} finally {
			vi.useRealTimers();
			if (prevRoot === undefined) delete process.env["AI_WHISPER_STATE_ROOT"];
			else process.env["AI_WHISPER_STATE_ROOT"] = prevRoot;
		}
	}

	it("claude, turn events off, auto-run: deny listener without Stop routing and a permission-only settings file", async () => {
		const r = await runMount({
			target: "claude",
			turnEvents: false,
			env: { AI_WHISPER_AUTO_RUN_ID: "run1" },
		});
		expect(r.listenerInput?.["routeStop"]).toBe(false);
		expect(r.listenerInput?.["permissionsMode"]).toBe("deny");
		expect(r.settingsFile).toBeTruthy();
		// The mount hands turnEvents to the session factory, which builds argv from it.
		expect(getInteractiveSessionExecArgsForTarget("claude", r.sessionTurnEvents)).toEqual(
			expect.arrayContaining(["--settings", r.settingsFile!]),
		);
		expect(Object.keys(r.settings!.hooks).sort()).toEqual(
			["Notification", "PermissionRequest"],
		);
	});

	it("claude, turn events on, no run id: signal listener that routes Stop", async () => {
		const r = await runMount({ target: "claude", turnEvents: true, env: {} });
		expect(r.listenerInput?.["routeStop"]).toBe(true);
		expect(r.listenerInput?.["permissionsMode"]).toBe("signal");
		expect(r.settings!.hooks["Stop"]).toBeDefined();
		expect(r.settings!.hooks["PermissionRequest"]).toBeDefined();
	});

	it("codex: listener options carry no permissionsMode", async () => {
		const r = await runMount({
			target: "codex",
			turnEvents: true,
			env: { AI_WHISPER_AUTO_RUN_ID: "run1" },
		});
		expect(r.listenerInput).toBeDefined();
		expect(r.listenerInput).not.toHaveProperty("permissionsMode");
	});
});

describe("mount session runtime — notice-path relay options", () => {
	async function relayInputFor(
		target: "claude",
		env: Record<string, string | undefined>,
	): Promise<Record<string, unknown> | undefined> {
		const saved: Record<string, string | undefined> = {};
		for (const [key, value] of Object.entries(env)) {
			saved[key] = process.env[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
		const prevRoot = process.env["AI_WHISPER_STATE_ROOT"];
		process.env["AI_WHISPER_STATE_ROOT"] = mkdtempSync(join(tmpdir(), "aiw-mount-notice-"));
		const workspaceRoot = mkdtempSync(join(tmpdir(), "aiw-ws-notice-"));
		vi.useFakeTimers();
		try {
			let capturedRelayInput: Record<string, unknown> | undefined;
			const createTurnRelay: typeof createMountedTurnOwnedRelay = (relayInput) => {
				capturedRelayInput = relayInput as unknown as Record<string, unknown>;
				return fakeRelayApi();
			};
			const runtime = createMountSessionRuntime({
				target,
				ttyPath: "/dev/ttys033",
				workspaceRoot,
				claimId: "claim_notice",
				secret: "secret_notice",
				broker: {
					control: {
						completeAttachClaim: vi.fn(() => ({
							collabId: "collab_notice",
							sessionId: "session_notice",
							agentType: target,
						})),
						listSessionBindings: () => [],
						listSessions: () => [],
						markSessionDegraded: vi.fn(),
						getRelayTurnState: () => ({
							collabId: "collab_notice",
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
					writeUserInput: vi.fn(),
					sendLocalMessage: vi.fn(),
					onProviderOutput: vi.fn(),
					onExit: vi.fn(),
				}),
				createProvider: () =>
					({
						getIdentity: () => ({
							providerId: target,
							toolFamily: target,
							providerVersion: "1",
						}),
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
				createTurnRelay,
			});
			void runtime.start();
			await vi.advanceTimersByTimeAsync(1_000);
			return capturedRelayInput;
		} finally {
			vi.useRealTimers();
			if (prevRoot === undefined) delete process.env["AI_WHISPER_STATE_ROOT"];
			else process.env["AI_WHISPER_STATE_ROOT"] = prevRoot;
			for (const [key, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	}

	it("forwards deliveryMode, noticeStrict and noticeCapMs from the environment", async () => {
		const relayInput = await relayInputFor("claude", {
			AI_WHISPER_NOTICE_PATH: "off",
			AI_WHISPER_NOTICE_STRICT: "1",
			AI_WHISPER_NOTICE_IDLE_CAP_MS: "120000",
		});
		expect(relayInput?.["deliveryMode"]).toBe("paste");
		expect(relayInput?.["noticeStrict"]).toBe(true);
		expect(relayInput?.["noticeCapMs"]).toBe(120_000);
	});

	it("defaults: notice for claude, not strict, 15 min cap", async () => {
		const unset = {
			AI_WHISPER_NOTICE_PATH: undefined,
			AI_WHISPER_NOTICE_STRICT: undefined,
			AI_WHISPER_NOTICE_IDLE_CAP_MS: undefined,
		};
		const claude = await relayInputFor("claude", unset);
		expect(claude?.["deliveryMode"]).toBe("notice");
		expect(claude?.["noticeStrict"]).toBe(false);
		expect(claude?.["noticeCapMs"]).toBe(900_000);
	});
});

describe("cli mount wiring", () => {
	it("registers the collab mount command", () => {
		const collab = createCli().commands.find((command) => command.name() === "collab");
		expect(collab?.commands.map((command) => command.name())).toContain("mount");
	});
});

// Issue #3: request text reaches a claude pane framed as a bracketed paste once
// claude has advertised paste mode, on both relay write seams.
describe("mount session runtime — claude paste framing wiring", () => {
	async function mountWithRelaySeams(target: "claude" | "codex") {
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

	const request = ["You are the implementer.", "x".repeat(2400), "--- end operator control ---"].join("\n");

	it("submits a request framed once claude advertises paste mode (toggle split across chunks)", async () => {
		vi.useFakeTimers();
		const mount = await mountWithRelaySeams("claude");
		try {
			mount.emitProviderOutput("chrome\x1b[?200");
			mount.emitProviderOutput("4h");
			const submitted = mount.relayInput.submitUserInput?.(request);
			await vi.advanceTimersByTimeAsync(200);
			await submitted;
			expect(mount.writes).toEqual([`\x1b[200~${request}\x1b[201~`, "\r"]);
		} finally {
			vi.useRealTimers();
			mount.restore();
		}
	});

	it("writes an operator-amended request framed and WITHOUT a submit", async () => {
		vi.useFakeTimers();
		const mount = await mountWithRelaySeams("claude");
		try {
			mount.emitProviderOutput("\x1b[?2004h");
			mount.relayInput.writeUserInput(request);
			await vi.advanceTimersByTimeAsync(200);
			expect(mount.writes).toEqual([`\x1b[200~${request}\x1b[201~`]);
		} finally {
			vi.useRealTimers();
			mount.restore();
		}
	});

	it("falls back to raw writes before claude has advertised paste mode", async () => {
		vi.useFakeTimers();
		const mount = await mountWithRelaySeams("claude");
		try {
			mount.relayInput.writeUserInput("amended");
			const submitted = mount.relayInput.submitUserInput?.(request);
			await vi.advanceTimersByTimeAsync(200);
			await submitted;
			expect(mount.writes).toEqual(["amended", request, "\r"]);
		} finally {
			vi.useRealTimers();
			mount.restore();
		}
	});

	it("leaves a codex mount's unsubmitted write unframed", async () => {
		vi.useFakeTimers();
		const mount = await mountWithRelaySeams("codex");
		try {
			mount.emitProviderOutput("\x1b[?2004h");
			mount.relayInput.writeUserInput(request);
			await vi.advanceTimersByTimeAsync(200);
			expect(mount.writes).toEqual([request]);
		} finally {
			vi.useRealTimers();
			mount.restore();
		}
	});
});
