// Migrations run over a direct (unpooled) connection when one is provided.
process.env.DATABASE_URL = process.env.DATABASE_MIGRATION_URL || process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
const { closeDatabase, database } = await import("@/db/client");

await database().migrate();
await closeDatabase();
console.log("Migrations applied.");

export {};
