import path from "node:path";
import { workflow } from "@workflow/vitest";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [workflow()],
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.workflow.test.ts"],
    env: { APP_ENV: "test", DEMO_MODE: "true", PGLITE_DIR: "memory://", LLM_PROVIDER: "mock", EMAIL_PROVIDER: "mock", WORKFLOW_MODE: "await", LOG_LEVEL: "silent" },
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
