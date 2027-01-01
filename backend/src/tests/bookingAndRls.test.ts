import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { runMigrations } from '../db/migrate';
import { closePool, pool, withSystemClient, withTenantContext } from '../db/pool';
import { registerTenantAndOwner } from '../services/authService';
import { createBooking, updateBooking } from '../services/bookingService';
import { handleWhatsAppWebhookPayload } from '../services/whatsappService';
import { encryptSecret } from '../utils/crypto';

test.before(async () => {
  await runMigrations();
});

test.after(async () => {
  await closePool();
});

test('RLS isolates tenants strictly and enforces fail-closed app_user queries', async () => {
  const suffix = crypto.randomBytes(3).toString('hex');
  const tenantA = await registerTenantAndOwner({
    tenantName: `Clinic A ${suffix}`,
    fullName: 'Alice Owner',
    email: `alice-${suffix}@example.com`,
    password: 'Password123!',
  });
  const tenantB = await registerTenantAndOwner({
    tenantName: `Clinic B ${suffix}`,
    fullName: 'Bob Owner',
    email: `bob-${suffix}@example.com`,
    password: 'Password123!',
  });

  const agentAId = await withTenantContext(tenantA.user.tenantId, async (client) => {
    const res = await client.query<{ id: string }>(`SELECT id FROM agents LIMIT 1`);
    return res.rows[0].id;
  });

  const bookingA = await createBooking(tenantA.user.tenantId, {
    agentId: agentAId,
    customerName: 'Tenant A Patient',
    customerPhone: '+15550001111',
    title: 'Private Consult',
    startTime: '2027-02-01T10:00:00.000Z',
    endTime: '2027-02-01T10:30:00.000Z',
    source: 'dashboard',
  });

  // Tenant B must not see Tenant A's booking even without a WHERE clause
  const visibleToB = await withTenantContext(tenantB.user.tenantId, async (client) => {
    const res = await client.query(`SELECT id FROM bookings WHERE id = $1`, [bookingA.id]);
    return res.rows;
  });
  assert.equal(visibleToB.length, 0);

  // Unscoped app_user query without app.current_tenant_id must fail-closed (0 rows)
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SET LOCAL ROLE app_user');
    await client.query(`SELECT set_config('app.current_tenant_id', '', true)`);
    const res = await client.query(`SELECT id FROM bookings WHERE id = $1`, [bookingA.id]);
    assert.equal(res.rows.length, 0);
    await client.query('COMMIT');
  } finally {
    client.release();
  }
});

test('PostgreSQL GiST exclusion constraint blocks concurrent overlapping double-bookings', async () => {
  const suffix = crypto.randomBytes(3).toString('hex');
  const tenant = await registerTenantAndOwner({
    tenantName: `Lock Test ${suffix}`,
    fullName: 'Lock Admin',
    email: `lock-${suffix}@example.com`,
    password: 'Password123!',
  });

  const agentId = await withTenantContext(tenant.user.tenantId, async (client) => {
    const res = await client.query<{ id: string }>(`SELECT id FROM agents LIMIT 1`);
    return res.rows[0].id;
  });

  const [attempt1, attempt2] = await Promise.allSettled([
    createBooking(tenant.user.tenantId, {
      agentId,
      customerName: 'First Caller',
      customerPhone: '+15551112222',
      title: 'Slot Race 1',
      startTime: '2027-03-01T14:00:00.000Z',
      endTime: '2027-03-01T14:30:00.000Z',
    }),
    createBooking(tenant.user.tenantId, {
      agentId,
      customerName: 'Second Caller',
      customerPhone: '+15553334444',
      title: 'Slot Race 2 (Overlapping)',
      startTime: '2027-03-01T14:15:00.000Z',
      endTime: '2027-03-01T14:45:00.000Z',
    }),
  ]);

  const fulfilled = [attempt1, attempt2].filter((r) => r.status === 'fulfilled');
  const rejected = [attempt1, attempt2].filter((r) => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);

  // Back-to-back contiguous booking [14:30, 15:00) MUST succeed
  const adjacent = await createBooking(tenant.user.tenantId, {
    agentId,
    customerName: 'Adjacent Caller',
    title: 'Back-to-Back Slot',
    startTime: '2027-03-01T14:30:00.000Z',
    endTime: '2027-03-01T15:00:00.000Z',
  });
  assert.equal(adjacent.status, 'confirmed');

  // Cancelling the winning booking frees the [14:00, 14:30) slot
  const winnerId = (fulfilled[0] as PromiseFulfilledResult<{ id: string }>).value.id;
  await updateBooking(tenant.user.tenantId, winnerId, { status: 'cancelled' });

  const rebooked = await createBooking(tenant.user.tenantId, {
    agentId,
    customerName: 'Rebooked Caller',
    title: 'Reclaimed Slot',
    startTime: '2027-03-01T14:00:00.000Z',
    endTime: '2027-03-01T14:30:00.000Z',
  });
  assert.equal(rebooked.status, 'confirmed');
});

