import {
	spawn,
	spawnSync,
	type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export interface GitResult {
	/** git's exit status; -1 when git did not exit by itself (killed, or its output was cut off). */
	status: number;
	stdout: string;
	stderr: string;
	/** True when the output outgrew the buffer: `stdout` is only its beginning. */
	truncated?: boolean;
}

// The names `git rev-parse --local-env-vars` prints, plus the ref namespace: each points git
// at a repository, index or object store other than the one found from the working folder.
const REPOSITORY_VARIABLES = [
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_CONFIG",
	"GIT_CONFIG_PARAMETERS",
	"GIT_CONFIG_COUNT",
	"GIT_OBJECT_DIRECTORY",
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_IMPLICIT_WORK_TREE",
	"GIT_GRAFT_FILE",
	"GIT_INDEX_FILE",
	"GIT_NO_REPLACE_OBJECTS",
	"GIT_REPLACE_REF_BASE",
	"GIT_PREFIX",
	"GIT_SHALLOW_FILE",
	"GIT_COMMON_DIR",
	"GIT_NAMESPACE",
];

/** The caller's environment without the variables that would aim git at another repository. */
function gitEnv(): NodeJS.ProcessEnv {
	const env = { ...process.env };
	for (const name of REPOSITORY_VARIABLES) delete env[name];
	return env;
}

export interface RefHold {
	/** Sends `abort`. True when git answered `abort: ok`. Never throws. */
	abort(): Promise<boolean>;
	/** Sends `commit`. `ok` only when git answered `commit: ok` and exited 0. */
	commit(): Promise<{ ok: boolean; message: string }>;
}

export type HoldResult =
	| { ok: true; hold: RefHold }
	| { ok: false; message: string };

export interface RemoveGit {
	/** Runs git in `cwd`. A non-zero exit is returned, not thrown. Throws only when git cannot be started. */
	run(cwd: string, args: string[]): GitResult;
	/** Starts `git update-ref --stdin` in `cwd`, sends `start`, each line, then `prepare`. */
	prepareHold(cwd: string, lines: string[]): Promise<HoldResult>;
}

const ANSWER_TIMEOUT_MS = 10_000;

class UpdateRefSession {
	private readonly queue: string[] = [];
	private readonly waiters: Array<() => void> = [];
	private partial = "";
	private stderr = "";
	private closed = false;
	private exitCode: number | null = null;
	private readonly closedPromise: Promise<void>;

	constructor(private readonly child: ChildProcessWithoutNullStreams) {
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (chunk: string) => {
			this.partial += chunk;
			let newline = this.partial.indexOf("\n");
			while (newline !== -1) {
				this.queue.push(this.partial.slice(0, newline));
				this.partial = this.partial.slice(newline + 1);
				newline = this.partial.indexOf("\n");
			}
			this.wake();
		});
		child.stderr.on("data", (chunk: string) => {
			this.stderr += chunk;
		});
		// Writing to a child that already exited raises EPIPE; the exit is handled via `close`.
		child.stdin.on("error", () => {});
		this.closedPromise = new Promise((resolveClosed) => {
			child.on("close", (code) => {
				this.closed = true;
				this.exitCode = code;
				this.wake();
				resolveClosed();
			});
			child.on("error", () => {
				this.closed = true;
				this.wake();
				resolveClosed();
			});
		});
	}

	private wake(): void {
		for (const waiter of this.waiters.splice(0)) waiter();
	}

	send(text: string): void {
		this.child.stdin.write(text);
	}

	/** Next output line, or null when the child exited or nothing came within the timeout. */
	async nextLine(): Promise<string | null> {
		const deadline = Date.now() + ANSWER_TIMEOUT_MS;
		while (this.queue.length === 0) {
			if (this.closed) return null;
			const remaining = deadline - Date.now();
			if (remaining <= 0) return null;
			await new Promise<void>((resolveWait) => {
				const timer = setTimeout(resolveWait, remaining);
				this.waiters.push(() => {
					clearTimeout(timer);
					resolveWait();
				});
			});
		}
		return this.queue.shift() ?? null;
	}

	async expect(answer: string): Promise<boolean> {
		return (await this.nextLine()) === answer;
	}

	/** Ends stdin and waits for the exit, killing the child when it does not leave in time. */
	async finish(): Promise<number | null> {
		this.child.stdin.end();
		const timer = setTimeout(
			() => this.child.kill("SIGKILL"),
			ANSWER_TIMEOUT_MS,
		);
		await this.closedPromise;
		clearTimeout(timer);
		return this.exitCode;
	}

	async kill(): Promise<void> {
		this.child.kill("SIGKILL");
		await this.closedPromise;
	}

	get errorText(): string {
		return this.stderr.trim();
	}
}

