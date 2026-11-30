import type { HostTickContext } from "./host.js";
import { LIMIT_HALT_RESUME_MESSAGE, LIMIT_HALT_WINDOW_MS } from "./limit-constants.js";
import {
	appendRunEvent,
	readRunEvents,
	runEventsStamp,
	type AutoRunAgent,
	type RunEvent,
	type RunEventType,
} from "./run-store.js";
import {
	cleanTerminalText,
	detectUsageLimit,
	RearmingLimitWatcher,
	type SeenLimit,
} from "./usage-limit.js";

export { LIMIT_HALT_RESUME_MESSAGE, LIMIT_HALT_WINDOW_MS };

export const LIMIT_RETRY_MS = 15 * 60_000;
export const LIMIT_NUDGE_AFTER_MS = 10 * 60_000;
export const LIMIT_GIVE_UP_MS = 24 * 60 * 60_000;
export const CONTINUE_LINE =
	"[ai-whisper] Your usage limit has reset. Continue the task you were working on and hand back as instructed.";
export const LIMIT_EXPIRED_REASON = "usage limit did not clear within 24 hours";

/** Events that show the pair worked between two waits; elapsed time alone (a dead host, a restart) does not. */
const PROGRESS_EVENTS: readonly RunEventType[] = [
	"workflow_started",
	"judgement_resume",
	"operator_resume",
	"limit_agent_continued",
	"limit_progress",
];
const SPAN_END_EVENTS: readonly RunEventType[] = [
	"limit_resumed",
	"limit_wait_abandoned",
	"limit_wait_expired",
];
/** Output this soon after a chunk that showed the limit is still the limit message (its reset hint, a redraw). */
const LIMIT_MESSAGE_SETTLE_MS = 2000;
const CARRY_CHARS = 200;
const NOT_RUNNING_PAUSE_ERROR = /only running workflows can be paused/;
/** Consecutive failed pause attempts, one per tick, before a wait is abandoned. */
const PAUSE_ATTEMPTS = 5;
const WHISPER_LINE_PREFIX = "[ai-whisper]";

