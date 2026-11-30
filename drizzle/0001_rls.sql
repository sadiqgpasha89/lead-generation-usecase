-- Defence in depth: tenant queries run as the unprivileged role kan_app with a transaction-local organization id.
--> statement-breakpoint
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kan_app') THEN CREATE ROLE kan_app NOLOGIN; END IF; END $$;
--> statement-breakpoint
GRANT kan_app TO CURRENT_USER;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO kan_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kan_current_org() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.organization_id', true), '')::uuid $$;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON organization_memberships TO kan_app;
--> statement-breakpoint
ALTER TABLE organization_memberships ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON organization_memberships TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON invitations TO kan_app;
--> statement-breakpoint
ALTER TABLE invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON invitations TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON service_offerings TO kan_app;
--> statement-breakpoint
ALTER TABLE service_offerings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON service_offerings TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON service_offering_versions TO kan_app;
--> statement-breakpoint
ALTER TABLE service_offering_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON service_offering_versions TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON knowledge_assets TO kan_app;
--> statement-breakpoint
ALTER TABLE knowledge_assets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON knowledge_assets TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON icp_profiles TO kan_app;
--> statement-breakpoint
ALTER TABLE icp_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON icp_profiles TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON icp_profile_versions TO kan_app;
--> statement-breakpoint
ALTER TABLE icp_profile_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON icp_profile_versions TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON target_accounts TO kan_app;
--> statement-breakpoint
ALTER TABLE target_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON target_accounts TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON account_source_records TO kan_app;
--> statement-breakpoint
ALTER TABLE account_source_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON account_source_records TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON account_facts TO kan_app;
--> statement-breakpoint
ALTER TABLE account_facts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON account_facts TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON duplicate_candidates TO kan_app;
--> statement-breakpoint
ALTER TABLE duplicate_candidates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON duplicate_candidates TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contacts TO kan_app;
--> statement-breakpoint
ALTER TABLE contacts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON contacts TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON account_contacts TO kan_app;
--> statement-breakpoint
ALTER TABLE account_contacts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON account_contacts TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_source_records TO kan_app;
--> statement-breakpoint
ALTER TABLE contact_source_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON contact_source_records TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON contact_eligibility_records TO kan_app;
--> statement-breakpoint
ALTER TABLE contact_eligibility_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON contact_eligibility_records TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON buying_signals TO kan_app;
--> statement-breakpoint
ALTER TABLE buying_signals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON buying_signals TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON signal_evidence TO kan_app;
--> statement-breakpoint
ALTER TABLE signal_evidence ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON signal_evidence TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON lead_score_snapshots TO kan_app;
--> statement-breakpoint
ALTER TABLE lead_score_snapshots ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON lead_score_snapshots TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaigns TO kan_app;
--> statement-breakpoint
ALTER TABLE campaigns ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON campaigns TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_versions TO kan_app;
--> statement-breakpoint
ALTER TABLE campaign_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON campaign_versions TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON campaign_audience_members TO kan_app;
--> statement-breakpoint
ALTER TABLE campaign_audience_members ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON campaign_audience_members TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON content_assets TO kan_app;
--> statement-breakpoint
ALTER TABLE content_assets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON content_assets TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON content_revisions TO kan_app;
--> statement-breakpoint
ALTER TABLE content_revisions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON content_revisions TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON approvals TO kan_app;
--> statement-breakpoint
ALTER TABLE approvals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON approvals TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON outreach_messages TO kan_app;
--> statement-breakpoint
ALTER TABLE outreach_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON outreach_messages TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON provider_webhook_events TO kan_app;
--> statement-breakpoint
ALTER TABLE provider_webhook_events ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON provider_webhook_events TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON replies TO kan_app;
--> statement-breakpoint
ALTER TABLE replies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON replies TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON suppression_entries TO kan_app;
--> statement-breakpoint
ALTER TABLE suppression_entries ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON suppression_entries TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON opportunities TO kan_app;
--> statement-breakpoint
ALTER TABLE opportunities ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON opportunities TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON meetings TO kan_app;
--> statement-breakpoint
ALTER TABLE meetings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON meetings TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_runs TO kan_app;
--> statement-breakpoint
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON agent_runs TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON agent_run_steps TO kan_app;
--> statement-breakpoint
ALTER TABLE agent_run_steps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON agent_run_steps TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON integration_connections TO kan_app;
--> statement-breakpoint
ALTER TABLE integration_connections ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON integration_connections TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON saved_views TO kan_app;
--> statement-breakpoint
ALTER TABLE saved_views ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON saved_views TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, INSERT ON audit_logs TO kan_app;
--> statement-breakpoint
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON audit_logs TO kan_app USING (organization_id = kan_current_org()) WITH CHECK (organization_id = kan_current_org());
--> statement-breakpoint
GRANT SELECT, UPDATE ON organizations TO kan_app;
--> statement-breakpoint
ALTER TABLE organizations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON organizations TO kan_app USING (id = kan_current_org()) WITH CHECK (id = kan_current_org());
--> statement-breakpoint
GRANT SELECT ON users TO kan_app;
--> statement-breakpoint
ALTER TABLE users ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_members ON users FOR SELECT TO kan_app USING (EXISTS (SELECT 1 FROM organization_memberships m WHERE m.user_id = users.id AND m.organization_id = kan_current_org()));
--> statement-breakpoint
-- Value constraints.
--> statement-breakpoint
ALTER TABLE lead_score_snapshots ADD CONSTRAINT chk_score_range CHECK (total_score BETWEEN 0 AND 100);
--> statement-breakpoint
ALTER TABLE meetings ADD CONSTRAINT chk_meeting_range CHECK (ends_at > starts_at);
--> statement-breakpoint
ALTER TABLE buying_signals ADD CONSTRAINT chk_signal_ratio CHECK (confidence BETWEEN 0 AND 1 AND strength BETWEEN 0 AND 1);
