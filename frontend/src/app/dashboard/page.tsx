'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  ArrowUpRight,
  Bot,
  CalendarCheck,
  Clock,
  Cpu,
  MessageSquare,
} from 'lucide-react';
import { AgentSimulator } from '@/components/AgentSimulator';
import { LiveStatusBadge } from '@/components/LiveStatusBadge';
import { LogDetailDrawer } from '@/components/LogDetailDrawer';
import { useAuth } from '@/hooks/useAuth';
import { useRealtimeEvents } from '@/hooks/useRealtimeEvents';
import { apiRequest } from '@/lib/api';
import { Agent, AgentLog, AgentStatus, Booking, DashboardStats } from '@/lib/types';

export default function DashboardOverviewPage() {
  const { token } = useAuth();
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [logs, setLogs] = useState<AgentLog[]>([]);
  const [selectedLog, setSelectedLog] = useState<AgentLog | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchOverview = useCallback(async () => {
    try {
      const [statsRes, agentsRes, bookingsRes, logsRes] = await Promise.all([
        apiRequest<DashboardStats>('/api/logs/stats'),
        apiRequest<{ agents: Agent[] }>('/api/agents'),
        apiRequest<{ bookings: Booking[] }>('/api/bookings?limit=6'),
        apiRequest<{ logs: AgentLog[] }>('/api/logs?limit=8'),
      ]);
      setStats(statsRes);
      setAgents(agentsRes.agents);
      setBookings(bookingsRes.bookings);
      setLogs(logsRes.logs);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview]);

  useRealtimeEvents(token, (evt) => {
    if (evt.type === 'agent.status') {
      const payload = evt.payload as {
        agentId: string;
        status: AgentStatus;
        lastError?: string | null;
        lastActivityAt?: string | null;
      };
      setAgents((prev) =>
        prev.map((a) =>
          a.id === payload.agentId
            ? {
                ...a,
                status: payload.status,
                last_error: payload.lastError ?? null,
                last_activity_at: payload.lastActivityAt ?? a.last_activity_at,
              }
            : a
        )
      );
      return;
    }

    if (
      evt.type === 'booking.created' ||
      evt.type === 'booking.updated' ||
      evt.type === 'log.created'
    ) {
      void fetchOverview();
    }
  });

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
            Control Plane Overview
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Real-time AI agent telemetry, WhatsApp bookings, and Google Calendar sync status
          </p>
        </div>
        <div className="flex gap-2">
          <Link
            href="/dashboard/bookings"
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
          >
            Manage Bookings
          </Link>
          <Link
            href="/dashboard/integrations"
            className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
          >
            Configure Channels
          </Link>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Active Bookings</span>
            <CalendarCheck className="h-4 w-4 text-emerald-400" />
          </div>
          <div className="mt-2 tabular-nums text-2xl font-semibold text-zinc-100">
            {loading ? '—' : stats?.confirmedBookings ?? 0}
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            {stats?.calendarSyncedBookings ?? 0} synced to Google Calendar
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>WhatsApp AI Bookings</span>
            <MessageSquare className="h-4 w-4 text-sky-400" />
          </div>
          <div className="mt-2 tabular-nums text-2xl font-semibold text-zinc-100">
            {loading ? '—' : stats?.whatsappBookings ?? 0}
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            {stats?.activeAgents ?? 0} active AI agent(s)
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Execution Events (24h)</span>
            <Activity className="h-4 w-4 text-violet-400" />
          </div>
          <div className="mt-2 tabular-nums text-2xl font-semibold text-zinc-100">
            {loading ? '—' : stats?.totalLogs24h ?? 0}
          </div>
          <div className="mt-1 text-xs text-zinc-500">
            {stats?.errorCount24h ?? 0} error(s) in last 24h
          </div>
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-4">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span>Avg LLM Latency / Tokens</span>
            <Cpu className="h-4 w-4 text-amber-400" />
          </div>
          <div className="mt-2 tabular-nums text-2xl font-semibold text-zinc-100">
            {loading ? '—' : `${stats?.avgLatencyMs ?? 0} ms`}
          </div>
          <div className="mt-1 tabular-nums text-xs text-zinc-500">
            {(stats?.totalTokens24h ?? 0).toLocaleString()} tokens (24h)
          </div>
        </div>
      </div>

      {/* Live Agent Status Row */}
      <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bot className="h-4 w-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-zinc-100">Live Agent Fleet Status</h2>
          </div>
          <Link
            href="/dashboard/agents"
            className="inline-flex items-center gap-1 text-xs text-emerald-400 hover:text-emerald-300"
          >
            Configure agents <ArrowUpRight className="h-3.5 w-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {agents.map((agent) => (
            <div
              key={agent.id}
              className="flex flex-col justify-between rounded-lg border border-zinc-800 bg-zinc-950/70 p-3.5"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="text-sm font-medium text-zinc-100">{agent.name}</div>
                  <div className="mt-0.5 text-xs text-zinc-500">
                    {agent.llm_model} · {agent.slot_duration_minutes}m slots · {agent.timezone}
                  </div>
                </div>
                <LiveStatusBadge status={agent.status} />
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-zinc-400">
                <span
                  className={`rounded px-1.5 py-0.5 ${
                    agent.whatsapp_connected
                      ? 'bg-emerald-500/10 text-emerald-300'
                      : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  WhatsApp: {agent.whatsapp_connected ? 'Ready' : 'Unlinked'}
                </span>
                <span
                  className={`rounded px-1.5 py-0.5 ${
                    agent.calendar_connected
                      ? 'bg-cyan-500/10 text-cyan-300'
                      : 'bg-zinc-800 text-zinc-400'
                  }`}
                >
                  GCal: {agent.calendar_connected ? 'Synced' : 'Unlinked'}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Interactive Simulator */}
      {agents.length > 0 && (
        <AgentSimulator agents={agents} onSimulated={() => void fetchOverview()} />
      )}

      {/* Recent Bookings & Logs Split */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">Upcoming &amp; Recent Bookings</h2>
            <Link
              href="/dashboard/bookings"
              className="text-xs text-emerald-400 hover:text-emerald-300"
            >
              View all
            </Link>
          </div>
          {bookings.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              No bookings yet. Run the simulator above or create a booking.
            </div>
          ) : (
            <div className="space-y-2.5">
              {bookings.map((b) => (
                <div
                  key={b.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-zinc-100">
                      {b.customer_name} · <span className="text-zinc-400">{b.title}</span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-zinc-500">
                      <Clock className="h-3 w-3" />
                      <span>{new Date(b.start_time).toLocaleString()}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                        b.status === 'confirmed'
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : b.status === 'cancelled'
                            ? 'bg-zinc-800 text-zinc-400'
                            : 'bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {b.status}
                    </span>
                    <span className="text-[10px] text-zinc-500">
                      cal: {b.calendar_sync_status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-zinc-800 bg-zinc-900/50 p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-zinc-100">Live Execution Logs</h2>
            <Link href="/dashboard/logs" className="text-xs text-emerald-400 hover:text-emerald-300">
              Full log stream
            </Link>
          </div>
          {logs.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">No execution logs yet.</div>
          ) : (
            <div className="space-y-2">
              {logs.map((log) => (
                <button
                  key={log.id}
                  type="button"
                  onClick={() => setSelectedLog(log)}
                  className="flex w-full items-start justify-between gap-3 rounded-lg border border-zinc-800/80 bg-zinc-950/70 px-3 py-2 text-left transition hover:border-zinc-700"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 font-mono text-[10px] text-zinc-300">
                        {log.event_type}
                      </span>
                      <span
                        className={`text-[10px] font-semibold uppercase ${
                          log.level === 'error'
                            ? 'text-rose-400'
                            : log.level === 'warn'
                              ? 'text-amber-400'
                              : 'text-emerald-400'
                        }`}
                      >
                        {log.level}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs text-zinc-300">{log.message}</p>
                  </div>
                  <span className="shrink-0 tabular-nums text-[10px] text-zinc-500">
                    {new Date(log.created_at).toLocaleTimeString()}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <LogDetailDrawer log={selectedLog} onClose={() => setSelectedLog(null)} />
    </div>
  );
}
