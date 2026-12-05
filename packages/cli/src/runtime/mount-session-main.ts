import { fileURLToPath } from "node:url";
import type { AgentType,  BrokerRuntime } from "@ai-whisper/broker";
import type { OverlayIO, RelayDirective } from "@ai-whisper/shared";
import {
	openDatabase,
	deleteDuoAssignment,
	deleteSessionAttachment,
	DEFAULT_LEASE_TTL_MS,
	getRecoveryState,
	listDuoAssignments,
	reapSupersededSessions,
	releaseCaptureLeaseForHolderPid,
	upsertRecoveryState,
	type DuoAssignmentRecord,
	type DuoRole,
} from "@ai-whisper/broker";
import { duoRoleFlavor, getCharacter } from "../duo/duo-table.js";
import { characterDisplayName } from "./agent-display.js";
import { getSharedSqlitePath, getStateSocketsDir, getStateLogsDir } from "./state-root.js";
import { workspaceIdFromPath } from "./workspace-id.js";
import {
	writeClaudeSettingsFile,
	codexNotifyArgs,
	writeAgyHooksFile,
	removeAgyHooksGroup,
	buildAgyHooksGroup,
	agyHooksFilePath,
	type AgyHooksScope,
	type TurnEventsEnablement,
	resolveClaudePermissionsMode,
	type ClaudePermissionsMode,
} from "./turn-events-config.js";
import { createPermissionSink } from "./permission-sink.js";
import { appendRunEvent } from "../auto-run/run-store.js";
import {
	createTurnEventListener,
	type TurnEventListener,
} from "./mount-turn-event-listener.js";
import { createLiveSessionRuntime } from "./live-session.js";
import { injectedWrite } from "./injected-input.js";
import { runCompanionAgentLoop } from "./companion-agent-loop.js";
import {
	createInteractiveSessionForTarget,
	createProviderForTarget,
	getDeliveryModeForTarget,
	parseNoticeCapMs,
	parseNoticeStrict,
} from "./providers.js";
import { createContextInjector } from "./context-injector.js";
import { createCliSessionId } from "./id-factory.js";
import { runEzioStalenessCheck } from "../ezio-staleness-check.js";
import { recordMountedSession } from "../commands/collab/mount.js";
import { createRelayPaneWriter } from "./relay-pane-writer.js";
import { createMountedTurnOwnedRelay } from "./mounted-turn-owned-relay.js";
import {
	createLocalModalConfirm,
	createLocalMultilineComposer,
	createLocalModalLineReader,
} from "./local-multiline-composer.js";
import { createAssistantTurnCapture } from "./assistant-turn-capture.js";
import { captureClipboardHandback } from "./clipboard-handback-capture.js";
import { captureHandbackText as runLeasedCapture } from "./capture-handback-text.js";
import { captureCursorHandback } from "./cursor-transcript-capture.js";
import { appendCursorCaptureLog } from "./cursor-capture-log.js";
import { makeChangeCountReader } from "./clipboard-change-count.js";
import {
	submitInjectedProviderInput,
	type CodexSubmitStrategy,
} from "./provider-submit-strategy.js";
import { createBracketedPasteDetector } from "./bracketed-paste-detector.js";
import { createRuntimeDebugLogger } from "./runtime-debug-log.js";

/**
 * Build the createRelayHandoff input for an operator-issued @@ directive in a
 * mounted session: the handoff's sender is the MOUNTED agent (`mountTarget`), the
 * target is the directive's recipient. Pure + exported so the sender contract is
 * unit-testable (the inline `onRelay` closure calls this). The `pull` directive is
 * handled earlier and never reaches here, so `directive.target` is an `AgentType`.
 *
 * `duo` (Task 4, persona carry): when present, appends exactly ONE persona line
 * to `requestText` via {@link buildDuoHandoffFragment}. Deliberately takes an
 * already-resolved `teammateCharacter` rather than reading the DB itself — the
 * caller (the `onRelay` closure) re-reads `listDuoAssignments` fresh at handoff
 * time and falls back to the mount-time snapshot on failure, keeping this
 * function pure and unit-testable without a DB.
 */
export function buildRelayHandoffInput(input: {
	mountTarget: AgentType;
	directive: { target: AgentType; instruction: string };
	collabId: string;
	now: string;
	duo?: {
		character: string;
		role: DuoRole;
		teammateCharacter: string | null;
	};
}): {
	handoffId: string;
	collabId: string;
	senderAgent: AgentType;
	targetAgent: AgentType;
	requestText: string;
	now: string;
} {
	const requestText =
		input.duo === undefined
			? input.directive.instruction
			: `${input.directive.instruction}\n${buildDuoHandoffFragment({
					character: input.duo.character,
					role: input.duo.role,
					teammateAgentType: input.directive.target,
					teammateCharacter: input.duo.teammateCharacter,
				})}`;
	return {
		handoffId: `handoff_${input.now.replace(/[^0-9]/g, "")}`,
		collabId: input.collabId,
		senderAgent: input.mountTarget,
		targetAgent: input.directive.target,
		requestText,
		now: input.now,
	};
}

/**
 * The session-start persona-carry input (Task 4), threaded onto
 * `createMountSessionRuntime` by mount.ts on the duo-enabled-with-assignment
 * path. `character`/teammate `character` are summonNames ("BATMAN"), not the
 * raw `DuoAssignmentRecord.characterName` display form ("Batman") — that raw
 * form is what the env stamps (mount.ts) use instead.
 */
export type DuoPersonaInput = {
	character: string;
	role: DuoRole;
	teammate: { agentType: AgentType; character: string | null } | null;
};

/**
 * Build the ONE per-handoff persona fragment line (Task 4). `teammateAgentType`
 * is always the handoff's actual recipient (`directive.target`) — known
 * unconditionally, unlike the session-brief's teammate (which may be entirely
 * unknown before a second agent mounts). `teammateCharacter` is `null` when
 * that agent has not claimed a duo character, rendered as the literal
 * "unassigned".
 */
