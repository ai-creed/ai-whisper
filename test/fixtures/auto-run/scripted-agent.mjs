#!/usr/bin/env node
// Stand-in for a mounted provider binary (wired through AI_WHISPER_CLAUDE_CMD /
// AI_WHISPER_CODEX_CMD) in the auto-run end-to-end tests. It answers each
// notice-path handoff the way a real agent does: `whisper handoff show`, a
// written reply, `whisper handoff reply --file`, then `whisper turn done`.
//
// AUTO_RUN_TEST_SCRIPT selects the behaviour:
//   ok               (default) answers every handoff
//   exit-after-first exits after its first reply
//   silent           never answers
// AUTO_RUN_TEST_WHISPER is the built CLI entry. AUTO_RUN_TEST_LOG is a folder
// where each reply is kept as <handoff id>.reply.txt and logged to replies.jsonl.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const script = process.env.AUTO_RUN_TEST_SCRIPT ?? "ok";
const whisper = process.env.AUTO_RUN_TEST_WHISPER;
const logDir = process.env.AUTO_RUN_TEST_LOG;
const agent = process.env.AI_WHISPER_AGENT ?? "unknown";
const NOTICE =
	/\(([a-z-]+), round [0-9-]+\): run `whisper handoff show (ho_[A-Za-z0-9_-]+)`/g;

process.stdout.write(`scripted agent ${agent} ready (${script})\n`);

if (!whisper || !logDir) {
	process.stdout.write(
		"scripted agent: AUTO_RUN_TEST_WHISPER and AUTO_RUN_TEST_LOG are required\n",
	);
	process.exit(2);
}
mkdirSync(logDir, { recursive: true });

function run(args) {
	return execFileSync(process.execPath, [whisper, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 60_000,
	});
}

function git(args) {
	return execFileSync("git", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
	}).trim();
}

/** The minimum a real implementer leaves behind in plan-execution: one commit. */
function commitWork(handoffId) {
	writeFileSync(`scripted-${handoffId}.txt`, `work for ${handoffId}\n`);
	git(["add", "--", `scripted-${handoffId}.txt`]);
	git(["commit", "-q", "-m", `feat: scripted work for ${handoffId}`]);
	return git(["rev-parse", "HEAD"]);
}

function answer(phase, handoffId) {
	run(["handoff", "show", handoffId]);
	let text = `Scripted ${agent} finished handoff ${handoffId} in phase ${phase}: the requested work is complete and there are no blocking findings. Verification passed, so nothing further is needed for this step.`;
	if (phase === "plan-execution") {
		text += ` The change is commit ${commitWork(handoffId)}.`;
	}
	const file = join(logDir, `${handoffId}.reply.txt`);
	writeFileSync(file, text);
	process.stdout.write(run(["handoff", "reply", handoffId, "--file", file]));
	appendFileSync(
		join(logDir, "replies.jsonl"),
		`${JSON.stringify({ agent, handoffId, phase, text })}\n`,
	);
	process.stdout.write(run(["turn", "done"]));
}

const seen = new Set();
const queue = [];
let busy = false;
let buffer = "";

function drain() {
	if (busy) return;
	busy = true;
	try {
		while (queue.length > 0) {
			const { phase, handoffId } = queue.shift();
			try {
				answer(phase, handoffId);
			} catch (error) {
				const detail =
					error && typeof error === "object" && "stdout" in error
						? `${error.stdout}${error.stderr}`
						: String(error);
				process.stdout.write(
					`scripted agent: handoff ${handoffId} failed: ${detail}\n`,
				);
			}
			if (script === "exit-after-first") process.exit(0);
		}
	} finally {
		busy = false;
	}
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	if (script === "silent") return;
	buffer = (buffer + chunk).slice(-8192);
	for (const match of buffer.matchAll(NOTICE)) {
		const [, phase, handoffId] = match;
		if (seen.has(handoffId)) continue;
		seen.add(handoffId);
		queue.push({ phase, handoffId });
	}
	setImmediate(drain);
});

const exit = () => process.exit(0);
process.on("SIGTERM", exit);
process.on("SIGINT", exit);
setInterval(() => {}, 1 << 30);
