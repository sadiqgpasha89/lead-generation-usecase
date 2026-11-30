import { sql } from "drizzle-orm";
import { systemDb } from "@/db/client";
import { rateLimitBuckets } from "@/db/schema";
import { AppError } from "./errors";

/** Database-backed fixed window, safe across serverless instances. */
export async function rateLimit(key: string, limit: number, windowSeconds: number, now = new Date()): Promise<void> {
  const windowStart = new Date(Math.floor(now.getTime() / (windowSeconds * 1000)) * windowSeconds * 1000);
  const [row] = await systemDb()
    .insert(rateLimitBuckets)
    .values({ key, windowStart, count: 1 })
    .onConflictDoUpdate({
      target: rateLimitBuckets.key,
      set: {
        count: sql`case when ${rateLimitBuckets.windowStart} = excluded.window_start then ${rateLimitBuckets.count} + 1 else 1 end`,
        windowStart: sql`excluded.window_start`,
      },
    })
    .returning({ count: rateLimitBuckets.count });
  if (row && row.count > limit) throw new AppError("RATE_LIMITED", "Too many requests. Please wait and try again.");
}
