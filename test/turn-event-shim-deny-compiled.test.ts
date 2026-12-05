import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { build, type BuildOptions, type BuildResult, type Metafile } from "esbuild";
import { shimBuildOptions } from "../packages/cli/scripts/shim-build-options.mjs";

// The deny path must never block its 300 ms watchdog: no synchronous fs/child
// calls and no helpers outside its own module (a later edit to a shared helper
// could make it synchronous). Checked on the compiled output, exactly as shipped.
const binDir = join(__dirname, "..", "packages", "cli", "src", "bin");
const denyEntry = join(binDir, "turn-event-shim-deny.ts");

async function compile(
	input: Pick<BuildOptions, "entryPoints" | "stdin">,
): Promise<{ text: string; metafile: Metafile }> {
	const result: BuildResult<{ write: false; metafile: true }> = await build({
		...shimBuildOptions,
		...input,
		write: false,
		metafile: true,
		logLevel: "silent",
	});
	return { text: result.outputFiles[0]!.text, metafile: result.metafile };
}

function denyPathViolations(
	compiled: { text: string; metafile: Metafile },
	expectedInput: string,
): string[] {
	const violations: string[] = [];
	const sync = compiled.text.match(/\b\w+Sync\s*\(/g);
	if (sync) violations.push(`synchronous call(s): ${sync.join(", ")}`);
	if (compiled.text.includes("require(")) violations.push("require( in output");
	for (const output of Object.values(compiled.metafile.outputs)) {
		for (const imp of output.imports) {
			if (!imp.path.startsWith("node:")) violations.push(`non-node: import ${imp.path}`);
		}
	}
	const inputs = Object.keys(compiled.metafile.inputs);
	if (inputs.length !== 1 || !inputs[0]!.endsWith(expectedInput)) {
		violations.push(`inputs ${JSON.stringify(inputs)}`);
	}
	return violations;
}

describe("turn-event-shim deny path (compiled)", () => {
	it("compiles to one node:-only module with no synchronous calls", async () => {
		const compiled = await compile({ entryPoints: [denyEntry] });
		expect(denyPathViolations(compiled, "turn-event-shim-deny.ts")).toEqual([]);
	});

	it("the guard flags a synchronous call", async () => {
		const compiled = await compile({
			stdin: {
				contents: "import { readFileSync } from 'node:fs'; readFileSync(0);",
				loader: "ts",
				sourcefile: "fixture.ts",
			},
		});
		const violations = denyPathViolations(compiled, "fixture.ts");
		expect(violations).toEqual([expect.stringContaining("readFileSync(")]);
	});

	it("the shim's --deny branch hands off to runDenyPath after argv parsing only", () => {
		const source = readFileSync(join(binDir, "turn-event-shim.ts"), "utf8");
		expect(source).toContain('import { runDenyPath } from "./turn-event-shim-deny.ts";');
		const mainStart = source.indexOf("function main(): void {");
		const branch =
			/\n\tif \(provider === "claude" && process\.argv\.includes\("--deny"\)\) \{\n\t\trunDenyPath\(\{ socketDir, logDir, event \}\);\n\t\treturn;\n\t\}\n/;
		const match = branch.exec(source);
		expect(mainStart).toBeGreaterThan(-1);
		expect(match).not.toBeNull();
		const before = source
			.slice(mainStart + "function main(): void {".length, match!.index)
			.split("\n")
			.map((line) => line.trim())
			.filter((line) => line && !line.startsWith("//"));
		expect(before.length).toBeGreaterThan(0);
		for (const line of before) expect(line).toMatch(/^const \w+ = .*\barg\("--[\w-]+"\)/);
	});
});
