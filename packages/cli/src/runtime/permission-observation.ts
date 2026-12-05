const SUBJECT_MAX = 200;
const FILE_TOOLS = new Set(["Edit", "Write", "Read", "NotebookEdit", "MultiEdit"]);

export type PermissionObservation = {
	kind: "denied" | "requested" | "waiting";
	tool: string | null;
	agentId: string | null;
	subject: string | null;
	receivedAt: string;
};

export type ClaudeEnvelopeClass =
	| { kind: "stop" }
	| { kind: "permission-request"; tool: string; agentId: string | null; subject: string }
	| { kind: "permission-waiting"; agentId: string | null }
	| { kind: "ignore" };

function isRecord(v: unknown): v is Record<string, unknown> {
	return typeof v === "object" && v !== null && !Array.isArray(v);
}

function jsonHead(value: unknown): string {
	try {
		return (JSON.stringify(value) ?? "").slice(0, SUBJECT_MAX);
	} catch {
		return "";
	}
}

export function permissionSubject(toolName: string, toolInput: unknown): string {
	if (toolInput === undefined || toolInput === null) return "";
	if (isRecord(toolInput)) {
		if (FILE_TOOLS.has(toolName) && typeof toolInput["file_path"] === "string") {
			return toolInput["file_path"].slice(0, SUBJECT_MAX);
		}
		if (toolName === "Bash" && typeof toolInput["command"] === "string") {
			return toolInput["command"].slice(0, SUBJECT_MAX);
		}
	}
	return jsonHead(toolInput);
}

function parseRecord(raw: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(raw);
		return isRecord(parsed) ? parsed : null;
	} catch {
		return null;
	}
}

function agentIdOf(payload: Record<string, unknown>): string | null {
	const id = payload["agent_id"];
	return typeof id === "string" && id !== "" ? id : null;
}

export function classifyClaudeEnvelope(
	event: string | undefined,
	raw: string,
): ClaudeEnvelopeClass {
	const payload = parseRecord(raw);
	if (!payload) return { kind: "ignore" };
	const name =
		event ??
		(typeof payload["hook_event_name"] === "string"
			? payload["hook_event_name"]
			: "Stop");
	if (name === "Stop") return { kind: "stop" };
	if (name === "PermissionRequest") {
		const tool = typeof payload["tool_name"] === "string" ? payload["tool_name"] : "";
		return {
			kind: "permission-request",
			tool,
			agentId: agentIdOf(payload),
			subject: permissionSubject(tool, payload["tool_input"]),
		};
	}
	if (name === "Notification" && payload["notification_type"] === "permission_prompt") {
		return { kind: "permission-waiting", agentId: agentIdOf(payload) };
	}
	return { kind: "ignore" };
}

export function createLatestRequestTracker(mode: "deny" | "signal"): {
	observe(cls: ClaudeEnvelopeClass, receivedAt: string): PermissionObservation | null;
} {
	let latest: { tool: string; agentId: string | null; subject: string } | null = null;
	return {
		observe(cls, receivedAt) {
			if (cls.kind === "permission-request") {
				latest = { tool: cls.tool, agentId: cls.agentId, subject: cls.subject };
				return {
					kind: mode === "deny" ? "denied" : "requested",
					tool: cls.tool,
					agentId: cls.agentId,
					subject: cls.subject,
					receivedAt,
				};
			}
			if (cls.kind === "permission-waiting") {
				return {
					kind: "waiting",
					tool: latest?.tool ?? null,
					agentId: latest ? latest.agentId : cls.agentId,
					subject: latest?.subject ?? null,
					receivedAt,
				};
			}
			return null;
		},
	};
}

export function permissionDetail(obs: PermissionObservation): string {
	if (obs.tool === null || obs.subject === null) return "details unavailable";
	const who = obs.agentId === null ? "main" : `subagent ${obs.agentId}`;
	return `${who}: ${obs.tool}: ${obs.subject}`;
}
