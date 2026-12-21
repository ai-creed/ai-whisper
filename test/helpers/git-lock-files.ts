import { readdirSync } from "node:fs";
import { join } from "node:path";

/** Every `*.lock` path under `<repo>/.git`, recursively, sorted. */
export function lockFiles(repo: string): string[] {
	const found: string[] = [];
	const walk = (dir: string): void => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (entry.name.endsWith(".lock")) found.push(path);
		}
	};
	walk(join(repo, ".git"));
	return found.sort();
}
