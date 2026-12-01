import path from "node:path";
import { defineConfig } from "vitest/config";

/** Calls the real public sources over the network. Not part of CI: `npm run test:live`. */
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    include: ["tests/live/**/*.live.test.ts"],
    env: { APP_ENV: "test", PGLITE_DIR: "memory://", PUBLIC_DATA_SOURCES: "wikidata,gdelt", LLM_PROVIDER: "mock", LOG_LEVEL: "silent", WORKFLOW_MODE: "inline" },
    testTimeout: 180_000,
    hookTimeout: 120_000,
  },
});
