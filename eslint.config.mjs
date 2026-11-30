import next from "eslint-config-next/core-web-vitals";
import ts from "eslint-config-next/typescript";

const config = [
  ...next,
  ...ts,
  {
    ignores: [".next/**", "node_modules/**", ".data/**", ".workflow-data/**", ".workflow-vitest/**", "src/app/.well-known/**", "next-env.d.ts"],
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-console": "error",
    },
  },
  // Sign-in, sign-out and organization switching intentionally reload the whole document to drop client state.
  { files: ["src/components/client.tsx", "src/components/public-forms.tsx"], rules: { "@next/next/no-location-assign-relative-destination": "off" } },
  { files: ["scripts/**", "src/lib/logger.ts"], rules: { "no-console": "off" } },
];
export default config;
