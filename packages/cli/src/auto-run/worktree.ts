import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

const RUN_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/;

function git(cwd: string, args: string[]): string {
	return execFileSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

export function validateRunName(name: string): void {
	if (!RUN_NAME_PATTERN.test(name)) {
		throw new Error(
			`Invalid run name "${name}": use lowercase letters, digits and dashes (1-63 chars, starting with a letter or digit).`,
		);
	}
}

export function resolveSpec(input: { cwd: string; spec: string }): {
	repoRoot: string;
	specPath: string;
	bytes: Buffer;
	sha256: string;
} {
	const requested = input.spec.startsWith("@")
		? input.spec.slice(1)
		: input.spec;
	const absolute = resolve(input.cwd, requested);
	if (!existsSync(absolute)) {
		throw new Error(`Spec file not found: ${absolute}`);
	}
	if (statSync(absolute).isDirectory()) {
		throw new Error(`Spec path is a directory, not a file: ${absolute}`);
	}
	const repoRoot = realpathSync(
		git(input.cwd, ["rev-parse", "--show-toplevel"]),
	);
	const specPath = relative(repoRoot, realpathSync(absolute));
	if (specPath.startsWith("..") || isAbsolute(specPath)) {
		throw new Error(
			`Spec file is outside the repo root ${repoRoot}: ${absolute}`,
		);
	}
	const bytes = readFileSync(absolute);
	return {
		repoRoot,
		specPath,
		bytes,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	};
}

export function prepareWorktree(input: {
	repoRoot: string;
	name: string;
	branch: string;
	base: string;
	specPath: string;
	specBytes: Buffer;
}): { worktree: string; baseCommit: string; specCommitted: boolean } {
	const worktree = join(input.repoRoot, ".worktrees", input.name);
	if (existsSync(worktree)) {
		throw new Error(`Worktree folder already exists: ${worktree}`);
	}
	try {
		git(input.repoRoot, [
			"show-ref",
			"--verify",
			"--quiet",
			`refs/heads/${input.branch}`,
		]);
		throw new Error(`Branch already exists: ${input.branch}`);
	} catch (error) {
		if (error instanceof Error && error.message.startsWith("Branch already")) {
			throw error;
		}
	}

	git(input.repoRoot, [
		"worktree",
		"add",
		"-b",
		input.branch,
		join(".worktrees", input.name),
		input.base,
	]);
	const baseCommit = git(worktree, ["rev-parse", "HEAD"]);

	const target = join(worktree, input.specPath);
	if (existsSync(target) && readFileSync(target).equals(input.specBytes)) {
		return { worktree, baseCommit, specCommitted: false };
	}
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, input.specBytes);
	git(worktree, ["add", "-f", "--", input.specPath]);
	git(worktree, [
		"commit",
		"-q",
		"-m",
		`docs(spec): ${input.specPath} for auto-run ${input.name}`,
		"--only",
		"--",
		input.specPath,
	]);
	return { worktree, baseCommit, specCommitted: true };
}
