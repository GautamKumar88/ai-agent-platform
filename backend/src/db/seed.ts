import { env } from '../config/env';
import { runMigrations } from './migrate';
import { closePool, withSystemClient, withTenantContext } from './pool';
import { hashPassword } from '../utils/crypto';

async function seed(): Promise<void> {
  await runMigrations();

  const demoEmail = 'admin@acme.dev';
  const existing = await withSystemClient((client) =>
    client.query<{ tenant_id: string }>(`SELECT tenant_id FROM auth_lookup_user_by_email($1)`, [
      demoEmail,
    ])
  );

  let tenantId: string;

  if (existing.rows[0]) {
    tenantId = existing.rows[0].tenant_id;
    console.log(`[seed] Demo workspace already exists (tenantId=${tenantId})`);
  } else {
    const created = await withSystemClient((client) =>
      client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM auth_create_tenant_and_owner($1, $2, $3, $4, $5)`,
        [
          'Acme Wellness Clinic',
          'acme-wellness',
          demoEmail,
          hashPassword('DemoPass123!'),
          'Jordan Taylor',
        ]
      )
    );
    tenantId = created.rows[0].tenant_id;
    console.log(`[seed] Created demo tenant Acme Wellness Clinic (tenantId=${tenantId})`);
  }

  await withTenantContext(tenantId, async (client) => {
    const agentRes = await client.query<{ id: string }>(
      `SELECT id FROM agents ORDER BY created_at ASC LIMIT 1`
    );
    const primaryAgentId = agentRes.rows[0].id;

    // Add WhatsApp sandbox channel if none exists
    await client.query(
      `INSERT INTO whatsapp_channels (
         tenant_id, agent_id, phone_number_id, display_phone_number,
         business_account_id, verify_token, sandbox_mode, is_active
       ) VALUES ($1, $2, '109876543210', '+1 (555) 010-8899', 'waba_demo_001', $3, TRUE, TRUE)
       ON CONFLICT (phone_number_id) DO NOTHING`,
      [tenantId, primaryAgentId, env.WHATSAPP_VERIFY_TOKEN]
    );

    // Add Sandbox Google Calendar connection
    await client.query(
      `INSERT INTO calendar_connections (
         tenant_id, agent_id, provider, calendar_id, account_email, sandbox_mode, is_active, last_synced_at
       ) VALUES ($1, $2, 'google', 'primary', 'clinic-calendar@acme.dev', TRUE, TRUE, NOW())
       ON CONFLICT (agent_id, provider) DO NOTHING`,
      [tenantId, primaryAgentId]
    );

    // Seed sample upcoming bookings idempotently
    const tomorrow = new Date(Date.now() + 24 * 3600_000);
    tomorrow.setUTCHours(10, 0, 0, 0);
    const slot1Start = tomorrow.toISOString();
    const slot1End = new Date(tomorrow.getTime() + 30 * 60_000).toISOString();

    const slot2StartDate = new Date(tomorrow.getTime() + 90 * 60_000);
    const slot2Start = slot2StartDate.toISOString();
    const slot2End = new Date(slot2StartDate.getTime() + 30 * 60_000).toISOString();

    await client.query(
      `INSERT INTO bookings (
         tenant_id, agent_id, customer_name, customer_phone, customer_email,
         title, notes, start_time, end_time, status, source,
         google_event_id, google_calendar_id, calendar_sync_status, idempotency_key
       ) VALUES
       ($1, $2, 'Elena Rostova', '+15552345678', 'elena@example.com',
        'Initial Nutrition Consult', 'Booked via WhatsApp AI', $3, $4, 'confirmed', 'whatsapp_ai',
        'sandbox_gcal_seed_01', 'primary', 'synced', 'seed-booking-1'),
       ($1, $2, 'Marcus Vance', '+15559876543', 'marcus@example.com',
        'Follow-up Review', 'Synced with clinic calendar', $5, $6, 'confirmed', 'dashboard',
        'sandbox_gcal_seed_02', 'primary', 'synced', 'seed-booking-2')
       ON CONFLICT DO NOTHING`,
      [tenantId, primaryAgentId, slot1Start, slot1End, slot2Start, slot2End]
    );

    const logCountRes = await client.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM agent_logs`);
    if (Number(logCountRes.rows[0]?.count ?? 0) === 0) {
      await client.query(
        `INSERT INTO agent_logs (
           tenant_id, agent_id, event_type, level, message, metadata, model, prompt_tokens, completion_tokens, latency_ms
         ) VALUES
         ($1, $2, 'whatsapp_inbound', 'info', 'Inbound WhatsApp message from Elena Rostova: Hi, do you have anything tomorrow at 10:00?', '{"from":"+15552345678"}', NULL, NULL, NULL, NULL),
         ($1, $2, 'tool_call', 'info', 'Executing tool: check_availability', '{"date":"tomorrow"}', NULL, NULL, NULL, NULL),
         ($1, $2, 'llm_response', 'info', 'Confirmed booking slot and generated reply', '{"toolCount":2}', 'gpt-4o-mini', 312, 94, 480),
         ($1, $2, 'calendar_sync', 'info', 'Synced booking "Initial Nutrition Consult" to Google Calendar (sandbox mode)', '{"googleEventId":"sandbox_gcal_seed_01"}', NULL, NULL, NULL, 120)`,
        [tenantId, primaryAgentId]
      );
    }
  });

  console.log('[seed] Completed! Demo credentials: admin@acme.dev / DemoPass123!');
}

seed()
  .then(async () => {
    await closePool();
  })
  .catch(async (err) => {
    console.error('[seed] Failed:', err);
    await closePool();
    process.exit(1);
  });
