import { describe, expect, it } from "vitest";
import {
	classifyClaudeEnvelope,
	createLatestRequestTracker,
	permissionDetail,
	permissionSubject,
} from "../packages/cli/src/runtime/permission-observation.ts";

describe("classifyClaudeEnvelope", () => {
	it("classifies Stop by event name, hook_event_name, and legacy payloads", () => {
		expect(classifyClaudeEnvelope("Stop", "{}")).toEqual({ kind: "stop" });
		expect(
			classifyClaudeEnvelope(undefined, '{"hook_event_name":"Stop","cwd":"/x"}'),
		).toEqual({ kind: "stop" });
		expect(classifyClaudeEnvelope(undefined, '{"cwd":"/x"}')).toEqual({
			kind: "stop",
		});
	});
	it("classifies PermissionRequest with a 200-char subject", () => {
		const raw = JSON.stringify({
			tool_name: "Bash",
			tool_input: { command: "a".repeat(300) },
			agent_id: "ag1",
		});
		const cls = classifyClaudeEnvelope("PermissionRequest", raw);
		expect(cls.kind).toBe("permission-request");
		if (cls.kind !== "permission-request") throw new Error("unreachable");
		expect(cls.subject.length).toBe(200);
		expect(cls.agentId).toBe("ag1");
		expect(cls.tool).toBe("Bash");
	});
	it("classifies Notification permission_prompt as waiting, others ignored", () => {
		expect(
			classifyClaudeEnvelope(
				"Notification",
				'{"notification_type":"permission_prompt"}',
			).kind,
		).toBe("permission-waiting");
		expect(
			classifyClaudeEnvelope("Notification", '{"notification_type":"idle_prompt"}')
				.kind,
		).toBe("ignore");
	});
	it("ignores malformed JSON", () => {
		expect(classifyClaudeEnvelope("PermissionRequest", "{nope")).toEqual({
			kind: "ignore",
		});
	});
});

describe("permissionSubject", () => {
	it("uses file_path for file tools and a JSON head otherwise", () => {
		expect(permissionSubject("Edit", { file_path: "/a/b.ts" })).toBe("/a/b.ts");
		const longPath = `/${"d/".repeat(150)}file.ts`;
		expect(permissionSubject("Write", { file_path: longPath })).toBe(longPath);
		expect(permissionSubject("Bash", { command: 5 })).toBe('{"command":5}');
		expect(permissionSubject("WebFetch", { url: "u" })).toBe('{"url":"u"}');
		expect(permissionSubject("Bash", undefined)).toBe("");
	});
});

describe("createLatestRequestTracker", () => {
	const req = (tool: string, subject: string, agentId: string | null = null) =>
		({ kind: "permission-request", tool, agentId, subject }) as const;
	const waiting = { kind: "permission-waiting", agentId: null } as const;

	it("deny mode: request is denied; waiting carries the latest request", () => {
		const t = createLatestRequestTracker("deny");
		expect(t.observe(req("Bash", "rm x"), "t1")?.kind).toBe("denied");
		expect(t.observe(waiting, "t2")).toMatchObject({
			kind: "waiting",
			tool: "Bash",
			agentId: null,
			subject: "rm x",
		});
		t.observe(req("Edit", "/f", "ag2"), "t3");
		expect(t.observe(waiting, "t4")).toMatchObject({
			kind: "waiting",
			tool: "Edit",
			agentId: "ag2",
			subject: "/f",
		});
	});
	it("waiting does not mix its own agent id into a prior request", () => {
		const t = createLatestRequestTracker("deny");
		t.observe(req("Bash", "rm x"), "t1");
		expect(
			t.observe({ kind: "permission-waiting", agentId: "ag9" }, "t2"),
		).toMatchObject({ agentId: null, tool: "Bash" });
	});
	it("deny mode: waiting without a prior request has no details", () => {
		const t = createLatestRequestTracker("deny");
		expect(t.observe(waiting, "t")).toMatchObject({
			kind: "waiting",
			tool: null,
			subject: null,
		});
	});
	it("signal mode: request is requested", () => {
		const t = createLatestRequestTracker("signal");
		expect(t.observe(req("Bash", "ls"), "t")?.kind).toBe("requested");
	});
	it("returns null for non-permission classes", () => {
		const t = createLatestRequestTracker("deny");
		expect(t.observe({ kind: "stop" }, "t")).toBeNull();
		expect(t.observe({ kind: "ignore" }, "t")).toBeNull();
	});
});

describe("permissionDetail", () => {
	const base = { kind: "denied", receivedAt: "t" } as const;
	it("formats main, subagent and unavailable", () => {
		expect(
			permissionDetail({ ...base, tool: "Bash", agentId: null, subject: "rm x" }),
		).toBe("main: Bash: rm x");
		expect(
			permissionDetail({ ...base, tool: "Bash", agentId: "ag1", subject: "rm x" }),
		).toBe("subagent ag1: Bash: rm x");
		expect(
			permissionDetail({ ...base, tool: null, agentId: null, subject: null }),
		).toBe("details unavailable");
	});
});
