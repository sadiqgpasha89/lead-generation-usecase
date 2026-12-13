import { z } from "zod";
import { verificationEnum, accountStatusEnum } from "@/db/schema";
import { isUuid } from "@/db/tenant";
import { normalizeCorrelationId, withCorrelation } from "@/lib/correlation";
import { AppError, notFound } from "@/lib/errors";
import { assertSameOrigin, errorResponse, json, readJson } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import * as accounts from "@/modules/accounts/service";
import * as admin from "@/modules/admin/service";
import { cancelRun, getRun } from "@/modules/agents/runtime";
import { analyticsQuery, exportAnalytics } from "@/modules/analytics/service";
import { getAttributionReport, listAgentEvaluations, runBaselineAgentEvaluations, syncWorkspaceTouches, type AttributionModel } from "@/modules/analytics/attribution";
import { resolveSession } from "@/modules/auth/context";
import * as campaigns from "@/modules/campaigns/service";
import * as catalogue from "@/modules/catalogue/service";
import * as committee from "@/modules/accounts/committee";
import * as contacts from "@/modules/contacts/service";
import * as content from "@/modules/content/service";
import * as discovery from "@/modules/discovery/service";
import { setOutboundPaused } from "@/modules/governance/kill-switch";
import { authorize, type Ctx } from "@/modules/governance/permissions";
import { addGlobalSuppression, addManualSuppression, listGlobalSuppressions } from "@/modules/governance/suppression";
import * as icp from "@/modules/icp/service";
import * as audiences from "@/modules/audiences/service";
import * as search from "@/modules/search/service";
import { decodeFilter, fieldCatalogue } from "@/modules/search/filter";
import * as mcpKeys from "@/modules/mcp/keys";
import * as crm from "@/modules/crm/service";
import * as enrichment from "@/modules/enrichment/service";
import * as enrichBudget from "@/modules/enrichment/budget";
import * as firmographics from "@/modules/enrichment/firmographics";
import * as reverify from "@/modules/enrichment/reverify";
import * as intent from "@/modules/intent/service";
import * as quality from "@/modules/quality/service";
import * as assistant from "@/modules/assistant/service";
import * as sso from "@/modules/identity/sso";
import * as scim from "@/modules/identity/scim";
import * as mfa from "@/modules/auth/mfa";
import * as alerts from "@/modules/security/alerts";
import * as securityEvents from "@/modules/security/events";
import * as signInPolicy from "@/modules/auth/policy";
import * as privacy from "@/modules/privacy/service";
import * as retention from "@/modules/retention/service";
import * as workflowRules from "@/modules/workflows/service";
import * as inbound from "@/modules/inbound/service";
import * as inbox from "@/modules/inbox/service";
import * as intelligence from "@/modules/intelligence/service";
import * as journeys from "@/modules/campaigns/journeys";
import * as knowledgeRag from "@/modules/knowledge/rag";
import { syncOpportunityToCrm } from "@/modules/integrations/crm";
import * as operations from "@/modules/operations/service";
import { processCampaign, retryMessage } from "@/modules/outreach/service";
import { simulateInput, simulateProviderEvent } from "@/modules/outreach/simulator";
import { REPLY_CATEGORIES } from "@/modules/agents/definitions";
import { reviewReply } from "@/modules/replies/service";
import * as sales from "@/modules/sales/service";
import { listScoreOverrides, overrideAccountScore, overrideScoreInput, rescoreAll } from "@/modules/scoring/service";
import * as signals from "@/modules/signals/service";
import * as jobs from "@/workflows/jobs";
import { startOutreach } from "@/workflows/launch";
import { assertPublicDemoAllows } from "@/modules/auth/public-demo";

type Method = "GET" | "POST";
type Input = { request: Request; params: string[]; query: Record<string, string> };
type Handler = (ctx: Ctx, input: Input) => Promise<unknown>;
type Route = { method: Method; pattern: string; status: number; handler: Handler };

const routes: Route[] = [];
const get = (pattern: string, handler: Handler) => routes.push({ method: "GET", pattern, status: 200, handler });
const post = (pattern: string, handler: Handler, status = 200) => routes.push({ method: "POST", pattern, status, handler });
/** POST with a validated JSON body. */
const body = <T>(pattern: string, schema: z.ZodType<T>, handler: (ctx: Ctx, data: T, params: string[]) => Promise<unknown>, status = 200) =>
  post(pattern, async (ctx, { request, params }) => handler(ctx, await readJson(request, schema), params), status);
