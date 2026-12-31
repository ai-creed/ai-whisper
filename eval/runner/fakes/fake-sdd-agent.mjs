#!/usr/bin/env node
// Stand-in for `claude -p` and `codex exec` in single-vendor SDD dry runs: no API and no model.
// Reviewers return one finding in round 1 and approve in round 2, except that Codex never approves the plan. The Claude
// builder stops once in code review with a question. The builder installs a finished build
// from `solutions/execution.tar` and, for the code-review fix, `solutions/fix.tar`, both beside this file.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const codex = args[0] === "exec";
if (args.includes("--version")) { console.log("0.0.0 (fake)"); process.exit(0); }
const after = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const model = after("--model");
const resumed = after(codex ? "resume" : "--resume");
const session = resumed ?? randomUUID();
const prompt = readFileSync(0, "utf8");
const [, role = "", phase = "", round = ""] = /^You are the (\w+) in .*: phase ([\w-]+), round (\d+)\./.exec(prompt) ?? [];
const git = (...a) => execFileSync("git", a, { encoding: "utf8" }).trim();

const transcript = codex
	? join(process.env.HOME, ".codex", "sessions", "2026", `rollout-${session}.jsonl`)
	: join(process.env.HOME, ".claude", "projects", "project", `${session}.jsonl`);
if (resumed && !existsSync(transcript)) { console.error(`No conversation found with session ID: ${session}`); process.exit(1); }
mkdirSync(dirname(transcript), { recursive: true });
const record = (o) => appendFileSync(transcript, `${JSON.stringify(o)}\n`);

function commitAll(message, solution) {
	const tar = join(import.meta.dirname, "solutions", `${solution}.tar`);
	if (existsSync(tar)) {
		git("rm", "-rq", "--cached", ".");
		execFileSync("tar", ["-xf", tar]);
	} else writeFileSync(`${solution}.txt`, `${solution}\n`);
	git("add", "-A");
	git("commit", "-qm", message);
}

function reply() {
	if (role === "reviewer") {
		const matrix = "Review matrix:\n| Requirement | Evidence | Test/verification evidence | Result |\n| all | read | run | see below |\n";
		return round === "1" || (codex && phase === "plan-writing")
			? `${matrix}\nFindings:\n- The ${phase} result misses one requirement.\n\nNon-blocking risks:\n- None.`
			: `${matrix}\nApproved. Every requirement holds after the fix.\n\nNon-blocking risks:\n- I cannot proceed to test a real provider.`;
	}
	if (phase === "spec-refining") {
		const spec = git("ls-files", "docs/superpowers/specs").split("\n").at(-1);
		appendFileSync(spec, "\nClarified after review.\n");
		return "I clarified the requirement the reviewer named. The spec now states it.";
	}
	if (phase === "plan-writing") {
		const plan = /docs\/superpowers\/plans\/[\w.-]+\.md/.exec(prompt)?.[0] ?? "docs/superpowers/plans/plan.md";
		mkdirSync(dirname(plan), { recursive: true });
		appendFileSync(plan, `# Plan, round ${round}\n`);
		return "I wrote the plan. It has one task that covers the spec.";
	}
	if (!codex && phase === "code-review" && !prompt.includes("standing answer")) return "CANNOT PROCEED. The spec leaves one point open.\n\nNothing was changed.";
	if (phase === "plan-execution") commitAll("build", "execution");
	else commitAll("fix the finding", "fix");
	return `Committed ${git("rev-parse", "HEAD")}. The full suite passes.`;
}

const text = reply();
const id = randomUUID();
if (codex) {
	if (!resumed) record({ type: "session_meta", payload: { id: session, cwd: process.cwd() } });
	record({ type: "turn_context", payload: { model } });
	record({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } } } });
	console.log(JSON.stringify({ type: "thread.started", thread_id: session }));
	console.log(JSON.stringify({ type: "item.completed", item: { id: "item_0", type: "agent_message", text } }));
	console.log(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1000, output_tokens: 50 } }));
} else {
	record({ type: "assistant", message: { id, model, usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 400 }, content: [{ type: "tool_use", name: "Bash", input: { command: "git status" } }] } });
	console.log(JSON.stringify({ type: "system", subtype: "init", session_id: session }));
	console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, session_id: session, result: text }));
}
