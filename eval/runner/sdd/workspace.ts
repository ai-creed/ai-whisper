import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { assertOutsideRepo } from "../paths.ts";
import type { RepoTask } from "./repo-task.ts";
import type { Vendor } from "./transcripts.ts";

export const SKILLS = ["writing-implementation-plans", "ai-whisper-plan-execution", "ai-whisper-code-review"] as const;
export const WORK_BRANCH = "feat/spec-build";

const run = (cmd: string, args: string[], cwd: string): string =>
	execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 }).trim();

/** Puts one commit's files in `dest`, without any history. */
export function exportCommit(repoRoot: string, commit: string, dest: string): void {
	mkdirSync(dest, { recursive: true });
	const tar = `${dest}.tar`;
	run("git", ["archive", "--format=tar", "-o", tar, commit], repoRoot);
	run("tar", ["-xf", tar, "-C", dest], repoRoot);
	run("rm", ["-f", tar], repoRoot);
}

/** The base commit plus the spec, as a new repository with one commit, no remote and none of the later objects. */
export function createWorkspace(input: { repoRoot: string; task: RepoTask; dest: string }): { baseline: string } {
	const { repoRoot, task, dest } = input;
	assertOutsideRepo("workspace", dest, repoRoot);
	exportCommit(repoRoot, task.baseCommit, dest);
	const spec = join(dest, task.specPath);
	mkdirSync(dirname(spec), { recursive: true });
	cpSync(join(task.dir, "spec.md"), spec);
	const git = (...args: string[]): string => run("git", ["-c", "user.name=eval", "-c", "user.email=eval@localhost", ...args], dest);
	git("init", "-q", "-b", WORK_BRANCH);
	// -f: some tracked files are also ignored, and a plain add drops them.
	git("add", "-Af");
	git("commit", "-q", "-m", "Project baseline with the approved spec");
	const expected = new Set(run("git", ["ls-tree", "-r", "--name-only", "-z", task.baseCommit], repoRoot).split("\0").filter(Boolean)).add(task.specPath);
	const actual = new Set(git("ls-files", "-z").split("\0").filter(Boolean));
	const wrong = [...expected].filter((f) => !actual.has(f)).concat([...actual].filter((f) => !expected.has(f)));
	if (wrong.length > 0) throw new Error(`workspace files differ from the base commit: ${wrong.slice(0, 5).join(", ")}`);
	return { baseline: git("rev-parse", "HEAD") };
}

/** Runs before any agent, on trusted code, so it may use the network. */
export function installAndBuild(dir: string, log: (text: string) => void): void {
	const env = { ...process.env, CI: "1" };
	for (const args of [["install", "--frozen-lockfile"], ["build"]]) log(execFileSync("pnpm", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 }));
}

/** A clean home folder: the three skills and a git identity, nothing of the operator's. */
export function createHome(input: { vendor: Vendor; home: string; skillsDir: string }): void {
	const skills = join(input.home, input.vendor === "claude" ? ".claude" : ".codex", "skills");
	mkdirSync(skills, { recursive: true });
	for (const s of SKILLS) cpSync(join(input.skillsDir, s), join(skills, s), { recursive: true, filter: (p) => relative(join(input.skillsDir, s), p).split("/")[0] !== "evals" });
	writeFileSync(join(input.home, ".gitconfig"), "[user]\n\tname = builder\n\temail = builder@localhost\n[init]\n\tdefaultBranch = main\n");
	chmodSync(input.home, 0o700);
}

export function copyTree(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	run("cp", ["-a", from, to], "/");
}

/** The installed dependencies of a checkout, relative to it. */
export function dependencyFolders(dir: string): string[] {
	return ["node_modules", ...readdirSync(join(dir, "packages")).map((p) => `packages/${p}/node_modules`)].filter((p) => existsSync(join(dir, p)));
}
