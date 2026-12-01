import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

/*
 * Switches this checkout to REAL data: no demo directory, no fictional accounts, a separate database, outbound paused.
 * The previous .env.local is kept as .env.demo so `npm run use:demo` can switch back.
 *   npm run setup:real -- --org "Company name" --email you@company.com --name "Your Name"
 */
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const org = arg("org");
const email = arg("email");
const name = arg("name");
if (!org || !email || !name) {
  console.error('Usage: npm run setup:real -- --org "Company name" --email you@company.com --name "Your Name"');
  process.exit(1);
}
const slug = org.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "workspace";
const secret = (n = 32): string => randomBytes(n).toString("base64url");
const password = process.env.BOOTSTRAP_OWNER_PASSWORD ?? `${secret(9)}-${secret(3)}`;

if (existsSync(".env.local") && !existsSync(".env.demo")) copyFileSync(".env.local", ".env.demo");
let text = readFileSync(".env.example", "utf8");
const set = (key: string, value: string): void => {
  const re = new RegExp(`^${key}=.*$`, "m");
  text = re.test(text) ? text.replace(re, `${key}=${value}`) : `${text}\n${key}=${value}\n`;
};
for (const k of ["AUTH_SECRET", "SIGNING_SECRET", "WEBHOOK_SECRET", "CRON_SECRET"]) set(k, secret());
set("DEMO_MODE", "false");
set("DEMO_PASSWORD", "");
set("PGLITE_DIR", ".data/real");
set("PUBLIC_DATA_SOURCES", "wikidata,gdelt");
set("PLATFORM_ADMIN_EMAILS", email);
writeFileSync(".env.real", text, { mode: 0o600 });
copyFileSync(".env.real", ".env.local");

const env = { ...process.env, BOOTSTRAP_ORG_NAME: org, BOOTSTRAP_ORG_SLUG: slug, BOOTSTRAP_OWNER_EMAIL: email, BOOTSTRAP_OWNER_NAME: name, BOOTSTRAP_OWNER_PASSWORD: password, ORG_SLUG: slug };
for (const script of ["db:migrate", "bootstrap", "catalogue:starter"]) execFileSync("npm", ["run", "--silent", script], { stdio: "inherit", env });

console.log(`
Real-data workspace ready (database: .data/real, demo data: none).
  Sign in:  ${email}
  Password: ${password}     <- shown once; change it after signing in, and store it in a password manager.
Start with:  npm run build && npm run start     then open http://localhost:3000

Before anything can be sent you must still: set the sender and enabled markets (Settings, Organization), describe each
service and add approved claims (Knowledge Base), create an ICP, and have a reviewer record a lawful basis for contacts.
Outbound is paused and email stays simulated until a real provider is configured. Switch back with: npm run use:demo`);
