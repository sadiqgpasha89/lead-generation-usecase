import { handleApi } from "@/server/api";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Context = { params: Promise<{ path: string[] }> };
const handle = async (request: Request, { params }: Context) => handleApi(request, (await params).path);
export { handle as GET, handle as POST };
