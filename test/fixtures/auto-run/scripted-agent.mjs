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
//   limit-once       prints a usage-limit message instead of answering its first
//                    handoff, then answers it by itself LIMIT_ONCE_REPLY_MS later,
//                    as a provider does after its reset (the host's reset is
//                    AUTO_RUN_TEST_LIMIT_RESET_MS after the message)
//   limit-early      the same, but answers LIMIT_EARLY_REPLY_MS after the message,
//                    before the host resumes the paused workflow
//   limit-then-silent prints the limit message for its first handoff and answers
//                    it only once it receives the host's continue line
//   limit-hold       prints the limit message for its first handoff and never
//                    answers it
//   blocked-first    fetches its first handoff and replies that it is blocked
//                    (carrying the fake evaluator's BLOCKED_MARKER, so the
//                    evaluator escalates and the workflow halts)
// Every script except limit-hold answers later handoffs normally. When the
// continue line reaches the agent it is logged to continue-lines.log.
// AUTO_RUN_TEST_WHISPER is the built CLI entry. AUTO_RUN_TEST_LOG is a folder
// where each reply is kept as <handoff id>.reply.txt and logged to replies.jsonl.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BLOCKED_MARKER } from "./fake-evaluator-server.mjs";

const script = process.env.AUTO_RUN_TEST_SCRIPT ?? "ok";
const whisper = process.env.AUTO_RUN_TEST_WHISPER;
const logDir = process.env.AUTO_RUN_TEST_LOG;
const agent = process.env.AI_WHISPER_AGENT ?? "unknown";
const LIMIT_MESSAGE = "You've hit your session limit · resets 3pm (UTC)\n";
const CONTINUE_TEXT = "Your usage limit has reset. Continue the task";
const LIMIT_ONCE_REPLY_MS = 8000;
const LIMIT_EARLY_REPLY_MS = 1000;
const LIMITED_SCRIPTS = ["limit-once", "limit-early", "limit-then-silent", "limit-hold"];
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

let answered = 0;

function answer(phase, handoffId) {
	run(["handoff", "show", handoffId]);
	answered += 1;
	if (script === "blocked-first" && answered === 1) {
		sendReply(
			phase,
			handoffId,
			`Scripted ${agent} cannot finish handoff ${handoffId} in phase ${phase}: a required input is missing and it is not mine to supply. I am blocked until someone decides how to proceed. ${BLOCKED_MARKER}`,
		);
		return;
	}
	let text = `Scripted ${agent} finished handoff ${handoffId} in phase ${phase}: the requested work is complete and there are no blocking findings. Verification passed, so nothing further is needed for this step.`;
	if (phase === "plan-execution") {
		text += ` The change is commit ${commitWork(handoffId)}.`;
	}
	sendReply(phase, handoffId, text);
}

function sendReply(phase, handoffId, text) {
	const file = join(logDir, `${handoffId}.reply.txt`);
	writeFileSync(file, text);
	process.stdout.write(run(["handoff", "reply", handoffId, "--file", file]));
	appendFileSync(
		join(logDir, "replies.jsonl"),
		`${JSON.stringify({ agent, handoffId, phase, text, at: new Date().toISOString() })}\n`,
	);
	process.stdout.write(run(["turn", "done"]));
}

const seen = new Set();
const queue = [];
let busy = false;
let buffer = "";
/** The handoff the limit message interrupted, until it is answered. */
let limited = null;
let limitShown = false;
let continueSeen = false;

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

/** Limit scripts: the first handoff gets the limit message instead of an answer. */
function interceptFirst(entry) {
	if (!LIMITED_SCRIPTS.includes(script) || limitShown) return false;
	limitShown = true;
	limited = entry;
	process.stdout.write(LIMIT_MESSAGE);
	const replyMs =
		script === "limit-once" ? LIMIT_ONCE_REPLY_MS : script === "limit-early" ? LIMIT_EARLY_REPLY_MS : null;
	if (replyMs !== null) setTimeout(answerLimited, replyMs);
	return true;
}

function answerLimited() {
	if (!limited) return;
	queue.push(limited);
	limited = null;
	setImmediate(drain);
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	if (script === "silent") return;
	buffer = (buffer + chunk).slice(-8192);
	if (!continueSeen && buffer.includes(CONTINUE_TEXT)) {
		continueSeen = true;
		appendFileSync(join(logDir, "continue-lines.log"), `${agent}\n`);
		if (script === "limit-then-silent") answerLimited();
	}
	for (const match of buffer.matchAll(NOTICE)) {
		const [, phase, handoffId] = match;
		if (seen.has(handoffId)) continue;
		seen.add(handoffId);
		if (interceptFirst({ phase, handoffId })) continue;
		queue.push({ phase, handoffId });
	}
	setImmediate(drain);
});

const exit = () => process.exit(0);
process.on("SIGTERM", exit);
process.on("SIGINT", exit);
setInterval(() => {}, 1 << 30);
