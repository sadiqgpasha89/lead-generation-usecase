import { closeDatabase, database } from "@/db/client";

await database().migrate();
await closeDatabase();
console.log("Migrations applied.");
