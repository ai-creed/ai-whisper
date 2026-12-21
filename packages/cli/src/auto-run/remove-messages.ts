export function leftoverAdvice(w: string, h: string): string {
	return [
		`1. Look at what is in ${w}. Files that are part of commit ${h} ("git ls-tree -r --name-only ${h}" lists them) and files git ignores would have been deleted anyway. Anything else is unaccounted work.`,
		"2. Move anything unaccounted, or anything you want to keep, out of the folder.",
		'3. Only then delete the folder, run "git worktree prune" if git still lists the worktree as prunable, and call this command again.',
	].join("\n");
}

const FORCE_HINT_MARKERS = [", use --force", "; use --force"];

export function withoutForceHint(g: string): string {
	return g
		.split("\n")
		.map((line) => {
			const cuts = FORCE_HINT_MARKERS.map((marker) =>
				line.indexOf(marker),
			).filter((at) => at >= 0);
			return cuts.length === 0 ? line : line.slice(0, Math.min(...cuts));
		})
		.filter((line) => !line.includes("--force") && !line.includes("-f -f"))
		.join("\n");
}

export function stateRefusal(n: string, state: string): string {
	return `auto-run ${n} is ${state}; only a done or canceled run can be removed. Nothing was removed. End it first: whisper auto-run stop ${n}`;
}

export function hostAliveRefusal(n: string, state: string): string {
	return `auto-run ${n} is ${state} but its host is still alive. Nothing was removed. Call again once the host has exited.`;
}

export function symbolicBranchRefusal(b: string, target: string): string {
	return `Branch ${b} is a symbolic ref to ${target}. Nothing was removed.`;
}

export function branchLookupRefusal(b: string, g: string): string {
	return `Could not tell whether branch ${b} exists. Nothing was removed.\ngit: ${g}`;
}

export function branchCommitRefusal(
	b: string,
	actual: string,
	h: string,
): string {
	return `Branch ${b} is at ${actual}, not ${h}. Nothing was removed.`;
}

export function branchHoldRefusal(b: string, h: string, g: string): string {
	return `Branch ${b} is not at ${h}, or its lock cannot be taken. Nothing was removed.\ngit: ${g}`;
}

export function branchGoneRefusal(b: string, w: string): string {
	return `Branch ${b} is gone but its worktree ${w} still exists. Nothing was removed.`;
}

export function elsewhereRefusal(b: string, other: string): string {
	return `Branch ${b} is checked out in another worktree: ${other}. Nothing was removed.`;
}

export function prunableRefusal(w: string, repoRoot: string): string {
	return `git lists worktree ${w} as prunable: its folder is missing. Nothing was removed. If you know the folder was deleted, run "git worktree prune" in ${repoRoot}. If it was moved, run "git worktree repair" from its new place. Then call again.`;
}

export function unlistedFolderRefusal(w: string, h: string): string {
	return `${w} exists but git does not list it as a worktree. Nothing was removed.\n${leftoverAdvice(w, h)}`;
}

export function uninspectableRefusal(w: string, reason: string): string {
	return `${w} could not be inspected, so it is not known whether anything is there. Nothing was removed. Make the path readable, then call again.\n${reason}`;
}

export function newerRunRefusal(
	n: string,
	other: { name: string; runId: string },
): string {
	return `auto-run ${n} shares its worktree or branch with a newer run, ${other.name} (${other.runId}), which owns them now. Nothing was removed. Remove that run first: whisper auto-run remove ${other.runId}`;
}

const STATUS_LINES_SHOWN = 40;

/** The first lines of a `git status --porcelain` listing; `cutOff` when git printed more than was read. */
export function statusExcerpt(listing: string, cutOff: boolean): string {
	const lines = listing.split("\n");
	// A listing that was cut off ends in a partial line.
	if (cutOff) lines.pop();
	if (!cutOff && lines.length <= STATUS_LINES_SHOWN) return lines.join("\n");
	const shown = lines.slice(0, STATUS_LINES_SHOWN);
	const rest = lines.length - shown.length;
	if (rest === 0 && !cutOff) return shown.join("\n");
	if (cutOff)
		shown.push("... and more: the listing was too long to read whole");
	else shown.push(`... and ${rest} more`);
	return shown.join("\n");
}

export function headHoldRefusal(w: string, b: string, g: string): string {
	return `Worktree ${w} is not on branch ${b}, or its HEAD cannot be held (this needs git 2.46 or later). Nothing was removed.\ngit: ${g}`;
}

export function headCommitRefusal(
	w: string,
	actual: string,
	h: string,
): string {
	return `Worktree ${w} is at ${actual}, not ${h}. Nothing was removed.`;
}

export function lockedRefusal(w: string): string {
	return `Worktree ${w} is locked with git worktree lock. Nothing was removed.`;
}

export function dirtyRefusal(w: string, status: string): string {
	return `Worktree ${w} has uncommitted changes or untracked files. Nothing was removed.\n${status}`;
}

export function intactError(w: string, g: string): string {
	return `git worktree remove failed and nothing was deleted: worktree ${w} is intact.\ngit: ${withoutForceHint(g)}\nResolve what git reported (commit the change, move it away or discard it, as you decide), then call this command again.`;
}

export function partialError(
	w: string,
	b: string,
	h: string,
	g: string,
): string {
	return `git worktree remove failed; worktree ${w} may be partly deleted. Branch ${b} still holds every commit.\ngit: ${g}\n${leftoverAdvice(w, h)}`;
}

export function branchDeleteError(b: string, g: string): string {
	return `The worktree was removed, but deleting branch ${b} failed: ${g}\nThe branch and the run's record are kept. Call this command again.`;
}
