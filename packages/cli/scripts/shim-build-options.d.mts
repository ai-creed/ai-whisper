// Type declarations for the plain-JS shim build options so TS consumers (the
// deny-path compiled-output guard test) import them with real types. The
// runtime is shim-build-options.mjs.

export const shimBuildOptions: {
	bundle: true;
	platform: "node";
	format: "esm";
	target: string;
};
