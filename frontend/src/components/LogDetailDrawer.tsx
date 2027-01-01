'use client';

import { X } from 'lucide-react';
import { AgentLog } from '@/lib/types';

export function LogDetailDrawer({
  log,
  onClose,
}: {
  log: AgentLog | null;
  onClose: () => void;
}) {
  if (!log) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/60 backdrop-blur-sm">
      <div className="flex h-full w-full max-w-xl flex-col border-l border-zinc-800 bg-zinc-950 p-6 shadow-2xl">
        <div className="flex items-start justify-between border-b border-zinc-800 pb-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="rounded bg-zinc-800 px-2 py-0.5 font-mono text-xs text-zinc-200">
                {log.event_type}
              </span>
              <span className="text-xs uppercase tracking-wider text-zinc-400">{log.level}</span>
            </div>
            <p className="mt-1.5 text-xs text-zinc-400">
              {new Date(log.created_at).toLocaleString()}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 flex-1 space-y-5 overflow-y-auto pr-1">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">Message</h4>
            <p className="mt-1.5 rounded-lg border border-zinc-800 bg-zinc-900/60 p-3 text-sm leading-relaxed text-zinc-200">
              {log.message}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
              <div className="text-[11px] text-zinc-500">Agent</div>
              <div className="mt-0.5 truncate text-xs font-medium text-zinc-200">
                {log.agent_name || log.agent_id || 'System'}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
              <div className="text-[11px] text-zinc-500">Model</div>
              <div className="mt-0.5 truncate text-xs font-medium text-zinc-200">
                {log.model || '—'}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
              <div className="text-[11px] text-zinc-500">Latency</div>
              <div className="mt-0.5 tabular-nums text-xs font-medium text-zinc-200">
                {log.latency_ms !== null ? `${log.latency_ms} ms` : '—'}
              </div>
            </div>
            <div className="rounded-lg border border-zinc-800 bg-zinc-900/40 p-2.5">
              <div className="text-[11px] text-zinc-500">Tokens</div>
              <div className="mt-0.5 tabular-nums text-xs font-medium text-zinc-200">
                {log.prompt_tokens || log.completion_tokens
                  ? `${log.prompt_tokens ?? 0} in / ${log.completion_tokens ?? 0} out`
                  : '—'}
              </div>
            </div>
          </div>

          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
              Structured Metadata
            </h4>
            <pre className="mt-1.5 overflow-x-auto rounded-lg border border-zinc-800 bg-zinc-900 p-3.5 font-mono text-xs leading-relaxed text-emerald-300/90">
              {JSON.stringify(log.metadata ?? {}, null, 2)}
            </pre>
          </div>

          <div className="space-y-1 text-xs text-zinc-500">
            <div>Log ID: {log.id}</div>
            {log.conversation_id && <div>Conversation ID: {log.conversation_id}</div>}
            {log.booking_id && <div>Booking ID: {log.booking_id}</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
