import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hashTree, HiddenChecksChangedError, loadRepoTask } from "../eval/runner/sdd/repo-task.ts";

const REMOVE = join(import.meta.dirname, "../eval/repo-tasks/auto-run-remove");
const STATUS_FACTS = join(REMOVE, "../auto-run-status-facts");

describe("repo tasks", () => {
	let tmp: string | undefined;
	afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });
	const copy = (): string => {
		tmp = mkdtempSync(join(tmpdir(), "repo-task-"));
		cpSync(REMOVE, tmp, { recursive: true });
		return tmp;
	};

	it("the approved hidden checks are the ones in the repository", () => {
		expect(loadRepoTask(REMOVE).scored).toBe(true);
		expect(loadRepoTask(STATUS_FACTS).scored).toBe(true);
	});

	it("the smoke task loads, is not scored and has no hidden checks", () => {
		expect(loadRepoTask(join(REMOVE, "../auto-run-json"))).toMatchObject({ scored: false, hiddenSha256: null });
	});

	it("a changed, added or renamed hidden file is refused", () => {
		const dir = copy();
		const before = hashTree(join(dir, "hidden"));
		writeFileSync(join(dir, "hidden", "extra.txt"), "");
		expect(hashTree(join(dir, "hidden"))).not.toBe(before);
		expect(() => loadRepoTask(dir)).toThrow(HiddenChecksChangedError);
		rmSync(join(dir, "hidden", "extra.txt"));
		expect(loadRepoTask(dir).slug).toBe("auto-run-remove");
		writeFileSync(join(dir, "hidden", "requirements.json"), "{}");
		expect(() => loadRepoTask(dir)).toThrow(HiddenChecksChangedError);
	});
});
