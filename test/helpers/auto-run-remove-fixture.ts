import type { RemoveGit } from "../../packages/cli/src/auto-run/remove-git.ts";

/** Wraps `git` so that `show-ref --exists` answers like a git older than 2.43. */
export function withoutExists(git: RemoveGit): RemoveGit {
	return {
		run(cwd, args) {
			if (args[0] === "show-ref" && args.includes("--exists")) {
				return { status: 129, stdout: "", stderr: "usage" };
			}
			return git.run(cwd, args);
		},
		prepareHold: (cwd, lines) => git.prepareHold(cwd, lines),
	};
}
