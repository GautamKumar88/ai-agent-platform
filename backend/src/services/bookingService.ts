import { withTenantContext } from '../db/pool';
import { AppError, isPgErrorCode } from '../middleware/errorHandler';
import { AgentRecord, BookingRecord, BookingSource, BookingStatus, WorkingHours } from '../types';
import {
  cancelBookingOnCalendar,
  getBusyIntervals,
  syncBookingToCalendar,
} from './googleCalendarService';
import { recordAgentLog } from './logService';

export interface TimeSlot {
  startTime: string;
  endTime: string;
  available: boolean;
}

export interface CreateBookingInput {
  agentId: string;
  conversationId?: string | null;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string | null;
  title: string;
  notes?: string;
  startTime: string;
  endTime?: string;
  source?: BookingSource;
  idempotencyKey?: string;
}

const WEEKDAY_KEYS: Array<keyof WorkingHours> = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

/**
 * Converts a wall-clock YYYY-MM-DD + HH:mm in an IANA timezone into a UTC Date.
 * Uses Intl.DateTimeFormat iterative offset convergence to handle DST transitions cleanly.
 */
export function zonedDateTimeToUtc(dateStr: string, timeStr: string, timeZone: string): Date {
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hour, minute] = timeStr.split(':').map(Number);
  const targetUtcApprox = Date.UTC(year, month - 1, day, hour, minute, 0, 0);

  let safeTz = timeZone || 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: safeTz }).format(new Date());
  } catch {
    safeTz = 'UTC';
  }

  if (safeTz === 'UTC') {
    return new Date(targetUtcApprox);
  }

  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: safeTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  let guess = targetUtcApprox;
  for (let i = 0; i < 2; i += 1) {
    const parts = formatter.formatToParts(new Date(guess));
    const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
    const formattedHour = map.hour === '24' ? 0 : Number(map.hour);
    const actualAsUtc = Date.UTC(
      Number(map.year),
      Number(map.month) - 1,
      Number(map.day),
      formattedHour,
      Number(map.minute),
      Number(map.second),
      0
    );
    const diff = targetUtcApprox - actualAsUtc;
    guess += diff;
  }
  return new Date(guess);
}

export function addDaysToDateString(dateStr: string, daysToAdd: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + daysToAdd));
  return dt.toISOString().slice(0, 10);
}

export function intervalsOverlap(
  aStartMs: number,
  aEndMs: number,
  bStartMs: number,
  bEndMs: number
): boolean {
  return aStartMs < bEndMs && bStartMs < aEndMs;
}

export async function getAvailableSlots(
  tenantId: string,
  agentId: string,
  dateStr: string,
  days = 1
): Promise<{
  agentId: string;
  timezone: string;
  slotDurationMinutes: number;
  slots: TimeSlot[];
}> {
  const clampedDays = Math.min(Math.max(days, 1), 7);

  const agent = await withTenantContext(tenantId, async (client) => {
    const res = await client.query<AgentRecord>(`SELECT * FROM agents WHERE id = $1`, [agentId]);
    return res.rows[0];
  });

  if (!agent) {
    throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
  }

  const candidateWindows: Array<{ startMs: number; endMs: number }> = [];
  const slotMs = agent.slot_duration_minutes * 60_000;
  const bufferMs = (agent.buffer_minutes ?? 0) * 60_000;
  const nowMs = Date.now();

  for (let d = 0; d < clampedDays; d += 1) {
    const currentDate = addDaysToDateString(dateStr, d);
    const [y, m, dayNum] = currentDate.split('-').map(Number);
    const weekdayKey = WEEKDAY_KEYS[new Date(Date.UTC(y, m - 1, dayNum)).getUTCDay()];
    const hours = agent.working_hours?.[weekdayKey];
    if (!hours?.start || !hours?.end) continue;

    const windowStart = zonedDateTimeToUtc(currentDate, hours.start, agent.timezone).getTime();
    const windowEnd = zonedDateTimeToUtc(currentDate, hours.end, agent.timezone).getTime();

    for (let cursor = windowStart; cursor + slotMs <= windowEnd; cursor += slotMs) {
      if (cursor > nowMs) {
        candidateWindows.push({ startMs: cursor, endMs: cursor + slotMs });
      }
    }
  }

  if (candidateWindows.length === 0) {
    return {
      agentId: agent.id,
      timezone: agent.timezone,
      slotDurationMinutes: agent.slot_duration_minutes,
      slots: [],
    };
  }

  const rangeStartIso = new Date(candidateWindows[0].startMs - bufferMs).toISOString();
  const rangeEndIso = new Date(
    candidateWindows[candidateWindows.length - 1].endMs + bufferMs
  ).toISOString();

  const existingBookings = await withTenantContext(tenantId, async (client) => {
    const res = await client.query<{ start_time: string; end_time: string }>(
      `SELECT start_time, end_time
       FROM bookings
       WHERE agent_id = $1
         AND status IN ('pending', 'confirmed')
         AND slot_range && tstzrange($2::timestamptz, $3::timestamptz, '[)')`,
      [agentId, rangeStartIso, rangeEndIso]
    );
    return res.rows;
  });

  const googleBusy = await getBusyIntervals(tenantId, agentId, rangeStartIso, rangeEndIso);

  const busyRanges = [
    ...existingBookings.map((b) => ({
      startMs: new Date(b.start_time).getTime() - bufferMs,
      endMs: new Date(b.end_time).getTime() + bufferMs,
    })),
    ...googleBusy.map((b) => ({
      startMs: new Date(b.start).getTime() - bufferMs,
      endMs: new Date(b.end).getTime() + bufferMs,
    })),
  ];

  const slots: TimeSlot[] = candidateWindows
    .filter(
      (win) =>
        !busyRanges.some((busy) =>
          intervalsOverlap(win.startMs, win.endMs, busy.startMs, busy.endMs)
        )
    )
    .map((win) => ({
      startTime: new Date(win.startMs).toISOString(),
      endTime: new Date(win.endMs).toISOString(),
      available: true,
    }));

  return {
    agentId: agent.id,
    timezone: agent.timezone,
    slotDurationMinutes: agent.slot_duration_minutes,
    slots,
  };
}

