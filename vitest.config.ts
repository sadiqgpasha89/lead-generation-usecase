import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.workflow.test.ts", "tests/live/**"],
    env: { APP_ENV: "test", PLATFORM_ADMIN_EMAILS: "owner@demo.example", DEMO_MODE: "true", PGLITE_DIR: "memory://", LLM_PROVIDER: "mock", EMAIL_PROVIDER: "mock", WORKFLOW_MODE: "inline", LOG_LEVEL: "silent" },
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
