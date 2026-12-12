import { AppError } from "@/lib/errors";
import { sha256 } from "@/lib/crypto";
import { readText } from "@/lib/http";
import { log } from "@/lib/logger";
import { rateLimit } from "@/lib/rate-limit";
import { isUuid } from "@/db/tenant";
import { authenticateScim, changesFromPatch, changesFromPut, createUser, deactivateUser, getUser, listUsers, ScimError, updateUser, USER_SCHEMA } from "./scim";

const ERROR_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:Error";
const headers = { "content-type": "application/scim+json", "cache-control": "no-store" };
const ok = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers });
const fail = (status: number, detail: string, scimType?: string): Response => ok({ schemas: [ERROR_SCHEMA], status: String(status), ...(scimType ? { scimType } : {}), detail }, status);

const SERVICE_PROVIDER = {
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
  patch: { supported: true }, bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 }, filter: { supported: true, maxResults: 100 },
  changePassword: { supported: false }, sort: { supported: false }, etag: { supported: false },
  authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "Authenticate with the SCIM token created in Settings, Identity." }],
};
const RESOURCE_TYPES = [{ schemas: ["urn:ietf:params:scim:schemas:core:2.0:ResourceType"], id: "User", name: "User", endpoint: "/Users", schema: USER_SCHEMA }];

async function parse(request: Request): Promise<unknown> {
  const text = await readText(request);
  try { return text ? JSON.parse(text) : {}; } catch { throw new ScimError(400, "invalidSyntax", "Body is not valid JSON."); }
}

/** Routes /api/scim/v2/*. Returns SCIM-shaped errors and never reveals internal detail. */
export async function handleScim(request: Request, path: string[]): Promise<Response> {
  try {
    const principal = await authenticateScim(request.headers.get("authorization"));
    await rateLimit(`scim:${sha256(principal.tokenId)}`, 300, 60);
    const [resource, id, extra] = path;
    const method = request.method.toUpperCase();
    if (extra) return fail(404, "Not found.");
    if (resource === "ServiceProviderConfig" && !id && method === "GET") return ok(SERVICE_PROVIDER);
    if (resource === "ResourceTypes" && !id && method === "GET") return ok({ schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"], totalResults: 1, Resources: RESOURCE_TYPES });
    if (resource !== "Users") return fail(404, "Only the Users resource is supported.");
    if (!id) {
      if (method === "GET") {
        const q = new URL(request.url).searchParams;
        return ok(await listUsers(principal, { filter: q.get("filter") ?? undefined, startIndex: q.has("startIndex") ? Number(q.get("startIndex")) : undefined, count: q.has("count") ? Number(q.get("count")) : undefined }));
      }
      if (method === "POST") return ok(await createUser(principal, await parse(request)), 201);
      return fail(405, "Method not allowed.");
    }
    if (!isUuid(id)) return fail(404, "User not found.");
    if (method === "GET") return ok(await getUser(principal, id));
    if (method === "PUT") { const body = await parse(request); return ok(await updateUser(principal, id, (email) => changesFromPut(body, email))); }
    if (method === "PATCH") { const body = await parse(request); return ok(await updateUser(principal, id, (email) => changesFromPatch(body, email))); }
    if (method === "DELETE") { await deactivateUser(principal, id); return new Response(null, { status: 204, headers: { "cache-control": "no-store" } }); }
    return fail(405, "Method not allowed.");
  } catch (error) {
    if (error instanceof ScimError) return fail(error.status, error.message, error.scimType);
    if (error instanceof AppError) return fail(error.status, error.message);
    log.error("scim request failed", { errorName: (error as Error)?.name });
    return fail(500, "Something went wrong.");
  }
}
