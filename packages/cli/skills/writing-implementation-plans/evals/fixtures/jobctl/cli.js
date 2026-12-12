#!/usr/bin/env node
import { allJobs, countByState } from "./jobs.js";

const [command, ...flags] = process.argv.slice(2);

if (command === "list") {
	const jobs = allJobs();
	if (flags.includes("--json")) {
		console.log(JSON.stringify(jobs));
	} else {
		for (const job of jobs) console.log(`${job.id}\t${job.state}\t${job.name}`);
	}
} else if (command === "status") {
	const counts = countByState();
	console.log(`running ${counts.running}, queued ${counts.queued}, failed ${counts.failed}`);
} else {
	console.error("usage: jobctl <list [--json] | status>");
	process.exit(2);
}
