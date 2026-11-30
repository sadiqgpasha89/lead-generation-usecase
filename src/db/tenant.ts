import { sql } from "drizzle-orm";
import { database, insideTransaction, type Db } from "./client";

export type Tx = Db;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID.test(value);

/**
 * Runs `fn` in a transaction restricted to one organization by PostgreSQL row level security.
 * Role and tenant id are transaction-local, so pooled connections cannot leak context.
 */
export async function withTenant<T>(organizationId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if (!isUuid(organizationId)) throw new Error("A valid organization id is required.");
  if (insideTransaction.getStore()) throw new Error("withTenant cannot be nested.");
  return database().db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.organization_id', ${organizationId}, true)`);
    await tx.execute(sql`set local role kan_app`);
    return insideTransaction.run(true, () => fn(tx as unknown as Tx));
  });
}
