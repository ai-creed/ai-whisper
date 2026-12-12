// Tracks which parts of a video have been played, as [start, end] ranges
// in seconds. The player calls addRange each time playback pauses or seeks.
export function createPlayed() {
	return { ranges: [] };
}

export function addRange(played, start, end) {
	played.ranges.push([start, end]);
	return played;
}