function makeHold(session: UpdateRefSession): RefHold {
	return {
		async abort() {
			try {
				session.send("abort\n");
				const answered = await session.expect("abort: ok");
				await session.finish();
				return answered;
			} catch {
				await session.kill().catch(() => {});
				return false;
			}
		},
		async commit() {
			try {
				session.send("commit\n");
				const answered = await session.expect("commit: ok");
				const code = await session.finish();
				if (answered && code === 0) return { ok: true, message: "" };
				return {
					ok: false,
					message: session.errorText || "git did not confirm the commit",
				};
			} catch (error) {
				await session.kill().catch(() => {});
				return {
					ok: false,
					message: error instanceof Error ? error.message : String(error),
				};
			}
		},
	};
}

async function prepareHold(cwd: string, lines: string[]): Promise<HoldResult> {
	let child: ChildProcessWithoutNullStreams;
	try {
		child = spawn("git", ["update-ref", "--stdin"], { cwd, env: gitEnv() });
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
		};
	}
	const session = new UpdateRefSession(child);
	const fail = async (reason: string): Promise<HoldResult> => {
		await session.kill();
		return { ok: false, message: session.errorText || reason };
	};
	session.send("start\n");
	if (!(await session.expect("start: ok")))
		return fail("git did not answer `start`");
	session.send(lines.map((line) => `${line}\n`).join(""));
	session.send("prepare\n");
	if (!(await session.expect("prepare: ok"))) {
		// git prints its reason and exits after a failed prepare; give it a moment to finish
		// so the lock files it holds are gone before the caller looks.
		await session.finish();
		return {
			ok: false,
			message: session.errorText || "git did not answer `prepare`",
		};
	}
	return { ok: true, hold: makeHold(session) };
}

export function createRemoveGit(): RemoveGit {
	return {
		run(cwd, args) {
			const result = spawnSync("git", args, {
				cwd,
				encoding: "utf8",
				env: gitEnv(),
			});
			const truncated =
				(result.error as NodeJS.ErrnoException | undefined)?.code === "ENOBUFS";
			if (result.error && !truncated) {
				throw new Error(
					`git could not be started in ${cwd}: ${result.error.message}`,
				);
			}
			return {
				// Never 1 for a git that was killed: 1 is an answer ("not symbolic") for some commands.
				status: truncated ? -1 : (result.status ?? -1),
				stdout: result.stdout ?? "",
				stderr: result.stderr ?? "",
				...(truncated ? { truncated: true } : {}),
			};
		},
		prepareHold,
	};
}

export type WorktreeState =
	| { kind: "present"; locked: boolean }
	| { kind: "gone" }
	| { kind: "unclear"; why: "elsewhere"; otherPath: string }
	| { kind: "unclear"; why: "prunable" }
	| { kind: "unclear"; why: "unlisted-folder" }
	| { kind: "unclear"; why: "uninspectable"; text: string };

interface ListedWorktree {
	path: string;
	branch: string | null;
	locked: boolean;
	prunable: boolean;
}

/** Resolves symbolic links through the deepest existing ancestor, then appends the missing segments. */
export function resolveThroughLinks(path: string): string {
	const missing: string[] = [];
	let current = resolve(path);
	for (;;) {
		try {
			return join(realpathSync(current), ...missing.reverse());
		} catch {
			const parent = dirname(current);
			if (parent === current) return resolve(path);
			missing.push(basename(current));
			current = parent;
		}
	}
}

function parseWorktreeList(stdout: string): ListedWorktree[] {
	const entries: ListedWorktree[] = [];
	for (const block of stdout.split(/\r?\n\r?\n/)) {
		let path: string | null = null;
		let branch: string | null = null;
		let locked = false;
		let prunable = false;
		for (const line of block.split(/\r?\n/)) {
			if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
			else if (line.startsWith("branch "))
				branch = line.slice("branch ".length);
			else if (line === "locked" || line.startsWith("locked ")) locked = true;
			else if (line === "prunable" || line.startsWith("prunable "))
				prunable = true;
		}
		if (path !== null) entries.push({ path, branch, locked, prunable });
	}
	return entries;
}

