import { renderAutoRunJson } from "../../auto-run/json-output.js";
import { workflowTypeLabel } from "../../auto-run/run-store.js";
import { readRunViews, type RunViewDeps } from "../../auto-run/run-view.js";

export function formatAge(createdAt: string, nowMs: number): string {
	const seconds = Math.max(0, Math.floor((nowMs - Date.parse(createdAt)) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

export function runAutoRunListJson(deps: RunViewDeps, pretty = false): string {
	return renderAutoRunJson({ runs: readRunViews(deps) }, pretty);
}

export function runAutoRunList(deps: RunViewDeps): string {
	const views = readRunViews(deps);
	if (views.length === 0) return "No auto-runs.";
	return views
		.map((view) => {
			const phase = view.phase ?? "-";
			const round = view.round ?? "-";
			let line = `${view.name}  ${workflowTypeLabel(view.type)}  ${view.state}  ${phase} r${round}  ${view.worktree}  ${formatAge(view.createdAt, deps.nowMs)}`;
			if (view.state === "parked" && view.reason) line += ` — ${view.reason}`;
			return line;
		})
		.join("\n");
}
