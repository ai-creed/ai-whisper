import { awaitingRestartBind, countEvents, inLimitWait } from "../../auto-run/run-state.js";
import {
	appendRunEvent,
	readRunEvents,
	resolveRun,
	type RunRecord,
} from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";

export async function runAutoRunResume(input: {
	run: string;
	message: string;
	reason?: string;
	by: "supervisor" | "operator";
	origin: string | null;
	reader: StateReader;
	isHostAlive(host: RunRecord["host"]): boolean;
	resumeWorkflow(record: RunRecord, message: string): Promise<void>;
	now(): string;
}): Promise<string> {
	const message = input.message.trim();
	if (message === "") throw new Error("--message is required.");
	const reason = (input.reason ?? "").trim();
	const supervisor = input.by === "supervisor";
	if (supervisor && reason === "") {
		throw new Error(
			"--reason is required for a judgement resume: say why this stays within the approved input (spec, brief, bug report or goal).",
		);
	}

	const record = resolveRun(input.run);
	const events = readRunEvents(record.runId);
	// The operator may override a limit wait (for example after checking the provider is free again); the
	// host sees the workflow running and ends its wait. The supervisor leaves limit waits to the host.
	const limitWait = inLimitWait(events);
	if (limitWait && supervisor) {
		throw new Error(
			`auto-run ${record.name} is waiting for a usage limit to reset; the host resumes it.`,
		);
	}
	if (awaitingRestartBind(events)) {
		throw new Error(`auto-run ${record.name} is restarting; wait for the new pair before resuming.`);
	}
	const observation = observeRun(record.runId, {
		reader: input.reader,
		nowMs: Date.parse(input.now()),
		isHostAlive: (host) => input.isHostAlive(host),
	});
	// Resuming into no pair would spend the resume on a workflow nobody answers.
	if (!observation.hostAlive) {
		throw new Error(`auto-run ${record.name} has no live pair; restart it before resuming.`);
	}
	const workflow = observation.workflow;
	if (limitWait) {
		// A limit wait pauses a running workflow, or holds one that halted on the limit.
		if (workflow?.status !== "paused" && workflow?.status !== "halted") {
			throw new Error(
				`auto-run ${record.name} is not paused or halted (workflow is ${workflow?.status ?? "not started"}).`,
			);
		}
	} else if (workflow?.status !== "halted") {
		throw new Error(
			`auto-run ${record.name} is not halted (workflow is ${workflow?.status ?? "not started"}).`,
		);
	}
	const used = countEvents(events, "judgement_resume");
	if (supervisor && used >= record.maxJudgementResumes) {
		throw new Error(
			`auto-run ${record.name} has used its ${record.maxJudgementResumes} judgement resumes. Park it for the operator.`,
		);
	}

	await input.resumeWorkflow(record, message);

	if (supervisor) {
		appendRunEvent(record.runId, {
			at: input.now(),
			type: "judgement_resume",
			haltReason: workflow.haltReason,
			reason,
			message,
			origin: input.origin,
		});
		return `Resumed auto-run ${record.name} (judgement resume ${used + 1} of ${record.maxJudgementResumes}).`;
	}
	appendRunEvent(record.runId, {
		at: input.now(),
		type: "operator_resume",
		message,
		origin: input.origin,
	});
	return `Resumed auto-run ${record.name} with the operator's decision.`;
}
