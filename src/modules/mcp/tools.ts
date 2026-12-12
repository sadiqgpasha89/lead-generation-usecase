import { z } from "zod";
import { accountQuery, getAccount, listAccounts } from "@/modules/accounts/service";
import { getBuyingCommittee } from "@/modules/accounts/committee";
import { getAudience, listAudiences, memberQuery } from "@/modules/audiences/service";
import type { Ctx } from "@/modules/governance/permissions";
import { getAccountIntent, listTopicAccounts, listTopics, topicAccountsQuery } from "@/modules/intent/service";
import { listAccountSignals } from "@/modules/signals/service";

/**
 * Read-only MCP tool catalogue. Handlers call the same permission-checked services as the web app, so a key can
 * never see more than its role allows. There are deliberately no write tools, SQL, shell, browser or HTTP tools.
 */
export type McpTool = { name: string; title: string; description: string; input: z.ZodRawShape; run: (ctx: Ctx, args: Record<string, unknown>) => Promise<unknown> };

const id = z.uuid();
const tool = <S extends z.ZodRawShape>(t: { name: string; title: string; description: string; input: S; run: (ctx: Ctx, args: z.infer<z.ZodObject<S>>) => Promise<unknown> }): McpTool =>
  ({ ...t, run: (ctx, args) => t.run(ctx, z.object(t.input).parse(args)) });

export const TOOLS: McpTool[] = [
  tool({
    name: "search_companies", title: "Search companies",
    description: "Search the workspace's accounts by text, country, industry, status or minimum fit score. Returns a page with a cursor.",
    input: { q: z.string().max(100).optional(), country: z.string().length(2).optional(), industry: z.string().max(100).optional(), status: accountQuery.shape.status, minScore: z.number().int().min(0).max(100).optional(), cursor: z.string().max(200).optional(), limit: z.number().int().min(1).max(50).default(25) },
    run: async (ctx, a) => { const r = await listAccounts(ctx, accountQuery.parse(a)); return { companies: r.rows, nextCursor: r.nextCursor }; },
  }),
  tool({
    name: "get_company_profile", title: "Get company profile",
    description: "One account with its data sources, recorded facts, latest explainable fit score and current opportunities. Contacts are not included; use map_buying_group.",
    input: { accountId: id },
    run: async (ctx, a) => {
      const r = await getAccount(ctx, a.accountId);
      return {
        account: { id: r.account.id, name: r.account.legalName, domain: r.account.primaryDomain, country: r.account.countryCode, industry: r.account.industry, employeeBand: r.account.employeeBand, status: r.account.status, technologies: r.account.technologies, dataConfidence: r.account.dataConfidence, lastResearchedAt: r.account.lastResearchedAt },
        sources: r.sources.map((s) => ({ provider: s.provider, sourceUrl: s.sourceUrl, retrievedAt: s.retrievedAt, confidence: s.confidence })),
        facts: r.facts.map((f) => ({ key: f.factKey, value: f.value, status: f.status, confidence: f.confidence })),
        latestScore: r.latestScore && { total: r.latestScore.totalScore, label: r.latestScore.label, confidence: r.latestScore.confidence, version: r.latestScore.scoreVersion, explanation: r.latestScore.explanation, dimensions: r.latestScore.dimensions, computedAt: r.latestScore.createdAt },
        opportunities: r.opportunities.map((o) => ({ id: o.id, stage: o.stage })),
      };
    },
  }),
  tool({
    name: "get_account_signals", title: "Get account signals",
    description: "Buying signals for an account, each with its source evidence, review status and expiry. Pending signals are unreviewed.",
    input: { accountId: id, limit: z.number().int().min(1).max(50).default(25) },
    run: async (ctx, a) => ({ signals: await listAccountSignals(ctx, a.accountId, a.limit) }),
  }),
  tool({
    name: "search_intent_topics", title: "List intent topics",
    description: "Intent topics defined in this workspace with observation counts and last observation time.",
    input: {}, run: async (ctx) => ({ topics: await listTopics(ctx) }),
  }),
  tool({
    name: "get_topic_trends", title: "Get topic trends",
    description: "Accounts showing activity on a topic within a lookback window, with score, prior score, trend (new/rising/stable/declining) and the named source of each observation.",
    input: { topicId: id, lookbackDays: z.number().int().min(1).max(365).default(30), minScore: z.number().int().min(0).max(100).default(0), trend: topicAccountsQuery.shape.trend, limit: z.number().int().min(1).max(50).default(25) },
    run: async (ctx, { topicId, ...q }) => listTopicAccounts(ctx, topicId, topicAccountsQuery.parse(q)),
  }),
  tool({
    name: "get_account_intent", title: "Get account intent",
    description: "Latest intent observation per topic for one account, with trend and source.",
    input: { accountId: id }, run: async (ctx, a) => ({ intent: await getAccountIntent(ctx, a.accountId) }),
  }),
  tool({
    name: "map_buying_group", title: "Map buying group",
    description: "Buying committee for an account: mapped roles, missing roles and coverage. Contact names are masked unless the key's role may read personal data.",
    input: { accountId: id }, run: async (ctx, a) => getBuyingCommittee(ctx, a.accountId),
  }),
  tool({
    name: "search_audiences", title: "List audiences",
    description: "Saved audiences (static and dynamic) with size, version and last refresh time.",
    input: {}, run: async (ctx) => ({ audiences: (await listAudiences(ctx)).map((x) => ({ id: x.id, name: x.name, kind: x.kind, memberCount: x.memberCount, version: x.version, lastRefreshedAt: x.lastRefreshedAt, criteria: x.criteria })) }),
  }),
  tool({
    name: "get_audience_records", title: "Get audience records",
    description: "Accounts in an audience, paged by cursor.",
    input: { audienceId: id, cursor: memberQuery.shape.cursor, limit: z.number().int().min(1).max(50).default(25) },
    run: async (ctx, a) => { const r = await getAudience(ctx, a.audienceId, memberQuery.parse({ cursor: a.cursor, limit: a.limit })); return { audience: { id: r.audience.id, name: r.audience.name, kind: r.audience.kind, memberCount: r.audience.memberCount }, accounts: r.members, nextCursor: r.nextCursor }; },
  }),
];
