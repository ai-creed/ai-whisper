import { afterEach, describe, expect, it } from "vitest";
import { RearmingLimitWatcher, UsageLimitWatcher, detectUsageLimit, parseResetTime } from "../packages/cli/src/auto-run/usage-limit.ts";

const originalTz = process.env.TZ;
afterEach(() => {
	if (originalTz === undefined) delete process.env.TZ;
	else process.env.TZ = originalTz;
});

describe("parseResetTime", () => {
	const now = Date.UTC(2026, 10, 29, 10, 0, 0); // 2026-11-29 10:00 UTC, a Sunday

	it("reads `resets 3pm` in the local zone as the next occurrence", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("You've hit your limit · resets 3pm", now)).toBe(Date.UTC(2026, 10, 29, 15));
	});
	it("reads `resets at 3:30 PM`", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("limit reached, resets at 3:30 PM", now)).toBe(Date.UTC(2026, 10, 29, 15, 30));
	});
	it("reads a 24-hour `try again at 15:00`", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("Upgrade to Pro, or try again at 15:00.", now)).toBe(Date.UTC(2026, 10, 29, 15));
	});
	it("reads a 12-hour codex hint with minutes", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("You've hit your usage limit. (try again at 4:00 PM)", now)).toBe(Date.UTC(2026, 10, 29, 16));
	});
	it("uses the local zone when none is given", () => {
		process.env.TZ = "Asia/Saigon";
		// 10:00 UTC is 17:00 in Saigon, so 3pm local has passed and rolls to tomorrow: 08:00 UTC next day
		expect(parseResetTime("resets 3pm", now)).toBe(Date.UTC(2026, 10, 30, 8));
	});
	it("rolls a time earlier than now to the next day", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("resets 9am", now)).toBe(Date.UTC(2026, 10, 30, 9));
	});
	it("keeps a time equal to now instead of rolling it to the next day", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("resets 10am", now)).toBe(Date.UTC(2026, 10, 29, 10));
	});
	it("keeps the codex reset minute when the limit is shown again seconds after it", () => {
		process.env.TZ = "UTC";
		const codex =
			"You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/ usage to purchase more credits or try again at 5:12 AM.";
		expect(parseResetTime(codex, Date.UTC(2026, 10, 29, 5, 12, 4))).toBe(Date.UTC(2026, 10, 29, 5, 12));
	});
	it("keeps a reset time that passed up to 15 minutes ago", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("try again at 10:25 AM.", Date.UTC(2026, 10, 29, 10, 35, 4))).toBe(Date.UTC(2026, 10, 29, 10, 25));
		expect(parseResetTime("try again at 10:25 AM.", Date.UTC(2026, 10, 29, 10, 40))).toBe(Date.UTC(2026, 10, 29, 10, 25));
	});
	it("rolls a reset time more than 15 minutes past to the next day", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("try again at 10:25 AM.", Date.UTC(2026, 10, 29, 10, 40, 1))).toBe(Date.UTC(2026, 10, 30, 10, 25));
	});
	it("keeps a reset time that just passed before midnight", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("try again at 11:58 PM.", Date.UTC(2026, 10, 30, 0, 5))).toBe(Date.UTC(2026, 10, 29, 23, 58));
	});
	it("honours a parenthesised IANA zone regardless of the local zone", () => {
		process.env.TZ = "UTC";
		// 4pm Saigon (UTC+7) is 09:00 UTC; now is 10:00 UTC, so it has passed and rolls to tomorrow
		expect(parseResetTime("You've hit your limit · resets 4pm (Asia/Saigon)", now)).toBe(Date.UTC(2026, 10, 30, 9));
		expect(parseResetTime("resets 6pm (Asia/Saigon)", now)).toBe(Date.UTC(2026, 10, 29, 11));
		// 5pm Saigon is 10:00 UTC, equal to now, so it is kept (just reset)
		expect(parseResetTime("resets 5pm (Asia/Saigon)", now)).toBe(Date.UTC(2026, 10, 29, 10));
	});
	it("handles a zone with daylight saving", () => {
		process.env.TZ = "UTC";
		// New York is UTC-5 in late November: 3pm is 20:00 UTC
		expect(parseResetTime("resets 3pm (America/New_York)", now)).toBe(Date.UTC(2026, 10, 29, 20));
	});
	it("reads a weekday prefix as the next such day", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("You've hit your weekly limit · resets Mon 9am", now)).toBe(Date.UTC(2026, 10, 30, 9));
	});
	it("reads the other spike formats", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("Claude usage limit reached. Your limit will reset at 3pm.", now)).toBe(Date.UTC(2026, 10, 29, 15));
		expect(parseResetTime("5-hour limit reached ∙ resets 3pm", now)).toBe(Date.UTC(2026, 10, 29, 15));
	});
	it("rolls over a daylight-saving change using the wall clock", () => {
		process.env.TZ = "UTC";
		// 2026-10-31 16:00 EDT; New York falls back on 2026-11-01, so 3pm there next day is EST (UTC-5)
		const before = Date.UTC(2026, 9, 31, 20);
		expect(parseResetTime("resets 3pm (America/New_York)", before)).toBe(Date.UTC(2026, 10, 1, 20));
	});
	it("returns null when the time is followed by a date it does not read", () => {
		process.env.TZ = "UTC";
		expect(parseResetTime("resets 3pm on Dec 3", now)).toBeNull();
		expect(parseResetTime("resets 3pm (Asia/Saigon) on Dec 3", now)).toBeNull();
		expect(parseResetTime("resets 3pm Dec 3", now)).toBeNull();
		expect(parseResetTime("resets 3pm 3 Dec", now)).toBeNull();
		expect(parseResetTime("resets 3pm", now)).toBe(Date.UTC(2026, 10, 29, 15));
		expect(parseResetTime("resets Mon 9am", now)).toBe(Date.UTC(2026, 10, 30, 9));
	});
	it("returns null for garbage, an unknown zone, or no reset hint", () => {
		expect(parseResetTime("", now)).toBeNull();
		expect(parseResetTime("resets soon", now)).toBeNull();
		expect(parseResetTime("resets 25pm", now)).toBeNull();
		expect(parseResetTime("resets 3pm (Not/AZone)", now)).toBeNull();
		expect(parseResetTime("You've hit your Opus limit", now)).toBeNull();
		expect(parseResetTime("Claude AI usage limit reached|1760000000", now)).toBeNull();
	});
});

