// In-memory stand-in for the job store.
const jobs = [
	{ id: 1, name: "Nightly export", state: "running" },
	{ id: 2, name: "Thumbnail sweep", state: "queued" },
	{ id: 3, name: "Index rebuild", state: "failed" },
];

export function allJobs() {
	return jobs.slice();
}

export function countByState() {
	const counts = { running: 0, queued: 0, failed: 0 };
	for (const job of jobs) counts[job.state] += 1;
	return counts;
}
