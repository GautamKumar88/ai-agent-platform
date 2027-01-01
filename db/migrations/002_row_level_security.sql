-- ============================================================================
-- Migration 002: PostgreSQL Row-Level Security (RLS) & Scoped Lookup Functions
-- ============================================================================

-- Create non-superuser runtime role so RLS is strictly enforced on tenant queries.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF current_user <> 'app_user' THEN
    EXECUTE format('GRANT app_user TO %I', current_user);
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_user;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO app_user;

-- Enable and force RLS across every tenant-owned table
ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_tenants ON tenants;
CREATE POLICY tenant_isolation_tenants ON tenants
  USING (id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid)
  WITH CHECK (id = NULLIF(current_setting('app.current_tenant_id', true), '')::uuid);

DO $$
DECLARE
  tbl TEXT;
  tenant_tables TEXT[] := ARRAY[
    'users',
    'agents',
    'whatsapp_channels',
    'calendar_connections',
    'conversations',
    'conversation_messages',
    'bookings',
    'agent_logs',
    'webhook_events'
  ];
BEGIN
  FOREACH tbl IN ARRAY tenant_tables LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation_%I ON %I ' ||
      'USING (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid) ' ||
      'WITH CHECK (tenant_id = NULLIF(current_setting(''app.current_tenant_id'', true), '''')::uuid)',
      tbl, tbl
    );
  END LOOP;
END
$$;

-- ----------------------------------------------------------------------------
-- SECURITY DEFINER Functions for Pre-Auth & Unauthenticated Webhook Resolution
-- These run strictly scoped queries before tenant_id is established.
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION auth_lookup_user_by_email(p_email TEXT)
RETURNS TABLE (
  id UUID,
  tenant_id UUID,
  email TEXT,
  password_hash TEXT,
  full_name TEXT,
  role TEXT,
  tenant_name TEXT,
  tenant_slug TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    u.id,
    u.tenant_id,
    u.email,
    u.password_hash,
    u.full_name,
    u.role,
    t.name AS tenant_name,
    t.slug AS tenant_slug
  FROM users u
  INNER JOIN tenants t ON t.id = u.tenant_id
  WHERE LOWER(u.email) = LOWER(p_email)
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION auth_create_tenant_and_owner(
  p_tenant_name TEXT,
  p_tenant_slug TEXT,
  p_email TEXT,
  p_password_hash TEXT,
  p_full_name TEXT
)
RETURNS TABLE (
  user_id UUID,
  tenant_id UUID,
  email TEXT,
  full_name TEXT,
  role TEXT,
  tenant_name TEXT,
  tenant_slug TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant tenants%ROWTYPE;
  v_user users%ROWTYPE;
BEGIN
  INSERT INTO tenants (name, slug)
  VALUES (p_tenant_name, p_tenant_slug)
  RETURNING * INTO v_tenant;

  INSERT INTO users (tenant_id, email, password_hash, full_name, role)
  VALUES (v_tenant.id, LOWER(p_email), p_password_hash, p_full_name, 'owner')
  RETURNING * INTO v_user;

  -- Provision a default ready-to-use AI agent for the new workspace
  INSERT INTO agents (tenant_id, name, description)
  VALUES (
    v_tenant.id,
    'Front Desk Concierge',
    'Primary WhatsApp & scheduling AI agent'
  );

  RETURN QUERY SELECT
    v_user.id,
    v_tenant.id,
    v_user.email,
    v_user.full_name,
    v_user.role,
    v_tenant.name,
    v_tenant.slug;
END;
$$;

CREATE OR REPLACE FUNCTION webhook_lookup_whatsapp_channel(p_phone_number_id TEXT)
RETURNS TABLE (
  channel_id UUID,
  tenant_id UUID,
  agent_id UUID,
  verify_token TEXT,
  access_token_encrypted TEXT,
  app_secret_encrypted TEXT,
  sandbox_mode BOOLEAN,
  is_active BOOLEAN
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    wc.id AS channel_id,
    wc.tenant_id,
    wc.agent_id,
    wc.verify_token,
    wc.access_token_encrypted,
    wc.app_secret_encrypted,
    wc.sandbox_mode,
    wc.is_active
  FROM whatsapp_channels wc
  WHERE wc.phone_number_id = p_phone_number_id
    AND wc.is_active = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION webhook_verify_whatsapp_token(p_verify_token TEXT)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM whatsapp_channels wc
    WHERE wc.is_active = TRUE
      AND wc.verify_token = p_verify_token
  );
$$;

CREATE OR REPLACE FUNCTION webhook_lookup_calendar_channel(p_watch_channel_id TEXT)
RETURNS TABLE (
  connection_id UUID,
  tenant_id UUID,
  agent_id UUID,
  calendar_id TEXT
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT
    cc.id AS connection_id,
    cc.tenant_id,
    cc.agent_id,
    cc.calendar_id
  FROM calendar_connections cc
  WHERE cc.watch_channel_id = p_watch_channel_id
    AND cc.is_active = TRUE
  LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION auth_lookup_user_by_email(TEXT) TO app_user;
GRANT EXECUTE ON FUNCTION auth_create_tenant_and_owner(TEXT, TEXT, TEXT, TEXT, TEXT) TO app_user;
GRANT EXECUTE ON FUNCTION webhook_lookup_whatsapp_channel(TEXT) TO app_user;
GRANT EXECUTE ON FUNCTION webhook_verify_whatsapp_token(TEXT) TO app_user;
GRANT EXECUTE ON FUNCTION webhook_lookup_calendar_channel(TEXT) TO app_user;
