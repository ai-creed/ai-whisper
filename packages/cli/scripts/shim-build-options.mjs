// esbuild options shared by bundle.mjs (every dist bin, including the
// turn-event shim) and the deny-path compiled-output guard test, so the guard
// inspects the deny path exactly as it ships.
export const shimBuildOptions = {
	bundle: true,
	platform: "node",
	format: "esm",
	target: "node20",
};
