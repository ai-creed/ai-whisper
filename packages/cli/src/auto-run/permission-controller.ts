import { permissionDetail } from "../runtime/permission-observation.js";
import type { HostTickContext } from "./host.js";
import { appendRunEvent, readRunEvents, type RunEvent } from "./run-store.js";

export const PERMISSION_DENIAL_LIMIT = 3;

export type PermissionHaltKind = "denials" | "waiting";
export type PermissionHaltStatus = "pending" | "done" | "failed";

export interface PermissionControllerDeps {
	runId: string;
	now(): number;
	haltForRecovery(workflowId: string, reason: string): Promise<void>;
	/** When the workflow's turn last changed (newest handoff or handback); null before the first. May throw. */
	lastTurnChangeAt(workflowId: string): string | null;
	/** Defaults to the run's `events.jsonl`. */
	readEvents?(): RunEvent[];
	/** Defaults to appending to the run's `events.jsonl`. */
	appendEvent?(event: RunEvent): void;
	log?(line: string): void;
}

export interface PermissionController {
	tick(ctx: HostTickContext): Promise<void>;
}

interface HaltPlan {
	kind: PermissionHaltKind;
	eventIndex: number;
	reason: string;
}

const stringOrNull = (value: unknown): string | null => (typeof value === "string" ? value : null);

/** `permissionDetail` for a `permission_denied` or `permission_prompt_waiting` run event. */
export function permissionEventDetail(event: RunEvent): string {
	return permissionDetail({
		kind: event.type === "permission_denied" ? "denied" : "waiting",
		tool: stringOrNull(event.tool),
		agentId: stringOrNull(event.agentId),
		subject: stringOrNull(event.subject),
		receivedAt: event.at,
	});
}

export function waitingHaltReason(event: RunEvent): string {
	return `blocked on a Claude Code permission prompt (${permissionEventDetail(event)}); the deny hook did not answer it. Answer it in the claude mount terminal, then resume.`;
}

export function denialsHaltReason(lastDenial: RunEvent): string {
	return `agent was denied ${PERMISSION_DENIAL_LIMIT} permission prompts in one turn (last: ${permissionEventDetail(lastDenial)})`;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The highest event index each kind of halt has consumed. A halt consumes its event only once its
 * latest record is `done`: a `pending` (the host died mid-halt) or `failed` halt is retried.
 */
function consumedFloors(events: RunEvent[]): Record<PermissionHaltKind, number> {
	const latest = new Map<number, { kind: unknown; status: unknown }>();
	for (const event of events) {
		if (event.type !== "permission_halt" || typeof event.eventIndex !== "number") continue;
		latest.set(event.eventIndex, { kind: event.kind, status: event.status });
	}
	const floors: Record<PermissionHaltKind, number> = { denials: -1, waiting: -1 };
	for (const [index, record] of latest) {
		if (record.status !== "done") continue;
		if (record.kind === "denials" || record.kind === "waiting") {
			floors[record.kind] = Math.max(floors[record.kind], index);
		}
	}
	return floors;
}

/**
 * Halts the workflow on a Claude permission prompt left waiting, or on repeated denials in one turn.
 * Stateless across ticks: what has already been acted on is rebuilt from the `permission_halt`
 * records in the run's events every tick, so a restarted host does not halt again on the same events.
 */
export function createPermissionController(deps: PermissionControllerDeps): PermissionController {
	const readEvents = (): RunEvent[] => deps.readEvents?.() ?? readRunEvents(deps.runId);
	const appendEvent = (event: RunEvent): void => {
		if (deps.appendEvent) deps.appendEvent(event);
		else appendRunEvent(deps.runId, event);
	};
	const log = (line: string): void => deps.log?.(line);
	let ticking = false;

	/** A failed write is logged, never thrown: the host loop must outlive a disk error. */
	const record = (plan: HaltPlan, status: PermissionHaltStatus): void => {
		try {
			appendEvent({
				at: new Date(deps.now()).toISOString(),
				type: "permission_halt",
				reason: plan.reason,
				kind: plan.kind,
				eventIndex: plan.eventIndex,
				status,
			});
		} catch (error) {
			log(`permission halt: recording the ${status} halt failed: ${errorText(error)}`);
		}
	};

	/** The halt the events call for, if any; a waiting prompt goes before denials. Throws if the turn lookup fails. */
	const planHalt = (workflowId: string, events: RunEvent[]): HaltPlan | null => {
		const floors = consumedFloors(events);

		// The latest unconsumed waiting prompt; one halt covers every prompt seen up to it.
		for (let index = events.length - 1; index > floors.waiting; index--) {
			const event = events[index]!;
			if (event.type !== "permission_prompt_waiting") continue;
			return { kind: "waiting", eventIndex: index, reason: waitingHaltReason(event) };
		}

		const candidates: number[] = [];
		for (let index = floors.denials + 1; index < events.length; index++) {
			if (events[index]!.type === "permission_denied") candidates.push(index);
		}
		if (candidates.length < PERMISSION_DENIAL_LIMIT) return null;
		const turnChangeAt = deps.lastTurnChangeAt(workflowId);
		const turnChangeMs = turnChangeAt === null ? -Infinity : Date.parse(turnChangeAt);
		const inTurn = candidates.filter((index) => Date.parse(events[index]!.at) > turnChangeMs);
		if (inTurn.length < PERMISSION_DENIAL_LIMIT) return null;
		const eventIndex = inTurn[PERMISSION_DENIAL_LIMIT - 1]!;
		return { kind: "denials", eventIndex, reason: denialsHaltReason(events[eventIndex]!) };
	};

	return {
		async tick(ctx) {
			const workflowId = ctx.record.workflowId;
			if (ticking || !workflowId || ctx.workflow?.status !== "running") return;
			ticking = true;
			try {
				let plan: HaltPlan | null;
				try {
					plan = planHalt(workflowId, readEvents());
				} catch (error) {
					log(`permission halt: reading the workflow's turn failed: ${errorText(error)}`);
					return;
				}
				if (!plan) return;
				record(plan, "pending");
				try {
					await deps.haltForRecovery(workflowId, plan.reason);
				} catch (error) {
					log(`permission halt: halting the workflow failed: ${errorText(error)}`);
					record(plan, "failed");
					return;
				}
				record(plan, "done");
			} finally {
				ticking = false;
			}
		},
	};
}
