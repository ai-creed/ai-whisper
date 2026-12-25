import { renderAutoRunJson } from "../../auto-run/json-output.js";
import { workflowTypeLabel } from "../../auto-run/run-store.js";
import type { RunViewDeps } from "../../auto-run/run-view.js";
import {
	buildShow,
	type HistoryItem,
	type ShowData,
} from "../../auto-run/show.js";

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function historyText(item: HistoryItem): string {
	const detail = [
		"reason" in item ? item.reason : null,
		"message" in item ? item.message : null,
	].filter((part): part is string => !!part);
	return `  ${item.at}  ${item.kind}${detail.length > 0 ? `  ${oneLine(detail.join(" — "))}` : ""}`;
}

function renderShow({ run, agents, phases, history }: ShowData): string {
	const lines = [
		`${run.name}  ${workflowTypeLabel(run.type)}  ${run.state}  ${run.phase ?? "-"} r${run.round ?? "-"}`,
	];
	for (const agent of agents) {
		lines.push(
			`${agent.agent}  ${agent.role}  ${agent.alive ? "alive" : "not running"}  last entry ${agent.lastEntryAt ?? "-"}  last output ${agent.lastOutputAt ?? "-"}`,
		);
		if (agent.sessionLog)
			lines.push(
				`  log ${agent.sessionLog} (${agent.screen.cols}x${agent.screen.rows})`,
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
				`    ${turn.id}  ${turn.agent}${turn.round === null ? "" : ` r${turn.round}`}  ${turn.startedAt} to ${turn.endedAt ?? "now"}  ${turn.entryCount} entries${turn.summary ? `  ${oneLine(turn.summary)}` : ""}`,
			);
		}
	}
	lines.push("history:", ...history.map(historyText));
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
	if (input.turn !== undefined) throw new Error("not implemented");
	const shown = buildShow(input.run, input.deps);
	return input.json
		? renderAutoRunJson(shown, input.pretty)
		: renderShow(shown);
}
