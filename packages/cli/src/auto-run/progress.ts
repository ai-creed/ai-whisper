import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export interface TaskProgress {
	done: number;
	total: number;
	current: string | null;
}

const LEDGER_TITLE = "# Plan-execution ledger — plan: ";

// Task headings and fences follow the plan-execution skill's scripts/task-brief,
// so the total here matches the count the builder is working from.
const TASK_ID = "[A-Za-z0-9]+(?:\\.[A-Za-z0-9]+)*";
const TASK_HEADING = new RegExp(`^#+[ \\t]+Task[ \\t]+(${TASK_ID})`);
const FENCE = /^ {0,3}(`{3,}|~{3,})([^]*)$/;

const hasDigit = (id: string): boolean => /[0-9]/.test(id);

export function planTaskIds(planText: string): string[] {
	const ids: string[] = [];
	let fence: string | null = null;
	for (const line of planText.split("\n")) {
		const [, run, rest] = FENCE.exec(line.replace(/\r$/, "")) ?? [];
		if (run !== undefined && rest !== undefined) {
			if (fence === null) {
				if (run[0] !== "`" || !rest.includes("`")) {
					fence = run;
					continue;
				}
			} else if (run.startsWith(fence) && /^[ \t]*$/.test(rest)) {
				fence = null;
				continue;
			}
		}
		if (fence !== null) continue;
		const id = TASK_HEADING.exec(line)?.[1];
		if (id !== undefined && hasDigit(id)) ids.push(id);
	}
	return ids;
}

function newestLedger(worktree: string): string | null {
	const root = join(worktree, ".ai-whisper", "plan-execution");
	let newest: { ledger: string; mtimeMs: number } | null = null;
	for (const name of readdirSync(root)) {
		const ledger = join(root, name, "progress.md");
		if (!existsSync(ledger)) continue;
		const { mtimeMs } = statSync(join(root, name));
		if (newest === null || mtimeMs > newest.mtimeMs) {
			newest = { ledger, mtimeMs };
		}
	}
	return newest?.ledger ?? null;
}

function ledgerIds(ledger: string, after: string): string[] {
	const line = new RegExp(`^Task (${TASK_ID}): ${after}`, "gm");
	return Array.from(ledger.matchAll(line), (m) => m[1]!).filter(hasDigit);
}

export function readTaskProgress(worktree: string): TaskProgress | null {
	try {
		const path = newestLedger(worktree);
		if (path === null) return null;
		const ledger = readFileSync(path, "utf8");
		const title = ledger.split("\n", 1)[0]!;
		if (!title.startsWith(LEDGER_TITLE)) return null;
		const plan = title.slice(LEDGER_TITLE.length).trim();
		const total = planTaskIds(
			readFileSync(resolve(worktree, plan), "utf8"),
		).length;
		const complete = new Set(ledgerIds(ledger, "complete \\("));
		if (complete.size > total) return null;
		const current = ledgerIds(ledger, "base ")
			.filter((id) => !complete.has(id))
			.at(-1);
		return { done: complete.size, total, current: current ?? null };
	} catch {
		return null;
	}
}
