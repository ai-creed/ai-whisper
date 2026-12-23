import { describe, expect, it } from "vitest";
import {
	branchCommitRefusal,
	branchDeleteError,
	branchGoneRefusal,
	branchHoldRefusal,
	branchLookupRefusal,
	dirtyRefusal,
	elsewhereRefusal,
	headCommitRefusal,
	headHoldRefusal,
	hostAliveRefusal,
	newerRunRefusal,
	statusExcerpt,
	uninspectableRefusal,
	intactError,
	leftoverAdvice,
	lockedRefusal,
	partialError,
	prunableRefusal,
	stateRefusal,
	symbolicBranchRefusal,
	unlistedFolderRefusal,
	withoutForceHint,
} from "../packages/cli/src/auto-run/remove-messages.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const ADVICE = [
	`1. Look at what is in /w. Files that are part of commit ${SHA} ("git ls-tree -r --name-only ${SHA}" lists them) and files git ignores would have been deleted anyway. Anything else is unaccounted work.`,
	"2. Move anything unaccounted, or anything you want to keep, out of the folder.",
	'3. Only then delete the folder, run "git worktree prune" if git still lists the worktree as prunable, and call this command again.',
].join("\n");

describe("auto-run remove messages", () => {
	it("leftover advice lists inspect, move, then delete, and names folder and commit", () => {
		const text = leftoverAdvice("/r/.worktrees/x", SHA);
		const lines = text.split("\n");
		expect(lines).toHaveLength(3);
		expect(lines[0]).toMatch(/^1\. Look at what is in \/r\/\.worktrees\/x\./);
		expect(lines[0]).toContain(`git ls-tree -r --name-only ${SHA}`);
		expect(lines[1]).toMatch(/^2\. Move anything unaccounted/);
		expect(lines[2]).toMatch(/^3\. Only then delete the folder/);
		expect(`${lines[0]}${lines[1]}`).not.toMatch(/delete the folder/);
		expect(leftoverAdvice("/w", SHA)).toBe(ADVICE);
	});

	it("the intact error keeps git's reason, drops its --force hint, and nowhere mentions deleting or pruning", () => {
		const GIT =
			"fatal: '/w' contains modified or untracked files, use --force to delete it";
		const message = intactError("/w", GIT);
		expect(message).toContain("nothing was deleted");
		expect(message).toContain(
			"git: fatal: '/w' contains modified or untracked files",
		);
		expect(message).not.toMatch(
			/\bdelete\b|deleting|--force|prune|remove the folder/i,
		);
		expect(message).toBe(
			"git worktree remove failed and nothing was deleted: worktree /w is intact.\n" +
				"git: fatal: '/w' contains modified or untracked files\n" +
				"Resolve what git reported (commit the change, move it away or discard it, as you decide), then call this command again.",
		);
	});

	it("withoutForceHint drops a line that is only a hint", () => {
		expect(
			withoutForceHint(
				"fatal: cannot remove a locked working tree;\nuse 'remove -f -f' to override or unlock first",
			),
		).toBe("fatal: cannot remove a locked working tree;");
		expect(
			withoutForceHint("error: failed to delete '/w': Permission denied"),
		).toBe("error: failed to delete '/w': Permission denied");
	});

	it("withoutForceHint cuts at a semicolon hint too", () => {
		expect(withoutForceHint("fatal: dirty; use --force to delete it")).toBe(
			"fatal: dirty",
		);
	});

	it("the unlisted-folder refusal and the partial error both end with the advice", () => {
		expect(
			unlistedFolderRefusal("/w", SHA).endsWith(leftoverAdvice("/w", SHA)),
		).toBe(true);
		expect(
			partialError("/w", "feat/x", SHA, "G").endsWith(
				leftoverAdvice("/w", SHA),
			),
		).toBe(true);
		expect(partialError("/w", "feat/x", SHA, "G")).toContain(
			"Branch feat/x still holds every commit.",
		);
	});

	it("the prunable refusal names prune and repair", () => {
		expect(prunableRefusal("/w", "/r")).toContain('"git worktree prune"');
		expect(prunableRefusal("/w", "/r")).toContain('"git worktree repair"');
	});

	it("the state refusal names the state", () => {
		expect(stateRefusal("nightly", "pair_lost")).toContain("is pair_lost");
	});

	it("every text matches the fixed wording", () => {
		expect(stateRefusal("n", "running")).toBe(
			"auto-run n is running; only a done or canceled run can be removed. Nothing was removed. End it first: whisper auto-run stop n",
		);
		expect(hostAliveRefusal("n", "done")).toBe(
			"auto-run n is done but its host is still alive. Nothing was removed. Call again once the host has exited.",
		);
		expect(symbolicBranchRefusal("b", "refs/heads/t")).toBe(
			"Branch b is a symbolic ref to refs/heads/t. Nothing was removed.",
		);
		expect(branchLookupRefusal("b", "G")).toBe(
			"Could not tell whether branch b exists. Nothing was removed.\ngit: G",
		);
		expect(branchCommitRefusal("b", "A", "H")).toBe(
			"Branch b is at A, not H. Nothing was removed.",
		);
		expect(branchHoldRefusal("b", "H", "G")).toBe(
			"Branch b is not at H, or its lock cannot be taken. Nothing was removed.\ngit: G",
		);
		expect(branchGoneRefusal("b", "/w")).toBe(
			"Branch b is gone but its worktree /w still exists. Nothing was removed.",
		);
		expect(elsewhereRefusal("b", "/o")).toBe(
			"Branch b is checked out in another worktree: /o. Nothing was removed.",
		);
		expect(prunableRefusal("/w", "/r")).toBe(
			'git lists worktree /w as prunable: its folder is missing. Nothing was removed. If you know the folder was deleted, run "git worktree prune" in /r. If it was moved, run "git worktree repair" from its new place. Then call again.',
		);
		expect(unlistedFolderRefusal("/w", SHA)).toBe(
			`/w exists but git does not list it as a worktree. Nothing was removed.\n${ADVICE}`,
		);
		expect(headHoldRefusal("/w", "b", "G")).toBe(
			"Worktree /w is not on branch b, or its HEAD cannot be held (this needs git 2.46 or later). Nothing was removed.\ngit: G",
		);
		expect(headCommitRefusal("/w", "A", "H")).toBe(
			"Worktree /w is at A, not H. Nothing was removed.",
		);
		expect(uninspectableRefusal("/w", "EACCES")).toBe(
			"/w could not be inspected, so it is not known whether anything is there. Nothing was removed. Make the path readable, then call again.\nEACCES",
		);
		expect(newerRunRefusal("n", { name: "n", runId: "ar_2" })).toBe(
			"auto-run n shares its worktree or branch with a newer run, n (ar_2), which owns them now. Nothing was removed. Remove that run first: whisper auto-run remove ar_2",
		);
		expect(lockedRefusal("/w")).toBe(
			"Worktree /w is locked with git worktree lock. Nothing was removed.",
		);
		expect(dirtyRefusal("/w", " M a.ts")).toBe(
			"Worktree /w has uncommitted changes or untracked files. Nothing was removed.\n M a.ts",
		);
		expect(partialError("/w", "b", SHA, "G")).toBe(
			`git worktree remove failed; worktree /w may be partly deleted. Branch b still holds every commit.\ngit: G\n${leftoverAdvice("/w", SHA)}`,
		);
		expect(branchDeleteError("b", "G")).toBe(
			"The worktree was removed, but deleting branch b failed: G\nThe branch and the run's record are kept. Call this command again.",
		);
	});

	it("statusExcerpt keeps a short listing whole and cuts a long or cut-off one", () => {
		expect(statusExcerpt("?? a\n?? b", false)).toBe("?? a\n?? b");
		const many = Array.from({ length: 45 }, (_, i) => `?? f${i}`);
		expect(statusExcerpt(many.join("\n"), false)).toBe(
			[...many.slice(0, 40), "... and 5 more"].join("\n"),
		);
		expect(statusExcerpt("?? a\n?? b\n?? par", true)).toBe(
			"?? a\n?? b\n... and more: the listing was too long to read whole",
		);
	});
});
