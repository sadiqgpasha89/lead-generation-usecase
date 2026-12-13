/* Prints "public-demo" when this build is a public demo deployment, otherwise "standard". Used by vercel-build.sh. */
import { parseEnv } from "@/lib/env";

try {
  console.log(parseEnv(process.env).PUBLIC_DEMO ? "public-demo" : "standard");
} catch (error) {
  console.error((error as Error).message);
  console.log("standard");
}
