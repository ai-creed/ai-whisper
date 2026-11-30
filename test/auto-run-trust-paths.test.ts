import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mountTrustPaths } from "../packages/cli/src/auto-run/trust.ts";

describe("mountTrustPaths", () => {
	const dirs: string[] = [];
	afterEach(() => {
		for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});
	function scratch(): string {
		const dir = realpathSync(mkdtempSync(join(tmpdir(), "aiw-trust-paths-")));
		dirs.push(dir);
		return dir;
	}

	it("trusts the worktree and the broker folder the mounts are handed with --add-dir", () => {
		const root = scratch();
		const broker = join(root, "broker");
		mkdirSync(broker);
		expect(mountTrustPaths("/work/topic", broker)).toEqual(["/work/topic", broker]);
	});

	it("also trusts the resolved form when the broker folder sits behind a symlink, as /var does on macOS", () => {
		const root = scratch();
		mkdirSync(join(root, "real", "ai-whisper"), { recursive: true });
		symlinkSync(join(root, "real"), join(root, "link"));
		const viaLink = join(root, "link", "ai-whisper", "live-session-broker");
		expect(mountTrustPaths("/work/topic", viaLink)).toEqual([
			"/work/topic",
			viaLink,
			join(root, "real", "ai-whisper", "live-session-broker"),
		]);
	});

	it("resolves through the nearest existing parent when the broker folder does not exist yet", () => {
		const root = scratch();
		mkdirSync(join(root, "real"));
		symlinkSync(join(root, "real"), join(root, "link"));
		const viaLink = join(root, "link", "not", "yet");
		expect(mountTrustPaths("/work/topic", viaLink)).toEqual([
			"/work/topic",
			viaLink,
			join(root, "real", "not", "yet"),
		]);
	});
});
