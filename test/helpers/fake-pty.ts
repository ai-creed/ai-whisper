type DataHandler = (data: string) => void;
type ExitHandler = (e: { exitCode: number }) => void;

export function createFakePty() {
	const handlers: DataHandler[] = [];
	const exitHandlers: ExitHandler[] = [];
	const writes: string[] = [];
	const resizes: Array<[number, number]> = [];
	const kills: Array<string | undefined> = [];

	return {
		writes,
		resizes,
		kills,
		write(data: string) {
			writes.push(data);
		},
		onData(handler: DataHandler) {
			handlers.push(handler);
			return { dispose() {} };
		},
		onExit(handler: ExitHandler) {
			exitHandlers.push(handler);
			return { dispose() {} };
		},
		emitData(data: string) {
			for (const handler of handlers) {
				handler(data);
			}
		},
		emitExit(exitCode = 0) {
			for (const handler of exitHandlers) {
				handler({ exitCode });
			}
		},
		kill(signal?: string) {
			kills.push(signal);
		},
		resize(columns: number, rows: number) {
			resizes.push([columns, rows]);
		},
	};
}
