import crypto from 'crypto';
import { env } from '../config/env';
import { withTenantContext } from '../db/pool';
import { AppError } from '../middleware/errorHandler';
import { BookingRecord } from '../types';
import { decryptSecret, encryptSecret, signOAuthState, verifyOAuthState } from '../utils/crypto';
import { updateAgentStatus } from './agentStatusService';
import { recordAgentLog } from './logService';

export interface CalendarConnectionRow {
  id: string;
  tenant_id: string;
  agent_id: string;
  provider: 'google';
  calendar_id: string;
  account_email: string | null;
  access_token_encrypted: string | null;
  refresh_token_encrypted: string | null;
  token_expires_at: string | null;
  sync_token: string | null;
  watch_channel_id: string | null;
  watch_resource_id: string | null;
  watch_expiration: string | null;
  sandbox_mode: boolean;
  is_active: boolean;
  last_synced_at: string | null;
}

export interface BusyInterval {
  start: string;
  end: string;
}

interface GoogleTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
}

interface GoogleEventResponse {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  attendees?: Array<{ email?: string; displayName?: string }>;
}

const GOOGLE_OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';

export function isGoogleOAuthConfigured(): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export async function getCalendarConnection(
  tenantId: string,
  agentId: string
): Promise<CalendarConnectionRow | null> {
  return withTenantContext(tenantId, async (client) => {
    const res = await client.query<CalendarConnectionRow>(
      `SELECT * FROM calendar_connections
       WHERE agent_id = $1 AND provider = 'google'
       LIMIT 1`,
      [agentId]
    );
    return res.rows[0] ?? null;
  });
}

export async function upsertSandboxCalendarConnection(
  tenantId: string,
  agentId: string,
  input: { calendarId?: string; accountEmail?: string | null; isActive?: boolean; sandboxMode?: boolean }
): Promise<CalendarConnectionRow> {
  return withTenantContext(tenantId, async (client) => {
    const res = await client.query<CalendarConnectionRow>(
      `INSERT INTO calendar_connections (
         tenant_id, agent_id, provider, calendar_id, account_email, sandbox_mode, is_active, last_synced_at
       ) VALUES ($1, $2, 'google', $3, $4, $5, $6, NOW())
       ON CONFLICT (agent_id, provider) DO UPDATE
       SET calendar_id = COALESCE(EXCLUDED.calendar_id, calendar_connections.calendar_id),
           account_email = COALESCE(EXCLUDED.account_email, calendar_connections.account_email),
           sandbox_mode = EXCLUDED.sandbox_mode,
           is_active = EXCLUDED.is_active,
           last_synced_at = NOW()
       RETURNING *`,
      [
        tenantId,
        agentId,
        input.calendarId ?? 'primary',
        input.accountEmail ?? 'sandbox-calendar@example.com',
        input.sandboxMode ?? true,
        input.isActive ?? true,
      ]
    );
    return res.rows[0];
  });
}

export function buildGoogleAuthUrl(tenantId: string, agentId: string): string {
  if (!isGoogleOAuthConfigured()) {
    throw new AppError(
      400,
      'GOOGLE_OAUTH_NOT_CONFIGURED',
      'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set to use live Google OAuth. Use Sandbox Calendar mode for local testing.'
    );
  }

  const state = signOAuthState({ tenantId, agentId });
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.GOOGLE_REDIRECT_URI,
    response_type: 'code',
    access_type: 'offline',
    prompt: 'consent',
    scope: 'https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/userinfo.email',
    state,
  });

  return `${GOOGLE_OAUTH_AUTH_URL}?${params.toString()}`;
}

