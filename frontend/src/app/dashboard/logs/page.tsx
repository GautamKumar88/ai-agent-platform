'use client';

import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import { LogDetailDrawer } from '@/components/LogDetailDrawer';
import { useAuth } from '@/hooks/useAuth';
import { useRealtimeEvents } from '@/hooks/useRealtimeEvents';
import { apiRequest } from '@/lib/api';
import { Agent, AgentLog } from '@/lib/types';

export default function LogsPage() {
  const { token } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [logs, setLogs] = useState<AgentLog[]>([]);
  const [total, setTotal] = useState(0);
  const [agentId, setAgentId] = useState('');
  const [level, setLevel] = useState('');
  const [eventType, setEventType] = useState('');
  const [search, setSearch] = useState('');
  const [selectedLog, setSelectedLog] = useState<AgentLog | null>(null);

  const loadLogs = useCallback(async () => {
    const params = new URLSearchParams({ limit: '100' });
    if (agentId) params.set('agentId', agentId);
    if (level) params.set('level', level);
    if (eventType) params.set('eventType', eventType);
    if (search.trim()) params.set('search', search.trim());

    const res = await apiRequest<{ logs: AgentLog[]; total: number }>(
      `/api/logs?${params.toString()}`
    );
    setLogs(res.logs);
    setTotal(res.total);
  }, [agentId, level, eventType, search]);

  useEffect(() => {
    void apiRequest<{ agents: Agent[] }>('/api/agents').then((r) => setAgents(r.agents));
  }, []);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  useRealtimeEvents(token, (evt) => {
    if (evt.type === 'log.created') {
      void loadLogs();
    }
  });

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
            Execution &amp; Audit Logs
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Live stream of WhatsApp webhooks, OpenAI tool calls, conflict blocks, and calendar syncs ({total} total)
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadLogs()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-800"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-zinc-500" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search log messages..."
            className="w-full rounded-lg border border-zinc-800 bg-zinc-950 py-2 pl-9 pr-3 text-xs text-zinc-100 outline-none focus:border-emerald-500"
          />
        </div>

        <select
          value={agentId}
          onChange={(e) => setAgentId(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200"
        >
          <option value="">All Agents</option>
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name}
            </option>
          ))}
        </select>

        <select
          value={level}
          onChange={(e) => setLevel(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200"
        >
          <option value="">All Levels</option>
          <option value="info">Info</option>
          <option value="warn">Warn</option>
          <option value="error">Error</option>
          <option value="debug">Debug</option>
        </select>

        <select
          value={eventType}
          onChange={(e) => setEventType(e.target.value)}
          className="rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-200"
        >
          <option value="">All Event Types</option>
          <option value="whatsapp_inbound">whatsapp_inbound</option>
          <option value="whatsapp_outbound">whatsapp_outbound</option>
          <option value="llm_request">llm_request</option>
          <option value="llm_response">llm_response</option>
          <option value="tool_call">tool_call</option>
          <option value="tool_result">tool_result</option>
          <option value="booking_created">booking_created</option>
          <option value="booking_conflict">booking_conflict</option>
          <option value="booking_cancelled">booking_cancelled</option>
          <option value="calendar_sync">calendar_sync</option>
          <option value="error">error</option>
        </select>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-xl border border-zinc-800 bg-zinc-900/50">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-zinc-800 text-xs uppercase text-zinc-500">
              <tr>
                <th className="px-4 py-3">Timestamp</th>
                <th className="px-4 py-3">Level</th>
                <th className="px-4 py-3">Event Type</th>
                <th className="px-4 py-3">Agent</th>
                <th className="px-4 py-3">Message</th>
                <th className="px-4 py-3 text-right">Latency / Model</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-xs text-zinc-500">
                    No matching log entries found.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr
                    key={log.id}
                    onClick={() => setSelectedLog(log)}
                    className="cursor-pointer transition hover:bg-zinc-900/70"
                  >
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs tabular-nums text-zinc-400">
                      {new Date(log.created_at).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                          log.level === 'error'
                            ? 'bg-rose-500/15 text-rose-300'
                            : log.level === 'warn'
                              ? 'bg-amber-500/15 text-amber-300'
                              : log.level === 'debug'
                                ? 'bg-zinc-800 text-zinc-400'
                                : 'bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        {log.level}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-zinc-200">{log.event_type}</td>
                    <td className="px-4 py-3 text-xs text-zinc-400">
                      {log.agent_name || 'System'}
                    </td>
                    <td className="max-w-md truncate px-4 py-3 text-xs text-zinc-200">
                      {log.message}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right font-mono text-xs tabular-nums text-zinc-400">
                      {log.latency_ms !== null ? `${log.latency_ms}ms` : '—'}
                      {log.model ? ` · ${log.model}` : ''}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <LogDetailDrawer log={selectedLog} onClose={() => setSelectedLog(null)} />
    </div>
  );
}