describe("RearmingLimitWatcher", () => {
	const msg = "You've hit your session limit · resets 3pm (UTC)";
	const t0 = Date.UTC(2026, 10, 29, 10);

	it("reports a limit once and clears on take", () => {
		const w = new RearmingLimitWatcher();
		expect(w.take()).toBeNull();
		w.feed(msg, t0);
		expect(w.take()).toEqual({ detail: expect.stringContaining("resets 3pm"), seenAtMs: t0, resetAtMs: Date.UTC(2026, 10, 29, 15) });
		expect(w.take()).toBeNull();
	});
	it("reports a second limit after take", () => {
		const w = new RearmingLimitWatcher();
		w.feed(msg, t0);
		w.take();
		w.feed("later output\n", t0 + 1000);
		w.feed("You've hit your weekly limit · resets Mon 9am", t0 + 3_600_000);
		const second = w.take();
		expect(second?.detail).toContain("weekly limit");
		expect(second?.seenAtMs).toBe(t0 + 3_600_000);
	});
	it("does not re-report an identical message repainted within 60 seconds", () => {
		const w = new RearmingLimitWatcher();
		w.feed(msg, t0);
		w.take();
		w.feed(msg, t0 + 30_000);
		expect(w.take()).toBeNull();
		w.feed(msg, t0 + 80_000);
		expect(w.take()).toBeNull();
	});
	it("reports an identical message again once 60 seconds have passed", () => {
		const w = new RearmingLimitWatcher();
		w.feed(msg, t0);
		w.take();
		w.feed(msg, t0 + 61_000);
		expect(w.take()?.detail).toBe(detectUsageLimit(msg));
	});
	it("keeps the repaint window alive for repaints seen while the limit is pending", () => {
		const w = new RearmingLimitWatcher();
		w.feed(msg, t0);
		w.feed(msg, t0 + 50_000);
		w.feed(msg, t0 + 100_000);
		expect(w.take()?.seenAtMs).toBe(t0);
		w.feed(msg, t0 + 110_000);
		expect(w.take()).toBeNull();
		// last sighting was +110 s; more than 60 s later it is a new limit
		w.feed(msg, t0 + 171_000);
		expect(w.take()?.seenAtMs).toBe(t0 + 171_000);
	});
	it("reports a different message right after a pending repaint window", () => {
		const w = new RearmingLimitWatcher();
		w.feed(msg, t0);
		w.feed(msg, t0 + 50_000);
		w.take();
		w.feed("You've hit your weekly limit · resets Mon 9am", t0 + 60_000);
		expect(w.take()?.detail).toContain("weekly limit");
	});
	it("reports a limit split across chunks", () => {
		const w = new RearmingLimitWatcher();
		w.feed("You've hit your ses", t0);
		expect(w.take()).toBeNull();
		w.feed("sion limit · resets 3pm (UTC)", t0 + 10);
		expect(w.take()?.resetAtMs).toBe(Date.UTC(2026, 10, 29, 15));
	});
	it("does not fire on an agent writing about usage limits in code", () => {
		const w = new RearmingLimitWatcher();
		w.feed('throw new Error("usage limit reached")\n', t0);
		w.feed("return { error: \"You've hit your rate limit\" };\n", t0 + 1);
		expect(w.take()).toBeNull();
	});
	it("keeps the reset hint when it arrives after the first match, before take", () => {
		const w = new RearmingLimitWatcher();
		w.feed("You've hit your limit", t0);
		w.feed(" · resets 3pm (UTC)", t0 + 5);
		expect(w.take()?.resetAtMs).toBe(Date.UTC(2026, 10, 29, 15));
	});
});

describe("moved detection", () => {
	it("still exposes detectUsageLimit and UsageLimitWatcher", () => {
		expect(detectUsageLimit("You've hit your Opus limit")).not.toBeNull();
		const w = new UsageLimitWatcher();
		w.feed("You've hit your usage limit.");
		expect(w.hit).not.toBeNull();
	});
});