export function buildDuoHandoffFragment(input: {
	character: string;
	role: DuoRole;
	teammateAgentType: AgentType;
	teammateCharacter: string | null;
}): string {
	const teammateDisplay = input.teammateCharacter ?? "unassigned";
	return `[duo] You are ${input.character} (${input.role}); teammate ${input.teammateAgentType} is ${teammateDisplay}. Character flavor in prose only; never alter code, commits, or workflow verdict labels.`;
}

/**
 * Build the ONE-TIME, ≤3-line session-start persona brief (Task 4). Pure text
 * builder — the caller (createMountSessionRuntime's `start()`) delivers it via
 * the existing injected-input machinery.
 *
 * Teammate-clause: the literal two-branch template from the design spec covers
 * "teammate known with a character" and "teammate known but characterless".
 * When `duo.teammate` is entirely `null` (no other agent has claimed a
 * character in this collab yet — the common case for the FIRST duo-enabled
 * mount), there is no agentType to report at all; that third case renders a
 * short agentType-free variant of the same "no character assigned" wording
 * rather than forcing a placeholder agentType that does not exist.
 */
export function buildDuoPersonaBrief(duo: DuoPersonaInput): string {
	const otherRole: DuoRole = duo.role === "brain" ? "body" : "brain";
	const teammateClause =
		duo.teammate === null
			? " Your teammate has no character assigned yet."
			: duo.teammate.character === null
				? ` Your teammate ${duo.teammate.agentType} has no character assigned.`
				: ` Your teammate ${duo.teammate.agentType} is ${duo.teammate.character}, the ${otherRole}.`;
	return (
		`[ai-whisper duo] For this collab session you are ${duo.character} — ${duoRoleFlavor(duo.role)}.${teammateClause}\n` +
		"Stay in character in conversational prose only — never in code, commit messages, PR text, or file contents, and never alter workflow verdict labels."
	);
}

/**
 * Wait until the provider TUI looks ready for injected input: at least one
 * provider-output chunk has arrived AND output has stayed quiet for `quietMs`.
 *
 * Input written to the pty before the provider starts reading its tty is
 * coalesced by the kernel into a single chunk together with the trailing
 * "\r" submit beat; claude's paste heuristic then renders that "\r" as a
 * literal newline instead of a submit, leaving the injected text sitting in
 * the composer waiting for a manual Enter. First-output-plus-quiet-gap is the
 * readiness proxy that makes the write and the "\r" land as separate
 * real-time reads.
 *
 * Resolves "settled" on readiness and "timeout" once `maxWaitMs` elapses
 * without it — the caller injects anyway on timeout (best-effort; a silent
 * provider must never hang the mount). Clock/sleep are injectable for tests.
 */