export async function handleGoogleOAuthCallback(
  code: string,
  state: string
): Promise<{ tenantId: string; agentId: string; accountEmail: string | null }> {
  const verified = verifyOAuthState<{ tenantId: string; agentId: string }>(state);
  if (!verified?.tenantId || !verified?.agentId) {
    throw new AppError(400, 'INVALID_OAUTH_STATE', 'Invalid or expired Google OAuth state');
  }
  if (!isGoogleOAuthConfigured()) {
    throw new AppError(400, 'GOOGLE_OAUTH_NOT_CONFIGURED', 'Google OAuth credentials are not configured');
  }

  const tokenRes = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code,
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      redirect_uri: env.GOOGLE_REDIRECT_URI,
      grant_type: 'authorization_code',
    }),
  });

  if (!tokenRes.ok) {
    const errText = await tokenRes.text();
    throw new AppError(502, 'GOOGLE_OAUTH_EXCHANGE_FAILED', `Failed to exchange OAuth code: ${errText}`);
  }

  const tokenData = (await tokenRes.json()) as GoogleTokenResponse;
  const expiresAt = tokenData.expires_in
    ? new Date(Date.now() + tokenData.expires_in * 1000).toISOString()
    : null;

  let accountEmail: string | null = null;
  try {
    const profileRes = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    if (profileRes.ok) {
      const profile = (await profileRes.json()) as { email?: string };
      accountEmail = profile.email ?? null;
    }
  } catch {
    // Non-fatal metadata fetch
  }

  const accessEnc = encryptSecret(tokenData.access_token);
  const refreshEnc = tokenData.refresh_token ? encryptSecret(tokenData.refresh_token) : null;

  await withTenantContext(verified.tenantId, async (client) => {
    await client.query(
      `INSERT INTO calendar_connections (
         tenant_id, agent_id, provider, calendar_id, account_email,
         access_token_encrypted, refresh_token_encrypted, token_expires_at,
         sandbox_mode, is_active, last_synced_at
       ) VALUES ($1, $2, 'google', 'primary', $3, $4, $5, $6, FALSE, TRUE, NOW())
       ON CONFLICT (agent_id, provider) DO UPDATE
       SET account_email = COALESCE(EXCLUDED.account_email, calendar_connections.account_email),
           access_token_encrypted = EXCLUDED.access_token_encrypted,
           refresh_token_encrypted = COALESCE(EXCLUDED.refresh_token_encrypted, calendar_connections.refresh_token_encrypted),
           token_expires_at = EXCLUDED.token_expires_at,
           sandbox_mode = FALSE,
           is_active = TRUE,
           last_synced_at = NOW()`,
      [verified.tenantId, verified.agentId, accountEmail, accessEnc, refreshEnc, expiresAt]
    );
  });

  await recordAgentLog(verified.tenantId, {
    agentId: verified.agentId,
    eventType: 'calendar_sync',
    level: 'info',
    message: `Connected Google Calendar (${accountEmail ?? 'primary'})`,
    metadata: { accountEmail, mode: 'oauth' },
  });

  return { tenantId: verified.tenantId, agentId: verified.agentId, accountEmail };
}

async function getValidAccessToken(
  tenantId: string,
  connection: CalendarConnectionRow
): Promise<string | null> {
  const currentToken = decryptSecret(connection.access_token_encrypted);
  const expiresAtMs = connection.token_expires_at
    ? new Date(connection.token_expires_at).getTime()
    : null;

  if (currentToken && (!expiresAtMs || expiresAtMs - Date.now() > 60_000)) {
    return currentToken;
  }

  const refreshToken = decryptSecret(connection.refresh_token_encrypted);
  if (!refreshToken || !isGoogleOAuthConfigured()) {
    return currentToken;
  }

  const refreshRes = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      client_secret: env.GOOGLE_CLIENT_SECRET,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    }),
  });

  if (!refreshRes.ok) {
    throw new Error(`Google token refresh failed (${refreshRes.status})`);
  }

  const data = (await refreshRes.json()) as GoogleTokenResponse;
  const newExpiresAt = data.expires_in
    ? new Date(Date.now() + data.expires_in * 1000).toISOString()
    : null;

  await withTenantContext(tenantId, async (client) => {
    await client.query(
      `UPDATE calendar_connections
       SET access_token_encrypted = $1, token_expires_at = $2
       WHERE id = $3`,
      [encryptSecret(data.access_token), newExpiresAt, connection.id]
    );
  });

  return data.access_token;
}

