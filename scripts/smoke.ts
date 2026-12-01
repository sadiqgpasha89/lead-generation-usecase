/* Read-only smoke test against a running deployment: npm run smoke -- https://host */
const base = (process.argv[2] ?? process.env.APP_URL ?? "http://localhost:3000").replace(/\/$/, "");
const checks: [string, string, (r: Response) => boolean | Promise<boolean>][] = [
  ["liveness", "/api/health", (r) => r.status === 200],
  ["readiness", "/api/ready", (r) => r.status === 200],
  ["login page", "/login", (r) => r.status === 200],
  ["forgot-password page", "/forgot-password", (r) => r.status === 200],
  ["security headers", "/login", (r) => Boolean(r.headers.get("content-security-policy")) && r.headers.get("x-frame-options") === "DENY"],
  ["dashboard requires sign-in", "/app/overview", (r) => [302, 303, 307].includes(r.status) && (r.headers.get("location") ?? "").includes("/login")],
  ["operations requires sign-in", "/app/operations", (r) => [302, 303, 307].includes(r.status) && (r.headers.get("location") ?? "").includes("/login")],
  ["API requires sign-in", "/api/v1/accounts", (r) => r.status === 401],
  ["maintenance requires secret", "/api/cron/maintenance", (r) => r.status === 401],
];
let failed = 0;
for (const [name, path, ok] of checks) {
  const passed = await fetch(base + path, { redirect: "manual" }).then(ok).catch(() => false);
  if (!passed) failed++;
  console.log(`${passed ? "PASS" : "FAIL"}  ${name}`);
}
console.log(`${checks.length - failed}/${checks.length} passed against ${base}`);
process.exit(failed ? 1 : 0);
export {};
