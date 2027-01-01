import { env } from '../config/env';
import { withSystemClient, withTenantContext } from '../db/pool';
import { AppError } from '../middleware/errorHandler';
import { decryptSecret, sha256Hex, verifyHmacSha256 } from '../utils/crypto';
import { updateAgentStatus } from './agentStatusService';
import { processIncomingMessage } from './llmOrchestratorService';
import { recordAgentLog } from './logService';

export interface WhatsAppWebhookPayload {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        messaging_product?: string;
        metadata?: {
          display_phone_number?: string;
          phone_number_id?: string;
        };
        contacts?: Array<{
          wa_id?: string;
          profile?: { name?: string };
        }>;
        messages?: Array<{
          id?: string;
          from?: string;
          timestamp?: string;
          type?: string;
          text?: { body?: string };
          interactive?: {
            button_reply?: { id?: string; title?: string };
            list_reply?: { id?: string; title?: string };
          };
        }>;
        statuses?: Array<{
          id?: string;
          status?: string;
          recipient_id?: string;
        }>;
      };
    }>;
  }>;
}

interface ResolvedChannel {
  channel_id: string;
  tenant_id: string;
  agent_id: string;
  verify_token: string;
  access_token_encrypted: string | null;
  app_secret_encrypted: string | null;
  sandbox_mode: boolean;
  is_active: boolean;
}

export async function verifyWhatsAppChallenge(
  mode: string | undefined,
  verifyToken: string | undefined,
  challenge: string | undefined
): Promise<string> {
  if (mode !== 'subscribe' || !verifyToken || !challenge) {
    throw new AppError(403, 'WEBHOOK_VERIFICATION_FAILED', 'Missing WhatsApp challenge parameters');
  }

  if (verifyToken === env.WHATSAPP_VERIFY_TOKEN) {
    return challenge;
  }

  const matchedDb = await withSystemClient(async (client) => {
    const res = await client.query<{ matched: boolean }>(
      `SELECT webhook_verify_whatsapp_token($1) AS matched`,
      [verifyToken]
    );
    return Boolean(res.rows[0]?.matched);
  });

  if (!matchedDb) {
    throw new AppError(403, 'WEBHOOK_VERIFICATION_FAILED', 'Invalid WhatsApp verify token');
  }

  return challenge;
}

async function lookupChannelByPhoneNumberId(
  phoneNumberId: string
): Promise<ResolvedChannel | null> {
  return withSystemClient(async (client) => {
    const res = await client.query<ResolvedChannel>(
      `SELECT * FROM webhook_lookup_whatsapp_channel($1)`,
      [phoneNumberId]
    );
    return res.rows[0] ?? null;
  });
}

export async function sendWhatsAppReply(
  channel: ResolvedChannel,
  recipientPhone: string,
  phoneNumberId: string,
  text: string,
  conversationId: string
): Promise<{ delivered: boolean; mode: 'sandbox' | 'live'; externalId?: string }> {
  const accessToken = decryptSecret(channel.access_token_encrypted);

  if (channel.sandbox_mode || !accessToken) {
    await recordAgentLog(channel.tenant_id, {
      agentId: channel.agent_id,
      conversationId,
      eventType: 'whatsapp_outbound',
      level: 'info',
      message: `Sent WhatsApp reply to ${recipientPhone} (sandbox mode)`,
      metadata: { to: recipientPhone, text, sandbox: true },
    });
    return { delivered: true, mode: 'sandbox' };
  }

  const url = `https://graph.facebook.com/${env.WHATSAPP_GRAPH_API_VERSION}/${encodeURIComponent(phoneNumberId)}/messages`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipientPhone,
      type: 'text',
      text: { body: text },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    await recordAgentLog(channel.tenant_id, {
      agentId: channel.agent_id,
      conversationId,
      eventType: 'whatsapp_outbound',
      level: 'error',
      message: `WhatsApp Graph API send failed (${res.status})`,
      metadata: { to: recipientPhone, error: errText },
    });
    return { delivered: false, mode: 'live' };
  }

  const body = (await res.json()) as { messages?: Array<{ id?: string }> };
  const externalId = body.messages?.[0]?.id;

  await recordAgentLog(channel.tenant_id, {
    agentId: channel.agent_id,
    conversationId,
    eventType: 'whatsapp_outbound',
    level: 'info',
    message: `Sent WhatsApp reply to ${recipientPhone}`,
    metadata: { to: recipientPhone, externalId, textPreview: text.slice(0, 140), sandbox: false },
  });

  return { delivered: true, mode: 'live', externalId };
}

