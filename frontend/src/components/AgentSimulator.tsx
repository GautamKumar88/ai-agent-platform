'use client';

import { useState } from 'react';
import { Bot, Send, Sparkles, Wrench } from 'lucide-react';
import { apiRequest, ApiError } from '@/lib/api';
import { Agent } from '@/lib/types';

interface SimulateResponse {
  conversationId: string;
  reply: string;
  model: string;
  toolCallsExecuted: Array<{ name: string; args: unknown; result: unknown }>;
  latencyMs: number;
}

const PRESET_PROMPTS = [
  'What slots are open tomorrow?',
  'Book tomorrow at 14:00 for Maya Lin',
  'Show my upcoming bookings',
  'Escalate to a human operator',
];

export function AgentSimulator({
  agents,
  onSimulated,
}: {
  agents: Agent[];
  onSimulated?: () => void;
}) {
  const [selectedAgentId, setSelectedAgentId] = useState<string>(agents[0]?.id ?? '');
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<SimulateResponse | null>(null);

  const activeAgentId = selectedAgentId || agents[0]?.id || '';

  async function handleSubmit(promptText?: string) {
    const text = (promptText ?? message).trim();
    if (!text || !activeAgentId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<SimulateResponse>(`/api/agents/${activeAgentId}/simulate`, {
        method: 'POST',
        body: JSON.stringify({
          text,
          contactId: '+15550199999',
          contactName: 'Maya Lin',
        }),
      });
      setLastResult(res);
      if (!promptText) setMessage('');
      onSimulated?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Simulation failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-5">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
            <Sparkles className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-semibold text-zinc-100">AI &amp; Booking Simulator</h3>
            <p className="text-xs text-zinc-400">
              Test OpenAI/Sandbox orchestration, tool-calling, double-booking locks &amp; calendar sync
            </p>
          </div>
        </div>

        <select
          value={activeAgentId}
          onChange={(e) => setSelectedAgentId(e.target.value)}
          className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-200 outline-none focus:border-emerald-500"
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name} ({a.llm_model})
            </option>
          ))}
        </select>
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        {PRESET_PROMPTS.map((preset) => (
          <button
            key={preset}
            type="button"
            disabled={loading || !activeAgentId}
            onClick={() => void handleSubmit(preset)}
            className="rounded-md border border-zinc-800 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 transition hover:border-zinc-700 hover:bg-zinc-900 disabled:opacity-50"
          >
            {preset}
          </button>
        ))}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void handleSubmit();
        }}
        className="flex gap-2"
      >
        <input
          type="text"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          placeholder='Ask agent e.g. "Book 2027-01-05T11:00:00Z for Alex"'
          className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3.5 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 outline-none focus:border-emerald-500"
        />
        <button
          type="submit"
          disabled={loading || !activeAgentId || !message.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-medium text-zinc-950 transition hover:bg-emerald-400 disabled:opacity-50"
        >
          <Send className="h-3.5 w-3.5" />
          {loading ? 'Running...' : 'Run'}
        </button>
      </form>

      {error && (
        <div className="mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
          {error}
        </div>
      )}

      {lastResult && (
        <div className="mt-4 space-y-3 rounded-lg border border-zinc-800 bg-zinc-950/80 p-3.5">
          <div className="flex items-center justify-between text-xs text-zinc-400">
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-400">
              <Bot className="h-3.5 w-3.5" />
              Model: {lastResult.model}
            </span>
            <span className="tabular-nums">{lastResult.latencyMs} ms</span>
          </div>
          <p className="whitespace-pre-wrap text-sm leading-relaxed text-zinc-200">
            {lastResult.reply}
          </p>
          {lastResult.toolCallsExecuted.length > 0 && (
            <div className="space-y-1.5 border-t border-zinc-800 pt-2.5">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-400">
                <Wrench className="h-3 w-3" />
                Tool Executions ({lastResult.toolCallsExecuted.length})
              </div>
              {lastResult.toolCallsExecuted.map((tc, idx) => (
                <div
                  key={`${tc.name}-${idx}`}
                  className="rounded border border-zinc-800/80 bg-zinc-900/70 p-2 font-mono text-[11px] text-zinc-300"
                >
                  <span className="font-semibold text-violet-300">{tc.name}</span>{' '}
                  <span className="text-zinc-500">{JSON.stringify(tc.args)}</span>
                  <div className="mt-1 text-emerald-300/90">
                    =&gt; {JSON.stringify(tc.result)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
