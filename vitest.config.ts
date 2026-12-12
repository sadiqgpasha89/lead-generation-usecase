import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.workflow.test.ts"],
    env: { APP_ENV: "test", DEMO_MODE: "true", PGLITE_DIR: "memory://", LLM_PROVIDER: "mock", EMAIL_PROVIDER: "mock", WORKFLOW_MODE: "inline", LOG_LEVEL: "silent", HUBSPOT_ACCESS_TOKEN: "test-token-not-real", HUBSPOT_CLIENT_SECRET: "test-client-secret" },
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
