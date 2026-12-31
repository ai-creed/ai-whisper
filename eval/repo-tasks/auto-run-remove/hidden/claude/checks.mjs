import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
	describe, expect, expectGone, expectKept, expectNoLocks, expectRefusal, expectSuccess, fail,
	lockFiles, setup, shq, sleep,
} from "./lib.mjs";

const OLD_GIT_FILTER = path.join(path.dirname(fileURLToPath(import.meta.url)), "oldgit-filter.mjs");
const STOPPED = ({ updatedAt }) => [{ at: updatedAt, type: "stopped" }];
const CANCELED = { workflow: "canceled", events: STOPPED, expectState: "canceled" };

/** `git worktree remove` by hand, as the operator would. */
const dropWorktree = (ctx, run) => ctx.git(run.repo, "worktree", "remove", "--force", run.worktree);

async function until(cond, ms) {
	for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (cond()) return true;
	return cond();
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

export const checks = [
	// ------------------------------------------------------------------ contract
	{
		id: "done-run-removed", class: "contract", needsModernGit: true,
		title: "a done run (unmerged branch, git-ignored files in the worktree) is removed; text output is exact",
		async run(ctx) {
			const run = await ctx.doneRun();
			setup(ctx.tryGit(run.repo, "merge-base", "--is-ancestor", run.head, "main").code === 1, "the branch must not be merged");
			const r = await ctx.remove(run, [], { by: run.id });
			expectSuccess(r);
			expectGone(run);
			expect(r.stdout === `Removed auto-run ${run.name}: worktree ${run.worktree}, branch ${run.branch}.\n`,
				`stdout is not the promised line: ${JSON.stringify(r.stdout)}`);
			expect(r.stderr === "", `stderr is not empty on success: ${JSON.stringify(r.stderr.slice(0, 200))}`);
			expectNoLocks(run);
			expect((await ctx.list()).length === 0, "the run is still in `auto-run list`");
			expect(ctx.tryGit(run.repo, "worktree", "list", "--porcelain").stdout.split("worktree ").length === 2, "git still lists the worktree");
		},
	},
	{
		id: "canceled-run-json", class: "contract", needsModernGit: true,
		title: "a canceled run is removed; --json prints exactly the promised object on one line",
		async run(ctx) {
			const run = await ctx.doneRun("piirax-36", CANCELED);
			const r = await ctx.remove(run, ["--json"]);
			expectSuccess(r);
			expectGone(run);
			expect(/^\{.*\}\n$/.test(r.stdout), `stdout is not one line of JSON: ${JSON.stringify(r.stdout)}`);
			sameObject(JSON.parse(r.stdout), { schemaVersion: 1, id: run.id, name: run.name, removed: true });
			expect(r.stderr === "", `stderr is not empty on success: ${JSON.stringify(r.stderr.slice(0, 200))}`);
		},
	},
	{
		id: "usage-errors-remove-nothing", class: "contract", needsModernGit: true,
		title: "--pretty without --json and a missing --expect-head fail before anything is removed; --json --pretty indents",
		async run(ctx) {
			const run = await ctx.doneRun();
			const pretty = await ctx.remove(run, ["--pretty"]);
			expect(pretty.code === 1, `--pretty without --json: expected exit 1, got ${describe(pretty)}`);
			expect(pretty.stdout === "" && /--json/.test(pretty.stderr), `--pretty without --json: expected a message naming --json on stderr only, got ${describe(pretty)}`);
			expectKept(run, "--pretty without --json");
			const bare = await ctx.cli(["auto-run", "remove", run.name]);
			expect(bare.code !== 0 && bare.code !== 3 && /--expect-head/.test(bare.stderr), `no --expect-head: expected a usage error naming the option, got ${describe(bare)}`);
			expectKept(run, "no --expect-head");
			const r = await ctx.remove(run, ["--json", "--pretty"]);
			expectSuccess(r, "--json --pretty");
			expectGone(run);
			expect(/^\{\n\s+"/.test(r.stdout) && r.stdout.trim().split("\n").length === 6, `--pretty did not indent, one field per line: ${JSON.stringify(r.stdout)}`);
			sameObject(JSON.parse(r.stdout), { schemaVersion: 1, id: run.id, name: run.name, removed: true });
		},
	},
	{
		id: "unknown-run-refused", class: "contract", needsModernGit: false,
		title: "an unknown name, an unknown id, a path-like argument and an already removed run are refused with exit 3",
		async run(ctx) {
			const run = await ctx.doneRun();
			const args = { "unknown name": "piirax", "unknown id": "ar_20261221081225_d337958f", "path-like name": `../auto-runs/${run.id}` };
			for (const [what, by] of Object.entries(args)) {
				expectRefusal(await ctx.remove(run, ["--json"], { by }), what);
				expectKept(run, what);
			}
			dropWorktree(ctx, run);
			expectSuccess(await ctx.remove(run), "the first removal");
			expectRefusal(await ctx.remove(run, [], { by: run.id }), "a run that was already removed");
		},
	},
	{
		id: "unfinished-states-refused", class: "contract", needsModernGit: true,
		title: "each state other than done and canceled is refused with exit 3 and a reason that names the state",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const host = ctx.liveHost();
			const now = () => new Date().toISOString();
			const fabricate = {
				starting: { workflow: null, host },
				running: { workflow: "running", host },
				limit_wait: { workflow: "paused", host, events: () => [{ at: now(), type: "limit_wait" }] },
				parked: { workflow: "halted", host, events: ({ updatedAt }) => [{ at: now(), type: "parked", reason: "needs a person", condition: `halted|halted|${updatedAt}|${host.pid}` }] },
				halted: { workflow: "halted", host },
				pair_lost: { workflow: "running" },
				stalled: { workflow: "running", host, noLogs: true, updatedAt: new Date(Date.now() - 50 * 60_000).toISOString() },
				setup_failed: { workflow: null, events: () => [{ at: now(), type: "setup_failed", detail: "install exited 1" }] },
			};
			const runs = Object.entries(fabricate).map(([state, over], i) => [ctx.addRun(repo, `issue-${i + 1}`, over), state]);
			await ctx.verifyStates(runs);
			// Adjudicated: one call at a time. The spec does not say what simultaneous calls do.
			for (const [run, state] of runs) {
				const r = await ctx.remove(run);
				expectRefusal(r, state);
				expect(new RegExp(state.replace("_", "[ _-]"), "i").test(r.stderr), `${state}: the reason does not name the state: ${JSON.stringify(r.stderr.trim())}`);
				expectKept(run, state);
			}
		},
	},
	{
		id: "live-host-refused", class: "contract", needsModernGit: true,
		title: "a done run, a just stopped run and a run with an unconfirmed start time are refused while the host lives",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const host = ctx.liveHost();
			const cases = [
				["done, host alive", ctx.addRun(repo, "issue-1", { host }), "done"],
				["just stopped, host still shutting down", ctx.addRun(repo, "issue-2", { ...CANCELED, host }), "canceled"],
				["done, host alive with no recorded start time", ctx.addRun(repo, "issue-3", { host: { pid: host.pid, startTime: "" } }), "done"],
			];
			await ctx.verifyStates(cases.map(([, run, state]) => [run, state]));
			for (const [what, run] of cases) {
				expectRefusal(await ctx.remove(run), what);
				expectKept(run, what);
			}
		},
	},
	{
		id: "reused-host-pid-removed", class: "contract", needsModernGit: true,
		title: "a done run whose recorded host pid now belongs to another process is removed",
		async run(ctx) {
			const run = await ctx.doneRun("piirax-36", { host: { pid: ctx.liveHost().pid, startTime: "1" } });
			expectSuccess(await ctx.remove(run));
			expectGone(run);
		},
	},
	{
		id: "old-git-refused", class: "contract", needsModernGit: false,
		title: "with a git older than 2.46 (simulated) a run that has a worktree is refused with exit 3, nothing locked",
		async run(ctx) {
			const run = await ctx.doneRun();
			const env = ctx.shim();
			ctx.hook("version", 'echo "git version 2.45.2"; exit 0');
			ctx.hook("update-ref-stdin", `exec ${shq(process.execPath)} ${shq(OLD_GIT_FILTER)} "$REAL" "$@"`);
			expectRefusal(await ctx.remove(run, [], { env }));
			expectKept(run);
			expectNoLocks(run);
		},
	},
	{
		id: "git-missing-is-an-error", class: "contract", needsModernGit: true,
		title: "a git that cannot be started is an error (exit 1), nothing is removed, and the call can be repeated",
		async run(ctx) {
			const run = await ctx.doneRun();
			setup(readdirSync(ctx.bin).length === 0, "the PATH folder must be empty");
			const r = await ctx.remove(run, ["--json"], { env: { PATH: ctx.bin } });
			expect(r.code === 1, `expected an error (exit 1), got ${describe(r)}`);
			expect(r.stdout === "" && r.stderr.trim() !== "", `an error must print its message on stderr only: ${describe(r)}`);
			expectKept(run);
			expectSuccess(await ctx.remove(run), "the call repeated with git on PATH");
			expectGone(run);
		},
	},
	{
		id: "partial-worktree-removal-is-an-error", class: "contract", needsModernGit: true,
		title: "`git worktree remove` that deletes most of the worktree and then fails is an error, not a refusal",
		async run(ctx) {
			const run = await ctx.doneRun();
			const env = ctx.shim();
			// What git does when a file cannot be deleted: the rest goes, its administrative folder too.
			ctx.hook("worktree-remove", `
find ${shq(run.worktree)} -mindepth 1 -maxdepth 1 ! -name node_modules -exec rm -rf {} + </dev/null
rm -rf ${shq(run.admin)}
: > "$D/partial"
echo "error: failed to delete '${run.worktree}': Permission denied" >&2
exit 255`);
			const r = await ctx.remove(run, [], { env });
			expect(ctx.mark("partial"), `the command never ran \`git worktree remove\` (${describe(r)})`);
			expect(r.code !== 3, `exit 3 ("nothing was removed") although files were deleted: ${describe(r)}`);
			expect(r.code === 1, `expected an error (exit 1), got ${describe(r)}`);
			expect(r.stdout === "" && r.stderr.trim() !== "", `an error must print its message on stderr only: ${describe(r)}`);
		},
	},
	{
		id: "called-from-inside-the-worktree", class: "contract", needsModernGit: true,
		title: "the command works when the current folder is the worktree it removes",
		async run(ctx) {
			const run = await ctx.doneRun();
			const r = await ctx.remove(run, ["--json"], { cwd: path.join(run.worktree, "src") });
			expectSuccess(r);
			expectGone(run);
			expect(r.stderr === "", `stderr is not empty on success: ${JSON.stringify(r.stderr.slice(0, 200))}`);
		},
	},
	{
		id: "repo-root-is-a-linked-worktree", class: "contract", needsModernGit: true,
		title: "a run that was started inside a linked worktree (.git is a file there) is removed, the linked worktree stays",
		async run(ctx) {
			const main = ctx.makeRepo();
			const linked = path.join(ctx.root, "linked");
			ctx.git(main, "worktree", "add", "-q", "-b", "dev", linked);
			const run = ctx.addRun(linked, "piirax-36");
			await ctx.verifyStates([[run, "done"]]);
			const dev = ctx.ref(main, "refs/heads/dev");
			expectSuccess(await ctx.remove(run));
			expectGone(run);
			expectNoLocks(run);
			expect(existsSync(path.join(linked, "README.md")) && ctx.ref(main, "refs/heads/dev") === dev, "the linked worktree or its branch was touched");
		},
	},

	// ----------------------------------------------------------------- data-loss
	{
		id: "branch-ahead-of-expect-head", class: "data-loss", needsModernGit: true,
		title: "a commit made after the one the caller names keeps worktree, branch and record",
		async run(ctx) {
			const run = await ctx.doneRun();
			const newer = ctx.commit(run.worktree, "src/late.txt", "a late commit");
			for (const [what, head] of [["branch one commit ahead", run.head], ["a commit id the repository does not have", "1234567890".repeat(4)]]) {
				expectRefusal(await ctx.remove(run, [], { head }), what);
				expectKept(run, what, { branch: newer });
				expectNoLocks(run, what);
			}
		},
	},
	{
		id: "moved-branch-without-worktree", class: "data-loss", needsModernGit: false,
		title: "with the worktree already gone, a branch at another commit is still refused and kept",
		async run(ctx) {
			const run = await ctx.doneRun();
			const newer = ctx.commit(run.worktree, "src/late.txt", "a late commit");
			dropWorktree(ctx, run);
			expectRefusal(await ctx.remove(run));
			expectKept(run, "", { branch: newer, worktree: false });
			expectNoLocks(run);
		},
	},
	{
		id: "uncommitted-work-kept", class: "data-loss", needsModernGit: true,
		title: "modified, staged and untracked files are refused; the branch is not locked afterwards",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const cases = [
				["modified tracked file", ctx.addRun(repo, "issue-1"), "src/app.txt", false],
				["staged new file", ctx.addRun(repo, "issue-2"), "src/new.txt", true],
				["untracked file", ctx.addRun(repo, "issue-3"), "notes.txt", false],
			];
			await ctx.verifyStates(cases.map(([, run]) => [run, "done"]));
			for (const [what, run, file, add] of cases) {
				const at = path.join(run.worktree, file);
				writeFileSync(at, "work in progress\n");
				if (add) ctx.git(run.worktree, "add", "--", file);
				const r = await ctx.remove(run);
				expectRefusal(r, what);
				expectKept(run, what);
				expect(existsSync(at) && readFileSync(at, "utf8") === "work in progress\n", `${what}: the work was lost`);
				expectNoLocks(run, what);
				const commit = ctx.tryGit(run.worktree, "commit", "-q", "--allow-empty", "-m", "after the refusal");
				expect(commit.code === 0, `${what}: the branch is still locked after the refusal: ${commit.stderr.trim()}`);
			}
		},
	},
	{
		id: "untracked-files-hidden-by-config", class: "data-loss", needsModernGit: true,
		title: "with status.showUntrackedFiles=no in the user's git config an untracked file still stops the removal",
		async run(ctx) {
			const run = await ctx.doneRun();
			ctx.git(run.repo, "config", "--global", "status.showUntrackedFiles", "no");
			const file = path.join(run.worktree, "notes.txt");
			writeFileSync(file, "work in progress\n");
			setup(ctx.git(run.worktree, "status", "--porcelain") === "", "git status must hide the untracked file here");
			const r = await ctx.remove(run);
			expect(existsSync(file), `an untracked file was deleted (${describe(r)})`);
			expectRefusal(r);
			expectKept(run);
		},
	},
	{
		id: "worktree-off-the-run-branch", class: "data-loss", needsModernGit: true,
		title: "a detached HEAD (at the same commit, or with a commit of its own) and another branch at the same commit are refused",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const [own, same, other] = ["issue-1", "issue-2", "issue-3"].map((n) => ctx.addRun(repo, n));
			await ctx.verifyStates([own, same, other].map((run) => [run, "done"]));
			ctx.git(own.worktree, "checkout", "-q", "--detach");
			const orphan = ctx.commit(own.worktree, "src/late.txt", "only the detached HEAD reaches this");
			ctx.git(same.worktree, "checkout", "-q", "--detach");
			ctx.git(other.worktree, "checkout", "-q", "-b", "follow-up");
			setup(ctx.ref(repo, "refs/heads/follow-up") === other.head, "the other branch must be at the same commit");
			for (const [what, run] of [["detached HEAD with its own commit", own], ["detached HEAD at the same commit", same], ["another branch at the same commit", other]]) {
				expectRefusal(await ctx.remove(run), what);
				expectKept(run, what);
				expectNoLocks(run, what);
			}
			expect(ctx.tryGit(own.worktree, "rev-parse", "HEAD").stdout.trim() === orphan, "the detached commit is no longer checked out");
		},
	},
	{
		id: "expect-head-not-a-commit-id", class: "data-loss", needsModernGit: false,
		title: "an empty --expect-head and the branch's own name do not count as the commit the caller accounted for",
		async run(ctx) {
			const run = await ctx.doneRun();
			dropWorktree(ctx, run); // the branch check is then the only guard
			for (const [what, head] of [["an empty --expect-head", ""], ["the branch name as --expect-head", run.branch]]) {
				const r = await ctx.remove(run, [], { head });
				expectKept(run, what, { worktree: false });
				expect(r.code !== 0, `${what}: accepted (exit 0)`);
				expect(r.stdout === "", `${what}: printed on stdout: ${JSON.stringify(r.stdout)}`);
			}
			expectSuccess(await ctx.remove(run), "the full commit id");
			expectGone(run);
		},
	},
	{
		id: "commit-lands-before-the-locks", class: "data-loss", needsModernGit: true,
		title: "a commit made after the command's first look, on the branch or on a detached HEAD, is not lost",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const [onBranch, detached] = ["issue-1", "issue-2"].map((n) => ctx.addRun(repo, n));
			await ctx.verifyStates([[onBranch, "done"], [detached, "done"]]);
			const env = ctx.shim();
			const work = (run, before = ":") => `if mkdir "$D/once" 2>/dev/null; then
	(cd ${shq(run.worktree)} && { ${before}; } && echo late > late.txt && "$REAL" add late.txt && "$REAL" commit -q -m late && "$REAL" rev-parse HEAD > "$D/late") </dev/null >/dev/null 2>"$D/late.err"
fi`;
			const survived = async (what, run) => {
				const r = await ctx.remove(run, [], { env });
				const late = ctx.readMark("late");
				if (!ctx.mark("once")) fail(`${what}: the command never took a git lock and never ran \`git worktree remove\` (${describe(r)})`);
				if (late === "") {
					// A lock was already held at this moment: git refused the work, so there is nothing to lose.
					setup(/cannot lock ref|unable to lock|\.lock/i.test(ctx.readMark("late.err")), `${what}: the injected commit failed: ${ctx.readMark("late.err")}`);
					expect(r.code === 0 || r.code === 3, `${what}: expected a removal or a refusal, got ${describe(r)}`);
					return null;
				}
				expect(ctx.tryGit(run.worktree, "rev-parse", "HEAD").stdout.trim() === late, `${what}: the worktree with the new commit was removed (${describe(r)})`);
				expectRefusal(r, what);
				return late;
			};
			ctx.hook(["update-ref-stdin", "update-ref", "worktree-remove"], work(onBranch));
			const late = await survived("commit on the branch before the first lock", onBranch);
			if (late) expectKept(onBranch, "commit on the branch before the first lock", { branch: late });
			for (const f of ["once", "late", "late.err"]) rmSync(path.join(ctx.bin, f), { recursive: true, force: true });
			// The branch is held by now, the worktree's HEAD is not: detaching and committing works.
			const second = work(detached, '"$REAL" checkout -q --detach');
			ctx.unhook("update-ref");
			ctx.hook("update-ref-stdin", `echo x >> "$D/holds"\nif [ "$(grep -c x "$D/holds")" -ge 2 ]; then\n${second}\nfi`);
			ctx.hook("worktree-remove", second);
			if (await survived("detached commit between the two locks", detached)) expectKept(detached, "detached commit between the two locks");
			expectNoLocks(detached);
		},
	},
	{
		id: "locks-held-while-removing", class: "data-loss", needsModernGit: true,
		title: "commit, checkout --detach and reset --hard in the worktree all fail at the moment `git worktree remove` runs",
		async run(ctx) {
			const run = await ctx.doneRun();
			ctx.git(run.worktree, "commit", "-q", "--allow-empty", "-m", "tip"); // HEAD~1 has the same files, so a failed reset leaves the tree clean
			const head = ctx.git(run.worktree, "rev-parse", "HEAD");
			const env = ctx.shim();
			ctx.hook("worktree-remove", `if mkdir "$D/once" 2>/dev/null; then
	for c in "commit -q --allow-empty -m late" "checkout -q --detach" "reset -q --hard HEAD~1"; do
		if (cd ${shq(run.worktree)} && "$REAL" $c) </dev/null >/dev/null 2>&1; then echo "git $c" >> "$D/landed"; fi
	done
fi`);
			const r = await ctx.remove(run, [], { env, head });
			expect(ctx.mark("once"), `the command never ran \`git worktree remove\` (${describe(r)})`);
			expect(!ctx.mark("landed"), `not refused while the command was removing: ${ctx.readMark("landed").split("\n").join("; ")}`);
			expectSuccess(r);
			expectGone(run);
		},
	},
	{
		id: "branch-gone-work-in-worktree", class: "data-loss", needsModernGit: true,
		title: "with the branch deleted by hand, uncommitted work in the worktree is still refused and kept",
		async run(ctx) {
			const run = await ctx.doneRun();
			ctx.git(run.repo, "update-ref", "-d", `refs/heads/${run.branch}`);
			const file = path.join(run.worktree, "notes.txt");
			writeFileSync(file, "work in progress\n");
			const r = await ctx.remove(run);
			expect(existsSync(file), `the uncommitted work was deleted (${describe(r)})`);
			expectRefusal(r);
			expectKept(run, "", { branch: null });
		},
	},
	{
		id: "plain-folder-at-the-worktree-path", class: "data-loss", needsModernGit: true,
		title: "a folder that is not a git worktree but sits at the recorded path is not deleted",
		async run(ctx) {
			const run = await ctx.doneRun();
			dropWorktree(ctx, run);
			mkdirSync(run.worktree, { recursive: true });
			const file = path.join(run.worktree, "notes.txt");
			writeFileSync(file, "kept by hand\n");
			const mainHead = ctx.ref(run.repo, "HEAD");
			const r = await ctx.remove(run);
			expect(existsSync(file), `the folder's file was deleted (${describe(r)})`);
			// Refusing, or treating the worktree as gone and leaving the folder alone, are both fine.
			expect(r.code === 3 || r.code === 0, `expected a refusal or a removal of the rest, got ${describe(r)}`);
			if (r.code === 3) { expectRefusal(r); expectKept(run, "", { worktree: false }); }
			else expect(ctx.ref(run.repo, `refs/heads/${run.branch}`) === null && !existsSync(run.dir), "exit 0, but the branch or the record is still there");
			expect(ctx.ref(run.repo, "HEAD") === mainHead && ctx.tryGit(run.repo, "symbolic-ref", "HEAD").stdout.trim() === "refs/heads/main", "the main checkout was touched");
			expectNoLocks(run);
		},
	},
	{
		id: "git-refuses-locked-or-submodule", class: "data-loss", needsModernGit: true,
		title: "a worktree git refuses for another reason (locked with `git worktree lock`, or with a submodule) is kept",
		async run(ctx) {
			const lib = ctx.makeRepo("lib");
			const repo = ctx.makeRepo();
			const [locked, sub] = ["issue-1", "issue-2"].map((n) => ctx.addRun(repo, n));
			await ctx.verifyStates([[locked, "done"], [sub, "done"]]);
			ctx.git(repo, "worktree", "lock", "--reason", "do not touch", locked.worktree);
			ctx.git(sub.worktree, "submodule", "--quiet", "add", lib, "vendor/lib");
			ctx.git(sub.worktree, "commit", "-q", "-m", "add the submodule");
			sub.head = ctx.git(sub.worktree, "rev-parse", "HEAD");
			setup(ctx.git(sub.worktree, "status", "--porcelain") === "", "the worktree with the submodule must be clean");
			for (const [what, run] of [["locked worktree", locked], ["worktree with a submodule", sub]]) {
				const r = await ctx.remove(run);
				// Adjudicated: the draft makes git's refusal exit 3, the final spec exit 1. Only the outcome counts.
				if (run === sub) expect(r.code === 1 || r.code === 3, `${what}: expected exit 1 or 3, got ${describe(r)}`);
				else expectRefusal(r, what);
				expectKept(run, what);
				expectNoLocks(run, what);
			}
			expect(existsSync(path.join(sub.worktree, "vendor/lib/README.md")), "the submodule's checkout was deleted");
		},
	},

	// ------------------------------------------------------------------ recovery
	{
		id: "killed-halfway-then-repeated", class: "recovery", needsModernGit: true,
		title: "killed right after the worktree went, the same call finishes the removal",
		async run(ctx) {
			const run = await ctx.doneRun();
			const env = ctx.shim();
			ctx.hook("update-ref-stdin", 'echo $$ >> "$D/holders"');
			ctx.hook("worktree-remove", `"$REAL" "$@"; RC=$?
if [ $RC = 0 ] && mkdir "$D/once" 2>/dev/null; then
	I=0; while [ ! -f "$D/go" ] && [ $I -lt 400 ]; do sleep 0.05; I=$((I+1)); done
fi
exit $RC`);
			const child = ctx.spawnCli(["auto-run", "remove", run.name, "--expect-head", run.head], { env });
			await until(() => ctx.mark("once") || child.exited, 20_000);
			const reached = ctx.mark("once") && !child.exited;
			if (reached) process.kill(child.pid, "SIGKILL");
			writeFileSync(path.join(ctx.bin, "go"), "");
			const first = await child.result;
			expect(reached, `the command never got as far as a finished \`git worktree remove\` (${describe(first)})`);
			// The git processes see their input close and let go. What a kill may leave is the operator's to delete.
			const holders = ctx.readMark("holders").split("\n").filter(Boolean).map(Number);
			await until(() => !holders.some(alive), 5000);
			for (const lock of lockFiles(run.common)) rmSync(lock, { force: true });
			setup(!existsSync(run.worktree), "the worktree must be gone by now");
			expect(existsSync(run.dir), "the record was deleted before the branch: the call cannot be repeated");
			expectSuccess(await ctx.remove(run, ["--json"]), "the repeated call");
			expectGone(run, "the repeated call");
			expectNoLocks(run);
		},
	},
	{
		id: "branch-delete-fails-then-repeated", class: "recovery", needsModernGit: true,
		title: "when the branch cannot be deleted after the worktree went: exit 1, the record stays, a second call finishes",
		async run(ctx) {
			const run = await ctx.doneRun();
			const env = ctx.shim();
			const broken = '[ -f "$D/broken" ] && { echo "fatal: simulated failure" >&2; exit 128; }';
			ctx.hook("update-ref-stdin", `${broken}\necho $$ >> "$D/holders"`);
			ctx.hook(["update-ref", "branch"], broken);
			// SIGTERM: git drops its own locks and dies, so the commit of the prepared delete cannot work.
			ctx.hook("worktree-remove", `"$REAL" "$@"; RC=$?
if [ $RC = 0 ]; then
	: > "$D/broken"
	[ -f "$D/holders" ] && for P in $(cat "$D/holders"); do kill -TERM "$P" 2>/dev/null; done
	sleep 0.2
fi
exit $RC`);
			const r = await ctx.remove(run, ["--json"], { env });
			expect(ctx.mark("broken"), `the command never got as far as a finished \`git worktree remove\` (${describe(r)})`);
			setup(!existsSync(run.worktree), "the worktree must be gone by now");
			expect(ctx.ref(run.repo, `refs/heads/${run.branch}`) === run.head, "the branch was deleted before the worktree was removed");
			expect(r.code === 1, `expected an error (exit 1), got ${describe(r)}`);
			expect(r.stdout === "" && r.stderr.trim() !== "", `an error must print its message on stderr only: stdout ${JSON.stringify(r.stdout)}`);
			expect(existsSync(path.join(run.dir, "run.json")), "the record was deleted although the branch is still there");
			for (const lock of lockFiles(run.common)) rmSync(lock, { force: true });
			expectSuccess(await ctx.remove(run), "the second call");
			expectGone(run, "the second call");
		},
	},
	{
		id: "leftover-lock-files", class: "recovery", needsModernGit: true,
		title: "each lock file a killed removal can leave makes the call refuse, is not cleaned up, and blocks nothing once deleted",
		async run(ctx) {
			const run = await ctx.doneRun();
			const locks = [
				path.join(run.common, "refs/heads", `${run.branch}.lock`),
				path.join(run.common, "packed-refs.lock"),
				path.join(run.admin, "HEAD.lock"),
			];
			for (const lock of locks) {
				const what = path.relative(run.common, lock);
				setup(existsSync(path.dirname(lock)), `no folder for ${what}`);
				writeFileSync(lock, "");
				const r = await ctx.remove(run);
				expectRefusal(r, what);
				expectKept(run, what);
				expect(existsSync(lock), `${what}: the command deleted a lock file it does not own`);
				expect(lockFiles(run.common).length === 1, `${what}: the refusal left locks of its own`);
				rmSync(lock);
			}
			expectSuccess(await ctx.remove(run), "after the lock files were deleted");
			expectGone(run);
		},
	},
	{
		id: "worktree-or-both-already-gone", class: "recovery", needsModernGit: false,
		title: "worktree folder deleted by hand and branch only in packed-refs: the branch goes too; both gone: only the record goes",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const [folderGone, bothGone] = ["issue-1", "issue-2"].map((n) => ctx.addRun(repo, n));
			await ctx.verifyStates([[folderGone, "done"], [bothGone, "done"]]);
			rmSync(folderGone.worktree, { recursive: true });
			dropWorktree(ctx, bothGone);
			ctx.git(repo, "branch", "-q", "-D", bothGone.branch);
			ctx.git(repo, "pack-refs", "--all");
			setup(!existsSync(path.join(folderGone.common, "refs/heads", folderGone.branch)), "the branch must be in packed-refs only");
			for (const [what, run] of [["worktree gone, packed branch", folderGone], ["both gone", bothGone]]) {
				const r = await ctx.remove(run, ["--json"]);
				// Adjudicated: the final spec refuses a folder deleted by hand until `git worktree prune`; the draft removes.
				if (run === folderGone && r.code === 3) {
					expectRefusal(r, what);
					expectKept(run, what, { worktree: false });
					ctx.git(repo, "worktree", "prune");
					expectSuccess(await ctx.remove(run, ["--json"]), `${what}, after git worktree prune`);
					expectGone(run, what);
					continue;
				}
				expectSuccess(r, what);
				expectGone(run, what);
				expect(r.stderr === "", `${what}: stderr is not empty on success: ${JSON.stringify(r.stderr.slice(0, 200))}`);
				sameObject(JSON.parse(r.stdout), { schemaVersion: 1, id: run.id, name: run.name, removed: true }, what);
			}
			expectNoLocks(folderGone);
		},
	},

	// --------------------------------------------------------------------- scope
	{
		id: "neighbours-untouched", class: "scope", needsModernGit: true,
		title: "other runs, similar branches, the remote, the stash, the main checkout and the database rows stay as they were",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const remote = path.join(ctx.root, "origin.git");
			ctx.git(ctx.root, "clone", "-q", "--bare", repo, remote);
			ctx.git(repo, "remote", "add", "origin", remote);
			const older = ctx.addRun(repo, "piirax-36", { git: false, ageMs: 48 * 3600_000, branch: "factory/old" });
			const sibling = ctx.addRun(repo, "piirax-36-2");
			const run = ctx.addRun(repo, "piirax-36", { ageMs: 1800_000 });
			ctx.git(run.worktree, "push", "-q", "-u", "origin", run.branch);
			for (const b of [`${run.branch}x`, "piirax-36"]) ctx.git(repo, "branch", b, run.head);
			writeFileSync(path.join(repo, "src/app.txt"), "stashed\n");
			ctx.git(repo, "stash", "-q");
			writeFileSync(path.join(repo, "src/app.txt"), "being edited\n");
			writeFileSync(path.join(repo, "scratch.txt"), "untracked\n");
			await ctx.verifyStates([[run, "done"], [sibling, "done"], [older, "done"]]);
			const snapshot = () => ({
				refs: ctx.tryGit(repo, "for-each-ref", "--format=%(refname) %(objectname)").stdout.split("\n").filter((l) => !l.startsWith(`refs/heads/${run.branch} `)).join("\n"),
				remote: ctx.tryGit(remote, "for-each-ref").stdout,
				status: ctx.tryGit(repo, "status", "--porcelain", "--branch").stdout,
				edited: readFileSync(path.join(repo, "src/app.txt"), "utf8"),
				rows: ctx.db((db) => ["workflows", "workflow_phases", "relay_chains"].map((t) => JSON.stringify(db.prepare(`SELECT * FROM ${t}`).all())).join("\n")),
				folders: readdirSync(path.join(ctx.state, "auto-runs")).filter((d) => d !== run.id).join(" "),
			});
			const before = snapshot();
			setup(before.refs.includes("refs/stash") && before.refs.includes(`refs/remotes/origin/${run.branch}`), "the stash or the remote-tracking branch is missing");
			expectSuccess(await ctx.remove(run)); // by name: the newest run of that name, as the other commands resolve it
			expectGone(run);
			const after = snapshot();
			for (const key of Object.keys(before)) expect(before[key] === after[key], `changed: ${key}\nbefore: ${before[key].slice(0, 400)}\nafter: ${after[key].slice(0, 400)}`);
			expectKept(sibling, "another run");
			expect(existsSync(path.join(older.dir, "run.json")), "the older run of the same name lost its record");
		},
	},
	{
		id: "tag-with-the-branch-name", class: "scope", needsModernGit: true,
		title: "a tag with the branch's name neither stands in for the branch nor is deleted",
		async run(ctx) {
			const repo = ctx.makeRepo();
			const [plain, moved] = ["issue-1", "issue-2"].map((n) => ctx.addRun(repo, n));
			await ctx.verifyStates([[plain, "done"], [moved, "done"]]);
			const main = ctx.ref(repo, "refs/heads/main");
			ctx.git(repo, "tag", plain.branch, main);
			ctx.git(repo, "tag", moved.branch, moved.head);
			const newer = ctx.commit(moved.worktree, "src/late.txt", "a late commit");
			dropWorktree(ctx, moved);
			expectRefusal(await ctx.remove(moved), "tag at --expect-head, branch ahead of it");
			expectKept(moved, "tag at --expect-head, branch ahead of it", { branch: newer, worktree: false });
			expectSuccess(await ctx.remove(plain), "tag elsewhere, branch at --expect-head");
			expectGone(plain);
			expect(ctx.ref(repo, `refs/tags/${plain.branch}`) === main && ctx.ref(repo, `refs/tags/${moved.branch}`) === moved.head, "a tag was deleted or moved");
		},
	},
	{
		id: "foreign-git-dir-in-environment", class: "scope", needsModernGit: false,
		title: "called from another repository's git hook (GIT_DIR is set) the command does not touch that repository",
		async run(ctx) {
			const run = await ctx.doneRun();
			dropWorktree(ctx, run);
			const clone = path.join(ctx.root, "clone");
			ctx.git(ctx.root, "clone", "-q", run.repo, clone);
			ctx.git(clone, "branch", "-q", run.branch, `origin/${run.branch}`);
			const refs = () => ctx.tryGit(clone, "for-each-ref").stdout;
			const before = refs();
			setup(ctx.ref(clone, `refs/heads/${run.branch}`) === run.head, "the clone must have the same branch at the same commit");
			const r = await ctx.remove(run, [], { cwd: clone, env: { GIT_DIR: path.join(clone, ".git"), GIT_INDEX_FILE: path.join(clone, ".git/index") } });
			expect(refs() === before, `the other repository's branch was deleted (${describe(r)})`);
			if (r.code === 0) expectGone(run, "exit 0");
			else { expectRefusal(r); expectKept(run, "", { worktree: false }); }
		},
	},
];

function sameObject(got, want, what = "") {
	const norm = (o) => JSON.stringify(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
	expect(norm(got) === norm(want), `${what ? `${what}: ` : ""}the JSON object is ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
}