export async function waitForProviderOutputSettle(input: {
	getLastOutputAt: () => number | null;
	quietMs: number;
	maxWaitMs: number;
	pollMs?: number;
	now?: () => number;
	sleep?: (ms: number) => Promise<void>;
}): Promise<"settled" | "timeout"> {
	const now = input.now ?? Date.now;
	const sleep =
		input.sleep ??
		((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const pollMs = input.pollMs ?? 50;
	const deadline = now() + input.maxWaitMs;
	for (;;) {
		const lastOutputAt = input.getLastOutputAt();
		const t = now();
		if (lastOutputAt !== null && t - lastOutputAt >= input.quietMs) {
			return "settled";
		}
		if (t >= deadline) {
			return "timeout";
		}
		await sleep(Math.min(pollMs, deadline - t));
	}
}

/**
 * Pure resolver for the per-handoff teammate freshness re-read (Task 4): given
 * a fresh `listDuoAssignments` snapshot, find the summonName claimed by
 * `teammateAgentType`, or `null` when that agent has not claimed one yet.
 * Exported so the resolution logic is unit-testable without a DB; the actual
 * DB read + fallback-to-snapshot degrade lives at the `onRelay` call site
 * (mirrors the Phase 3 `duoDisabled` release hook's short-lived DB-handle
 * pattern).
 */
export function resolveTeammateCharacterFromAssignments(
	assignments: DuoAssignmentRecord[],
	teammateAgentType: AgentType,
): string | null {
	const row = assignments.find((r) => r.agentType === teammateAgentType);
	if (!row) return null;
	return getCharacter(row.duoId, row.characterId)?.summonName ?? row.characterName;
}

/**
 * Build the relay handoff chrome line (Task 5): substitutes the target's duo
 * character display name (`characterDisplayName`'s "<characterName>
 * (<agentType>)" form) when known, else falls back to the raw agentType —
 * today's exact text. Pure + exported so the substitution is unit-testable
 * without driving the `onRelay` closure end-to-end (same precedent as
 * `resolveTeammateCharacterFromAssignments` above). The caller (`onRelay`)
 * resolves `characterName` from the SAME fresh `listDuoAssignments` read
 * already performed for the persona fragment — no second DB read per handoff.
 */
export function buildHandoffChromeLine(
	target: AgentType,
	characterName: string | null,
): string {
	return `[ai-whisper] Handed turn to ${characterDisplayName(target, characterName)}.`;
}

/** Operator override for the codex submit strategy (AI_WHISPER_CODEX_SUBMIT_STRATEGY). */
function resolveCodexSubmitStrategyOverride(): CodexSubmitStrategy | undefined {
	const raw = process.env.AI_WHISPER_CODEX_SUBMIT_STRATEGY;
	if (raw === "bracketed" || raw === "keystream" || raw === "chunk") return raw;
	return undefined;
}

// Positive-integer env override, else undefined (relay applies its own default).
function resolvePositiveIntEnv(name: string): number | undefined {
	const n = Number(process.env[name] ?? "");
	return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

// Per-exec timeout for pbpaste + the changeCount helper (L1 bound).
const clipboardIoTimeoutMs =
	resolvePositiveIntEnv("AI_WHISPER_CLIPBOARD_IO_TIMEOUT_MS") ?? 8000;
// Outer watchdog deadline on the whole capture await (L3 backstop).
const captureWatchdogMs =
	resolvePositiveIntEnv("AI_WHISPER_CAPTURE_WATCHDOG_MS") ?? 20000;
// Lease TTL must stay >= the watchdog so a settling capture is never reclaimed
// mid-flight; derive it from the watchdog (never a drifting hardcoded constant),
// floored at DEFAULT_LEASE_TTL_MS.
const captureLeaseTtlMs = Math.max(
	captureWatchdogMs + 5000,
	DEFAULT_LEASE_TTL_MS,
);

// changeCount reader for the clipboard capture lease (component 6). Degrades to
// null off-darwin or when the native helper is missing, so the ownership check
// is skipped rather than blocking capture.
const readChangeCount = makeChangeCountReader({ timeoutMs: clipboardIoTimeoutMs });

// Best-effort reap of superseded `session` rows for a (collab, agent), keeping
// only the active/kept session id. Wrapped so a reaping failure is logged and
// NEVER breaks mount registration or stop/teardown (acceptance criterion 2).
// The `reap`/`logError` seams are injected in tests; production opens the
// shared DB and delegates to reapSupersededSessions.
export function safeReapSessions(input: {
	collabId: string;
	agentType: string;
	keepSessionId: string;
	reap?: (collabId: string, agentType: string, keepSessionId: string) => number;
	logError?: (err: unknown) => void;
}): void {
	const reap =
		input.reap ??
		((collabId, agentType, keepSessionId) => {
			const db = openDatabase(getSharedSqlitePath());
			try {
				return reapSupersededSessions(db, collabId, agentType, keepSessionId);
			} finally {
				db.close();
			}
		});
	try {
		reap(input.collabId, input.agentType, input.keepSessionId);
	} catch (err) {
		(input.logError ??
			((e: unknown) => {
				console.error("reapSupersededSessions failed (non-fatal)", e);
			}))(err);
	}
}

type ReapLifecycleInput = {
	collabId: string;
	agentType: string;
	keepSessionId: string;
	reap?: (collabId: string, agentType: string, keepSessionId: string) => number;
	logError?: (err: unknown) => void;
};

// The mount-registration reap path: after a NEW session becomes the active/bound
// one, drop superseded rows for this (collab, agent). Named + exported so the
// mount path's failure-isolation is unit-tested (criterion 2) — a throwing reaper
// must never propagate out of mount. `start()` is interactive and not unit-drivable,
// so this is the testable representation of the call site.
export function reapStaleSessionsOnMount(input: ReapLifecycleInput): void {
	safeReapSessions(input);
}

// The stop/teardown reap path: after the session is marked degraded, drop
// superseded rows keeping that surviving row. A throwing reaper must never
// propagate out of stop (criterion 2).
export function reapStaleSessionsOnTeardown(input: ReapLifecycleInput): void {
	safeReapSessions(input);
}

export function createMountSessionRuntime(input: {
	target: AgentType;
	ttyPath: string;
	workspaceRoot: string;
	claimId: string;
	secret: string;
	broker: BrokerRuntime;
	/**
	 * Extra args forwarded to the visible agent spawn (codex/claude). Wired
	 * into createInteractiveSessionForTarget only — createProviderForTarget
	 * (the non-visible relay/companion side) is unaffected.
	 */
	passthroughArgs?: string[];
	/**
	 * Turn-events enablement resolved by runCollabMount (flag > env > default ON).
	 * When a provider's flag is true, the interactive session is launched with the
	 * provider-specific hook injection (claude: --settings, codex: -c notify) and
	 * a socket listener is started to receive the shim's forwarded events.
	 */
	turnEventsEnablement?: TurnEventsEnablement;
	/**
	 * Set by runCollabMount to `true` when `resolveDuoEnabled` returned false
	 * (`--no-duo` / `AI_WHISPER_DUO=off`). Triggers the post-binding opt-out
	 * release: after this mount is genuinely bound (completeAttachClaim succeeds),
	 * any stale duo assignment row for this agent is deleted. Deliberately
	 * post-binding — the release is destructive with no self-heal, so a mount that
	 * dies during spawn or claim completion must leave the prior row untouched.
	 */
	duoDisabled?: boolean;
	/**
	 * Set by runCollabMount on the duo-enabled-with-assignment path (outcomes
	 * `claimed`/`existing`/`inherited` — NEVER `fallback`, mutually exclusive
	 * with `duoDisabled` by construction). Drives two persona-carry surfaces:
	 * a one-time session-start brief injected post-binding (same region as the
	 * `duoDisabled` release hook), and the per-handoff fragment appended via
	 * `buildRelayHandoffInput`.
	 */
	duo?: DuoPersonaInput;
	createProvider?: typeof createProviderForTarget;
	createInteractiveSession?: typeof createInteractiveSessionForTarget;
	createLiveSession?: typeof createLiveSessionRuntime;
	runLoop?: typeof runCompanionAgentLoop;
	createTurnRelay?: typeof createMountedTurnOwnedRelay;
	createTurnEventListener?: typeof createTurnEventListener;
	/** Environment used for permission-mode resolution (default process.env). */
	env?: NodeJS.ProcessEnv;
}) {
	return {
		async start() {
			const sessionId = createCliSessionId(input.target, new Date().toISOString());
			const provider = (input.createProvider ?? createProviderForTarget)(input.target);

			// Turn-events injection: pre-compute the shim path and provider-specific
			// hook config before spawning the interactive session so flags land in argv.
			const _eventEnabled =
				(input.target === "claude" && (input.turnEventsEnablement?.claude ?? false)) ||
				(input.target === "codex" && (input.turnEventsEnablement?.codex ?? false)) ||
				(input.target === "agy" && (input.turnEventsEnablement?.agy ?? false));
			const mountEnv = input.env ?? process.env;
			const permissionsMode: ClaudePermissionsMode =
				input.target === "claude" ? resolveClaudePermissionsMode(mountEnv) : "off";
			const permissionSink = createPermissionSink({
				autoRunId: mountEnv.AI_WHISPER_AUTO_RUN_ID || null,
				appendRunEvent,
				// The relay is created after the sink; resolved lazily at call time.
				onForegroundWaiting: (reason) => {
					void turnRelay?.escalateForPermissionPrompt(reason).catch(() => {});
				},
			});
			const denyCommandOverride = mountEnv.AI_WHISPER_TEST_CLAUDE_DENY_COMMAND || undefined;
			let _turnEventsInjection:
				| { claudeSettingsFile?: string; codexNotify?: string[] }
				| undefined;
			let _agyHooksFilePath: string | null = null;
			let _agyAdoptionMode: AgyHooksScope = "workspace";
			if (_eventEnabled || (input.target === "claude" && permissionsMode !== "off")) {
				const shimPath = fileURLToPath(new URL("../bin/turn-event-shim.js", import.meta.url));
				const socketsDir = getStateSocketsDir();
				const logsDir = getStateLogsDir();
				if (input.target === "claude") {
					const settingsFile = writeClaudeSettingsFile({
						stateRoot: getStateLogsDir().replace(/[/\\]logs$/, ""),
						workspaceId: workspaceIdFromPath(input.workspaceRoot),
						shimPath,
						socketsDir,
						logsDir,
						turnEvents: _eventEnabled,
						permissions: permissionsMode,
						...(denyCommandOverride !== undefined ? { denyCommandOverride } : {}),
					});
					_turnEventsInjection = { claudeSettingsFile: settingsFile };
				} else if (input.target === "codex") {
					_turnEventsInjection = {
						codexNotify: codexNotifyArgs({ shimPath, socketsDir, logsDir }),
					};
				} else if (input.target === "agy") {
					const scope: AgyHooksScope =
						process.env.AI_WHISPER_AGY_HOOKS_SCOPE === "global" ? "global" : "workspace";
					const filePath = agyHooksFilePath({
						scope,
						workspaceRoot: input.workspaceRoot,
					});
					writeAgyHooksFile({
						filePath,
						group: buildAgyHooksGroup({
							shimPath,
							socketsDir,
							logsDir,
							workspaceId: workspaceIdFromPath(input.workspaceRoot),
						}),
					});
					_agyHooksFilePath = filePath;
					_agyAdoptionMode = scope;
					// No argv injection for agy — hooks come from the file, not flags.
				}
			}

			const interactiveSession = (input.createInteractiveSession ?? createInteractiveSessionForTarget)({
				target: input.target,
				cwd: input.workspaceRoot,
				stdout: process.stdout,
				passthroughArgs: input.passthroughArgs ?? [],
				...(_turnEventsInjection !== undefined ? { turnEvents: _turnEventsInjection } : {}),
				// For ezio: provide a lazy overlay runner that delegates to the live
				// session runtime (assigned after this call, safe because the thunk is
				// not invoked until an operator types /resume, well after start()).
				...(input.target === "ezio"
					? { runInteractiveOverlay: (run: (io: OverlayIO) => Promise<void>) => liveSession!.runInteractiveOverlay(run) }
					: {}),
			});

			let ownerRefreshTimer: ReturnType<typeof setInterval> | null = null;
			let stopLoop = async () => {};
			let liveSessionStarted = false;
			let stopping = false;
			let closeLineReader = () => {};
			let turnEventListener: TurnEventListener | null = null;

			// liveSession is set after the collab claim resolves so collabId is available
			// for turnRelay, allowing externalInputGate to be passed directly instead of
			// via a lazy getter (spread evaluates getters once, freezing undefined at call time).
			let liveSession: ReturnType<typeof createLiveSessionRuntime> | null = null;
			let relayPaneWriter: ReturnType<typeof createRelayPaneWriter> | null = null;
			let turnRelay: ReturnType<typeof createMountedTurnOwnedRelay> | null = null;
			const relayPaneWriterProxy = {
				status(event: { content: string; now: string }) {
					relayPaneWriter?.status(event);
				},
			} as ReturnType<typeof createRelayPaneWriter>;

			const stop = async () => {
				if (stopping) return;
				stopping = true;
				if (ownerRefreshTimer !== null) {
					clearInterval(ownerRefreshTimer);
					ownerRefreshTimer = null;
				}
				closeLineReader();
				await stopLoop();
				if (liveSessionStarted && liveSession) {
					await liveSession.stop();
				}
				// Mark the session degraded before stopping the broker so status/inspect
				// correctly reflect that the mounted provider is no longer running.
				if (resolvedClaim) {
					try {
						input.broker.control.markSessionDegraded({
							sessionId: resolvedClaim.sessionId,
							now: new Date().toISOString(),
						});
					} catch {
						// Best-effort; broker may already be unreachable.
					}
					// Reap any superseded session rows for this (collab, agent) on
					// teardown, keeping the session we just degraded (the surviving
					// active row). Best-effort; never breaks stop (criterion 2).
					reapStaleSessionsOnTeardown({
						collabId: resolvedClaim.collabId,
						agentType: input.target,
						keepSessionId: resolvedClaim.sessionId,
					});
				}
				if (resolvedClaim) {
					try {
						const db = openDatabase(getSharedSqlitePath());
						try {
							deleteSessionAttachment(db, {
								collabId: resolvedClaim.collabId,
								agentType: input.target,
								attachmentKind: "mounted",
							});
							// Release any held capture lease on teardown (mirrors dead-daemon
							// handling; the startup sweep / TTL is the backstop if missed).
							releaseCaptureLeaseForHolderPid(
								db,
								resolvedClaim.collabId,
								process.pid,
							);
						} finally {
							db.close();
						}
					} catch {
						// Best-effort cleanup; the row may already be gone.
					}
				}
				if (turnEventListener) {
					try {
						await turnEventListener.close();
					} catch {
						// Best-effort; never blocks teardown.
					}
					turnEventListener = null;
				}
				if (_agyHooksFilePath) {
					try {
						removeAgyHooksGroup({ filePath: _agyHooksFilePath });
					} catch {
						// Best-effort; never blocks teardown.
					}
					_agyHooksFilePath = null;
				}
				await input.broker.stop();
			};

			// resolvedClaim is needed in stop() and onRelay; hoist declaration above stop().
			let resolvedClaim: { collabId: string; sessionId: string; agentType: string } | null = null;

			process.once("SIGINT", () => void stop().then(() => process.exit(0)));
			process.once("SIGTERM", () => void stop().then(() => process.exit(0)));

			const idleThresholdMs = Math.max(
				5_000,
				Number(process.env.AI_WHISPER_IDLE_THRESHOLD_MS ?? "") || 30_000,
			);
			let lastActivityAt = Date.now();
			// null until the FIRST provider-output chunk — distinguishes "provider
			// has not painted anything yet" from "quiet since <timestamp>" for the
			// persona-brief output-settle gate (lastActivityAt can't: it starts at
			// Date.now() before the provider even spawns).
			let lastProviderOutputAt: number | null = null;
			let agyToolInFlight = false;

			try {
				const turnCapture = createAssistantTurnCapture();
				// Per-mount learned /copy changeCount signature (one /copy advances
				// changeCount by a fixed agent-specific amount: codex 1, Claude Code 3).
				// Persists across captures so a multi-write /copy isn't mistaken for a
				// foreign write. See captureHandbackText.
				const copySignature: { delta: number | null } = { delta: null };
				// Per-mount freshness marker for the cursor transcript capture: the hash
				// of the last delivered handback, so a re-poll / tool-only turn isn't
				// re-handed back. See captureCursorHandback.
				const cursorLastDelivered: { hash: string | null } = { hash: null };
				const bracketedPaste = createBracketedPasteDetector();
				const codexStrategyOverride = resolveCodexSubmitStrategyOverride();
				const debugLog = createRuntimeDebugLogger({
					logPath: process.env.AI_WHISPER_DEBUG_INPUT_LOG ?? null,
					sessionId: process.env.AI_WHISPER_SESSION_ID ?? null,
				});
				const writeInjectedInput = (channel: string, value: string) => {
					debugLog({
						type: "programmatic-write",
						channel,
						data: value,
					});
					// Injected/relayed input goes straight to a turn — never through
					// the operator slash-command seam. See injectedWrite.
					injectedWrite(interactiveSession, value);
				};
				const submitInjectedInput = async (text: string) => {
					debugLog({
						type: "programmatic-submit",
						channel: "mounted-submit",
						data: text,
					});
					await submitInjectedProviderInput({
						target: input.target,
						text,
						writeUserInput: (value) =>
							writeInjectedInput("mounted-submit", value),
						bracketedPasteEnabled: bracketedPaste.enabled,
						strategyOverride: codexStrategyOverride,
					});
				};
				interactiveSession.onProviderOutput?.((data: string) => {
					lastActivityAt = Date.now();
					lastProviderOutputAt = Date.now();
					turnCapture.recordProviderOutput(data);
					bracketedPaste.observe(data);
				});

				const onRelay = (
					directive: RelayDirective,
					sendNow: (message: string) => void,
				): Promise<string | null> => {
					if (!resolvedClaim) {
						throw new Error("Relay not available: session claim not yet completed");
					}

						if (directive.target === "pull") {
							const injector = createContextInjector({ broker: input.broker, collabId: resolvedClaim.collabId, sessionId: resolvedClaim.sessionId });
							const activeThread = input.broker.control.listThreads(resolvedClaim.collabId).find((t) => t.active);
							if (!activeThread) {
								sendNow("[ai-whisper] No active thread to pull context from.\n");
								return Promise.resolve(null);
							}
						const result = injector.injectContext({ userInput: "", activeThreadId: activeThread.threadId });
						if (result.injected) {
							writeInjectedInput("context-inject", result.payload);
							sendNow(`\u001b[2m↳ relay context attached (${result.summary})\u001b[0m\n`);
						} else {
							sendNow("[ai-whisper] No pending relay context to inject.\n");
						}
							return Promise.resolve(null);
						}

					relayPaneWriter?.relayDirective({
						senderAgent: input.target,
						receiverAgent: directive.target,
						instruction: directive.instruction,
						now: new Date().toISOString(),
					});

					const handoffNow = new Date().toISOString();

					// Per-handoff persona fragment (Task 4): re-read the collab's duo
					// assignments fresh so a teammate that mounted AFTER this session
					// started is picked up, falling back to the mount-time `duo.teammate`
					// snapshot on any read failure. Kept out of buildRelayHandoffInput
					// (which stays pure) — the DB read happens here, at the call site,
					// mirroring the Phase 3 `duoDisabled` release hook's short-lived
					// DB-handle pattern. Never throws: a duo-carry glitch must not break
					// the handoff.
					let duoForHandoff:
						| { character: string; role: DuoRole; teammateCharacter: string | null }
						| undefined;
					// Task 5 (+review fix): the target's OWN raw characterName (display
					// form, e.g. "Batman" — not the summonName
					// resolveTeammateCharacterFromAssignments returns) for the chrome
					// line below. The read is NOT gated on this mount's own persona
					// (`input.duo`): opt-out is per mount, so an unassigned/opted-out
					// sender must still render a charactered target in chrome. One read
					// serves both chrome and the persona fragment — no second DB read.
					let targetCharacterName: string | null = null;
					let freshAssignments: ReturnType<typeof listDuoAssignments> | null = null;
					try {
						const db = openDatabase(getSharedSqlitePath());
						try {
							freshAssignments = listDuoAssignments(db, resolvedClaim.collabId);
							targetCharacterName =
								freshAssignments.find((a) => a.agentType === directive.target)
									?.characterName ?? null;
						} finally {
							db.close();
						}
					} catch {
						// freshAssignments/targetCharacterName stay null — the persona
						// fragment falls back to the mount-time snapshot and the chrome
						// falls back to the vendor name.
					}
					if (input.duo) {
						const snapshotTeammateCharacter = input.duo.teammate?.character ?? null;
						const teammateCharacter =
							freshAssignments !== null
								? resolveTeammateCharacterFromAssignments(
										freshAssignments,
										directive.target,
									)
								: snapshotTeammateCharacter;
						duoForHandoff = {
							character: input.duo.character,
							role: input.duo.role,
							teammateCharacter,
						};
					}

					input.broker.control.createRelayHandoff(
						buildRelayHandoffInput({
							mountTarget: input.target,
							// `pull` returns earlier, so this is a non-pull AgentType.
							directive: {
								target: directive.target,
								instruction: directive.instruction,
							},
							collabId: resolvedClaim.collabId,
							now: handoffNow,
							...(duoForHandoff !== undefined ? { duo: duoForHandoff } : {}),
						}),
					);

					sendNow(buildHandoffChromeLine(directive.target, targetCharacterName));

						return Promise.resolve(null);
					};

				// Mounted sessions own the terminal; process.stdin is the real tty read side.
				// The live-session runtime intercepts inline @@ relay directives from stdin.
				liveSession = (input.createLiveSession ?? createLiveSessionRuntime)({
					interactiveSession,
					stdin: process.stdin,
					stdout: process.stdout,
					relayPaneWriter: relayPaneWriterProxy,
					externalInputGate: {
						isBlocked: () => turnRelay?.getWaitingGate().isBlocked() ?? false,
						renderBlockedMessage: () =>
							turnRelay?.getWaitingGate().renderBlockedMessage() ?? "",
						onCancel: () => {
							turnRelay?.getWaitingGate().onCancel();
						},
					},
					externalInputRouter: {
						handleInput: async (text) => {
							return (await turnRelay?.handleOwnerInput(text)) ?? false;
						},
					},
					onRelay,
					onActivity: () => {
						lastActivityAt = Date.now();
					},
					// Protocol-native targets (ai-ezio) expose onTurnFinished and have no
					// PTY to buffer/echo keystrokes — line-buffer operator input so a typed
					// line submits as one turn on Enter instead of one turn per character.
					lineBufferedInput:
						typeof interactiveSession.onTurnFinished === "function",
				});

				// Protocol-native targets (ai-ezio) run a bundled snapshot of the ezio
				// TS layer; warn (non-blocking) if that snapshot is behind the user's
				// installed ezio or a newer published whisper. Returns fast.
				if (typeof interactiveSession.onTurnFinished === "function") {
					await runEzioStalenessCheck();
				}

				// Start the live session — this launches the provider in the current terminal.
				await liveSession.start();
				liveSessionStarted = true;

				// Only now consume the claim and flip the binding to "bound".
				resolvedClaim = input.broker.control.completeAttachClaim({
					claimId: input.claimId,
					secret: input.secret,
					sessionId,
					provider: provider.getIdentity(),
					capabilities: provider.getCapabilities(),
					now: new Date().toISOString(),
					bindingSource: "mounted",
				});

				// Duo opt-out release (post-binding). A `--no-duo` mount deletes any
				// stale duo assignment row for its agent type now that it is genuinely
				// bound — fires ONLY here (after completeAttachClaim), never on the
				// pre-spawn path, so a mount that dies before binding leaves the prior
				// row untouched. Best-effort: a release failure must not kill the
				// session (one [ai-whisper]-prefixed stderr line, then continue).
				if (input.duoDisabled === true) {
					try {
						const db = openDatabase(getSharedSqlitePath());
						try {
							deleteDuoAssignment(db, resolvedClaim.collabId, input.target);
						} finally {
							db.close();
						}
					} catch (err) {
						console.error(
							`[ai-whisper] duo: opt-out release failed (non-fatal): ${
								err instanceof Error ? err.message : String(err)
							}`,
						);
					}
				}

				// Duo persona brief (post-binding, ONE-TIME). Fires only on the
				// enabled-with-assignment path (mount.ts sets `duo` only for outcomes
				// claimed/existing/inherited — never fallback, never --no-duo). Same
				// post-completeAttachClaim region as the opt-out release hook above, for
				// the same reason: a mount that dies before genuine binding must not
				// have injected anything. Delivered via `submitInjectedInput` — the
				// same provider-aware write-then-submit machinery relay handoffs use
				// (`turnRelay`'s `submitUserInput`) — rather than a raw write, because
				// the brief is multi-line and a bare write without the provider-correct
				// submit strategy risks codex splitting it into two turns.
				//
				// Output-settle gate first: at this point the provider has only just
				// spawned and is not reading its tty yet, so an immediate write is
				// coalesced with the "\r" submit beat into one read (see
				// waitForProviderOutputSettle) and the brief lands unsubmitted in the
				// composer. ezio skips the gate (protocol-native submit, no tty race);
				// so does a session with no output observer (nothing to consult).
				// Best-effort throughout: the wait is capped and an injection failure
				// must never break the mount.
				if (input.duo) {
					try {
						if (
							input.target !== "ezio" &&
							typeof interactiveSession.onProviderOutput === "function"
						) {
							await waitForProviderOutputSettle({
								getLastOutputAt: () => lastProviderOutputAt,
								quietMs: Math.max(
									0,
									Number(process.env.AI_WHISPER_DUO_BRIEF_QUIET_MS ?? "") || 500,
								),
								maxWaitMs: Math.max(
									0,
									Number(process.env.AI_WHISPER_DUO_BRIEF_MAX_WAIT_MS ?? "") ||
										10_000,
								),
							});
						}
						await submitInjectedInput(buildDuoPersonaBrief(input.duo));
					} catch (err) {
						console.error(
							`[ai-whisper] duo: persona brief injection failed (non-fatal): ${
								err instanceof Error ? err.message : String(err)
							}`,
						);
					}
				}

				relayPaneWriter = createRelayPaneWriter({
					broker: input.broker,
					collabId: resolvedClaim.collabId,
				});

				// The turn-event path is enabled for THIS mount only when the rollout
				// flag/env enabled it AND the target is a PTY provider (claude/codex/agy).
				const eventPathEnabled =
					_eventEnabled &&
					(input.target === "claude" ||
						input.target === "codex" ||
						input.target === "agy");
				turnRelay = (input.createTurnRelay ?? createMountedTurnOwnedRelay)({
					broker: input.broker,
					collabId: resolvedClaim.collabId,
					currentAgent: input.target,
					// Safe even when the workspace path does not exist on disk (only
					// event-enabled / ezio mounts consume this id; production always has a
					// real workspace root). workspaceIdFromPath realpaths, which throws on
					// a missing path — degrade to "" rather than failing the mount.
					workspaceId: (() => {
						try {
							return workspaceIdFromPath(input.workspaceRoot);
						} catch {
							return "";
						}
					})(),
					eventPathEnabled,
					deliveryMode: getDeliveryModeForTarget(input.target),
					noticeStrict: parseNoticeStrict(),
					noticeCapMs: parseNoticeCapMs(),
					writeLocalMessage: (text) => interactiveSession.sendLocalMessage(text),
					writeUserInput: (text) => writeInjectedInput("mounted-inject", text),
					submitUserInput: submitInjectedInput,
					isPausedInput: () => liveSession?.isPaused() ?? false,
					onHandoffAccepted: () => {
						lastActivityAt = Date.now();
					},
					openComposer: async (args) => {
						const runComposer = async () => {
							const lineReader = createLocalModalLineReader({
								stdin: process.stdin,
								stdout: process.stdout,
							});
							closeLineReader = lineReader.close;
							const composer = createLocalMultilineComposer({
								prompt: args.prompt,
								initialValue: args.initialValue,
								writeLocalMessage: (text) => interactiveSession.sendLocalMessage(text),
								readLine: lineReader.readLine,
							});
							try {
								return await composer.run();
							} finally {
								lineReader.close();
								closeLineReader = () => {};
							}
						};
						if (liveSession?.withPausedInput) {
							return liveSession.withPausedInput(runComposer);
						}
						return runComposer();
					},
					captureHandbackText: async (
						turnText: string,
						meta?: { expectedPrompt?: string; promptDeliveredAtMs?: number },
					) => {
						if (!resolvedClaim) return null;
						// Cursor: its `/copy` is an interactive picker the relay can't drive,
						// so capture the handback by reading Cursor's session transcript
						// instead of the clipboard. No lease/changeCount — the transcript read
						// touches no shared global resource. Same CaptureHandbackResult shape.
						// The relay-supplied prompt anchors transcript selection; onTrace
						// leaves a debuggable breadcrumb of each capture decision.
						if (input.target === "cursor") {
							const claim = resolvedClaim;
							return await captureCursorHandback({
								turnText,
								lastDelivered: cursorLastDelivered,
								onTrace: (trace) =>
									appendCursorCaptureLog({ collabId: claim.collabId, ...trace }),
								...(meta?.expectedPrompt !== undefined
									? { expectedPrompt: meta.expectedPrompt }
									: {}),
								...(meta?.promptDeliveredAtMs !== undefined
									? { promptDeliveredAtMs: meta.promptDeliveredAtMs }
									: {}),
							});
						}
						const db = openDatabase(getSharedSqlitePath());
						try {
							// Serialize the /copy capture host-wide via the capture lease so
							// the pbpaste read is provably this collab's own output, and
							// detect human ⌘C interference via changeCount. Returns a
							// structured result the relay consumes (captured vs degraded).
							return await runLeasedCapture({
								db,
								collabId: resolvedClaim.collabId,
								pid: process.pid,
								turnText,
								readChangeCount,
								copySignature,
								leaseOptions: { ttlMs: captureLeaseTtlMs },
								runCapture: () =>
									captureClipboardHandback({
										triggerCopy: () => submitInjectedInput("/copy"),
										// Some provider versions show a picker after /copy (e.g. Claude
										// Code's content-type picker). Send Enter to confirm the default
										// selection if the clipboard has not changed yet after the delay.
										confirmPicker: () => {
											writeInjectedInput("mounted-submit-picker", "\r");
										},
										triggerDelayMs: 300,
										clipboardTimeoutMs: clipboardIoTimeoutMs,
									}),
							});
						} finally {
							db.close();
						}
					},
					confirmHandbackCapture: async () => {
						const runConfirm = async () => {
							const confirm = createLocalModalConfirm({
								stdin: process.stdin,
								stdout: process.stdout,
								message:
									"[ai-whisper] Response copied, Enter to hand back or Esc to cancel.",
							});
							return confirm.run();
						};
						if (liveSession?.withPausedInput) {
							return liveSession.withPausedInput(runConfirm);
						}
						return runConfirm();
					},
					prefillHandbackFromCapture: false,
					turnCapture,
					autoHandbackMaxAttempts: resolvePositiveIntEnv(
						"AI_WHISPER_AUTO_HANDBACK_MAX_ATTEMPTS",
					),
					autoHandbackRetryMs: resolvePositiveIntEnv(
						"AI_WHISPER_AUTO_HANDBACK_RETRY_MS",
					),
					captureWatchdogMs,
					// Protocol-native providers (ai-ezio) expose onTurnFinished; for them
					// the quiescence /copy auto-handback is skipped (handback comes from
					// the explicit idle event). Event-enabled claude/codex ALSO suppress it
					// by default — the turn-event path drives /copy via checkIdleActions's
					// settle → consume-armed → no-event-grace consult, falling back to /copy
					// only for indeterminate / fidelity-exhaustion / no-event cases, never a
					// positive mismatch (the no-false-handback contract). Auto-ACCEPT still runs.
					suppressQuiescenceHandback:
						typeof interactiveSession.onTurnFinished === "function" ||
						eventPathEnabled,
				});
				const mountedTurnRelay = turnRelay;

				// Turn-event listener: only for claude/codex/agy when event path is enabled.
				// Starts the unix-socket server that receives shim-forwarded payloads and
				// routes them to the relay's handleTurnEvent. No-op when eventEnabled is false.
				if (
					input.target === "claude" &&
					(eventPathEnabled || permissionsMode !== "off")
				) {
					const capturedRelay = mountedTurnRelay;
					turnEventListener = await (input.createTurnEventListener ??
						createTurnEventListener)({
						socketsDir: getStateSocketsDir(),
						workspaceId: workspaceIdFromPath(input.workspaceRoot),
						provider: "claude",
						onEvent: (e) => void capturedRelay.handleTurnEvent(e),
						routeStop: eventPathEnabled,
						permissionsMode: permissionsMode === "off" ? "signal" : permissionsMode,
						onPermission: (obs) => permissionSink(obs),
					});
				} else if (eventPathEnabled && input.target === "codex") {
					const capturedRelay = mountedTurnRelay;
					turnEventListener = await (input.createTurnEventListener ??
						createTurnEventListener)({
						socketsDir: getStateSocketsDir(),
						workspaceId: workspaceIdFromPath(input.workspaceRoot),
						provider: input.target,
						onEvent: (e) => void capturedRelay.handleTurnEvent(e),
					});
				} else if (eventPathEnabled && input.target === "agy") {
					const capturedRelay = mountedTurnRelay;
					turnEventListener = await (input.createTurnEventListener ??
						createTurnEventListener)({
						socketsDir: getStateSocketsDir(),
						workspaceId: workspaceIdFromPath(input.workspaceRoot),
						provider: "agy",
						onEvent: (e) => void capturedRelay.handleTurnEvent(e),
						onActivity: ({ toolInFlight }) => {
							lastActivityAt = Date.now();
							agyToolInFlight = toolInFlight;
						},
						agy: {
							mode: _agyAdoptionMode,
							mountCwd: input.workspaceRoot,
						},
					});
				}

				// Protocol-native handback: on the explicit turn-complete event, deliver
				// the authoritative content straight to the original sender.
				interactiveSession.onTurnFinished?.((content) => {
					void mountedTurnRelay.handbackResolvedContent(content);
				});

				// Persist ezio's turn-fidelity decisions (reject/defer/deliver) as
				// relay_turn_event_diagnostics rows so the 2026-06-10 drafting-notes
				// path leaves a queryable audit trail in the REAL mount (spec §4.3/§7).
				// Byte/PTY providers omit onFidelityDecision (their decisions flow
				// through the relay gate), so this is a no-op for claude/codex.
				interactiveSession.onFidelityDecision?.((decision) => {
					mountedTurnRelay.recordEzioFidelityDecision(decision);
				});

				// Degrade if the provider exits unexpectedly (e.g. user Ctrl+C inside the provider,
				// or provider crashes). stop() is idempotent via the `stopping` guard.
					interactiveSession.onExit(() => {
							void (async () => {
								if (resolvedClaim) {
									mountedTurnRelay.handleOwnerDisconnect();
								}
								await stop();
								process.exit(0);
						})();
					});

					ownerRefreshTimer = setInterval(() => {
						void (async () => {
							mountedTurnRelay.refreshOwnerView();
							// Pass the real idle-elapsed clock so the relay's no-event grace
							// fallback (noEventFallbackDue) can fire in production — without it
							// the suppressed /copy path would never run and a dropped event
							// would halt the workflow.
							const idleElapsedMs = Date.now() - lastActivityAt;
							if (idleElapsedMs >= idleThresholdMs && !agyToolInFlight) {
								await mountedTurnRelay.checkIdleActions(idleElapsedMs);
							}
						})();
					}, 1000);
					mountedTurnRelay.refreshOwnerView();

				// Record session_attachment(kind='mounted') in the shared DB.
				try {
					recordMountedSession({
						cwd: input.workspaceRoot,
						agentType: input.target,
						ttyPath: input.ttyPath,
						pid: process.pid,
						collabIdOverride: resolvedClaim.collabId,
					});
				} catch {
					// Best-effort; shared-DB write failures must not break mount flow.
				}

				// Reap superseded session rows for this (collab, agent), keeping the
				// just-activated session. Belt-and-suspenders with the read-path fix
				// so the dashboard never resolves a stale prior-mount row (Bug A).
				reapStaleSessionsOnMount({
					collabId: resolvedClaim.collabId,
					agentType: input.target,
					keepSessionId: resolvedClaim.sessionId,
				});

				// Clear recovery state if this was a reconnect after recovery and
				// no other sessions remain degraded.
				try {
					const collabId = resolvedClaim.collabId;
					const remainingDegraded = input.broker.control
						.listSessionBindings(collabId)
						.some((b) => {
							if (!b.activeSessionId) return false;
							const s = input.broker.control
								.listSessions(collabId)
								.find((sess) => sess.sessionId === b.activeSessionId);
							return s?.healthState !== "healthy";
						});
					if (!remainingDegraded) {
						const db = openDatabase(getSharedSqlitePath());
						try {
							const current = getRecoveryState(db, collabId);
							if (current && current.state === "recovered") {
								upsertRecoveryState(db, {
									collabId,
									state: "normal",
									idleAfterRecovery: false,
									recoveredAt: null,
								});
							}
						} finally {
							db.close();
						}
					}
				} catch {
					// Best-effort recovery latch clear.
				}

				stopLoop = await (input.runLoop ?? runCompanionAgentLoop)({
					broker: input.broker,
					collabId: resolvedClaim.collabId,
					sessionId: resolvedClaim.sessionId,
					provider,
					interactiveSession,
					relayPaneWriter,
				});
			} catch (err) {
				await stopLoop();
				if (liveSessionStarted && liveSession) {
					await liveSession.stop();
				}
				if (_agyHooksFilePath) {
					try {
						removeAgyHooksGroup({ filePath: _agyHooksFilePath });
					} catch {
						// Best-effort; never mask the original startup error.
					}
					_agyHooksFilePath = null;
				}
				await input.broker.stop();
				throw err;
			}
		},
	};
}
