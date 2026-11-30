import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { env } from "@/lib/env";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
type Handle = { db: Db; migrate: (folder?: string) => Promise<void>; close: () => Promise<void> };

// One handle per process. Next.js may load this module in several bundles, so it lives on globalThis:
// two PGlite instances on one data directory would corrupt it.
const store = globalThis as unknown as { __kanDb?: Handle; __kanTx?: AsyncLocalStorage<boolean> };
export const insideTransaction = (store.__kanTx ??= new AsyncLocalStorage<boolean>());

function open(): Handle {
  const e = env();
  const folderDefault = path.join(process.cwd(), "drizzle");
  if (e.DATABASE_URL) {
    const client = postgres(e.DATABASE_URL, { max: 5, idle_timeout: 20, prepare: false });
    const db = drizzlePostgres(client, { schema });
    return {
      db: db as unknown as Db,
      migrate: (folder = folderDefault) => migratePostgres(db, { migrationsFolder: folder }),
      close: () => client.end(),
    };
  }
  if (e.APP_ENV === "preview" || e.APP_ENV === "production") throw new Error("DATABASE_URL is required in deployed environments.");
  const memory = e.PGLITE_DIR.startsWith("memory://");
  if (!memory) mkdirSync(path.dirname(path.resolve(e.PGLITE_DIR)), { recursive: true });
  const client = new PGlite(memory ? undefined : path.resolve(e.PGLITE_DIR));
  const db = drizzlePglite(client, { schema });
  return {
    db: db as unknown as Db,
    migrate: (folder = folderDefault) => migratePglite(db, { migrationsFolder: folder }),
    close: () => client.close(),
  };
}

export function database(): Handle {
  return (store.__kanDb ??= open());
}

/** Unscoped connection (bypasses RLS). Only for authentication, webhook routing, migrations and seeding. */
export function systemDb(): Db {
  if (insideTransaction.getStore()) throw new Error("Do not open a second connection inside a transaction; pass the transaction handle.");
  return database().db;
}

export async function closeDatabase(): Promise<void> {
  await store.__kanDb?.close();
  store.__kanDb = undefined;
}
