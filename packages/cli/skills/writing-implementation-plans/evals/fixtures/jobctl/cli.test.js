import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const run = (...args) => execFileSync("node", ["cli.js", ...args], { encoding: "utf8" });

test("list --json prints every job as JSON", () => {
	assert.equal(JSON.parse(run("list", "--json")).length, 3);
});

test("status prints one line of counts", () => {
	assert.equal(run("status"), "running 1, queued 1, failed 1\n");
});
