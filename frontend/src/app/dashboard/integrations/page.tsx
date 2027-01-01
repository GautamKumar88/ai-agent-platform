'use client';

import { useCallback, useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Copy, MessageSquare, RefreshCw, Send } from 'lucide-react';
import { API_BASE_URL, apiRequest, ApiError } from '@/lib/api';
import { Agent, CalendarConnection, WhatsAppChannel } from '@/lib/types';

export default function IntegrationsPage() {
  const [agents, setAgents] = useState<Agent[]>([]);
  const [whatsappChannels, setWhatsappChannels] = useState<WhatsAppChannel[]>([]);
  const [calendarConnections, setCalendarConnections] = useState<CalendarConnection[]>([]);
  const [envFlags, setEnvFlags] = useState({
    openaiConfigured: false,
    googleOAuthConfigured: false,
    whatsappVerifyTokenDefault: 'dev-whatsapp-verify-token',
  });

  const [waForm, setWaForm] = useState({
    agentId: '',
    phoneNumberId: '109876543210',
    displayPhoneNumber: '+1 (555) 010-8899',
    verifyToken: 'dev-whatsapp-verify-token',
    accessToken: '',
    appSecret: '',
    sandboxMode: true,
  });

  const [gcalAgentId, setGcalAgentId] = useState('');
  const [gcalCalendarId, setGcalCalendarId] = useState('primary');
  const [webhookMessage, setWebhookMessage] = useState('What slots are open tomorrow?');
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    const [agentsRes, intRes] = await Promise.all([
      apiRequest<{ agents: Agent[] }>('/api/agents'),
      apiRequest<{
        whatsappChannels: WhatsAppChannel[];
        calendarConnections: CalendarConnection[];
        environment: {
          openaiConfigured: boolean;
          googleOAuthConfigured: boolean;
          whatsappVerifyTokenDefault: string;
        };
      }>('/api/integrations'),
    ]);
    setAgents(agentsRes.agents);
    setWhatsappChannels(intRes.whatsappChannels);
    setCalendarConnections(intRes.calendarConnections);
    setEnvFlags(intRes.environment);

    const firstAgentId = agentsRes.agents[0]?.id || '';
    setWaForm((prev) => ({ ...prev, agentId: prev.agentId || firstAgentId }));
    setGcalAgentId((prev) => prev || firstAgentId);
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function saveWhatsAppChannel(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/whatsapp', {
        method: 'PUT',
        body: JSON.stringify({
          agentId: waForm.agentId,
          phoneNumberId: waForm.phoneNumberId,
          displayPhoneNumber: waForm.displayPhoneNumber,
          verifyToken: waForm.verifyToken,
          ...(waForm.accessToken ? { accessToken: waForm.accessToken } : {}),
          ...(waForm.appSecret ? { appSecret: waForm.appSecret } : {}),
          sandboxMode: waForm.sandboxMode,
          isActive: true,
        }),
      });
      setFeedback('WhatsApp Cloud API channel saved.');
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to save WhatsApp channel');
    }
  }

  async function simulateMetaWebhook() {
    setFeedback(null);
    const activePhoneNumberId = whatsappChannels[0]?.phoneNumberId || waForm.phoneNumberId;
    const messageId = `wamid.sim.${Date.now()}`;
    try {
      const res = await fetch(`${API_BASE_URL}/api/webhooks/whatsapp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          object: 'whatsapp_business_account',
          entry: [
            {
              id: 'waba_demo_001',
              changes: [
                {
                  field: 'messages',
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: {
                      phone_number_id: activePhoneNumberId,
                      display_phone_number: '+15550108899',
                    },
                    contacts: [{ wa_id: '+15550192222', profile: { name: 'WhatsApp Test User' } }],
                    messages: [
                      {
                        id: messageId,
                        from: '+15550192222',
                        timestamp: String(Math.floor(Date.now() / 1000)),
                        type: 'text',
                        text: { body: webhookMessage },
                      },
                    ],
                  },
                },
              ],
            },
          ],
        }),
      });
      const json = (await res.json()) as { processedMessages?: number; error?: { message: string } };
      if (!res.ok) {
        setFeedback(json.error?.message || `Webhook error (${res.status})`);
        return;
      }
      setFeedback(
        `Simulated Meta WhatsApp webhook (${messageId}) processed ${json.processedMessages ?? 0} message(s). Check Execution Logs!`
      );
    } catch (err) {
      setFeedback((err as Error).message);
    }
  }

  async function connectGoogleOAuth() {
    setFeedback(null);
    try {
      const res = await apiRequest<{ authUrl: string }>(
        `/api/integrations/google/auth-url?agentId=${encodeURIComponent(gcalAgentId)}`
      );
      window.location.href = res.authUrl;
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Unable to start Google OAuth');
    }
  }

  async function enableSandboxCalendar() {
    setFeedback(null);
    try {
      await apiRequest('/api/integrations/google/sandbox', {
        method: 'PUT',
        body: JSON.stringify({
          agentId: gcalAgentId,
          calendarId: gcalCalendarId,
          accountEmail: 'sandbox-calendar@acme.dev',
          sandboxMode: true,
          isActive: true,
        }),
      });
      setFeedback('Sandbox Google Calendar sync enabled for agent.');
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Failed to configure sandbox calendar');
    }
  }

  async function runIncrementalSync() {
    setFeedback(null);
    try {
      const res = await apiRequest<{ imported: number; cancelled: number; mode: string }>(
        '/api/integrations/google/sync',
        {
          method: 'POST',
          body: JSON.stringify({ agentId: gcalAgentId }),
        }
      );
      setFeedback(
        `Google Calendar sync (${res.mode}) finished: ${res.imported} imported, ${res.cancelled} cancelled.`
      );
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof ApiError ? err.message : 'Calendar sync failed');
    }
  }

  const webhookUrl = `${API_BASE_URL}/api/webhooks/whatsapp`;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-100">
          Channel &amp; Calendar Integrations
        </h1>
        <p className="mt-1 text-sm text-zinc-400">
          Configure Meta WhatsApp Cloud API webhooks, OpenAI runtime status, and Google Calendar two-way sync
        </p>
      </div>

      {/* Environment Readiness Banner */}
      <div className="flex flex-wrap gap-3 rounded-xl border border-zinc-800 bg-zinc-900/50 p-4 text-xs">
        <span className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-zinc-300">
          <CheckCircle2
            className={`h-3.5 w-3.5 ${envFlags.openaiConfigured ? 'text-emerald-400' : 'text-amber-400'}`}
          />
          LLM Mode: {envFlags.openaiConfigured ? 'Live OpenAI API' : 'Interactive Sandbox Mode'}
        </span>
        <span className="inline-flex items-center gap-1.5 rounded-md bg-zinc-950 px-3 py-1.5 text-zinc-300">
          <CheckCircle2
            className={`h-3.5 w-3.5 ${envFlags.googleOAuthConfigured ? 'text-emerald-400' : 'text-amber-400'}`}
          />
          Google OAuth: {envFlags.googleOAuthConfigured ? 'Configured' : 'Sandbox Ready'}
        </span>
      </div>

      {feedback && (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {feedback}
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* WhatsApp Cloud API Card */}
        <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-400">
              <MessageSquare className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">WhatsApp Cloud API Webhook</h2>
              <p className="text-xs text-zinc-400">
                Meta verification challenge &amp; HMAC-SHA256 inbound dispatcher
              </p>
            </div>
          </div>

          <div className="rounded-lg border border-zinc-800 bg-zinc-950 p-3 text-xs">
            <div className="text-zinc-500">Callback URL</div>
            <div className="mt-1 flex items-center justify-between gap-2 font-mono text-emerald-300">
              <span className="truncate">{webhookUrl}</span>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(webhookUrl)}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-900 hover:text-zinc-100"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <form onSubmit={(e) => void saveWhatsAppChannel(e)} className="space-y-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">Target Agent</label>
                <select
                  value={waForm.agentId}
                  onChange={(e) => setWaForm({ ...waForm, agentId: e.target.value })}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                >
                  {agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  Phone Number ID
                </label>
                <input
                  type="text"
                  required
                  value={waForm.phoneNumberId}
                  onChange={(e) => setWaForm({ ...waForm, phoneNumberId: e.target.value })}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">Verify Token</label>
                <input
                  type="text"
                  required
                  value={waForm.verifyToken}
                  onChange={(e) => setWaForm({ ...waForm, verifyToken: e.target.value })}
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-300">
                  App Secret (HMAC)
                </label>
                <input
                  type="password"
                  value={waForm.appSecret}
                  onChange={(e) => setWaForm({ ...waForm, appSecret: e.target.value })}
                  placeholder="Optional in sandbox mode"
                  className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">
                Meta Cloud Access Token (encrypted at rest)
              </label>
              <input
                type="password"
                value={waForm.accessToken}
                onChange={(e) => setWaForm({ ...waForm, accessToken: e.target.value })}
                placeholder="EAAG... (leave empty in sandbox mode)"
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-zinc-300">
                <input
                  type="checkbox"
                  checked={waForm.sandboxMode}
                  onChange={(e) => setWaForm({ ...waForm, sandboxMode: e.target.checked })}
                />
                Sandbox mode (log replies locally)
              </label>
              <button
                type="submit"
                className="rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
              >
                Save Channel
              </button>
            </div>
          </form>

          {/* Webhook Simulator */}
          <div className="border-t border-zinc-800 pt-4">
            <div className="mb-2 text-xs font-medium text-zinc-300">
              Send Live Meta Webhook Test Event
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={webhookMessage}
                onChange={(e) => setWebhookMessage(e.target.value)}
                className="flex-1 rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-1.5 text-xs text-zinc-100"
              />
              <button
                type="button"
                onClick={() => void simulateMetaWebhook()}
                className="inline-flex items-center gap-1 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-100 hover:bg-zinc-700"
              >
                <Send className="h-3 w-3" /> Fire POST
              </button>
            </div>
          </div>
        </div>

        {/* Google Calendar Sync Card */}
        <div className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/50 p-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-cyan-500/15 text-cyan-400">
              <Calendar className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-semibold text-zinc-100">Google Calendar API Sync</h2>
              <p className="text-xs text-zinc-400">
                FreeBusy slot checks, event creation, and incremental syncToken polling
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Agent</label>
              <select
                value={gcalAgentId}
                onChange={(e) => setGcalAgentId(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
              >
                {agents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-zinc-300">Calendar ID</label>
              <input
                type="text"
                value={gcalCalendarId}
                onChange={(e) => setGcalCalendarId(e.target.value)}
                className="w-full rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-zinc-100"
              />
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void connectGoogleOAuth()}
              className="rounded-lg bg-cyan-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-cyan-400"
            >
              Connect Google OAuth2
            </button>
            <button
              type="button"
              onClick={() => void enableSandboxCalendar()}
              className="rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-900"
            >
              Enable Sandbox Calendar
            </button>
            <button
              type="button"
              onClick={() => void runIncrementalSync()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-950 px-3.5 py-2 text-xs font-medium text-zinc-200 hover:bg-zinc-900"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Sync Now
            </button>
          </div>

          <div className="border-t border-zinc-800 pt-4">
            <div className="mb-2 text-xs font-semibold text-zinc-300">Active Connections</div>
            {calendarConnections.length === 0 ? (
              <div className="text-xs text-zinc-500">No Google Calendar connections yet.</div>
            ) : (
              <div className="space-y-2">
                {calendarConnections.map((cc) => (
                  <div
                    key={cc.id}
                    className="flex items-center justify-between rounded-lg border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs"
                  >
                    <div>
                      <div className="font-medium text-zinc-200">
                        {cc.agentName} ({cc.calendarId})
                      </div>
                      <div className="text-zinc-500">
                        {cc.accountEmail || 'Connected account'} ·{' '}
                        {cc.sandboxMode ? 'Sandbox' : 'Live OAuth'}
                      </div>
                    </div>
                    <span className="text-[11px] text-zinc-400">
                      {cc.lastSyncedAt
                        ? `Synced ${new Date(cc.lastSyncedAt).toLocaleTimeString()}`
                        : 'Pending'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