export async function createBooking(
  tenantId: string,
  input: CreateBookingInput
): Promise<BookingRecord> {
  const startDate = new Date(input.startTime);
  if (Number.isNaN(startDate.getTime())) {
    throw new AppError(400, 'INVALID_START_TIME', 'startTime must be a valid ISO-8601 timestamp');
  }

  let booking: BookingRecord;

  try {
    booking = await withTenantContext(tenantId, async (client) => {
      // Advisory lock serializes concurrent booking attempts for the same agent
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [input.agentId]);

      const agentRes = await client.query<{
        id: string;
        slot_duration_minutes: number;
      }>(`SELECT id, slot_duration_minutes FROM agents WHERE id = $1`, [input.agentId]);
      const agent = agentRes.rows[0];
      if (!agent) {
        throw new AppError(404, 'AGENT_NOT_FOUND', 'Target AI agent not found in workspace');
      }

      if (input.idempotencyKey) {
        const existingRes = await client.query<BookingRecord>(
          `SELECT * FROM bookings WHERE idempotency_key = $1 LIMIT 1`,
          [input.idempotencyKey]
        );
        if (existingRes.rows[0]) {
          return existingRes.rows[0];
        }
      }

      const endDate = input.endTime
        ? new Date(input.endTime)
        : new Date(startDate.getTime() + agent.slot_duration_minutes * 60_000);

      if (Number.isNaN(endDate.getTime()) || endDate.getTime() <= startDate.getTime()) {
        throw new AppError(400, 'INVALID_TIME_RANGE', 'endTime must be strictly after startTime');
      }

      // Check external Google Calendar FreeBusy overlap before inserting
      const externalBusy = await getBusyIntervals(
        tenantId,
        input.agentId,
        startDate.toISOString(),
        endDate.toISOString()
      );
      if (
        externalBusy.some((busy) =>
          intervalsOverlap(
            startDate.getTime(),
            endDate.getTime(),
            new Date(busy.start).getTime(),
            new Date(busy.end).getTime()
          )
        )
      ) {
        throw new AppError(
          409,
          'CALENDAR_BUSY_CONFLICT',
          'Requested slot conflicts with a busy interval on the linked Google Calendar.'
        );
      }

      const insertRes = await client.query<BookingRecord>(
        `INSERT INTO bookings (
           tenant_id, agent_id, conversation_id,
           customer_name, customer_phone, customer_email,
           title, notes, start_time, end_time,
           status, source, idempotency_key, calendar_sync_status
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'confirmed', $11, $12, 'pending')
         RETURNING *`,
        [
          tenantId,
          input.agentId,
          input.conversationId ?? null,
          input.customerName.trim(),
          (input.customerPhone ?? '').trim(),
          input.customerEmail ?? null,
          input.title.trim(),
          (input.notes ?? '').trim(),
          startDate.toISOString(),
          endDate.toISOString(),
          input.source ?? 'dashboard',
          input.idempotencyKey ?? null,
        ]
      );

      const created = insertRes.rows[0];

      await recordAgentLog(
        tenantId,
        {
          agentId: created.agent_id,
          conversationId: created.conversation_id,
          bookingId: created.id,
          eventType: 'booking_created',
          level: 'info',
          message: `Booked "${created.title}" for ${created.customer_name} (${created.start_time})`,
          metadata: {
            source: created.source,
            startTime: created.start_time,
            endTime: created.end_time,
          },
        },
        client
      );

      return created;
    });
  } catch (err) {
    if (isPgErrorCode(err, '23P01')) {
      // Log conflict outside the rolled-back transaction so the audit trail persists
      await recordAgentLog(tenantId, {
        agentId: input.agentId,
        conversationId: input.conversationId ?? null,
        eventType: 'booking_conflict',
        level: 'warn',
        message: `Prevented double-booking for ${input.customerName} at ${startDate.toISOString()}`,
        metadata: {
          requestedStart: startDate.toISOString(),
          requestedEnd: input.endTime ?? null,
          constraint: 'bookings_no_double_booking',
        },
      });
      throw new AppError(
        409,
        'SLOT_CONFLICT',
        'The requested time slot overlaps an existing active booking for this agent.'
      );
    }
    throw err;
  }

  if (
    booking.calendar_sync_status === 'synced' ||
    booking.calendar_sync_status === 'skipped'
  ) {
    return booking;
  }

  // Sync to Google Calendar after DB commit
  return syncBookingToCalendar(tenantId, booking);
}

