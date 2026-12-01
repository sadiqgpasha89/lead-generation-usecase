import { and, eq, gt, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { knowledgeAssets, knowledgeChunks, serviceOfferings } from "@/db/schema";
import { withTenant, type Tx } from "@/db/tenant";
import { authorize, type Ctx } from "@/modules/governance/permissions";

const STOP_WORDS = new Set(["the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has", "will", "your", "our", "into", "about", "can", "not", "all", "more", "than", "their", "they"]);

export function extractKeywords(text: string): string[] {
  const words = text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").split(/\s+/).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return [...new Set(words)].slice(0, 40);
}

export function chunkDocument(body: string, maxChars = 500): { chunkIndex: number; content: string; keywords: string[] }[] {
  const paragraphs = body.split(/\n\s*\n+/).map((p) => p.trim()).filter(Boolean);
  const chunks: string[] = [];
  for (const para of paragraphs.length ? paragraphs : [body.trim()]) {
    if (!para) continue;
    if (para.length <= maxChars) {
      chunks.push(para);
      continue;
    }
    const sentences = para.split(/(?<=[.!?])\s+/);
    let buf = "";
    for (const s of sentences) {
      if ((buf + " " + s).trim().length > maxChars && buf) {
        chunks.push(buf.trim());
        buf = s;
      } else {
        buf = (buf + " " + s).trim();
      }
    }
    if (buf) chunks.push(buf);
  }
  return chunks.map((content, chunkIndex) => ({ chunkIndex, content, keywords: extractKeywords(content) }));
}

export async function indexKnowledgeAsset(
  tx: Tx,
  organizationId: string,
  asset: { id: string; title: string; body: string | null; serviceOfferingId: string | null; assetType: string },
): Promise<number> {
  await tx.delete(knowledgeChunks).where(and(eq(knowledgeChunks.organizationId, organizationId), eq(knowledgeChunks.knowledgeAssetId, asset.id)));
  const fullText = [asset.title, asset.body ?? ""].filter(Boolean).join("\n\n").trim();
  if (!fullText) return 0;
  const chunks = chunkDocument(fullText);
  if (!chunks.length) return 0;
  await tx.insert(knowledgeChunks).values(
    chunks.map((c) => ({
      organizationId,
      knowledgeAssetId: asset.id,
      serviceOfferingId: asset.serviceOfferingId,
      assetType: asset.assetType,
      chunkIndex: c.chunkIndex,
      content: c.content,
      keywords: c.keywords,
    })),
  );
  return chunks.length;
}

export const kbSearchInput = z.object({
  query: z.string().trim().min(1).max(400),
  serviceOfferingId: z.uuid().optional(),
  assetType: z.string().trim().max(40).optional(),
  industry: z.string().trim().max(100).optional(),
  approvedOnly: z.coerce.boolean().default(true),
  limit: z.coerce.number().int().min(1).max(20).default(5),
});

const RESTRICTED_ROLES = new Set(["owner", "admin", "marketing_manager", "sales_manager"]);

export async function searchKnowledgeBase(ctx: Ctx, input: z.infer<typeof kbSearchInput>) {
  authorize(ctx, "data:read");
  const canReadRestricted = RESTRICTED_ROLES.has(ctx.role);
  const terms = extractKeywords(input.query);
  const phrase = input.query.toLowerCase();
  const now = new Date();

  return withTenant(ctx.organizationId, async (tx) => {
    const rows = await tx.select({
      chunk: knowledgeChunks,
      title: knowledgeAssets.title,
      status: knowledgeAssets.status,
      version: knowledgeAssets.version,
      industry: knowledgeAssets.industry,
      accessLevel: knowledgeAssets.accessLevel,
      sourceUrl: knowledgeAssets.sourceUrl,
      serviceName: serviceOfferings.name,
    }).from(knowledgeChunks)
      .innerJoin(knowledgeAssets, eq(knowledgeAssets.id, knowledgeChunks.knowledgeAssetId))
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, knowledgeChunks.serviceOfferingId))
      .where(and(
        eq(knowledgeChunks.organizationId, ctx.organizationId),
        input.approvedOnly ? eq(knowledgeAssets.status, "approved") : undefined,
        input.serviceOfferingId ? or(eq(knowledgeChunks.serviceOfferingId, input.serviceOfferingId), isNull(knowledgeChunks.serviceOfferingId)) : undefined,
        input.assetType ? eq(knowledgeChunks.assetType, input.assetType) : undefined,
        or(isNull(knowledgeAssets.expiresAt), gt(knowledgeAssets.expiresAt, now)),
      ));

    return rows
      .filter((r) => canReadRestricted || r.accessLevel !== "restricted")
      .filter((r) => !input.industry || !r.industry || r.industry.toLowerCase() === input.industry.toLowerCase())
      .map((r) => {
        const lower = r.chunk.content.toLowerCase();
        const titleLower = r.title.toLowerCase();
        const kwHits = terms.filter((t) => r.chunk.keywords.includes(t) || lower.includes(t) || titleLower.includes(t)).length;
        const phraseBonus = lower.includes(phrase) || titleLower.includes(phrase) ? 3 : 0;
        const serviceBonus = input.serviceOfferingId && r.chunk.serviceOfferingId === input.serviceOfferingId ? 1 : 0;
        const score = kwHits + phraseBonus + serviceBonus;
        return {
          chunkId: r.chunk.id,
          assetId: r.chunk.knowledgeAssetId,
          title: r.title,
          assetType: r.chunk.assetType,
          serviceName: r.serviceName,
          version: r.version,
          status: r.status,
          sourceUrl: r.sourceUrl,
          content: r.chunk.content,
          score,
        };
      })
      .filter((r) => r.score > 0 || terms.length === 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, input.limit);
  });
}
