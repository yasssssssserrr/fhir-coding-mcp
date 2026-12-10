import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 20_000,
    coverage: {
      include: ["src/**/*.ts", "eval/**/*.ts"],
      // vendored rules are tested in kodier-check at the pinned commit; index.ts only wires stdio and is run by the integration test
      exclude: ["**/*.test.ts", "src/vendor/**", "src/index.ts"],
      thresholds: { lines: 80, branches: 70, functions: 80, statements: 80 },
    },
  },
});
