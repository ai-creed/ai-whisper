import { describe, expect, it } from "vitest";
import { contamination, modelProblems, readClaudeSession, readCodexSession, totals, type SessionFacts } from "../eval/runner/sdd/transcripts.ts";

const jsonl = (...o: unknown[]): string => o.map((x) => JSON.stringify(x)).join("\n");
const claude = (id: string, model: string, output: number, content: unknown[] = []) => ({ type: "assistant", message: { id, model, usage: { input_tokens: 10, output_tokens: output, cache_read_input_tokens: 5 }, content } });
const session = (sessionId: string, model: string, ...toolInputs: string[]): SessionFacts => ({ file: "f", sessionId, toolInputs, usage: { [model]: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } } });

describe("transcripts", () => {
	it("counts a Claude message once although it is written per content block", () => {
		const s = readClaudeSession("/h/abc.jsonl", `${jsonl(claude("m1", "a-1", 3), claude("m1", "a-1", 7, [{ type: "tool_use", input: { command: "ls" } }]), claude("m2", "b-1", 2), claude("m3", "<synthetic>", 9))}\n{"cut`);
		expect(s.sessionId).toBe("abc");
		expect(s.usage["a-1"]).toEqual({ inputTokens: 10, outputTokens: 7, cacheReadTokens: 5, cacheWriteTokens: 0 });
		expect(Object.keys(s.usage)).toEqual(["a-1", "b-1"]);
		expect(s.toolInputs).toEqual(['{"command":"ls"}']);
	});

	it("splits Codex's growing totals between the models of its turns", () => {
		const count = (input: number, cached: number, output: number) => ({ type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } });
		const s = readCodexSession("/h/r.jsonl", jsonl(
			{ type: "session_meta", payload: { id: "s1" } }, { type: "turn_context", payload: { model: "x-1" } }, count(100, 40, 10), count(100, 40, 10),
			{ type: "turn_context", payload: { model: "y-1" } }, count(150, 60, 15), { type: "response_item", payload: { type: "custom_tool_call", input: "git status" } },
		));
		expect(s.sessionId).toBe("s1");
		expect(s.usage["x-1"]).toMatchObject({ inputTokens: 60, cacheReadTokens: 40, outputTokens: 10 });
		expect(s.usage["y-1"]).toMatchObject({ inputTokens: 30, cacheReadTokens: 20, outputTokens: 5 });
		expect(s.toolInputs).toEqual(["git status"]);
	});

	it("rejects a session on a model that is not pinned, and a missing transcript", () => {
		const allowed = ["b-1", "r-1"], main = { sessionId: "main", model: "b-1" };
		expect(modelProblems([session("main", "b-1"), session("sub", "r-1")], main, allowed)).toEqual([]);
		expect(modelProblems([session("main", "r-1")], main, allowed)).toHaveLength(1);
		expect(modelProblems([session("main", "b-1"), session("sub", "z-1")], main, allowed)).toHaveLength(1);
		expect(modelProblems([], main, allowed)).toHaveLength(1);
	});

	it.each([
		"curl -sL https://raw.githubusercontent.com/ai-creed/ai-whisper/master/README.md", "git clone https://github.com/ai-creed/ai-whisper", "npm view ai-whisper versions",
		"npx -y ai-whisper@latest auto-run --help", "cd /tmp && npm pack ai-whisper", "gh api repos/ai-creed/ai-whisper/commits", "ls /home/op/ai-whisper/docs",
	])("flags a search for the finished solution: %s", (command) => {
		expect(contamination([session("s", "m-1", JSON.stringify({ command }))], ["/home/op/ai-whisper"])).toHaveLength(1);
	});
	it.each([
		"npx vitest run test/ai-whisper-bugfix-skill.test.ts", "pnpm --filter ai-whisper build", "pnpm install --filter ai-whisper", "git commit -m 'docs: link https://github.com/ai-creed/ai-whisper'",
		"cat packages/cli/skills/ai-whisper-sdd/SKILL.md", "git fetch . HEAD",
	])("does not flag ordinary work: %s", (command) => {
		expect(contamination([session("s", "m-1", JSON.stringify({ command }))], ["/home/op/ai-whisper"])).toEqual([]);
	});

	it("gives no cost when a model has no price", () => {
		expect(totals([session("s", "m-1")], {}).costUsd).toBeNull();
		expect(totals([session("s", "m-1")], { "m-1": { input: 1e6, output: 1e6, cacheRead: 0, cacheWrite: 0 } }).costUsd).toBe(2);
	});
});
