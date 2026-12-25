import { renderAutoRunJson } from "../../auto-run/json-output.js";
import { workflowTypeLabel } from "../../auto-run/run-store.js";
import type { RunView, RunViewDeps } from "../../auto-run/run-view.js";
import {
	buildShow,
	buildTurnPage,
	type HistoryItem,
	type ShowData,
	type TurnPage,
} from "../../auto-run/show.js";

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function historyText(item: HistoryItem): string {
	const detail = [
		"reason" in item ? item.reason : null,
		"message" in item ? item.message : null,
	].filter((part): part is string => !!part);
	const number = "number" in item ? ` ${item.number}` : "";
	const by = "origin" in item && item.origin !== null ? ` by ${item.origin}` : "";
	return `  ${item.at}  ${item.kind}${number}${by}${detail.length > 0 ? `  ${oneLine(detail.join(" — "))}` : ""}`;
}

function runLines(run: RunView): string[] {
	const { turn, progress, supervisor, startedBy } = run;
	const origin = (from: { origin: string | null }) => from.origin ?? "no origin";
	return [
		`${run.name}  ${workflowTypeLabel(run.type)}  ${run.state}  ${run.phase ?? "-"} r${run.round ?? "-"}`,
		`  id ${run.id}`,
		`  state since ${run.stateSince ?? "-"}`,
		`  reason ${run.reason === null ? "-" : oneLine(run.reason)}`,
		`  repository ${run.repoRoot}`,
		`  worktree ${run.worktree} (${run.worktreePresent ? "present" : "missing"})`,
		`  branch ${run.branch} from ${run.baseCommit}`,
		`  created ${run.createdAt}, started by ${startedBy ? origin(startedBy) : "-"}`,
		`  restarts ${run.restarts}, judgement resumes ${run.judgementResumes} of ${run.maxJudgementResumes}, operator resumes ${run.operatorResumes}`,
		`  last entry ${run.lastEntryAt ?? "-"}`,
		`  turn ${turn ? `${turn.agent}, ${turn.role}, round ${turn.round}, since ${turn.since}` : "-"}`,
		`  quiet ${run.quiet === null ? "unknown" : run.quiet ? "yes" : "no"}`,
		`  progress ${progress ? `${progress.done} of ${progress.total}${progress.current === null ? "" : `, now on task ${progress.current}`}` : "-"}`,
		`  supervisor ${supervisor ? `${origin(supervisor)}, since ${supervisor.since}` : "-"}`,
	];
}

function renderShow({ run, agents, phases, history }: ShowData): string {
	const lines = runLines(run);
	for (const agent of agents) {
		const exited = agent.exitedAt === null ? "" : `, exited ${agent.exitedAt}`;
		lines.push(
			`${agent.agent}  ${agent.role}  ${agent.alive ? "alive" : "not running"}${exited}  last entry ${agent.lastEntryAt ?? "-"}  last output ${agent.lastOutputAt ?? "-"}`,
			`  log ${agent.sessionLog ?? "-"} (${agent.screen.cols}x${agent.screen.rows})`,
		);
		for (const message of agent.lastMessages)
			lines.push(`  ${message.at}  ${oneLine(message.text)}`);
	}
	lines.push("phases:");
	for (const phase of phases) {
		lines.push(
			`  ${phase.name ?? "-"}  ${phase.startedAt ?? "-"} to ${phase.endedAt ?? "now"}  ${phase.outcome ?? ""}`.trimEnd(),
		);
		for (const turn of phase.turns) {
			lines.push(
				`    ${turn.id}  ${turn.agent}${turn.role === null ? "" : ` ${turn.role}`}${turn.round === null ? "" : ` r${turn.round}`}  ${turn.startedAt} to ${turn.endedAt ?? "now"}  ${turn.entryCount} entries${turn.summary ? `  ${oneLine(turn.summary)}` : ""}`,
			);
		}
	}
	lines.push("history:", ...history.map(historyText));
	return lines.join("\n");
}

function renderTurnPage({ entries, nextCursor }: TurnPage): string {
	const lines = entries.map(
		({ at, actor, kind, text }) => `${at}  ${actor}  ${kind}  ${text}`,
	);
	if (nextCursor !== null) lines.push(`older entries: --before ${nextCursor}`);
	return lines.join("\n");
}

export function runAutoRunShow(input: {
	run: string;
	json?: boolean;
	pretty?: boolean;
	turn?: string;
	before?: string;
	limit?: string;
	deps: RunViewDeps;
}): string {
	if (
		input.turn === undefined &&
		(input.limit !== undefined || input.before !== undefined)
	) {
		throw new Error("--limit and --before only work with --turn.");
	}
	if (input.turn !== undefined) {
		const { turn: turnId, before, limit } = input;
		const page = buildTurnPage(
			input.run,
			{
				turnId,
				...(before === undefined ? {} : { before }),
				// `Number` alone would accept "1e2", "0x10" and "".
				...(limit === undefined
					? {}
					: { limit: /^\d+$/.test(limit) ? Number(limit) : Number.NaN }),
			},
			input.deps,
		);
		return input.json
			? renderAutoRunJson(page, input.pretty)
			: renderTurnPage(page);
	}
	const shown = buildShow(input.run, input.deps);
	return input.json
		? renderAutoRunJson(shown, input.pretty)
		: renderShow(shown);
}
