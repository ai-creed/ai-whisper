import { describe, expect, it } from "vitest";
import { injectedWrite } from "../packages/cli/src/runtime/injected-input.ts";

describe("injectedWrite (injected/relayed input path)", () => {
	it("submits the value as a turn, including lines that look like slash commands", () => {
		const submits: string[] = [];
		injectedWrite({ writeUserInput: (data: string) => submits.push(data) }, "/help");
		expect(submits).toEqual(["/help"]);
	});
});