/** Only a missing path (or a file where a parent folder should be) proves that nothing is there. */
function inspectPath(path: string): "exists" | "absent" | { error: string } {
	try {
		lstatSync(path);
		return "exists";
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "ENOENT" || code === "ENOTDIR") return "absent";
		return { error: error instanceof Error ? error.message : String(error) };
	}
}

export function readWorktreeState(
	git: RemoveGit,
	run: { repoRoot: string; worktree: string; branch: string },
): WorktreeState {
	const listed = git.run(run.repoRoot, ["worktree", "list", "--porcelain"]);
	if (listed.status !== 0) {
		throw new Error(
			`git worktree list failed in ${run.repoRoot}: ${listed.stderr.trim() || `exit ${listed.status}`}`,
		);
	}
	const entries = parseWorktreeList(listed.stdout);
	const recorded = resolveThroughLinks(run.worktree);
	const atRecorded = entries.find(
		(entry) => resolveThroughLinks(entry.path) === recorded,
	);
	const ref = `refs/heads/${run.branch}`;
	// `git worktree add --force` can check the branch out twice, so the recorded entry does not rule this out.
	const other = entries.find(
		(entry) => entry !== atRecorded && entry.branch === ref,
	);
	if (other)
		return { kind: "unclear", why: "elsewhere", otherPath: other.path };
	if (atRecorded) {
		if (atRecorded.prunable) return { kind: "unclear", why: "prunable" };
		return { kind: "present", locked: atRecorded.locked };
	}
	const found = inspectPath(run.worktree);
	if (found === "exists") return { kind: "unclear", why: "unlisted-folder" };
	if (found !== "absent")
		return { kind: "unclear", why: "uninspectable", text: found.error };
	return { kind: "gone" };
}

export type BranchState =
	| { kind: "present" }
	| { kind: "gone" }
	| { kind: "symbolic"; target: string }
	| { kind: "unknown"; text: string };

function describeFailure(result: GitResult): string {
	return (
		result.stderr.trim() ||
		result.stdout.trim() ||
		`git exited ${result.status}`
	);
}

/** Without `show-ref --exists` (git before 2.43) a missing ref and an unreadable one look alike, so rule out the unreadable one by hand. */
function readBranchStateWithoutExists(
	git: RemoveGit,
	repoRoot: string,
	ref: string,
): BranchState {
	if (
		git.run(repoRoot, ["show-ref", "--verify", "--quiet", ref]).status === 0
	) {
		return { kind: "present" };
	}
	const commonDir = git.run(repoRoot, ["rev-parse", "--git-common-dir"]);
	if (commonDir.status !== 0)
		return { kind: "unknown", text: describeFailure(commonDir) };
	const dir = commonDir.stdout.trim();
	const refFile = join(isAbsolute(dir) ? dir : resolve(repoRoot, dir), ref);
	try {
		if (!lstatSync(refFile).isDirectory()) {
			return { kind: "unknown", text: `${ref} exists but git cannot read it` };
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
			return {
				kind: "unknown",
				text: `${ref} could not be inspected: ${String(error)}`,
			};
		}
	}
	const listed = git.run(repoRoot, [
		"for-each-ref",
		"--format=%(refname)",
		ref,
	]);
	if (listed.status === 0 && listed.stdout === "" && listed.stderr === "")
		return { kind: "gone" };
	return { kind: "unknown", text: describeFailure(listed) };
}

export function readBranchState(
	git: RemoveGit,
	repoRoot: string,
	branch: string,
): BranchState {
	const ref = `refs/heads/${branch}`;
	const symbolic = git.run(repoRoot, ["symbolic-ref", "-q", ref]);
	if (symbolic.status === 0)
		return { kind: "symbolic", target: symbolic.stdout.trim() };
	if (symbolic.status !== 1)
		return { kind: "unknown", text: describeFailure(symbolic) };

	const exists = git.run(repoRoot, ["show-ref", "--exists", ref]);
	if (exists.status === 0) return { kind: "present" };
	if (exists.status === 2) return { kind: "gone" };
	if (exists.status === 129)
		return readBranchStateWithoutExists(git, repoRoot, ref);
	return { kind: "unknown", text: describeFailure(exists) };
}