export async function handleWhatsAppWebhookPayload(input: {
  rawBody: Buffer;
  signatureHeader?: string;
  payload: WhatsAppWebhookPayload;
}): Promise<{ processedMessages: number; skippedDuplicates: number }> {
  let processedMessages = 0;
  let skippedDuplicates = 0;

  for (const entry of input.payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const phoneNumberId = value?.metadata?.phone_number_id;
      if (!value || !phoneNumberId) continue;

      const channel = await lookupChannelByPhoneNumberId(phoneNumberId);
      if (!channel) {
        console.warn(`[whatsapp] No active channel registered for phone_number_id=${phoneNumberId}`);
        continue;
      }

      // Enforce HMAC signature verification whenever an app secret exists or signature header is passed
      const appSecret = decryptSecret(channel.app_secret_encrypted) || env.WHATSAPP_APP_SECRET;
      if (input.signatureHeader) {
        if (!appSecret || !verifyHmacSha256(input.rawBody, input.signatureHeader, appSecret)) {
          throw new AppError(401, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid X-Hub-Signature-256 header');
        }
      } else if (appSecret && !(channel.sandbox_mode && env.ALLOW_UNSIGNED_LOCAL_WEBHOOKS)) {
        throw new AppError(401, 'MISSING_WEBHOOK_SIGNATURE', 'Missing X-Hub-Signature-256 header');
      }

      const contactMap = new Map<string, string>();
      for (const c of value.contacts ?? []) {
        if (c.wa_id) {
          contactMap.set(c.wa_id, c.profile?.name || '');
        }
      }

      for (const msg of value.messages ?? []) {
        const messageId = msg.id;
        const from = msg.from;
        if (!messageId || !from) continue;

        const textBody =
          msg.text?.body ??
          msg.interactive?.button_reply?.title ??
          msg.interactive?.list_reply?.title ??
          '';
        if (!textBody.trim()) continue;

        // Idempotent deduplication inside tenant RLS context
        const insertedEventId = await withTenantContext(channel.tenant_id, async (client) => {
          const res = await client.query<{ id: string }>(
            `INSERT INTO webhook_events (tenant_id, provider, external_event_id, payload_hash, status)
             VALUES ($1, 'whatsapp', $2, $3, 'received')
             ON CONFLICT (provider, external_event_id) DO NOTHING
             RETURNING id`,
            [channel.tenant_id, messageId, sha256Hex(input.rawBody)]
          );
          return res.rows[0]?.id ?? null;
        });

        if (!insertedEventId) {
          skippedDuplicates += 1;
          continue;
        }

        const contactName = contactMap.get(from) || '';

        try {
          await updateAgentStatus(channel.tenant_id, channel.agent_id, 'receiving');
          await recordAgentLog(channel.tenant_id, {
            agentId: channel.agent_id,
            eventType: 'whatsapp_inbound',
            level: 'info',
            message: `Inbound WhatsApp message from ${contactName || from}: ${textBody.slice(0, 140)}`,
            metadata: { messageId, from, phoneNumberId, contactName },
          });

          const orchResult = await processIncomingMessage({
            tenantId: channel.tenant_id,
            agentId: channel.agent_id,
            channel: 'whatsapp',
            contactId: from,
            contactName,
            text: textBody,
            externalMessageId: messageId,
          });

          await sendWhatsAppReply(channel, from, phoneNumberId, orchResult.reply, orchResult.conversationId);

          await withTenantContext(channel.tenant_id, async (client) => {
            await client.query(
              `UPDATE webhook_events
               SET status = 'processed', processed_at = NOW()
               WHERE id = $1`,
              [insertedEventId]
            );
          });

          processedMessages += 1;
        } catch (err) {
          await withTenantContext(channel.tenant_id, async (client) => {
            await client.query(
              `UPDATE webhook_events
               SET status = 'failed', error_message = $1, processed_at = NOW()
               WHERE id = $2`,
              [(err as Error).message, insertedEventId]
            );
          });
          throw err;
        }
      }
    }
  }

  return { processedMessages, skippedDuplicates };
}
