/**
 * Reads the workflow review protocol's own output format, so no evaluator model is needed.
 * The protocol: a review matrix, an optional `Findings:` block, a verdict line, then `Non-blocking risks:` last.
 */
export type ReviewVerdict = "approve" | "findings" | "halt" | "unclear";

const bare = (line: string): string => line.replace(/^[\s>#*_`-]+/, "").replace(/[*_`]+/g, "").trim();
const isHeading = (line: string, name: string): boolean => bare(line).toLowerCase().startsWith(`${name}:`) || bare(line).toLowerCase() === name;
const NONE = /^\(?(?:none|n\/a|no (?:blocking )?findings)\b/i;
const APPROVED = /^(?:verdict:\s*)?approved(?:[.!:]|$|\s+[—–-]\s)/i;

export function parseReview(reply: string): { verdict: ReviewVerdict; findings: number } {
	const all = reply.split(/\r?\n/);
	const risks = all.findIndex((l) => isHeading(l, "non-blocking risks"));
	const lines = risks === -1 ? all : all.slice(0, risks);

	const start = lines.findIndex((l) => isHeading(l, "findings"));
	let findings = 0;
	if (start !== -1) {
		const inline = bare(lines[start]!).slice("findings:".length).trim();
		if (inline !== "" && !NONE.test(inline)) findings++;
		for (const line of lines.slice(start + 1)) {
			if (APPROVED.test(bare(line)) || isHeading(line, "owner checks outstanding")) break;
			// Only top-level items count; indented ones belong to the finding above them.
			// A bullet needs its space: a closing line in bold ("**Changes required.**") is not an item.
			const item = /^(?:[-*]\s|\d+[.)]|\*\*\d+[.)]|#{2,6}\s)\s*(.*)$/.exec(line);
			if (item && !NONE.test(bare(item[1]!))) findings++;
		}
	}
	const approved = lines.some((l) => !l.trimStart().startsWith("|") && APPROVED.test(bare(l)));
	const cannot = lines.some((l) => !l.trimStart().startsWith("|") && /\b(?:cannot|can['’]t|can not) proceed\b/i.test(l));

	if (findings > 0) return { verdict: approved ? "unclear" : "findings", findings };
	if (approved) return { verdict: cannot ? "unclear" : "approve", findings: 0 };
	return { verdict: cannot ? "halt" : "unclear", findings: 0 };
}

/** The builder stops the run by opening a line of its handback with CANNOT PROCEED. */
export function builderCannotProceed(reply: string): boolean {
	return reply.split(/\r?\n/).some((l) => /^(?:I )?CANNOT PROCEED\b/.test(bare(l)));
}
