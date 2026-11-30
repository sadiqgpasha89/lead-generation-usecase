export const dynamic = "force-dynamic";

/** Liveness only. */
export const GET = () => Response.json({ status: "ok" }, { headers: { "cache-control": "no-store" } });
