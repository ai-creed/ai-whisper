/**
 * Seat usage limits (claude.ai 5-hour window, ChatGPT plan quota) are an operator-account condition, not a
 * property of the system under test. A run that hits one is aborted and returned to pending rather than scored,
 * and the slice stops so later runs are not burned the same way.
 */

export { detectUsageLimit, UsageLimitWatcher } from "../../packages/cli/src/auto-run/usage-limit.ts";

export class QuotaExhaustedError extends Error {
	constructor(public readonly agent: string, public readonly detail: string) {
		super(`${agent} hit its usage limit: ${detail}`);
		this.name = "QuotaExhaustedError";
	}
}
