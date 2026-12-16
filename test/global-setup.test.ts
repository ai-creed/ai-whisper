import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { describe, expect, it } from "vitest";

function isInside(child: string, parent: string): boolean {
	return child === parent || child.startsWith(parent + sep);
}

describe("vitest global setup run folder", () => {
	it("exposes the run folder in AIW_TEST_RUN_DIR", () => {
		const runDir = process.env.AIW_TEST_RUN_DIR;
		expect(runDir).toBeTruthy();
		expect(basename(runDir!)).toMatch(/^aiw-test-run-/);
	});

	it("points os.tmpdir() inside the run folder", () => {
		const runDir = process.env.AIW_TEST_RUN_DIR!;
		expect(runDir).toBeTruthy();
		expect(isInside(realpathSync(tmpdir()), runDir)).toBe(true);
	});

	it("puts folders made with mkdtemp under tmpdir() inside the run folder", () => {
		const runDir = process.env.AIW_TEST_RUN_DIR!;
		expect(runDir).toBeTruthy();
		const made = realpathSync(mkdtempSync(join(tmpdir(), "aiw-global-setup-")));
		expect(isInside(dirname(made), runDir)).toBe(true);
	});
});
