import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
	appendRunEvent,
	getAutoRunsDir,
	listRunRecords,
	newRunId,
	patchRunRecord,
	readRunEvents,
	readRunRecord,
	resolveRun,
	runDir,
	writeRunRecord,
	type RunRecord,
} from "../packages/cli/src/auto-run/run-store.ts";

function makeRecord(overrides: Partial<RunRecord> = {}): RunRecord {
	return {
		runId: "ar_20261129100211_a1b2c3",
		name: "topic",
		repoRoot: "/repo",
		worktree: "/repo/.worktrees/topic",
		branch: "auto-run/topic",
		baseCommit: "abc123",
		specPath: "docs/spec.md",
		specSha256: "deadbeef",
		implementer: "codex",
		reviewer: "claude",
		maxJudgementResumes: 3,
		setupCommand: null,
		createdAt: "2026-11-29T10:02:11.000Z",
		host: null,
		collabId: null,
		workflowId: null,
		...overrides,
	};
}

describe("auto-run run-store", () => {
	const originalEnv = process.env.AI_WHISPER_STATE_ROOT;
	let root: string;

	beforeEach(() => {
		root = mkdtempSync(path.join(os.tmpdir(), "auto-run-store-"));
		process.env.AI_WHISPER_STATE_ROOT = root;
	});
	afterEach(() => {
		if (originalEnv !== undefined) process.env.AI_WHISPER_STATE_ROOT = originalEnv;
		else delete process.env.AI_WHISPER_STATE_ROOT;
		rmSync(root, { recursive: true, force: true });
	});

	it("round-trips a run record", () => {
		const record = makeRecord({ host: { pid: 42, startTime: "t0" }, setupCommand: "pnpm i" });
		writeRunRecord(record);
		expect(getAutoRunsDir()).toBe(path.join(root, "auto-runs"));
		expect(readRunRecord(record.runId)).toEqual(record);
	});

	it("patchRunRecord merges and keeps other fields", () => {
		const record = makeRecord();
		writeRunRecord(record);
		const patched = patchRunRecord(record.runId, { collabId: "c1", workflowId: "w1" });
		expect(patched).toEqual({ ...record, collabId: "c1", workflowId: "w1" });
		expect(readRunRecord(record.runId)).toEqual(patched);
	});

	it("appendRunEvent then readRunEvents preserves order", () => {
		const id = "ar_20261129100211_a1b2c3";
		appendRunEvent(id, { at: "1", type: "host_started" });
		appendRunEvent(id, { at: "2", type: "parked", reason: "x" });
		expect(readRunEvents(id)).toEqual([
			{ at: "1", type: "host_started" },
			{ at: "2", type: "parked", reason: "x" },
		]);
	});

	it("readRunEvents skips a truncated last line", () => {
		const id = "ar_20261129100211_a1b2c3";
		appendRunEvent(id, { at: "1", type: "host_started" });
		const file = path.join(runDir(id), "events.jsonl");
		appendFileSync(file, '{"at":"x","type":"par');
		expect(readRunEvents(id)).toEqual([{ at: "1", type: "host_started" }]);
	});

	it("readRunEvents returns [] when there is no log", () => {
		expect(readRunEvents("ar_20261129100212_0e")).toEqual([]);
	});

	it("readRunRecord returns null for a folder with unparsable run.json, and listRunRecords omits it", () => {
		const good = makeRecord();
		writeRunRecord(good);
		const badDir = runDir("ar_20261129090000_bad");
		mkdirSync(badDir, { recursive: true });
		writeFileSync(path.join(badDir, "run.json"), "{not json");
		expect(readRunRecord("ar_20261129090000_bad")).toBeNull();
		expect(listRunRecords()).toEqual([good]);
	});

	it("listRunRecords returns newest first", () => {
		const older = makeRecord({ runId: "ar_20261129100000_1", createdAt: "2026-11-29T10:00:00.000Z" });
		const newer = makeRecord({ runId: "ar_20261129110000_2", createdAt: "2026-11-29T11:00:00.000Z" });
		writeRunRecord(older);
		writeRunRecord(newer);
		expect(listRunRecords().map((r) => r.runId)).toEqual(["ar_20261129110000_2", "ar_20261129100000_1"]);
	});

	it("resolveRun prefers an id, then the newest run with the name, and throws for an unknown name", () => {
		writeRunRecord(makeRecord({ runId: "ar_20261129100000_1", name: "alpha", createdAt: "2026-11-29T10:00:00.000Z" }));
		writeRunRecord(makeRecord({ runId: "ar_20261129110000_2", name: "alpha", createdAt: "2026-11-29T11:00:00.000Z" }));
		writeRunRecord(makeRecord({ runId: "ar_20261129120000_3", name: "ar_20261129100000_1", createdAt: "2026-11-29T12:00:00.000Z" }));
		expect(resolveRun("ar_20261129100000_1").runId).toBe("ar_20261129100000_1");
		expect(resolveRun("alpha").runId).toBe("ar_20261129110000_2");
		expect(() => resolveRun("nope")).toThrow("No auto-run named nope");
	});

	it("an id that is not a run id is never joined into a path: resolveRun treats it as a name", () => {
		writeRunRecord(makeRecord());
		expect(() => runDir("../../x")).toThrow('Invalid auto-run id: "../../x"');
		expect(readRunRecord("../../x")).toBeNull();
		expect(() => resolveRun("../../x")).toThrow("No auto-run named ../../x");
		expect(readRunEvents("../../x")).toEqual([]);
	});

	it("listRunRecords skips folders whose name is not a run id", () => {
		const good = makeRecord();
		writeRunRecord(good);
		const stray = path.join(getAutoRunsDir(), "notes");
		mkdirSync(stray, { recursive: true });
		writeFileSync(path.join(stray, "run.json"), JSON.stringify(makeRecord({ runId: "notes" })));
		expect(listRunRecords()).toEqual([good]);
	});

	it("newRunId formats timestamp and suffix", () => {
		expect(newRunId(new Date("2026-11-29T10:02:11Z"), () => "a1b2c3")).toBe("ar_20261129100211_a1b2c3");
	});
});