export async function getBusyIntervals(
  tenantId: string,
  agentId: string,
  timeMinIso: string,
  timeMaxIso: string
): Promise<BusyInterval[]> {
  const connection = await getCalendarConnection(tenantId, agentId);
  if (!connection || !connection.is_active || connection.sandbox_mode) {
    return [];
  }

  try {
    const token = await getValidAccessToken(tenantId, connection);
    if (!token) return [];

    const res = await fetch(`${GOOGLE_CALENDAR_API_BASE}/freeBusy`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        timeMin: timeMinIso,
        timeMax: timeMaxIso,
        items: [{ id: connection.calendar_id || 'primary' }],
      }),
    });

    if (!res.ok) {
      throw new Error(`Google FreeBusy API returned ${res.status}`);
    }

    const body = (await res.json()) as {
      calendars?: Record<string, { busy?: BusyInterval[] }>;
    };
    return body.calendars?.[connection.calendar_id || 'primary']?.busy ?? [];
  } catch (err) {
    await recordAgentLog(tenantId, {
      agentId,
      eventType: 'calendar_sync',
      level: 'warn',
      message: `Failed to fetch Google Calendar FreeBusy intervals: ${(err as Error).message}`,
      metadata: { timeMinIso, timeMaxIso },
    });
    return [];
  }
}

