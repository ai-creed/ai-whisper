/** Puts the right checksum on the header of a little-endian `-wal` that a test has changed. */
export function signWalHeader(wal: Buffer): void {
	let sum0 = 0;
	let sum1 = 0;
	for (let at = 0; at < 24; at += 8) {
		sum0 = (sum0 + wal.readUInt32LE(at) + sum1) >>> 0;
		sum1 = (sum1 + wal.readUInt32LE(at + 4) + sum0) >>> 0;
	}
	wal.writeUInt32BE(sum0, 24);
	wal.writeUInt32BE(sum1, 28);
}
