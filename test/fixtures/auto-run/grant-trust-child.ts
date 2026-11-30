import { grantFolderTrust } from "../../../packages/cli/src/auto-run/trust.ts";

const [claudeJson, codexToml, lockDir, folder] = process.argv.slice(2);
if (!claudeJson || !codexToml || !lockDir || !folder) {
	throw new Error("usage: grant-trust-child <claudeJson> <codexToml> <lockDir> <folder>");
}
grantFolderTrust([folder], { claudeJson, codexToml, lockDir });
