'use client';

import { AgentStatus } from '@/lib/types';

const STATUS_CONFIG: Record<
  AgentStatus,
  { label: string; dot: string; badge: string; animate: boolean }
> = {
  idle: {
    label: 'Idle',
    dot: 'bg-emerald-400',
    badge: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20',
    animate: false,
  },
  receiving: {
    label: 'Receiving',
    dot: 'bg-sky-400',
    badge: 'bg-sky-500/10 text-sky-300 border-sky-500/20',
    animate: true,
  },
  thinking: {
    label: 'Thinking',
    dot: 'bg-amber-400',
    badge: 'bg-amber-500/10 text-amber-300 border-amber-500/20',
    animate: true,
  },
  tool_calling: {
    label: 'Tool Calling',
    dot: 'bg-violet-400',
    badge: 'bg-violet-500/10 text-violet-300 border-violet-500/20',
    animate: true,
  },
  syncing_calendar: {
    label: 'Syncing Calendar',
    dot: 'bg-cyan-400',
    badge: 'bg-cyan-500/10 text-cyan-300 border-cyan-500/20',
    animate: true,
  },
  error: {
    label: 'Error',
    dot: 'bg-rose-400',
    badge: 'bg-rose-500/10 text-rose-300 border-rose-500/20',
    animate: false,
  },
};

export function LiveStatusBadge({ status }: { status: AgentStatus }) {
  const cfg = STATUS_CONFIG[status] ?? STATUS_CONFIG.idle;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${cfg.badge}`}
    >
      <span className="relative flex h-2 w-2">
        {cfg.animate && (
          <span
            className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${cfg.dot}`}
          />
        )}
        <span className={`relative inline-flex h-2 w-2 rounded-full ${cfg.dot}`} />
      </span>
      {cfg.label}
    </span>
  );
}
