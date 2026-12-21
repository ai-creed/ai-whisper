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
	intactError,
	lockedRefusal,
	partialError,
	prunableRefusal,
	newerRunRefusal,
	stateRefusal,
	statusExcerpt,
	symbolicBranchRefusal,
	uninspectableRefusal,
	unlistedFolderRefusal,
} from "../../auto-run/remove-messages.js";
import {
	createRemoveGit,
	readBranchState,
	readWorktreeState,
	resolveThroughLinks,
	type GitResult,
	type RefHold,
	type RemoveGit,
	type WorktreeState,
} from "../../auto-run/remove-git.js";
import { renderAutoRunJson } from "../../auto-run/json-output.js";
import { deriveRunState } from "../../auto-run/run-state.js";
import {
	listRunRecords,
	removeRunDir,
	resolveRun,
	type RunRecord,
} from "../../auto-run/run-store.js";
import type { StateReader } from "../../auto-run/state-reader.js";
import { observeRun } from "../../auto-run/wait.js";

export type RemoveResult =
	| {
			outcome: "removed";
			id: string;
			name: string;
			worktree: string;
			branch: string;
	  }
	| { outcome: "refused"; reason: string };

const COMMIT_ID = /^[0-9a-f]{40}$|^[0-9a-f]{64}$/;

function output(result: GitResult): string {
	return (
		result.stdout.trim() ||
		result.stderr.trim() ||
		`git exited ${result.status}`
	);
}

function unclearRefusal(
	state: Exclude<WorktreeState, { kind: "present" | "gone" }>,
	run: RunRecord,
	h: string,
): string {
	if (state.why === "elsewhere")
		return elsewhereRefusal(run.branch, state.otherPath);
	if (state.why === "prunable")
		return prunableRefusal(run.worktree, run.repoRoot);
	if (state.why === "uninspectable")
		return uninspectableRefusal(run.worktree, state.text);
	return unlistedFolderRefusal(run.worktree, h);
}

function samePath(a: string, b: string): boolean {
	return resolveThroughLinks(a) === resolveThroughLinks(b);
}

/**
 * A finished run's worktree and branch can be cleaned up by hand and its name started again,
 * so two records can name the same path and branch. The newest one owns them.
 */
function newerRunOnSameResources(record: RunRecord): RunRecord | null {
	for (const other of listRunRecords()) {
		if (other.runId === record.runId) continue;
		if (!samePath(other.repoRoot, record.repoRoot)) continue;
		const shares =
			other.branch === record.branch ||
			samePath(other.worktree, record.worktree);
		if (!shares) continue;
		const newer =
			other.createdAt > record.createdAt ||
			(other.createdAt === record.createdAt && other.runId > record.runId);
		if (newer) return other;
	}
	return null;
}

