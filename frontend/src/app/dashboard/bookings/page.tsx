'use client';

import { useCallback, useEffect, useState } from 'react';
import { Calendar, Plus, RefreshCw, ShieldAlert, XCircle } from 'lucide-react';
import { BookingModal } from '@/components/BookingModal';
import { useAuth } from '@/hooks/useAuth';
import { useRealtimeEvents } from '@/hooks/useRealtimeEvents';
import { apiRequest, ApiError } from '@/lib/api';
import { Agent, Booking } from '@/lib/types';

interface OpenSlot {
  startTime: string;
  endTime: string;
  available: boolean;
}

export default function BookingsPage() {
  const { token } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [filterAgentId, setFilterAgentId] = useState('');
  const [filterStatus, setFilterStatus] = useState('');
  const [checkDate, setCheckDate] = useState(() => {
    const dt = new Date(Date.now() + 24 * 3600_000);
    return dt.toISOString().slice(0, 10);
  });
  const [slots, setSlots] = useState<OpenSlot[]>([]);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalStartTime, setModalStartTime] = useState<string | undefined>(undefined);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    const params = new URLSearchParams();
    if (filterAgentId) params.set('agentId', filterAgentId);
    if (filterStatus) params.set('status', filterStatus);
    const [agentsRes, bookingsRes] = await Promise.all([
      apiRequest<{ agents: Agent[] }>('/api/agents'),
      apiRequest<{ bookings: Booking[] }>(`/api/bookings?${params.toString()}`),
    ]);
    setAgents(agentsRes.agents);
    setBookings(bookingsRes.bookings);
  }, [filterAgentId, filterStatus]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const checkAgentId = filterAgentId || agents[0]?.id || '';

  const loadAvailability = useCallback(async () => {
    if (!checkAgentId || !checkDate) return;
    setSlotsLoading(true);
    try {
      const res = await apiRequest<{ slots: OpenSlot[] }>(
        `/api/bookings/availability?agentId=${encodeURIComponent(checkAgentId)}&date=${encodeURIComponent(checkDate)}&days=1`
      );
      setSlots(res.slots);
    } finally {
      setSlotsLoading(false);
    }
  }, [checkAgentId, checkDate]);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

  useRealtimeEvents(token, (evt) => {
    if (evt.type === 'booking.created' || evt.type === 'booking.updated') {
      void loadData();
      void loadAvailability();
    }
  });

  async function handleCancelBooking(id: string) {
    setActionMsg(null);
    try {
      await apiRequest(`/api/bookings/${id}`, { method: 'DELETE' });
      setActionMsg('Booking cancelled and slot released.');
      await loadData();
      await loadAvailability();
    } catch (err) {
      setActionMsg(err instanceof ApiError ? err.message : 'Failed to cancel booking');
    }
  }

  async function handleSyncBooking(id: string) {
    setActionMsg(null);
    try {
      await apiRequest(`/api/bookings/${id}/sync`, { method: 'POST' });
      setActionMsg('Synced booking to Google Calendar.');
      await loadData();
    } catch (err) {
      setActionMsg(err instanceof ApiError ? err.message : 'Calendar sync failed');
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
            Bookings &amp; Slot Calendar
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Double-booking prevention via PostgreSQL GiST exclusion constraints &amp; Google Calendar sync
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            setModalStartTime(undefined);
            setModalOpen(true);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400"
        >
          <Plus className="h-4 w-4" />
          New Booking
        </button>
      </div>

      {actionMsg && (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {actionMsg}
        </div>
      )}

      {/* Availability Slot Picker */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">
              Available Slots (DB + Google Calendar FreeBusy)
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={checkAgentId}
              onChange={(e) => setFilterAgentId(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-200"
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={checkDate}
              onChange={(e) => setCheckDate(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-200"
            />
            <button
              type="button"
              onClick={() => void loadAvailability()}
              className="inline-flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-zinc-900"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Refresh
            </button>
          </div>
        </div>

        {slotsLoading ? (
          <div className="py-4 text-xs text-zinc-500">Checking open slots...</div>
        ) : slots.length === 0 ? (
          <div className="py-4 text-xs text-zinc-500">
            No open slots remaining for {checkDate} inside agent working hours.
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {slots.map((slot) => (
              <button
                key={slot.startTime}
                type="button"
                onClick={() => {
                  setModalStartTime(slot.startTime);
                  setModalOpen(true);
                }}
                className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium tabular-nums text-emerald-300 transition hover:bg-emerald-500/20"
              >
                {new Date(slot.startTime).toLocaleTimeString([], {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Bookings Filter & Table */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-800 px-5 py-3.5">
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <ShieldAlert className="h-3.5 w-3.5 text-emerald-400" />
            <span>Active bookings lock their exact range via PostgreSQL EXCLUDE USING gist</span>
          </div>
          <div className="flex gap-2">
            <select
              value={filterAgentId}
              onChange={(e) => setFilterAgentId(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
            >
              <option value="">All Agents</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select
              value={filterStatus}
              onChange={(e) => setFilterStatus(e.target.value)}
              className="rounded-lg border border-zinc-800 bg-zinc-950 px-2.5 py-1.5 text-xs text-zinc-200"
            >
              <option value="">All Statuses</option>
              <option value="confirmed">Confirmed</option>
              <option value="pending">Pending</option>
              <option value="cancelled">Cancelled</option>
              <option value="completed">Completed</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-500">
              <tr>
                <th className="px-5 py-3">Customer</th>
                <th className="px-5 py-3">Title &amp; Agent</th>
                <th className="px-5 py-3">Time Window</th>
                <th className="px-5 py-3">Source</th>
                <th className="px-5 py-3">Status</th>
                <th className="px-5 py-3">Google Calendar</th>
                <th className="px-5 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {bookings.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-xs text-zinc-500">
                    No bookings match the selected filters.
                  </td>
                </tr>
              ) : (
                bookings.map((b) => (
                  <tr key={b.id} className="hover:bg-zinc-900/40">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-zinc-100">{b.customer_name}</div>
                      <div className="text-xs text-zinc-500">
                        {b.customer_phone || b.customer_email || '—'}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <div className="text-zinc-200">{b.title}</div>
                      <div className="text-xs text-zinc-500">{b.agent_name}</div>
                    </td>
                    <td className="px-5 py-3.5 tabular-nums text-xs text-zinc-300">
                      <div>{new Date(b.start_time).toLocaleString()}</div>
                      <div className="text-zinc-500">
                        to {new Date(b.end_time).toLocaleTimeString()}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-[11px] text-zinc-300">
                        {b.source}
                      </span>
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                          b.status === 'confirmed'
                            ? 'bg-emerald-500/15 text-emerald-300'
                            : b.status === 'cancelled'
                              ? 'bg-zinc-800 text-zinc-400'
                              : 'bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {b.status}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-xs">
                      <span
                        className={`font-medium ${
                          b.calendar_sync_status === 'synced'
                            ? 'text-cyan-300'
                            : b.calendar_sync_status === 'failed'
                              ? 'text-rose-400'
                              : 'text-zinc-400'
                        }`}
                      >
                        {b.calendar_sync_status}
                      </span>
                      {b.google_event_id && (
                        <div className="max-w-[140px] truncate font-mono text-[10px] text-zinc-500">
                          {b.google_event_id}
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleSyncBooking(b.id)}
                          title="Re-sync to Google Calendar"
                          className="rounded-md border border-zinc-800 p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-cyan-300"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                        </button>
                        {b.status !== 'cancelled' && (
                          <button
                            type="button"
                            onClick={() => void handleCancelBooking(b.id)}
                            title="Cancel booking"
                            className="rounded-md border border-zinc-800 p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-rose-400"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <BookingModal
        open={modalOpen}
        agents={agents}
        defaultAgentId={checkAgentId}
        initialStartTime={modalStartTime}
        onClose={() => setModalOpen(false)}
        onCreated={() => {
          void loadData();
          void loadAvailability();
        }}
      />
    </div>
  );
}
