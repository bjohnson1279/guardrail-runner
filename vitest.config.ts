import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary"],
      // Just below current coverage. Raise these as tests are added.
      thresholds: { statements: 92, branches: 84, functions: 96, lines: 93 },
      include: ["src/**/*.ts"],
      exclude: ["src/**/bin.ts", "src/infrastructure/http/server.ts"]
    }
  }
});