export async function runAutoRunRemove(input: {
	run: string;
	expectHead: string;
	reader: StateReader;
	nowMs: number;
	isHostAlive(host: RunRecord["host"]): boolean;
	git?: RemoveGit;
	/** Test seam: called after the checks of step 4 passed, before `git worktree remove`. */
	beforeWorktreeRemove?: () => void | Promise<void>;
}): Promise<RemoveResult> {
	const h = input.expectHead.toLowerCase();
	if (!COMMIT_ID.test(h)) {
		throw new Error(
			"--expect-head must be a full commit id (40 or 64 hex characters).",
		);
	}
	let record: RunRecord;
	try {
		record = resolveRun(input.run);
	} catch (error) {
		return {
			outcome: "refused",
			reason: `${error instanceof Error ? error.message : String(error)}.`,
		};
	}
	const git = input.git ?? createRemoveGit();
	const { repoRoot, worktree, branch } = record;
	const ref = `refs/heads/${branch}`;

	const observation = observeRun(record.runId, input);
	const state = deriveRunState(observation);
	if (state !== "done" && state !== "canceled") {
		return { outcome: "refused", reason: stateRefusal(record.name, state) };
	}
	if (observation.hostAlive) {
		return { outcome: "refused", reason: hostAliveRefusal(record.name, state) };
	}

	let branchHold: RefHold | null = null;
	let headHold: RefHold | null = null;
	const abortAll = async (): Promise<void> => {
		const head = headHold;
		const branchOnly = branchHold;
		headHold = null;
		branchHold = null;
		if (head) await head.abort();
		if (branchOnly) await branchOnly.abort();
	};
	const refuse = async (reason: string): Promise<RemoveResult> => {
		await abortAll();
		return { outcome: "refused", reason };
	};
	const symbolicNow = () => git.run(repoRoot, ["symbolic-ref", "-q", ref]);

	try {
		const branchState = readBranchState(git, repoRoot, branch);
		if (branchState.kind === "symbolic") {
			return await refuse(symbolicBranchRefusal(branch, branchState.target));
		}
		if (branchState.kind === "unknown") {
			return await refuse(branchLookupRefusal(branch, branchState.text));
		}
		const branchPresent = branchState.kind === "present";
		if (branchPresent) {
			const prepared = await git.prepareHold(repoRoot, [
				"option no-deref",
				`delete ${ref} ${h}`,
			]);
			if (!prepared.ok)
				return await refuse(branchHoldRefusal(branch, h, prepared.message));
			branchHold = prepared.hold;
			const again = symbolicNow();
			if (again.status === 0) {
				return await refuse(symbolicBranchRefusal(branch, again.stdout.trim()));
			}
			if (again.status !== 1) {
				return await refuse(branchLookupRefusal(branch, output(again)));
			}
			const atRef = git.run(repoRoot, ["rev-parse", "--verify", ref]);
			if (atRef.status !== 0 || atRef.stdout.trim() !== h) {
				return await refuse(
					branchCommitRefusal(
						branch,
						atRef.status === 0 ? atRef.stdout.trim() : output(atRef),
						h,
					),
				);
			}
		}

		// Asked under the branch hold: while it is held no new run can take this branch.
		const owner = newerRunOnSameResources(record);
		if (owner) return await refuse(newerRunRefusal(record.name, owner));

		const worktreeState = readWorktreeState(git, record);
		if (worktreeState.kind === "unclear") {
			return await refuse(unclearRefusal(worktreeState, record, h));
		}
		const worktreePresent = worktreeState.kind === "present";
		if (worktreePresent && !branchPresent) {
			return await refuse(branchGoneRefusal(branch, worktree));
		}

		if (worktreePresent) {
			const prepared = await git.prepareHold(worktree, [
				"option no-deref",
				`symref-verify HEAD ${ref}`,
			]);
			if (!prepared.ok)
				return await refuse(
					headHoldRefusal(worktree, branch, prepared.message),
				);
			headHold = prepared.hold;

			const headRef = git.run(worktree, ["symbolic-ref", "-q", "HEAD"]);
			if (headRef.status !== 0 || headRef.stdout.trim() !== ref) {
				return await refuse(headHoldRefusal(worktree, branch, output(headRef)));
			}
			const headCommit = git.run(worktree, ["rev-parse", "--verify", "HEAD"]);
			if (headCommit.status !== 0 || headCommit.stdout.trim() !== h) {
				return await refuse(headCommitRefusal(worktree, output(headCommit), h));
			}
			const recheck = readWorktreeState(git, record);
			if (recheck.kind === "unclear")
				return await refuse(unclearRefusal(recheck, record, h));
			if (recheck.kind === "gone") {
				return await refuse(
					`Worktree ${worktree} is no longer listed by git. Nothing was removed.`,
				);
			}
			if (recheck.locked) return await refuse(lockedRefusal(worktree));
			const status = git.run(worktree, [
				"status",
				"--porcelain",
				"--untracked-files=all",
				"--ignore-submodules=none",
			]);
			// Any listed path means work is present, whether or not git got to finish the listing.
			if (status.stdout !== "") {
				return await refuse(
					dirtyRefusal(
						worktree,
						statusExcerpt(status.stdout.trimEnd(), status.truncated === true),
					),
				);
			}
			if (status.status !== 0)
				return await refuse(dirtyRefusal(worktree, output(status)));

			await input.beforeWorktreeRemove?.();

			const removal = git.run(repoRoot, [
				"-c",
				"status.showUntrackedFiles=all",
				"worktree",
				"remove",
				worktree,
			]);
			if (removal.status !== 0) {
				const text = removal.stderr.trim() || removal.stdout.trim();
				await abortAll();
				let intact = false;
				try {
					const after = readWorktreeState(git, record);
					intact = after.kind === "present";
				} catch {
					intact = false;
				}
				throw new Error(
					intact
						? intactError(worktree, text)
						: partialError(worktree, branch, h, text),
				);
			}
		}

		if (headHold) {
			const finished = headHold;
			headHold = null;
			await finished.abort();
		}
		if (branchHold) {
			const finished: RefHold = branchHold;
			branchHold = null;
			const committed = await finished.commit();
			if (!committed.ok)
				throw new Error(branchDeleteError(branch, committed.message));
		}
	} catch (error) {
		await abortAll();
		throw error;
	}

	removeRunDir(record.runId);
	return {
		outcome: "removed",
		id: record.runId,
		name: record.name,
		worktree,
		branch,
	};
}

type Removed = Extract<RemoveResult, { outcome: "removed" }>;

export function formatAutoRunRemove(result: Removed): string {
	return `Removed auto-run ${result.name}: worktree ${result.worktree}, branch ${result.branch}.`;
}

export function formatAutoRunRemoveJson(
	result: Removed,
	pretty = false,
): string {
	return renderAutoRunJson(
		{ id: result.id, name: result.name, removed: true },
		pretty,
	);
}
