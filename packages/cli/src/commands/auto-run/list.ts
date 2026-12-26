import { renderAutoRunJson } from "../../auto-run/json-output.js";
import { isLive, parseSinceWindow } from "../../auto-run/run-facts.js";
import { workflowTypeLabel } from "../../auto-run/run-store.js";
import { readFilteredViews, type RunView, type RunViewDeps } from "../../auto-run/run-view.js";

const TEXT_DEFAULT_SINCE = "7d";

export interface ListFlags {
	live?: boolean;
	since?: string;
}

export function formatAge(createdAt: string, nowMs: number): string {
	const seconds = Math.max(0, Math.floor((nowMs - Date.parse(createdAt)) / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	return `${Math.floor(hours / 24)}d`;
}

function liveFacts(view: RunView, nowMs: number): string {
	if (!isLive(view.state)) return "";
	let facts = "";
	if (view.progress) facts += ` · ${view.progress.done}/${view.progress.total}`;
	if (view.turn) facts += ` · ${view.turn.agent}'s turn`;
	if (view.lastEntryAt) facts += ` · last entry ${formatAge(view.lastEntryAt, nowMs)} ago`;
	if (view.quiet) facts += " · quiet";
	return facts;
}

export function runAutoRunListJson(deps: RunViewDeps, flags: ListFlags = {}, pretty = false): string {
	const filter = { live: flags.live === true, since: flags.since ?? "all" };
	const { views } = readFilteredViews(deps, {
		live: filter.live,
		sinceMs: parseSinceWindow(filter.since),
	});
	return renderAutoRunJson({ filter, runs: views }, pretty);
}

export function runAutoRunList(deps: RunViewDeps, flags: ListFlags = {}): string {
	const live = flags.live === true;
	const since = flags.since ?? (live ? "all" : TEXT_DEFAULT_SINCE);
	const { views, hidden } = readFilteredViews(deps, { live, sinceMs: parseSinceWindow(since) });
	const lines = views.map((view) => {
		const phase = view.phase ?? "-";
		const round = view.round ?? "-";
		let line = `${view.name}  ${workflowTypeLabel(view.type)}  ${view.state}  ${phase} r${round}  ${view.worktree}  ${formatAge(view.createdAt, deps.nowMs)}`;
		line += liveFacts(view, deps.nowMs);
		if (view.state === "parked" && view.reason) line += ` — ${view.reason}`;
		return line;
	});
	// What the caller's own flags leave out is expected; only the silent default needs saying.
	if (hidden > 0 && !live && flags.since === undefined) {
		lines.push(`${hidden} older ended run(s) hidden; use --since all to list them.`);
	}
	return lines.length === 0 ? "No auto-runs." : lines.join("\n");
}
