import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** `eval/repo-tasks/<slug>/task.json`: an old commit of this repository plus the spec to build on top of it. */
export const repoTaskSchema = z.object({
	slug: z.string().regex(/^[a-z0-9-]+$/),
	baseCommit: z.string().regex(/^[0-9a-f]{40}$/),
	/** Where `spec.md` goes in the workspace. */
	specPath: z.string().endsWith("-design.md"),
	/** The date the plan file name starts with. */
	planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
	/** Smoke tasks prove the runner and are never compared. */
	scored: z.boolean(),
	limits: z.object({ runSeconds: z.number().int().positive(), sessionSeconds: z.number().int().positive() }),
	/** SHA-256 of `hidden/` as the operator approved it; null when the task has no hidden checks. */
	hiddenSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
	/** Finished builds of this task that already exist, and how many requirements each must pass. */
	knownBuilds: z.array(z.object({ name: z.string(), commit: z.string().regex(/^[0-9a-f]{40}$/), requirementsPassed: z.number().int().nonnegative() })).default([]),
});
export type RepoTask = z.infer<typeof repoTaskSchema> & { dir: string };

/** One hash for a folder: every file's relative path and content, in a fixed order. */
export function hashTree(dir: string): string {
	const files = readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => !e.isDirectory())
		.map((e) => {
			if (!e.isFile()) throw new Error(`${join(e.parentPath, e.name)}: only plain files can be hashed`);
			return join(e.parentPath, e.name).slice(dir.length + 1);
		})
		.sort((a, b) => (a < b ? -1 : 1));
	const hash = createHash("sha256");
	for (const f of files) hash.update(`${f}\0${createHash("sha256").update(readFileSync(join(dir, f))).digest("hex")}\n`);
	return hash.digest("hex");
}

export class HiddenChecksChangedError extends Error {}

export function loadRepoTask(dir: string): RepoTask {
	const task = { ...repoTaskSchema.parse(JSON.parse(readFileSync(join(dir, "task.json"), "utf8"))), dir };
	if (!existsSync(join(dir, "spec.md"))) throw new Error(`${dir}: spec.md is missing`);
	const hidden = join(dir, "hidden");
	if (task.hiddenSha256 === null) {
		if (existsSync(hidden)) throw new Error(`${dir}: hidden/ exists but task.json pins no hash for it`);
	} else if (hashTree(hidden) !== task.hiddenSha256) {
		throw new HiddenChecksChangedError(`${hidden} is not the set the operator approved: expected ${task.hiddenSha256}, found ${hashTree(hidden)}`);
	}
	return task;
}