const csv = (name: string, text: string): Response =>
  new Response(text, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
const done = { ok: true };
const reason = z.object({ reason: z.string().trim().min(3, "Give a reason").max(500) });
const empty = z.object({});

/* accounts */
get("accounts", (ctx, { query }) => accounts.listAccounts(ctx, accounts.accountQuery.parse(query)));
get("accounts/export", async (ctx, { query }) => csv("accounts.csv", await accounts.exportAccounts(ctx, accounts.accountQuery.parse(query))));
get("accounts/:id", (ctx, { params }) => accounts.getAccount(ctx, params[0]!));
body("accounts", accounts.accountInput, (ctx, d) => accounts.createAccount(ctx, d), 201);
body("accounts/import", z.object({ csv: z.string().min(1).max(1_000_000), commit: z.boolean().default(false) }), (ctx, d) => accounts.importAccounts(ctx, d.csv, d.commit));
body("accounts/:id/status", z.object({ status: z.enum(accountStatusEnum.enumValues), reason: reason.shape.reason }), async (ctx, d, [id]) => (await accounts.setAccountStatus(ctx, id!, d.status, d.reason), done));
body("accounts/:id/research", empty, (ctx, _d, [id]) => jobs.requestResearch(ctx, id!), 202);
get("accounts/:id/committee", (ctx, { params }) => committee.getBuyingCommittee(ctx, params[0]!));
body("accounts/:id/committee", committee.committeeMemberInput, (ctx, d, [id]) => committee.upsertCommitteeMember(ctx, id!, d), 201);
body("committee/:id/remove", empty, async (ctx, _d, [id]) => (await committee.removeCommitteeMember(ctx, id!), done));
get("accounts/:id/score/overrides", (ctx, { params }) => listScoreOverrides(ctx, params[0]!));
body("accounts/:id/score/override", overrideScoreInput, async (ctx, d, [id]) => (await overrideAccountScore(ctx, id!, d), done));
body("duplicates/:id", z.object({ decision: z.enum(["keep_separate", "same_company"]) }), async (ctx, d, [id]) => (await accounts.resolveDuplicate(ctx, id!, d.decision), done));
body("scores/recalculate", empty, (ctx) => rescoreAll(ctx));

/* discovery hub */
body("discovery/translate", z.object({ prompt: z.string().trim().min(3).max(800) }), (ctx, d) => discovery.translateNaturalLanguageDiscovery(ctx, d.prompt));
body("discovery/preview", discovery.discoveryCriteriaSchema, (ctx, d) => { authorize(ctx, "data:read"); return Promise.resolve(discovery.previewDiscoveryExecution(d)); });
get("discovery/searches", (ctx) => discovery.listDiscoverySearches(ctx));
body("discovery/searches", discovery.saveSearchInput, (ctx, d) => discovery.saveDiscoverySearch(ctx, d), 201);
get("discovery/runs", (ctx) => discovery.listDiscoveryRuns(ctx));
body("discovery/runs", discovery.discoveryRunInput, (ctx, d) => discovery.executeDiscovery(ctx, d), 201);
get("discovery/runs/:id", (ctx, { params }) => discovery.getDiscoveryRun(ctx, params[0]!));
body("discovery/runs/:id/import", z.object({ refs: z.array(z.string().min(1)).max(100) }), (ctx, d, [id]) => discovery.importDiscoveryRunSelection(ctx, id!, d.refs));
body("discovery/runs/:id/cancel", empty, async (ctx, _d, [id]) => (await discovery.cancelDiscoveryRun(ctx, id!), done));

/* contacts, signals, suppression */
get("contacts", (ctx, { query }) => contacts.listContacts(ctx, contacts.contactQuery.parse(query)));
body("contacts", contacts.contactInput, (ctx, d) => contacts.createContact(ctx, d), 201);
body("contacts/:id/verification", z.object({ status: z.enum(verificationEnum.enumValues), reason: reason.shape.reason }), async (ctx, d, [id]) => (await contacts.setVerification(ctx, id!, d.status, d.reason), done));
body("contacts/:id/basis", contacts.basisInput, async (ctx, d, [id]) => (await contacts.recordEligibility(ctx, id!, d), done), 201);
get("contacts/:id/export", (ctx, { params }) => contacts.exportContact(ctx, params[0]!));
body("contacts/:id/erase", reason, async (ctx, d, [id]) => (await contacts.eraseContact(ctx, id!, d.reason), done));
body("signals", signals.manualSignalInput, (ctx, d) => signals.addSignal(ctx, d), 201);
body("signals/:id/review", signals.reviewInput, async (ctx, d, [id]) => (await signals.reviewSignal(ctx, id!, d), done));
body("suppressions", z.object({ contactId: z.uuid().optional(), email: z.email().optional(), domain: z.string().trim().min(4).max(200).optional(), reason: reason.shape.reason }), async (ctx, d) => (await addManualSuppression(ctx, d), done), 201);
get("suppressions/global", (ctx) => listGlobalSuppressions(ctx));
body("suppressions/global", z.object({ email: z.email().optional(), domain: z.string().trim().min(4).max(200).optional(), reason: reason.shape.reason }), async (ctx, d) => (await addGlobalSuppression(ctx, d), done), 201);

/* catalogue, knowledge, ICP, content */
body("services", catalogue.serviceInput, (ctx, d) => catalogue.saveService(ctx, d), 201);
body("services/:id", catalogue.serviceInput, (ctx, d, [id]) => catalogue.saveService(ctx, d, id));
body("services/:id/approve", empty, async (ctx, _d, [id]) => (await catalogue.approveService(ctx, id!), done));
body("services/:id/archive", empty, async (ctx, _d, [id]) => (await catalogue.archiveService(ctx, id!), done));
body("knowledge", catalogue.knowledgeInput, (ctx, d) => catalogue.createKnowledge(ctx, d), 201);
body("knowledge/:id/approve", empty, async (ctx, _d, [id]) => (await catalogue.approveKnowledge(ctx, id!), done));
get("knowledge/search", (ctx, { query }) => knowledgeRag.searchKnowledgeBase(ctx, knowledgeRag.kbSearchInput.parse(query)));
body("icps", icp.icpInput, (ctx, d) => icp.saveIcp(ctx, d), 201);
body("icps/:id", icp.icpInput, (ctx, d, [id]) => icp.saveIcp(ctx, d, id));
body("icps/:id/activate", empty, async (ctx, _d, [id]) => (await icp.activateIcp(ctx, id!), done));
body("icps/:id/discover", empty, (ctx, _d, [id]) => jobs.requestDiscovery(ctx, id!), 202);
body("content/generate", content.generateInput, (ctx, d) => jobs.requestContent(ctx, d), 202);
body("content/:id", content.revisionInput, (ctx, d, [id]) => content.saveRevision(ctx, id!, d));
body("content/:id/approve", z.object({ reason: z.string().trim().max(500).optional() }), async (ctx, d, [id]) => (await content.approveContent(ctx, id!, d.reason), done));

/* campaigns, approvals, outreach, replies */
body("campaigns/plan", journeys.plannerInput, (ctx, d) => journeys.proposeCampaignPlan(ctx, d));
body("campaigns", campaigns.campaignInput, (ctx, d) => campaigns.saveCampaign(ctx, d), 201);
get("journeys", (ctx) => journeys.listJourneys(ctx));
body("journeys", journeys.journeyInput, (ctx, d) => journeys.saveJourney(ctx, d), 201);
body("journeys/:id/activate", empty, async (ctx, _d, [id]) => (await journeys.setJourneyStatus(ctx, id!, "active"), done));
body("journeys/:id/pause", empty, async (ctx, _d, [id]) => (await journeys.setJourneyStatus(ctx, id!, "paused"), done));
body("journeys/:id/simulate", z.object({ accountId: z.uuid(), contactId: z.uuid().optional() }), (ctx, d, [id]) => journeys.simulateJourneyRun(ctx, id!, d.accountId, d.contactId));
get("experiments", (ctx, { query }) => journeys.listExperiments(ctx, query.campaignId));
body("experiments", journeys.experimentInput, (ctx, d) => journeys.createExperiment(ctx, d), 201);
body("experiments/:id/conclude", z.object({ winnerVariant: z.enum(["A", "B", "inconclusive"]), reason: reason.shape.reason }), async (ctx, d, [id]) => (await journeys.concludeExperiment(ctx, id!, d.winnerVariant, d.reason), done));
body("campaigns/:id", campaigns.campaignInput, (ctx, d, [id]) => campaigns.saveCampaign(ctx, d, id));
body("campaigns/:id/submit", empty, (ctx, _d, [id]) => campaigns.submitCampaign(ctx, id!));
body("campaigns/:id/activate", empty, async (ctx, _d, [id]) => {
  const result = await campaigns.activateCampaign(ctx, id!);
  await startOutreach(ctx.organizationId, id!);
  return result;
}, 202);
for (const action of ["pause", "resume", "cancel"] as const) {
  body(`campaigns/:id/${action}`, reason, async (ctx, d, [id]) => {
    await campaigns.changeCampaignState(ctx, id!, action, d.reason);
    if (action === "resume") await startOutreach(ctx.organizationId, id!);
    return done;
  });
}
body("campaigns/:id/process", empty, async (ctx, _d, [id]) => {
  authorize(ctx, "campaign:activate");
  // Runs only messages that are already due, through the same policy gate as the scheduled worker.
  return processCampaign(ctx.organizationId, id!);
});
body("campaigns/:id/recipients", z.object({ contactId: z.uuid(), paused: z.boolean() }), async (ctx, d, [id]) => (await campaigns.setRecipientPaused(ctx, id!, d.contactId, d.paused), done));
body("approvals/:id/decision", campaigns.decisionInput, async (ctx, d, [id]) => {
  const kind = await workflowRules.approvalKind(ctx, id!);
  await (kind === "workflow_action" ? workflowRules.decideWorkflowApproval(ctx, id!, d) : campaigns.decideApproval(ctx, id!, d));
  return done;
});
body("outreach/:id/retry", empty, async (ctx, _d, [id]) => (await retryMessage(ctx, id!), done));
body("demo/simulate", simulateInput, async (ctx, d) => {
  const result = await simulateProviderEvent(ctx, d);
  if (result.replyId) await jobs.requestClassification(result.organizationId, result.replyId);
  return result;
});
body("replies/:id/review", z.object({ category: z.enum(REPLY_CATEGORIES) }), async (ctx, d, [id]) => {
  const result = await reviewReply(ctx, id!, d.category);
  if (result.handoff) await jobs.requestHandoff(ctx, id!);
  return result;
});

/* sales */
body("opportunities/:id/stage", sales.stageInput, async (ctx, d, [id]) => (await sales.changeStage(ctx, id!, d), done));
body("opportunities/:id/value", sales.valueInput, async (ctx, d, [id]) => (await sales.setValue(ctx, id!, d), done));
body("opportunities/:id/notes", sales.noteInput, (ctx, d, [id]) => sales.addOpportunityNote(ctx, id!, d), 201);
body("opportunities/:id/tasks", sales.taskInput, (ctx, d, [id]) => sales.createOpportunityTask(ctx, id!, d), 201);
body("tasks/:id/complete", empty, async (ctx, _d, [id]) => (await sales.completeOpportunityTask(ctx, id!), done));
body("opportunities/:id/copilot", empty, (ctx, _d, [id]) => sales.generateSalesCopilot(ctx, id!));
body("opportunities/:id/crm-sync", empty, (ctx, _d, [id]) => syncOpportunityToCrm(ctx, id!));
body("meetings", sales.meetingInput, (ctx, d) => sales.createMeeting(ctx, d), 201);

/* inbound, chat & unified inbox */
get("inbound/forms", (ctx) => inbound.listInboundForms(ctx));
body("inbound/forms", inbound.formCreateInput, (ctx, d) => inbound.createInboundForm(ctx, d), 201);
get("inbound/submissions", (ctx) => inbound.listInboundSubmissions(ctx));
body("inbound/submissions", inbound.inboundSubmitInput, (ctx, d) => inbound.submitInboundLead(ctx.organizationId, d), 201);
get("chat/sessions", (ctx) => inbound.listChatSessions(ctx));
body("chat/turn", inbound.chatTurnInput, (ctx, d) => inbound.processChatTurn(ctx, d));
body("chat/sessions/:id/delete", empty, async (ctx, _d, [id]) => (await inbound.deleteChatSession(ctx, id!), done));
get("inbox", (ctx, { query }) => inbox.listInboxThreads(ctx, query));
body("inbox/:id/update", inbox.inboxActionInput, async (ctx, d, [id]) => (await inbox.updateInboxThread(ctx, id!, d), done));
body("inbox/:id/suggest", empty, (ctx, _d, [id]) => inbox.suggestInboxReply(ctx, id!));
body("inbox/:id/suppress", reason, async (ctx, d, [id]) => (await inbox.suppressFromInbox(ctx, id!, d.reason), done));

/* operations and administration */
get("agent-runs/:id", (ctx, { params }) => getRun(ctx, params[0]!));
body("agent-runs/:id/cancel", empty, async (ctx, _d, [id]) => (await cancelRun(ctx, id!), done), 202);
body("agent-runs/:id/retry", empty, (ctx, _d, [id]) => jobs.retryRun(ctx, id!), 202);
get("alerts", (ctx, { query }) => operations.listAlerts(ctx, query.status));
body("alerts/:id/acknowledge", z.object({ reason: z.string().trim().max(500).optional() }), async (ctx, d, [id]) => (await operations.acknowledgeAlert(ctx, id!, d.reason), done));
body("alerts/:id/resolve", z.object({ reason: z.string().trim().max(500).optional() }), async (ctx, d, [id]) => (await operations.resolveAlert(ctx, id!, d.reason), done));
get("dead-letters", (ctx, { query }) => operations.listDeadLetters(ctx, query.status));
body("dead-letters/:id/replay", empty, (ctx, _d, [id]) => operations.replayDeadLetter(ctx, id!), 202);
body("dead-letters/:id/dismiss", operations.dismissDlqInput, async (ctx, d, [id]) => (await operations.dismissDeadLetter(ctx, id!, d.reason), done));
body("system/outbound/pause", reason, async (ctx, d) => (await setOutboundPaused(ctx, true, d.reason), done));
body("system/outbound/resume", reason, async (ctx, d) => (await setOutboundPaused(ctx, false, d.reason), done));
body("users/invite", admin.inviteInput, (ctx, d) => admin.invite(ctx, d), 201);
body("users/:id", admin.memberInput, async (ctx, d, [id]) => (await admin.updateMember(ctx, id!, d), done));
body("settings", admin.settingsInput, async (ctx, d) => (await admin.updateSettings(ctx, d), done));
body("integrations/:key/test", empty, (ctx, _d, [key]) => admin.testIntegration(ctx, key!));
body("views", admin.savedViewInput, async (ctx, d) => (await admin.saveView(ctx, d), done), 201);
get("analytics/export", async (ctx, { query }) => csv("analytics.csv", await exportAnalytics(ctx, analyticsQuery.parse(query))));
get("analytics/attribution", (ctx, { query }) => {
  const model = (["first_touch", "last_touch", "linear"].includes(query.model ?? "") ? query.model : "linear") as AttributionModel;
  return getAttributionReport(ctx, model);
});
body("analytics/attribution/sync", empty, (ctx) => syncWorkspaceTouches(ctx));
get("agents/evaluations", (ctx) => listAgentEvaluations(ctx));
body("agents/evaluations/run", empty, (ctx) => runBaselineAgentEvaluations(ctx));

/* phase 6 advanced intelligence: competitors, ABM, events, SEO, forecast */
get("competitors", (ctx) => intelligence.listCompetitors(ctx));
body("competitors", intelligence.competitorInput, (ctx, d) => intelligence.createCompetitor(ctx, d), 201);
get("abm/lists", (ctx) => intelligence.listAbmOverview(ctx));
body("abm/lists", intelligence.abmListInput, (ctx, d) => intelligence.createAbmList(ctx, d), 201);
body("abm/lists/:id/accounts", z.object({ accountId: z.uuid(), notes: z.string().max(300).optional() }), async (ctx, d, [id]) => (await intelligence.addAccountToAbmList(ctx, id!, d.accountId, d.notes), done), 201);
get("events", (ctx) => intelligence.listMarketingEvents(ctx));
body("events", intelligence.eventInput, (ctx, d) => intelligence.createMarketingEvent(ctx, d), 201);
get("seo/plans", (ctx) => intelligence.listSeoPlans(ctx));
body("seo/plans", intelligence.seoPlanInput, (ctx, d) => intelligence.createSeoPlan(ctx, d), 201);
get("analytics/forecast", (ctx) => intelligence.computePipelineForecast(ctx));

/* enterprise GTM: audiences and intent topics */
get("audiences", (ctx) => audiences.listAudiences(ctx));
body("audiences", audiences.audienceInput, (ctx, d) => audiences.createAudience(ctx, d), 201);
get("audiences/:id", (ctx, { params, query }) => audiences.getAudience(ctx, params[0]!, audiences.memberQuery.parse(query)));
get("audiences/:id/export", async (ctx, { params }) => csv("audience.csv", await audiences.exportAudience(ctx, params[0]!)));
body("audiences/:id/refresh", empty, (ctx, _d, [id]) => audiences.refreshAudience(ctx, id!));
body("audiences/:id/members", z.object({ accountIds: z.array(z.uuid()).min(1).max(500) }), (ctx, d, [id]) => audiences.addMembers(ctx, id!, d.accountIds));
body("audiences/:id/members/remove", z.object({ accountId: z.uuid() }), (ctx, d, [id]) => audiences.removeMember(ctx, id!, d.accountId));
get("intent/topics", (ctx) => intent.listTopics(ctx));
body("intent/topics", intent.topicInput, (ctx, d) => intent.createTopic(ctx, d), 201);
get("intent/topics/:id/accounts", (ctx, { params, query }) => intent.listTopicAccounts(ctx, params[0]!, intent.topicAccountsQuery.parse(query)));
body("intent/observations", intent.observationsInput, (ctx, d) => intent.recordObservations(ctx, d), 201);
get("accounts/:id/intent", (ctx, { params }) => intent.getAccountIntent(ctx, params[0]!));

/* enrichment waterfall and data quality */
get("enrichment/waterfall", (ctx) => enrichment.getWaterfall(ctx));
body("enrichment/waterfall", enrichment.waterfallInput, (ctx, d) => enrichment.setWaterfall(ctx, d));
get("enrichment/firmographic-waterfall", (ctx) => firmographics.getFirmographicWaterfall(ctx));
body("enrichment/firmographic-waterfall", firmographics.firmographicWaterfallInput, (ctx, d) => firmographics.setFirmographicWaterfall(ctx, d));
get("enrichment/attempts", (ctx, { query }) => enrichment.listAttempts(ctx, enrichment.attemptsQuery.parse(query)));
body("accounts/:id/enrich", empty, (ctx, _d, [id]) => jobs.requestEnrichment(ctx, id!), 202);
get("data-quality", (ctx) => quality.getDataQuality(ctx));

/* CRM (HubSpot) */
get("crm/hubspot", (ctx) => crm.getConnection(ctx));
body("crm/hubspot/connect", empty, (ctx) => crm.connectHubSpot(ctx));
body("crm/hubspot/disconnect", empty, (ctx) => crm.disconnectHubSpot(ctx));
body("crm/hubspot/preview", crm.syncInput, (ctx, d) => crm.previewSync(ctx, d));
body("crm/hubspot/sync", crm.syncInput, (ctx, d) => crm.applySync(ctx, d));
get("accounts/:id/crm", (ctx, { params }) => crm.getCrmContext(ctx, params[0]!));
body("accounts/:id/crm/refresh", empty, (ctx, _d, [id]) => crm.refreshAccount(ctx, id!));

/* workflow automation */
get("workflows", (ctx) => workflowRules.listWorkflows(ctx));
body("workflows", workflowRules.workflowInput, (ctx, d) => workflowRules.createWorkflow(ctx, d), 201);
get("workflows/runs", (ctx, { query }) => workflowRules.listRuns(ctx, workflowRules.runsQuery.parse(query)));
body("workflows/runs/:id/retry", empty, (ctx, _d, [id]) => workflowRules.retryRun(ctx, id!));
body("workflows/process", empty, (ctx) => workflowRules.processQueue(ctx));
get("workflows/tasks", (ctx, { query }) => workflowRules.listTasks(ctx, workflowRules.tasksQuery.parse(query)));
body("workflows/tasks/:id/complete", empty, async (ctx, _d, [id]) => (await workflowRules.completeTask(ctx, id!), done));
get("workflows/:id", (ctx, { params }) => workflowRules.getWorkflow(ctx, params[0]!));
body("workflows/:id/versions", workflowRules.versionInput, (ctx, d, [id]) => workflowRules.saveVersion(ctx, id!, d), 201);
body("workflows/:id/activate", workflowRules.activateInput, (ctx, d, [id]) => workflowRules.activateWorkflow(ctx, id!, d));
body("workflows/:id/pause", empty, (ctx, _d, [id]) => workflowRules.pauseWorkflow(ctx, id!));
body("workflows/:id/dry-run", workflowRules.dryRunInput, (ctx, d, [id]) => workflowRules.dryRun(ctx, id!, d));

/* identity: SSO and SCIM */
get("identity/sso", (ctx) => sso.getSso(ctx));
body("identity/sso", sso.ssoInput, async (ctx, d) => (await sso.saveSso(ctx, d), done));
body("identity/sso/test", empty, (ctx) => sso.testSso(ctx));
body("identity/sso/activate", empty, async (ctx) => (await sso.setSsoStatus(ctx, "active"), done));
body("identity/sso/disable", empty, async (ctx) => (await sso.setSsoStatus(ctx, "disabled"), done));
body("identity/sso/domains", sso.domainInput, (ctx, d) => sso.addDomain(ctx, d), 201);
body("identity/sso/domains/:id/verify", empty, (ctx, _d, [id]) => sso.verifyDomain(ctx, id!));
body("identity/sso/domains/:id/remove", empty, async (ctx, _d, [id]) => (await sso.removeDomain(ctx, id!), done));
get("identity/scim/tokens", (ctx) => scim.listScimTokens(ctx));
body("identity/scim/tokens", scim.scimTokenInput, (ctx, d) => scim.createScimToken(ctx, d), 201);
body("identity/scim/tokens/:id/revoke", empty, async (ctx, _d, [id]) => (await scim.revokeScimToken(ctx, id!), done));

/* enrichment budget and re-verification */
get("enrichment/budget", (ctx) => enrichBudget.getBudget(ctx));
body("enrichment/budget", enrichBudget.budgetInput, async (ctx, d) => (await enrichBudget.setBudget(ctx, d), done));
body("enrichment/reverify", empty, (ctx) => reverify.reverifyStale(ctx.organizationId, ctx));

/* context assistant */
body("assistant/ask", assistant.askInput, (ctx, d) => assistant.ask(ctx, d));
body("assistant/ask-many", assistant.askManyInput, (ctx, d) => assistant.askMany(ctx, d));

/* data retention */
get("retention", (ctx) => retention.getRetention(ctx));
body("security/policy", signInPolicy.policyInput, async (ctx, d) => (await signInPolicy.setPolicy(ctx, d), done));
body("mfa/policy", mfa.policyInput, async (ctx, d) => (await mfa.setMfaPolicy(ctx, d), done));
body("users/:id/mfa-reset", mfa.resetInput, async (ctx, d, [id]) => (await mfa.resetMfa(ctx, id!, d), done));
get("security/alerts", (ctx) => alerts.listWebhooks(ctx));
get("security/alerts/email", (ctx) => alerts.getEmailAlerts(ctx));
get("security/alerts/email/mine", (ctx) => alerts.getMyEmailPreferences(ctx));
body("security/alerts/email/mine", alerts.preferenceInput, async (ctx, d) => (await alerts.setMyEmailPreferences(ctx, d), done));
body("security/alerts/email", alerts.emailInput, async (ctx, d) => (await alerts.setEmailAlerts(ctx, d), done));
body("security/alerts", alerts.webhookInput, (ctx, d) => alerts.createWebhook(ctx, d), 201);
body("security/alerts/:id", alerts.updateInput, async (ctx, d, [id]) => (await alerts.updateWebhook(ctx, id!, d), done));
body("security/alerts/:id/delete", empty, async (ctx, _d, [id]) => (await alerts.deleteWebhook(ctx, id!), done));
body("security/alerts/:id/test", empty, (ctx, _d, [id]) => alerts.testWebhook(ctx, id!));
body("security/alerts-dispatch", empty, (ctx) => alerts.dispatchNow(ctx));
get("security/events", (ctx, { query }) => securityEvents.listSecurityEvents(ctx, securityEvents.eventsQuery.parse(query)));
get("security/events/export", async (ctx, { query }) => csv("security-events.csv", await securityEvents.exportSecurityEvents(ctx, securityEvents.eventsQuery.parse(query))));
get("privacy/requests", (ctx) => privacy.listRequests(ctx));
body("privacy/requests", privacy.openInput, (ctx, d) => privacy.openRequest(ctx, d), 201);
get("privacy/requests/:id/preview", (ctx, { params }) => privacy.previewRequest(ctx, params[0]!));
body("privacy/requests/:id/access", empty, (ctx, _d, [id]) => privacy.fulfilAccess(ctx, id!));
body("privacy/requests/:id/erase", privacy.eraseInput, (ctx, d, [id]) => privacy.fulfilErasure(ctx, id!, d));
body("privacy/requests/:id/reject", privacy.rejectInput, async (ctx, d, [id]) => (await privacy.rejectRequest(ctx, id!, d), done));
body("retention/policy", retention.policyInput, async (ctx, d) => (await retention.setPolicy(ctx, d), done));
body("retention/legal-hold", retention.holdInput, async (ctx, d) => (await retention.setLegalHold(ctx, d), done));
body("retention/run", retention.runInput, (ctx, d) => retention.runRetention(ctx.organizationId, ctx, d));

/* advanced search */
body("search/companies", search.companySearchInput, (ctx, d) => search.searchCompanies(ctx, d));
body("search/people", search.peopleSearchInput, (ctx, d) => search.searchPeople(ctx, d));
get("search/companies/export", async (ctx, { query }) => csv("companies.csv", await search.exportCompanies(ctx, decodeFilter(query.f))));
get("search/people/export", async (ctx, { query }) => csv("people.csv", await search.exportPeople(ctx, search.peopleExportInput.parse({ filter: decodeFilter(query.f), reason: query.reason }))));
get("search/companies/facets", async (ctx, { query }) => ({ facets: await search.companyFacets(ctx, decodeFilter(query.f)) }));
get("search/people/facets", async (ctx, { query }) => ({ facets: await search.peopleFacets(ctx, decodeFilter(query.f)) }));
get("search/fields", async (ctx, { query }) => { authorize(ctx, "data:read"); return fieldCatalogue(query.scope === "contacts" ? "contacts" : "accounts"); });

/* MCP service accounts (administrators only) */
get("service-accounts", (ctx) => mcpKeys.listServiceAccounts(ctx));
body("service-accounts", mcpKeys.serviceAccountInput, (ctx, d) => mcpKeys.createServiceAccount(ctx, d), 201);
body("service-accounts/:id/revoke", empty, async (ctx, _d, [id]) => (await mcpKeys.revokeServiceAccount(ctx, id!), done));

/** Literal segments win over parameters; ":id" matches only UUIDs, so malformed ids are simply not found. */
function match(method: string, segments: string[]): { route: Route; params: string[] } | null {
  let best: { route: Route; params: string[] } | null = null;
  for (const route of routes) {
    if (route.method !== method) continue;
    const parts = route.pattern.split("/");
    if (parts.length !== segments.length) continue;
    const params: string[] = [];
    const ok = parts.every((p, i) => {
      const s = segments[i]!;
      if (p === ":id") return isUuid(s) && params.push(s) > 0;
      if (p === ":key") return /^[a-z_]+$/.test(s) && params.push(s) > 0;
      return p === s;
    });
    if (ok && (!best || params.length < best.params.length)) best = { route, params };
  }
  return best;
}

export async function handleApi(request: Request, segments: string[]): Promise<Response> {
  const requestId = normalizeCorrelationId(request.headers.get("x-request-id"));
  return withCorrelation(requestId, async () => {
    try {
      if (request.method !== "GET") assertSameOrigin(request);
      const session = await resolveSession(request.headers, requestId);
      if (session.mfa.blocked) throw new AppError("FORBIDDEN", "Your organization requires two-factor authentication. Turn it on under Settings, Security, then continue.");
      const found = match(request.method, segments);
      if (!found) throw notFound("Endpoint");
      assertPublicDemoAllows(request.method, segments);
      await rateLimit(`api:${session.ctx.userId}:${request.method === "GET" ? "read" : "write"}`, request.method === "GET" ? 240 : 90, 60);
      const query = Object.fromEntries([...new URL(request.url).searchParams].filter(([, v]) => v !== ""));
      const result = await found.route.handler(session.ctx, { request, params: found.params, query });
      // After a change made through the API has committed, let security webhooks hear about it. Never delays or fails the response beyond a bounded wait.
      if (request.method !== "GET") await Promise.race([alerts.dispatchAlerts(session.ctx.organizationId), new Promise((r) => setTimeout(r, 3_000))]);
      if (result instanceof Response) return result;
      return json({ data: result, meta: { requestId } }, found.route.status, requestId);
    } catch (error) {
      return errorResponse(error, requestId);
    }
  });
}
