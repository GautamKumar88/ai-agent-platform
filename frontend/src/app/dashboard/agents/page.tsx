'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bot, Plus, Save } from 'lucide-react';
import { AgentSimulator } from '@/components/AgentSimulator';
import { LiveStatusBadge } from '@/components/LiveStatusBadge';
import { useAuth } from '@/hooks/useAuth';
import { useRealtimeEvents } from '@/hooks/useRealtimeEvents';
import { apiRequest, ApiError } from '@/lib/api';
import { Agent, AgentStatus } from '@/lib/types';

export default function AgentsPage() {
  const { token } = useAuth();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    description: '',
    systemPrompt: '',
    llmProvider: 'openai' as 'openai' | 'openai_compatible' | 'sandbox',
    llmModel: 'gpt-4o-mini',
    temperature: 0.2,
    timezone: 'UTC',
    slotDurationMinutes: 30,
    bufferMinutes: 0,
    isActive: true,
  });

  const loadAgents = useCallback(async () => {
    const res = await apiRequest<{ agents: Agent[] }>('/api/agents');
    setAgents(res.agents);
    setSelectedId((prev) => prev || res.agents[0]?.id || '');
  }, []);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  useEffect(() => {
    const current = agents.find((a) => a.id === selectedId);
    if (current) {
      setForm({
        name: current.name,
        description: current.description,
        systemPrompt: current.system_prompt,
        llmProvider: current.llm_provider,
        llmModel: current.llm_model,
        temperature: Number(current.temperature),
        timezone: current.timezone,
        slotDurationMinutes: current.slot_duration_minutes,
        bufferMinutes: current.buffer_minutes,
        isActive: current.is_active,
      });
    }
  }, [selectedId, agents]);

  useRealtimeEvents(token, (evt) => {
    if (evt.type === 'agent.status') {
      const payload = evt.payload as { agentId: string; status: AgentStatus };
      setAgents((prev) =>
        prev.map((a) => (a.id === payload.agentId ? { ...a, status: payload.status } : a))
      );
    }
  });

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedId) return;
    setSaving(true);
    setFeedback(null);
    try {
      await apiRequest(`/api/agents/${selectedId}`, {
        method: 'PATCH',
        body: JSON.stringify(form),
      });
      setFeedback('Agent orchestration configuration saved.');
      await loadAgents();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to save agent');
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateAgent(e: React.FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ agent: Agent }>('/api/agents', {
        method: 'POST',
        body: JSON.stringify({
          name: newName.trim(),
          description: 'Custom scheduling agent',
        }),
      });
      setNewName('');
      await loadAgents();
      setSelectedId(res.agent.id);
      setFeedback(`Created agent "${res.agent.name}".`);
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to create agent');
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
            AI Agents &amp; LLM Orchestration
          </h1>
          <p className="mt-1 text-sm text-zinc-400">
            Configure system prompts, OpenAI/Sandbox models, timezones, and booking slot rules
          </p>
        </div>

        <form onSubmit={(e) => void handleCreateAgent(e)} className="flex gap-2">
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="New agent name..."
            className="rounded-lg border border-zinc-800 bg-zinc-900 px-3 py-2 text-xs text-zinc-100 outline-none focus:border-emerald-500"
          />
          <button
            type="submit"
            disabled={creating || !newName.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
          >
            <Plus className="h-3.5 w-3.5" /> Add Agent
          </button>
        </form>
      </div>

      {feedback && (
        <div className="rounded-lg border border-zinc-700 bg-zinc-900 px-4 py-2.5 text-xs text-zinc-200">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-2.5">
          {agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              onClick={() => setSelectedId(agent.id)}
              className={`flex w-full items-start justify-between gap-3 rounded-xl border p-4 text-left transition ${
                selectedId === agent.id
                  ? 'border-emerald-500/50 bg-zinc-900'
                  : 'border-zinc-800 bg-zinc-900/40 hover:border-zinc-700'
              }`}
            >
              <div>
                <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                  <Bot className="h-4 w-4 text-emerald-400" />
                  {agent.name}
                </div>
                <div className="mt-1 text-xs text-zinc-500">
                  {agent.llm_provider} · {agent.llm_model}
                </div>
              </div>
              <LiveStatusBadge status={agent.status} />
            </button>
          ))}
        </div>

        <form
          onSubmit={(e) => void handleSave(e)}
          className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-6 lg:col-span-2"
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Agent Name</label>
              <input
                type="text"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Timezone (IANA)</label>
              <input
                type="text"
                required
                value={form.timezone}
                onChange={(e) => setForm({ ...form, timezone: e.target.value })}
                placeholder="UTC"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">LLM Provider</label>
              <select
                value={form.llmProvider}
                onChange={(e) =>
                  setForm({
                    ...form,
                    llmProvider: e.target.value as 'openai' | 'openai_compatible' | 'sandbox',
                  })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500"
              >
                <option value="openai">OpenAI (with Sandbox fallback)</option>
                <option value="openai_compatible">OpenAI-Compatible</option>
                <option value="sandbox">Local Sandbox Mode</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Model</label>
              <input
                type="text"
                value={form.llmModel}
                onChange={(e) => setForm({ ...form, llmModel: e.target.value })}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Slot Duration (mins)
              </label>
              <input
                type="number"
                min={5}
                max={480}
                value={form.slotDurationMinutes}
                onChange={(e) =>
                  setForm({ ...form, slotDurationMinutes: Number(e.target.value) })
                }
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-emerald-500"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-300">System Prompt</label>
            <textarea
              rows={5}
              value={form.systemPrompt}
              onChange={(e) => setForm({ ...form, systemPrompt: e.target.value })}
              className="w-full rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-xs leading-relaxed text-zinc-100 outline-none focus:border-emerald-500"
            />
          </div>

          <div className="flex items-center justify-between pt-2">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
              <input
                type="checkbox"
                checked={form.isActive}
                onChange={(e) => setForm({ ...form, isActive: e.target.checked })}
                className="rounded border-zinc-700 bg-zinc-950"
              />
              Agent active for inbound webhooks
            </label>

            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
            >
              <Save className="h-4 w-4" />
              {saving ? 'Saving...' : 'Save Configuration'}
            </button>
          </div>
        </form>
      </div>

      {agents.length > 0 && <AgentSimulator agents={agents} onSimulated={() => void loadAgents()} />}
    </div>
  );
}