/** True when a chunk shows something besides blank space and the mount's own `[ai-whisper]` lines. */
function showsAgentText(chunk: string): boolean {
	return cleanTerminalText(chunk)
		.split(/\r\n|\r|\n/)
		.some((line) => {
			const text = line.trim();
			return text !== "" && !text.startsWith(WHISPER_LINE_PREFIX);
		});
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The summed length of the limit waits that end the run's events with no progress between them. A
 * wait runs from `limit_wait` to the next `limit_resumed`, `limit_wait_abandoned` or
 * `limit_wait_expired`, or to `nowMs` while open. Neither a `restart` nor any length of downtime is
 * progress, so the count carries across them; only the agent's own output after a resume
 * (`limit_agent_continued`), a handback after the wait (`limit_progress`) or a
 * workflow/judgement/operator resume ends the chain. A `limit_progress` counts at its handback's own
 * time (`handbackAt`), wherever it was appended: a handback found late still ends the chain where it
 * happened, and one during a wait counts only the waiting after it.
 */
export function consecutiveLimitWaitMs(events: RunEvent[], nowMs: number): number {
	const spans: Array<{ start: number; end: number; startIndex: number; endIndex: number }> = [];
	let open: { start: number; startIndex: number } | null = null;
	for (const [index, event] of events.entries()) {
		const at = Date.parse(event.at);
		if (event.type === "limit_wait" && open === null) {
			open = { start: at, startIndex: index };
		} else if (SPAN_END_EVENTS.includes(event.type) && open !== null) {
			spans.push({ ...open, end: at, endIndex: index });
			open = null;
		}
	}
	if (open !== null) spans.push({ ...open, end: nowMs, endIndex: events.length });

	const progressBetween = (from: number, to: number): boolean =>
		events
			.slice(from + 1, to)
			.some((event) => event.type !== "limit_progress" && PROGRESS_EVENTS.includes(event.type));
	const handbacks = events
		.filter((event) => event.type === "limit_progress")
		.map((event) => Date.parse(typeof event.handbackAt === "string" ? event.handbackAt : event.at))
		.filter((ms) => !Number.isNaN(ms));

	let total = 0;
	let next: { start: number; startIndex: number } = { start: nowMs, startIndex: events.length };
	for (let i = spans.length - 1; i >= 0; i--) {
		const span = spans[i]!;
		if (progressBetween(span.endIndex, next.startIndex)) break;
		if (handbacks.some((ms) => ms > span.end && ms <= next.start)) break;
		const inside = handbacks.filter((ms) => ms > span.start && ms <= span.end);
		if (inside.length > 0) {
			total += Math.max(0, span.end - Math.max(...inside));
			break;
		}
		total += Math.max(0, span.end - span.start);
		next = span;
	}
	return total;
}

/**
 * The time after which a handback is progress the run's events do not yet show: the end of the last
 * finished wait when no progress followed it (a wait open since then does not settle it), else the
 * start of the open wait when no progress came since it began; otherwise null. Once progress is
 * recorded, nothing is pending until the next wait ends or opens.
 */
export function waitAwaitingProgressSince(events: RunEvent[]): number | null {
	let openSince: number | null = null;
	let endedAt: number | null = null;
	for (const event of events) {
		if (event.type === "limit_wait") {
			openSince ??= Date.parse(event.at);
		} else if (SPAN_END_EVENTS.includes(event.type)) {
			if (openSince !== null) endedAt = Date.parse(event.at);
			openSince = null;
		} else if (PROGRESS_EVENTS.includes(event.type)) {
			endedAt = null;
			// A wait open across this progress is settled until it ends.
			if (openSince !== null) openSince = Number.NaN;
		}
	}
	const since = endedAt ?? openSince;
	return since === null || Number.isNaN(since) ? null : since;
}

export interface LimitControllerDeps {
	runId: string;
	now(): number;
	pauseWorkflow(workflowId: string): Promise<void>;
	resumeWorkflow(workflowId: string, message?: string): Promise<void>;
	haltForRecovery(workflowId: string, reason: string): Promise<void>;
	/**
	 * When the workflow last received a handback, from the broker database; null when it has none. A
	 * handback after a finished wait is the pair's progress, whatever host was alive to see it.
	 */
	lastHandbackAt?(workflowId: string): string | null;
	/** Where a failed broker call is reported; the controller retries on a later tick. */
	log?(line: string): void;
	/** Test-only: replaces `LIMIT_NUDGE_AFTER_MS`. */
	nudgeAfterMs?: number;
	/** Test-only: the reset is taken as this long after the limit was seen, instead of the parsed time. */
	resetAfterMs?: number;
}

export interface LimitController {
	feed(agent: AutoRunAgent, chunk: string): void;
	tick(ctx: HostTickContext): Promise<void>;
}

type WorkflowWas = "running" | "paused" | "halted";

interface AgentMemory {
	watcher: RearmingLimitWatcher;
	/** The tail of the previous chunk, so a limit message split across chunks is still recognised. */
	carry: string;
	/** The last chunk that showed the limit message. */
	limitShownAt: number | null;
	/** The last output that was the agent's own and not the limit message. */
	workOutputAt: number | null;
	/** The last limit taken from the watcher; cleared once a halted resume has used it. */
	limit: SeenLimit | null;
	/** When this agent's last limit wait was resumed without a halt; a halted resume clears it. */
	resumedAt: number | null;
}

type State =
	| { kind: "idle" }
	| {
			kind: "waiting";
			agent: AutoRunAgent;
			workflowWas: WorkflowWas;
			targetMs: number;
			/** Failed attempts to pause the workflow so far; 0 once paused or not needed. */
			pauseFailures: number;
	  }
	/** After a resume, until the agent shows output of its own (`limit_agent_continued`). */
	| { kind: "watching"; agent: AutoRunAgent; resumedAt: number; mayNudge: boolean };

/**
 * Holds the workflow's clock while an agent waits out a usage limit. The providers continue by
 * themselves after a reset, so the controller pauses and resumes the workflow and normally types
 * nothing; a continue line is typed once, as a fallback, when the agent stays silent after the resume.
 */
export function createLimitController(deps: LimitControllerDeps): LimitController {
	const nudgeAfterMs = deps.nudgeAfterMs ?? LIMIT_NUDGE_AFTER_MS;
	const memory = new Map<AutoRunAgent, AgentMemory>();
	let state: State = { kind: "idle" };
	let lastStatus: string | null = null;
	/** When the current halt happened: the workflow's update time when the controller first saw it halted. */
	let haltAt: number | null = null;

	const agentMemory = (agent: AutoRunAgent): AgentMemory => {
		let found = memory.get(agent);
		if (!found) {
			found = {
				watcher: new RearmingLimitWatcher(),
				carry: "",
				limitShownAt: null,
				workOutputAt: null,
				limit: null,
				resumedAt: null,
			};
			memory.set(agent, found);
		}
		return found;
	};

	/** The pending progress boundary, kept with the events file's stamp it was read at. */
	let boundary: { stamp: string | null; since: number | null } | null = null;
	/** True while handback lookups keep failing; the streak is logged once, and its end once. */
	let lookupFailing = false;

	const event = (type: RunEventType, fields: Record<string, unknown>): void => {
		appendRunEvent(deps.runId, { at: new Date(deps.now()).toISOString(), type, ...fields });
	};

	const log = (line: string): void => {
		deps.log?.(line);
	};

	/** True when `agent` printed something other than the limit message after `sinceMs`. */
	const outputSince = (agent: AutoRunAgent, sinceMs: number): boolean => {
		const at = agentMemory(agent).workOutputAt;
		return at !== null && at > sinceMs;
	};

	const resetAtOf = (limit: SeenLimit): number | null =>
		deps.resetAfterMs !== undefined ? limit.seenAtMs + deps.resetAfterMs : limit.resetAtMs;

	/** Takes every agent's newly seen limit; returns the first, in the record's agent order. */
	const takeLimits = (ctx: HostTickContext): { agent: AutoRunAgent; limit: SeenLimit } | null => {
		let first: { agent: AutoRunAgent; limit: SeenLimit } | null = null;
		for (const agent of [ctx.record.implementer, ctx.record.reviewer]) {
			const m = agentMemory(agent);
			const limit = m.watcher.take();
			if (!limit) continue;
			m.limit = limit;
			first ??= { agent, limit };
		}
		return first;
	};

	const beginWait = async (
		workflowId: string,
		agent: AutoRunAgent,
		limit: SeenLimit,
		workflowWas: WorkflowWas,
	): Promise<void> => {
		const nowMs = deps.now();
		const resetAt = resetAtOf(limit);
		// Recorded before the pause: the event is the context a capture during the pause reads.
		event("limit_wait", {
			agent,
			detail: limit.detail,
			resetAt: resetAt === null ? null : new Date(resetAt).toISOString(),
			workflowWas,
		});
		const wait: Extract<State, { kind: "waiting" }> = {
			kind: "waiting",
			agent,
			workflowWas,
			targetMs: resetAt ?? nowMs + LIMIT_RETRY_MS,
			pauseFailures: 0,
		};
		state = wait;
		if (workflowWas === "running") await pause(workflowId, wait);
	};

	/** Pauses the workflow. A failure is retried on the next tick; the last failed attempt abandons the wait. */
	const pause = async (workflowId: string, wait: Extract<State, { kind: "waiting" }>): Promise<void> => {
		try {
			await deps.pauseWorkflow(workflowId);
			wait.pauseFailures = 0;
		} catch (error) {
			// The workflow already left running: the next tick works from its new status.
			if (NOT_RUNNING_PAUSE_ERROR.test(errorText(error))) {
				wait.pauseFailures = 0;
				return;
			}
			wait.pauseFailures++;
			log(`limit wait: pausing the workflow failed: ${errorText(error)}`);
			if (wait.pauseFailures < PAUSE_ATTEMPTS) return;
			event("limit_wait_abandoned", {
				agent: wait.agent,
				reason: `could not pause the workflow: ${errorText(error)}`,
			});
			state = { kind: "idle" };
		}
	};

	/** True when the limit was seen at or before the current halt, so it can have caused it. */
	const limitBeforeHalt = (limit: SeenLimit): boolean => haltAt !== null && limit.seenAtMs <= haltAt;

	/** The agent whose recent limit explains a halt that just arrived, if any. */
	const limitHaltAgent = (ctx: HostTickContext, nowMs: number): AutoRunAgent | null => {
		for (const agent of [ctx.record.implementer, ctx.record.reviewer]) {
			const m = agentMemory(agent);
			if (!m.limit || !limitBeforeHalt(m.limit)) continue;
			const anchor = Math.max(m.limit.seenAtMs, m.resumedAt ?? -Infinity);
			if (nowMs - anchor > LIMIT_HALT_WINDOW_MS) continue;
			if (outputSince(agent, anchor)) continue;
			return agent;
		}
		return null;
	};

	const tickWaiting = async (
		ctx: HostTickContext,
		workflowId: string,
		wait: Extract<State, { kind: "waiting" }>,
	): Promise<void> => {
		const nowMs = deps.now();
		const status = ctx.workflow!.status;
		if (consecutiveLimitWaitMs(readRunEvents(deps.runId), nowMs) >= LIMIT_GIVE_UP_MS) {
			if (status === "running" || status === "paused") {
				try {
					await deps.haltForRecovery(workflowId, LIMIT_EXPIRED_REASON);
				} catch (error) {
					log(`limit wait: halting the workflow failed: ${errorText(error)}`);
					return;
				}
			}
			event("limit_wait_expired", { agent: wait.agent, reason: LIMIT_EXPIRED_REASON });
			state = { kind: "idle" };
			return;
		}
		if (nowMs < wait.targetMs) {
			if (wait.pauseFailures === 0) return;
			if (status === "running") await pause(workflowId, wait);
			else wait.pauseFailures = 0;
			return;
		}

		const halted = status === "halted";
		// A workflow someone else paused is theirs to resume, and so is a halt that came after it.
		if (wait.workflowWas !== "paused" && (halted || status === "paused")) {
			try {
				await deps.resumeWorkflow(workflowId, halted ? LIMIT_HALT_RESUME_MESSAGE : undefined);
			} catch (error) {
				log(`limit wait: resuming the workflow failed: ${errorText(error)}`);
				return;
			}
		}
		event("limit_resumed", { agent: wait.agent });
		const m = agentMemory(wait.agent);
		if (halted) {
			// A halted resume sends a fresh handoff, which is its own prompt: nothing is typed. The limit is
			// used up, so a later halt counts as a limit halt only after a new limit message.
			m.limit = null;
			m.resumedAt = null;
		} else {
			m.resumedAt = nowMs;
		}
		// Watched either way: the mounts hold their capture until the agent shows output of its own.
		state = { kind: "watching", agent: wait.agent, resumedAt: nowMs, mayNudge: !halted };
	};

	/**
	 * Records `limit_progress` when the workflow received a handback after the last finished wait that
	 * no progress followed. This sees work done while no host watched the terminals (a restart, a wait
	 * abandoned for failed pauses); terminal output is not used, since a fresh mount's banner is not
	 * work. A failed lookup leaves the boundary pending, to be retried on a later tick, waiting or not.
	 */
	const recordHandbackProgress = (workflowId: string): void => {
		if (!deps.lastHandbackAt) return;
		// The events are read again only when the file changed (it is append-only).
		const stamp = runEventsStamp(deps.runId);
		if (boundary === null || stamp === null || boundary.stamp !== stamp) {
			boundary = { stamp, since: waitAwaitingProgressSince(readRunEvents(deps.runId)) };
		}
		const since = boundary.since;
		if (since === null) return;
		let handbackAt: string | null;
		try {
			handbackAt = deps.lastHandbackAt(workflowId);
		} catch (error) {
			if (!lookupFailing) log(`limit wait: reading the workflow's handbacks failed: ${errorText(error)}`);
			lookupFailing = true;
			return;
		}
		if (lookupFailing) log("limit wait: reading the workflow's handbacks works again");
		lookupFailing = false;
		if (handbackAt === null || !(Date.parse(handbackAt) > since)) return;
		event("limit_progress", { handbackAt });
	};

	/** Ends a watch whose agent has shown output of its own since the resume; true when it did. */
	const settleWatch = (): boolean => {
		if (state.kind !== "watching" || !outputSince(state.agent, state.resumedAt)) return false;
		event("limit_agent_continued", { agent: state.agent });
		state = { kind: "idle" };
		return true;
	};

	const tickWatching = (
		ctx: HostTickContext,
		watch: Extract<State, { kind: "watching" }>,
	): void => {
		if (!watch.mayNudge || deps.now() - watch.resumedAt < nudgeAfterMs) return;
		// The fallback is offered once; the watch goes on so the agent's answer is still recorded.
		watch.mayNudge = false;
		if (ctx.workflow!.status !== "running") return;
		const pty = ctx.ptys[watch.agent];
		pty.write(CONTINUE_LINE);
		pty.write("\r");
		event("limit_nudge", { agent: watch.agent });
	};

	return {
		feed(agent, chunk) {
			const nowMs = deps.now();
			const m = agentMemory(agent);
			m.watcher.feed(chunk, nowMs);
			const carry = detectUsageLimit(m.carry) === null ? m.carry : "";
			m.carry = chunk.slice(-CARRY_CHARS);
			if (detectUsageLimit(carry + chunk) !== null) {
				m.limitShownAt = nowMs;
			} else if (
				showsAgentText(chunk) &&
				(m.limitShownAt === null || nowMs - m.limitShownAt > LIMIT_MESSAGE_SETTLE_MS)
			) {
				m.workOutputAt = nowMs;
			}
		},

		async tick(ctx) {
			const workflowId = ctx.record.workflowId;
			const workflow = ctx.workflow;
			if (!workflowId || !workflow) return;
			const nowMs = deps.now();
			const status = workflow.status;
			const becameHalted = status === "halted" && lastStatus !== "halted";
			lastStatus = status;
			if (becameHalted) {
				const updatedAt = Date.parse(workflow.updatedAt);
				haltAt = Number.isNaN(updatedAt) ? nowMs : Math.min(updatedAt, nowMs);
			} else if (status !== "halted") {
				haltAt = null;
			}
			const seen = takeLimits(ctx);
			if (status === "done" || status === "canceled") return;

			// The boundary after the last wait is resolved before anything else, a new wait included: the
			// watched agent's own output first (it is the progress of a normal resume), then the database's
			// handbacks, retried each tick (waiting too) until one is found or progress is recorded.
			settleWatch();
			recordHandbackProgress(workflowId);

			if (state.kind === "waiting") {
				await tickWaiting(ctx, workflowId, state);
				return;
			}

			if (seen) {
				const { agent, limit } = seen;
				// A limit shown after the halt, or followed by output, did not cause it.
				if (status === "halted" && (!limitBeforeHalt(limit) || outputSince(agent, limit.seenAtMs))) {
					return;
				}
				await beginWait(workflowId, agent, limit, status);
				return;
			}

			if (becameHalted) {
				const agent = limitHaltAgent(ctx, nowMs);
				if (agent) {
					await beginWait(workflowId, agent, agentMemory(agent).limit!, "halted");
					return;
				}
			}

			if (state.kind === "watching") tickWatching(ctx, state);
		},
	};
}