test('WhatsApp webhook validates HMAC signature, deduplicates retries, and creates AI booking', async () => {
  const suffix = crypto.randomBytes(3).toString('hex');
  const tenant = await registerTenantAndOwner({
    tenantName: `WA Clinic ${suffix}`,
    fullName: 'WA Admin',
    email: `wa-${suffix}@example.com`,
    password: 'Password123!',
  });

  const phoneNumberId = `pn_${suffix}`;
  const appSecret = `secret_${suffix}`;

  await withTenantContext(tenant.user.tenantId, async (client) => {
    const agentRes = await client.query<{ id: string }>(`SELECT id FROM agents LIMIT 1`);
    const agentId = agentRes.rows[0].id;

    await client.query(
      `INSERT INTO whatsapp_channels (
         tenant_id, agent_id, phone_number_id, verify_token, app_secret_encrypted, sandbox_mode, is_active
       ) VALUES ($1, $2, $3, 'verify-tok', $4, TRUE, TRUE)`,
      [tenant.user.tenantId, agentId, phoneNumberId, encryptSecret(appSecret)]
    );

    await client.query(
      `INSERT INTO calendar_connections (
         tenant_id, agent_id, provider, calendar_id, sandbox_mode, is_active
       ) VALUES ($1, $2, 'google', 'primary', TRUE, TRUE)`,
      [tenant.user.tenantId, agentId]
    );
  });

  const payload = {
    object: 'whatsapp_business_account',
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: phoneNumberId },
              contacts: [{ wa_id: '+15559990000', profile: { name: 'Elena' } }],
              messages: [
                {
                  id: `wamid.${suffix}`,
                  from: '+15559990000',
                  type: 'text',
                  text: { body: 'Book 2027-04-02T10:00:00Z for Elena' },
                },
              ],
            },
          },
        ],
      },
    ],
  };

  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const validSig = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');

  // Invalid signature must throw 401
  await assert.rejects(
    () =>
      handleWhatsAppWebhookPayload({
        rawBody,
        signatureHeader: 'sha256=badsignature',
        payload,
      }),
    /Invalid X-Hub-Signature-256/
  );

  // First valid delivery processes 1 message
  const first = await handleWhatsAppWebhookPayload({
    rawBody,
    signatureHeader: validSig,
    payload,
  });
  assert.equal(first.processedMessages, 1);
  assert.equal(first.skippedDuplicates, 0);

  // Duplicate retry must be skipped idempotently
  const second = await handleWhatsAppWebhookPayload({
    rawBody,
    signatureHeader: validSig,
    payload,
  });
  assert.equal(second.processedMessages, 0);
  assert.equal(second.skippedDuplicates, 1);

  // Verify booking was persisted and calendar synced
  const bookingsCount = await withSystemClient(async () =>
    withTenantContext(tenant.user.tenantId, async (client) => {
      const res = await client.query<{ calendar_sync_status: string }>(
        `SELECT calendar_sync_status FROM bookings WHERE customer_phone = '+15559990000'`
      );
      assert.equal(res.rows.length, 1);
      assert.equal(res.rows[0].calendar_sync_status, 'synced');
      return res.rows.length;
    })
  );
  assert.equal(bookingsCount, 1);
});