export async function syncBookingToCalendar(
  tenantId: string,
  booking: BookingRecord
): Promise<BookingRecord> {
  const connection = await getCalendarConnection(tenantId, booking.agent_id);

  if (!connection || !connection.is_active) {
    return withTenantContext(tenantId, async (client) => {
      const res = await client.query<BookingRecord>(
        `UPDATE bookings
         SET calendar_sync_status = 'skipped', calendar_sync_error = NULL
         WHERE id = $1
         RETURNING *`,
        [booking.id]
      );
      return res.rows[0] ?? booking;
    });
  }

  await updateAgentStatus(tenantId, booking.agent_id, 'syncing_calendar');

  try {
    if (connection.sandbox_mode) {
      const sandboxEventId = booking.google_event_id ?? `sandbox_gcal_${booking.id.slice(0, 12)}`;
      const updated = await withTenantContext(tenantId, async (client) => {
        const res = await client.query<BookingRecord>(
          `UPDATE bookings
           SET google_event_id = $1,
               google_calendar_id = $2,
               calendar_sync_status = 'synced',
               calendar_sync_error = NULL
           WHERE id = $3
           RETURNING *`,
          [sandboxEventId, connection.calendar_id || 'primary', booking.id]
        );
        await client.query(
          `UPDATE calendar_connections SET last_synced_at = NOW() WHERE id = $1`,
          [connection.id]
        );
        return res.rows[0];
      });

      await recordAgentLog(tenantId, {
        agentId: booking.agent_id,
        bookingId: booking.id,
        eventType: 'calendar_sync',
        level: 'info',
        message: `Synced booking "${booking.title}" to Google Calendar (sandbox mode)`,
        metadata: { googleEventId: sandboxEventId, calendarId: connection.calendar_id, sandbox: true },
      });

      await updateAgentStatus(tenantId, booking.agent_id, 'idle');
      return updated;
    }

    const token = await getValidAccessToken(tenantId, connection);
    if (!token) {
      throw new Error('Missing OAuth access token for Google Calendar connection');
    }

    const calendarId = encodeURIComponent(connection.calendar_id || 'primary');
    const eventPayload = {
      summary: `${booking.title} - ${booking.customer_name}`,
      description: [
        `Customer: ${booking.customer_name}`,
        booking.customer_phone ? `Phone: ${booking.customer_phone}` : null,
        booking.notes ? `Notes: ${booking.notes}` : null,
        `Platform Booking ID: ${booking.id}`,
      ]
        .filter(Boolean)
        .join('\n'),
      start: { dateTime: new Date(booking.start_time).toISOString() },
      end: { dateTime: new Date(booking.end_time).toISOString() },
      ...(booking.customer_email ? { attendees: [{ email: booking.customer_email }] } : {}),
      extendedProperties: {
        private: {
          bookingId: booking.id,
          agentId: booking.agent_id,
          tenantId,
        },
      },
    };

    const isUpdate = Boolean(booking.google_event_id);
    const url = isUpdate
      ? `${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events/${encodeURIComponent(booking.google_event_id!)}`
      : `${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events`;

    const res = await fetch(url, {
      method: isUpdate ? 'PATCH' : 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(eventPayload),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Google Calendar API ${res.status}: ${text}`);
    }

    const eventData = (await res.json()) as GoogleEventResponse;

    const updated = await withTenantContext(tenantId, async (client) => {
      const updateRes = await client.query<BookingRecord>(
        `UPDATE bookings
         SET google_event_id = $1,
             google_calendar_id = $2,
             calendar_sync_status = 'synced',
             calendar_sync_error = NULL
         WHERE id = $3
         RETURNING *`,
        [eventData.id, connection.calendar_id || 'primary', booking.id]
      );
      await client.query(
        `UPDATE calendar_connections SET last_synced_at = NOW() WHERE id = $1`,
        [connection.id]
      );
      return updateRes.rows[0];
    });

    await recordAgentLog(tenantId, {
      agentId: booking.agent_id,
      bookingId: booking.id,
      eventType: 'calendar_sync',
      level: 'info',
      message: `Synced booking "${booking.title}" to Google Calendar (${eventData.id})`,
      metadata: { googleEventId: eventData.id, calendarId: connection.calendar_id, sandbox: false },
    });

    await updateAgentStatus(tenantId, booking.agent_id, 'idle');
    return updated;
  } catch (err) {
    const errMsg = (err as Error).message;
    const failed = await withTenantContext(tenantId, async (client) => {
      const res = await client.query<BookingRecord>(
        `UPDATE bookings
         SET calendar_sync_status = 'failed',
             calendar_sync_error = $1
         WHERE id = $2
         RETURNING *`,
        [errMsg, booking.id]
      );
      return res.rows[0] ?? booking;
    });

    await recordAgentLog(tenantId, {
      agentId: booking.agent_id,
      bookingId: booking.id,
      eventType: 'calendar_sync',
      level: 'error',
      message: `Google Calendar sync failed for booking ${booking.id}: ${errMsg}`,
      metadata: { error: errMsg },
    });

    await updateAgentStatus(tenantId, booking.agent_id, 'idle');
    return failed;
  }
}

export async function cancelBookingOnCalendar(
  tenantId: string,
  booking: BookingRecord
): Promise<void> {
  if (!booking.google_event_id) return;
  const connection = await getCalendarConnection(tenantId, booking.agent_id);
  if (!connection || !connection.is_active) return;

  if (connection.sandbox_mode) {
    await recordAgentLog(tenantId, {
      agentId: booking.agent_id,
      bookingId: booking.id,
      eventType: 'calendar_sync',
      level: 'info',
      message: `Removed Google Calendar event ${booking.google_event_id} (sandbox mode)`,
      metadata: { googleEventId: booking.google_event_id, sandbox: true },
    });
    return;
  }

  try {
    const token = await getValidAccessToken(tenantId, connection);
    if (!token) return;
    const calendarId = encodeURIComponent(connection.calendar_id || 'primary');
    const eventId = encodeURIComponent(booking.google_event_id);

    const res = await fetch(`${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events/${eventId}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok && res.status !== 404 && res.status !== 410) {
      throw new Error(`Google Calendar delete returned ${res.status}`);
    }

    await recordAgentLog(tenantId, {
      agentId: booking.agent_id,
      bookingId: booking.id,
      eventType: 'calendar_sync',
      level: 'info',
      message: `Cancelled Google Calendar event ${booking.google_event_id}`,
      metadata: { googleEventId: booking.google_event_id },
    });
  } catch (err) {
    await recordAgentLog(tenantId, {
      agentId: booking.agent_id,
      bookingId: booking.id,
      eventType: 'calendar_sync',
      level: 'warn',
      message: `Could not delete Google Calendar event ${booking.google_event_id}: ${(err as Error).message}`,
      metadata: { googleEventId: booking.google_event_id },
    });
  }
}

export async function syncIncrementalFromGoogle(
  tenantId: string,
  agentId: string
): Promise<{ imported: number; cancelled: number; mode: 'sandbox' | 'live' }> {
  const connection = await getCalendarConnection(tenantId, agentId);
  if (!connection || !connection.is_active) {
    throw new AppError(400, 'CALENDAR_NOT_CONNECTED', 'No active Google Calendar connection for this agent');
  }

  if (connection.sandbox_mode) {
    await withTenantContext(tenantId, async (client) => {
      await client.query(`UPDATE calendar_connections SET last_synced_at = NOW() WHERE id = $1`, [
        connection.id,
      ]);
    });
    await recordAgentLog(tenantId, {
      agentId,
      eventType: 'calendar_sync',
      level: 'info',
      message: 'Incremental Google Calendar sync completed (sandbox mode)',
      metadata: { sandbox: true, imported: 0, cancelled: 0 },
    });
    return { imported: 0, cancelled: 0, mode: 'sandbox' };
  }

  const token = await getValidAccessToken(tenantId, connection);
  if (!token) {
    throw new AppError(401, 'GOOGLE_TOKEN_MISSING', 'Google Calendar access token is missing');
  }

  const calendarId = encodeURIComponent(connection.calendar_id || 'primary');
  const buildUrl = (syncToken: string | null) => {
    const params = new URLSearchParams({ singleEvents: 'true', maxResults: '100' });
    if (syncToken) {
      params.set('syncToken', syncToken);
    } else {
      params.set('timeMin', new Date(Date.now() - 24 * 3600_000).toISOString());
    }
    return `${GOOGLE_CALENDAR_API_BASE}/calendars/${calendarId}/events?${params.toString()}`;
  };

  let res = await fetch(buildUrl(connection.sync_token), {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (res.status === 410 && connection.sync_token) {
    // Sync token expired; perform clean full window sync
    res = await fetch(buildUrl(null), {
      headers: { Authorization: `Bearer ${token}` },
    });
  }

  if (!res.ok) {
    const text = await res.text();
    throw new AppError(502, 'GOOGLE_SYNC_FAILED', `Google Calendar sync failed: ${text}`);
  }

  const data = (await res.json()) as {
    items?: GoogleEventResponse[];
    nextSyncToken?: string;
  };

  let imported = 0;
  let cancelled = 0;

  for (const item of data.items ?? []) {
    if (!item.id) continue;
    if (item.status === 'cancelled') {
      const updatedCount = await withTenantContext(tenantId, async (client) => {
        const upd = await client.query(
          `UPDATE bookings
           SET status = 'cancelled', calendar_sync_status = 'synced'
           WHERE agent_id = $1 AND google_event_id = $2 AND status <> 'cancelled'`,
          [agentId, item.id]
        );
        return upd.rowCount ?? 0;
      });
      cancelled += updatedCount;
      continue;
    }

    const startIso = item.start?.dateTime;
    const endIso = item.end?.dateTime;
    if (!startIso || !endIso) continue;

    try {
      await withTenantContext(tenantId, async (client) => {
        const attendee = item.attendees?.[0];
        await client.query(
          `INSERT INTO bookings (
             tenant_id, agent_id, customer_name, customer_email, title, notes,
             start_time, end_time, status, source, google_event_id, google_calendar_id, calendar_sync_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'confirmed', 'google_calendar', $9, $10, 'synced')
           ON CONFLICT (agent_id, google_event_id) WHERE google_event_id IS NOT NULL
           DO UPDATE SET
             title = EXCLUDED.title,
             start_time = EXCLUDED.start_time,
             end_time = EXCLUDED.end_time,
             calendar_sync_status = 'synced'`,
          [
            tenantId,
            agentId,
            attendee?.displayName || attendee?.email || 'Google Calendar Guest',
            attendee?.email || null,
            item.summary || 'Google Calendar Event',
            item.description || '',
            startIso,
            endIso,
            item.id,
            connection.calendar_id || 'primary',
          ]
        );
      });
      imported += 1;
    } catch (err) {
      await recordAgentLog(tenantId, {
        agentId,
        eventType: 'booking_conflict',
        level: 'warn',
        message: `Skipped importing Google event ${item.id} due to overlap or constraint: ${(err as Error).message}`,
        metadata: { googleEventId: item.id, startIso, endIso },
      });
    }
  }

  await withTenantContext(tenantId, async (client) => {
    await client.query(
      `UPDATE calendar_connections
       SET sync_token = COALESCE($1, sync_token),
           last_synced_at = NOW(),
           watch_channel_id = COALESCE(watch_channel_id, $2)
       WHERE id = $3`,
      [data.nextSyncToken ?? null, crypto.randomUUID(), connection.id]
    );
  });

  await recordAgentLog(tenantId, {
    agentId,
    eventType: 'calendar_sync',
    level: 'info',
    message: `Incremental Google Calendar sync finished: ${imported} imported/updated, ${cancelled} cancelled`,
    metadata: { imported, cancelled },
  });

  return { imported, cancelled, mode: 'live' };
}
