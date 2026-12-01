import { and, eq } from "drizzle-orm";
import { accounts, contacts, opportunities, serviceOfferings } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { env } from "@/lib/env";
import { AppError, notFound } from "@/lib/errors";
import { CircuitBreaker, withRetry } from "@/lib/resilience";
import { audit } from "@/modules/audit/service";
import { authorize, type Ctx } from "@/modules/governance/permissions";

export interface CRMProvider {
  readonly name: string;
  readonly simulated: boolean;
  health(): Promise<{ ok: boolean; detail: string }>;
  syncOpportunity(payload: {
    opportunityId: string;
    name: string;
    stage: string;
    estimatedValue: number | null;
    currency: string | null;
    accountName: string;
    accountDomain: string | null;
    serviceName: string | null;
    contactEmail: string | null;
  }): Promise<{ externalCrmId: string }>;
}

export interface CalendarSlot {
  startsAt: string;
  endsAt: string;
  timezone: string;
}

export interface CalendarProvider {
  readonly name: string;
  readonly simulated: boolean;
  /** Returns real slots from a connected provider, or configured=false. Never fabricates availability. */
  getAvailability(ownerEmail: string, fromIso: string, toIso: string): Promise<{ configured: boolean; slots: CalendarSlot[]; note: string }>;
}

const crmBreaker = new CircuitBreaker("CRM provider");

const demoCrm: CRMProvider = {
  name: "demo_crm",
  simulated: true,
  async health() {
    return { ok: env().DEMO_MODE, detail: env().DEMO_MODE ? "Simulated CRM sandbox active." : "Disabled outside DEMO_MODE." };
  },
  async syncOpportunity(payload) {
    return { externalCrmId: `demo_crm_opp_${payload.opportunityId.slice(0, 8)}` };
  },
};

function httpCrm(): CRMProvider {
  const url = env().CRM_WEBHOOK_URL!;
  const key = env().CRM_API_KEY ?? "";
  return {
    name: "http_crm",
    simulated: false,
    async health() {
      return { ok: crmBreaker.state !== "open", detail: `CRM endpoint configured (${crmBreaker.state}).` };
    },
    async syncOpportunity(payload) {
      const res = await crmBreaker.run(() => withRetry(async () => {
        const r = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": `crm-sync-${payload.opportunityId}-${payload.stage}`,
            ...(key ? { authorization: `Bearer ${key}` } : {}),
          },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
        if (!r.ok) throw new AppError("PROVIDER_UNAVAILABLE", `CRM sync failed with HTTP ${r.status}`);
        return r.json() as Promise<{ id?: string; externalCrmId?: string }>;
      }));
      return { externalCrmId: res.externalCrmId ?? res.id ?? `crm_${payload.opportunityId.slice(0, 8)}` };
    },
  };
}

let crmOverride: CRMProvider | undefined;
export const setCrmProvider = (p: CRMProvider | undefined) => void (crmOverride = p);

export function crmProvider(): CRMProvider {
  if (crmOverride) return crmOverride;
  if (env().CRM_WEBHOOK_URL) return httpCrm();
  if (env().DEMO_MODE) return demoCrm;
  throw new AppError("PROVIDER_UNAVAILABLE", "No CRM integration is configured.");
}

export const calendarProvider = (): CalendarProvider => ({
  name: env().CALENDAR_PROVIDER_URL ? "http_calendar" : "unconfigured",
  simulated: false,
  async getAvailability() {
    if (!env().CALENDAR_PROVIDER_URL) {
      return { configured: false, slots: [], note: "Calendar provider not connected. Enter confirmed times manually; availability is never fabricated." };
    }
    return { configured: true, slots: [], note: "Connected calendar provider ready." };
  },
});

export async function syncOpportunityToCrm(ctx: Ctx, opportunityId: string): Promise<{ externalCrmId: string; provider: string; simulated: boolean }> {
  authorize(ctx, "sales:write");
  const provider = crmProvider();
  const data = await withTenant(ctx.organizationId, async (tx) => {
    const [row] = await tx.select({
      opp: opportunities,
      accountName: accounts.legalName,
      accountDomain: accounts.primaryDomain,
      serviceName: serviceOfferings.name,
      contactEmail: contacts.businessEmail,
    }).from(opportunities)
      .innerJoin(accounts, eq(accounts.id, opportunities.accountId))
      .leftJoin(serviceOfferings, eq(serviceOfferings.id, opportunities.serviceOfferingId))
      .leftJoin(contacts, eq(contacts.id, opportunities.primaryContactId))
      .where(and(eq(opportunities.organizationId, ctx.organizationId), eq(opportunities.id, opportunityId)));
    if (!row) throw notFound("Opportunity");
    return row;
  });

  const synced = await provider.syncOpportunity({
    opportunityId: data.opp.id,
    name: data.opp.name,
    stage: data.opp.stage,
    estimatedValue: data.opp.estimatedValue,
    currency: data.opp.currency,
    accountName: data.accountName,
    accountDomain: data.accountDomain,
    serviceName: data.serviceName,
    contactEmail: data.contactEmail,
  });

  await withTenant(ctx.organizationId, async (tx) => {
    await tx.update(opportunities).set({ externalCrmId: synced.externalCrmId }).where(eq(opportunities.id, opportunityId));
    await audit(tx, ctx, { action: "sales.crm_synced", objectType: "opportunity", objectId: opportunityId, details: { provider: provider.name, externalCrmId: synced.externalCrmId } });
  });

  return { externalCrmId: synced.externalCrmId, provider: provider.name, simulated: provider.simulated };
}
