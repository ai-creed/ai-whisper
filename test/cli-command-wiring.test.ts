import { describe, expect, it } from "vitest";
import {
	createCli,
	resolveCliVersion,
} from "../packages/cli/src/create-cli.ts";

describe("cli command wiring", () => {
	it("exposes -v / --version reporting the package version", () => {
		const v = resolveCliVersion();
		expect(v).toMatch(/^\d+\.\d+\.\d+/);
		// commander stores the configured version; the getter returns it.
		expect(createCli().version()).toBe(v);
	});

	it("-v prints the version and exits without running a command", () => {
		const cli = createCli().exitOverride();
		let out = "";
		cli.configureOutput({ writeOut: (s) => (out += s) });
		// commander's version action writes the version then exits (throws under exitOverride).
		expect(() => cli.parse(["node", "whisper", "-v"])).toThrow();
		expect(out.trim()).toBe(resolveCliVersion());
	});

	it("registers collab subcommands: start, status, tell, stop, purge, recover, reconnect, inspect, mount, relay-monitor, dashboard", () => {
		const cli = createCli();
		const collab = cli.commands.find((c) => c.name() === "collab");
		expect(collab).toBeDefined();

		const subcommandNames = collab!.commands.map((c) => c.name()).sort();
		expect(subcommandNames).toEqual([
			"dashboard",
			"inspect",
			"mount",
			"purge",
			"reconnect",
			"recover",
			"relay-monitor",
			"start",
			"status",
			"stop",
			"tell",
		]);
	});

	it("tell subcommand accepts --target and --action options", () => {
		const cli = createCli();
		const collab = cli.commands.find((c) => c.name() === "collab")!;
		const tell = collab.commands.find((c) => c.name() === "tell");
		expect(tell).toBeDefined();

		const optionNames = tell!.options.map((o) => o.long);
		expect(optionNames).toContain("--target");
		expect(optionNames).toContain("--action");
	});

	it("inspect subcommand accepts --captures and --watch options", () => {
		const cli = createCli();
		const collab = cli.commands.find((c) => c.name() === "collab")!;
		const inspect = collab.commands.find((c) => c.name() === "inspect");
		expect(inspect).toBeDefined();
		const longs = inspect!.options.map((o) => o.long);
		expect(longs).toContain("--captures");
		expect(longs).toContain("--watch");
	});

	it("inspect's --captures option is optional-value (takes either a chain id or no argument)", () => {
		const cli = createCli();
		const collab = cli.commands.find((c) => c.name() === "collab")!;
		const inspect = collab.commands.find((c) => c.name() === "inspect")!;
		const captures = inspect.options.find((o) => o.long === "--captures");
		expect(captures).toBeDefined();
		expect(captures!.flags).toMatch(/\[/);
	});

	it("registers a top-level env command exposing --json", () => {
		const cli = createCli();
		const env = cli.commands.find((c) => c.name() === "env");
		expect(env).toBeDefined();
		expect(env!.options.map((o) => o.long)).toContain("--json");
	});

	it("inspect subcommand accepts --verdicts option (optional-value)", () => {
		const cli = createCli();
		const collab = cli.commands.find((c) => c.name() === "collab")!;
		const inspect = collab.commands.find((c) => c.name() === "inspect")!;
		const longs = inspect.options.map((o) => o.long);
		expect(longs).toContain("--verdicts");
		const verdicts = inspect.options.find((o) => o.long === "--verdicts")!;
		expect(verdicts.flags).toMatch(/\[/);
	});

	it("registers workflow subcommands: start, list, inspect, pause, resume, cancel, complete, types, stats", () => {
		const cli = createCli();
		const workflow = cli.commands.find((c) => c.name() === "workflow");
		expect(workflow).toBeDefined();

		const subcommandNames = workflow!.commands.map((c) => c.name()).sort();
		expect(subcommandNames).toEqual([
			"cancel",
			"complete",
			"inspect",
			"list",
			"pause",
			"resume",
			"start",
			"stats",
			"types",
		]);
	});

	it("workflow stats exposes a --json option", () => {
		const cli = createCli();
		const workflow = cli.commands.find((c) => c.name() === "workflow")!;
		const stats = workflow.commands.find((c) => c.name() === "stats");
		expect(stats).toBeDefined();
		expect(stats!.options.map((o) => o.long)).toContain("--json");
	});

	it("registers auto-run subcommands, keeping host hidden from --help", () => {
		const cli = createCli();
		const autoRun = cli.commands.find((c) => c.name() === "auto-run");
		expect(autoRun).toBeDefined();
		expect(autoRun!.commands.map((c) => c.name()).sort()).toEqual([
			"host",
			"list",
			"log",
			"park",
			"remove",
			"restart",
			"resume",
			"show",
			"start",
			"stop",
			"wait",
		]);

		const help = autoRun!.helpInformation();
		for (const name of ["start", "wait", "list", "show", "log", "park", "resume", "restart", "remove", "stop"]) {
			expect(help).toMatch(new RegExp(`^\\s+${name}\\b`, "m"));
		}
		expect(help).not.toMatch(/^\s+host\b/m);
	});

	it("auto-run start accepts only the supported agents", () => {
		const cli = createCli();
		const autoRun = cli.commands.find((c) => c.name() === "auto-run")!;
		const start = autoRun.commands.find((c) => c.name() === "start")!;
		for (const flag of ["--implementer", "--reviewer"]) {
			const option = start.options.find((o) => o.long === flag);
			expect(option?.argChoices).toEqual(["claude", "codex"]);
		}
	});

	it("auto-run start has a --type option", () => {
		const cli = createCli();
		const autoRun = cli.commands.find((c) => c.name() === "auto-run")!;
		const start = autoRun.commands.find((c) => c.name() === "start")!;
		expect(start.options.find((o) => o.long === "--type")).toBeDefined();
	});
});
