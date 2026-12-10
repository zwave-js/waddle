import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		// The memory tests call gc()
		execArgv: ["--expose-gc"],
	},
});
