import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

/* A narrow pre-commit style scan for credential-shaped strings. Use a full scanner in CI for production. */
const SKIP = new Set(["node_modules", ".next", ".data", ".git", ".workflow-data", ".swc", ".workflow-vitest"]);
const PATTERNS: [string, RegExp][] = [
  ["Anthropic key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["generic secret key", /\bsk-(live|proj)-[A-Za-z0-9_-]{16,}/],
  ["AWS access key", /\bAKIA[0-9A-Z]{16}\b/],
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["database URL with password", /postgres(ql)?:\/\/[^\s:@/]+:[^\s@/]{4,}@/],
  ["assigned secret", /^(AUTH_SECRET|SIGNING_SECRET|WEBHOOK_SECRET|CRON_SECRET|DEMO_PASSWORD|ANTHROPIC_API_KEY)=\S+/m],
];
const findings: string[] = [];
let scanned = 0;
const walk = (dir: string): void => {
  for (const name of readdirSync(dir)) {
    if (SKIP.has(name) || (name.startsWith(".env") && name !== ".env.example")) continue;
    const file = path.join(dir, name);
    const info = statSync(file);
    if (info.isDirectory()) walk(file);
    else if (info.size < 2_000_000) {
      scanned++;
      const text = readFileSync(file, "utf8");
      for (const [label, re] of PATTERNS) if (re.test(text)) findings.push(`${file}: ${label}`);
    }
  }
};
walk(".");
if (findings.length) {
  console.error(findings.join("\n"));
  process.exit(1);
}
console.log(`Secret scan passed (${scanned} files). .env files other than .env.example are git-ignored and not scanned.`);