export async function listBookings(
  tenantId: string,
  filters: {
    agentId?: string;
    status?: BookingStatus;
    customerPhone?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }
): Promise<{ bookings: BookingRecord[]; total: number }> {
  return withTenantContext(tenantId, async (client) => {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filters.agentId) {
      params.push(filters.agentId);
      conditions.push(`b.agent_id = $${params.length}`);
    }
    if (filters.status) {
      params.push(filters.status);
      conditions.push(`b.status = $${params.length}`);
    }
    if (filters.customerPhone) {
      params.push(`%${filters.customerPhone}%`);
      conditions.push(`b.customer_phone ILIKE $${params.length}`);
    }
    if (filters.from) {
      params.push(filters.from);
      conditions.push(`b.end_time >= $${params.length}::timestamptz`);
    }
    if (filters.to) {
      params.push(filters.to);
      conditions.push(`b.start_time <= $${params.length}::timestamptz`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
    const offset = Math.max(filters.offset ?? 0, 0);

    const countRes = await client.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM bookings b ${whereClause}`,
      params
    );

    const rowsRes = await client.query<BookingRecord>(
      `SELECT b.*, a.name AS agent_name
       FROM bookings b
       INNER JOIN agents a ON a.id = b.agent_id
       ${whereClause}
       ORDER BY b.start_time ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset]
    );

    return {
      bookings: rowsRes.rows,
      total: Number(countRes.rows[0]?.total ?? 0),
    };
  });
}

export async function updateBooking(
  tenantId: string,
  bookingId: string,
  patch: {
    status?: BookingStatus;
    startTime?: string;
    endTime?: string;
    title?: string;
    notes?: string;
  }
): Promise<BookingRecord> {
  const updated = await withTenantContext(tenantId, async (client) => {
    const existingRes = await client.query<BookingRecord>(
      `SELECT * FROM bookings WHERE id = $1 FOR UPDATE`,
      [bookingId]
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }

    const nextStart = patch.startTime ?? existing.start_time;
    const nextEnd = patch.endTime ?? existing.end_time;
    const nextStatus = patch.status ?? existing.status;
    const nextTitle = patch.title ?? existing.title;
    const nextNotes = patch.notes ?? existing.notes;

    if (new Date(nextEnd).getTime() <= new Date(nextStart).getTime()) {
      throw new AppError(400, 'INVALID_TIME_RANGE', 'endTime must be strictly after startTime');
    }

    const res = await client.query<BookingRecord>(
      `UPDATE bookings
       SET start_time = $1,
           end_time = $2,
           status = $3,
           title = $4,
           notes = $5
       WHERE id = $6
       RETURNING *`,
      [nextStart, nextEnd, nextStatus, nextTitle, nextNotes, bookingId]
    );
    return res.rows[0];
  });

  if (patch.status === 'cancelled') {
    await cancelBookingOnCalendar(tenantId, updated);
    await recordAgentLog(tenantId, {
      agentId: updated.agent_id,
      bookingId: updated.id,
      eventType: 'booking_cancelled',
      level: 'info',
      message: `Cancelled booking "${updated.title}" for ${updated.customer_name}`,
    });
    return updated;
  }

  if (patch.startTime || patch.endTime || patch.title) {
    return syncBookingToCalendar(tenantId, updated);
  }

  return updated;
}

export async function getBookingById(tenantId: string, bookingId: string): Promise<BookingRecord> {
  return withTenantContext(tenantId, async (client) => {
    const res = await client.query<BookingRecord>(
      `SELECT b.*, a.name AS agent_name
       FROM bookings b
       INNER JOIN agents a ON a.id = b.agent_id
       WHERE b.id = $1`,
      [bookingId]
    );
    if (!res.rows[0]) {
      throw new AppError(404, 'BOOKING_NOT_FOUND', 'Booking not found');
    }
    return res.rows[0];
  });
}
