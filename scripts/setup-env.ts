import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

/* Creates .env.local with random local-only secrets. Existing values are never overwritten. */
const file = ".env.local";
let text = existsSync(file) ? readFileSync(file, "utf8") : readFileSync(".env.example", "utf8");
const generated = ["AUTH_SECRET", "SIGNING_SECRET", "WEBHOOK_SECRET", "CRON_SECRET", "DEMO_PASSWORD"];
for (const name of generated) {
  const value = randomBytes(name === "DEMO_PASSWORD" ? 12 : 32).toString("base64url");
  const line = new RegExp(`^${name}=[ \\t]*$`, "m");
  if (line.test(text)) text = text.replace(line, `${name}=${value}`);
  else if (!new RegExp(`^${name}=`, "m").test(text)) text += `\n${name}=${value}\n`;
}
writeFileSync(file, text, { mode: 0o600 });
console.log(`${file} is ready. The demo sign-in password is the DEMO_PASSWORD value in that file.`);
