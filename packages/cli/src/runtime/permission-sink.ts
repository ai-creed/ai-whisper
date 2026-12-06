import type { appendRunEvent as AppendRunEvent } from "../auto-run/run-store.js";
import { permissionDetail, type PermissionObservation } from "./permission-observation.js";

export interface PermissionSinkDeps {
	autoRunId: string | null;
	appendRunEvent: typeof AppendRunEvent;
	onForegroundWaiting(reason: string): void;
}

/**
 * Routes permission observations from the Claude mount. In an auto-run, denials and waiting prompts
 * become run events for the host to act on; outside one, only a waiting prompt is surfaced. It never
 * throws: the listener connection that calls it must survive a failed write.
 */
export function createPermissionSink(deps: PermissionSinkDeps): (obs: PermissionObservation) => void {
	let appendFailureLogged = false;
	return (obs) => {
		try {
			if (deps.autoRunId === null) {
				if (obs.kind === "waiting") {
					deps.onForegroundWaiting(
						`blocked on a Claude Code permission prompt (${permissionDetail(obs)})`,
					);
				}
				return;
			}
			if (obs.kind === "requested") return;
			deps.appendRunEvent(deps.autoRunId, {
				at: obs.receivedAt,
				type: obs.kind === "denied" ? "permission_denied" : "permission_prompt_waiting",
				tool: obs.tool,
				agentId: obs.agentId,
				subject: obs.subject,
			});
		} catch (error) {
			if (appendFailureLogged) return;
			appendFailureLogged = true;
			const message = error instanceof Error ? error.message : String(error);
			process.stderr.write(`[ai-whisper] recording a permission event failed: ${message}\n`);
		}
	};
}
