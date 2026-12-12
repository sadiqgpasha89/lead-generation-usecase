import { handleScim } from "@/modules/identity/scim-http";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };
const handler = async (request: Request, { params }: Context) => handleScim(request, (await params).path);
export { handler as GET, handler as POST, handler as PUT, handler as PATCH, handler as DELETE };
