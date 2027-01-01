import { NextFunction, Request, Response, Router } from 'express';
import { withSystemClient } from '../db/pool';
import { syncIncrementalFromGoogle } from '../services/googleCalendarService';
import {
  handleWhatsAppWebhookPayload,
  verifyWhatsAppChallenge,
  WhatsAppWebhookPayload,
} from '../services/whatsappService';

export const webhooksRouter = Router();

/**
 * Meta WhatsApp Cloud API verification challenge:
 * GET /api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
 */
webhooksRouter.get('/whatsapp', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const mode = typeof req.query['hub.mode'] === 'string' ? req.query['hub.mode'] : undefined;
    const token =
      typeof req.query['hub.verify_token'] === 'string' ? req.query['hub.verify_token'] : undefined;
    const challenge =
      typeof req.query['hub.challenge'] === 'string' ? req.query['hub.challenge'] : undefined;

    const result = await verifyWhatsAppChallenge(mode, token, challenge);
    res.status(200).type('text/plain').send(result);
  } catch (err) {
    next(err);
  }
});

/**
 * Meta WhatsApp Cloud API inbound events webhook:
 * Verifies X-Hub-Signature-256 against the raw body, enforces idempotency,
 * runs LLM orchestration & slot booking, and sends the WhatsApp reply.
 */
webhooksRouter.post('/whatsapp', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawBody = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
    const signatureHeader = req.header('x-hub-signature-256') ?? undefined;
    const payload = req.body as WhatsAppWebhookPayload;

    const summary = await handleWhatsAppWebhookPayload({
      rawBody,
      signatureHeader,
      payload,
    });

    res.status(200).json({ status: 'ok', ...summary });
  } catch (err) {
    next(err);
  }
});

/**
 * Google Calendar Push Notification Webhook:
 * Triggered when watched calendar resources change externally.
 */
webhooksRouter.post('/google-calendar', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const channelId = req.header('x-goog-channel-id');
    const resourceState = req.header('x-goog-resource-state');

    if (!channelId) {
      res.status(200).json({ status: 'ignored', reason: 'missing_channel_id' });
      return;
    }

    if (resourceState === 'sync') {
      res.status(200).json({ status: 'ack_sync' });
      return;
    }

    const channel = await withSystemClient(async (client) => {
      const result = await client.query<{
        connection_id: string;
        tenant_id: string;
        agent_id: string;
        calendar_id: string;
      }>(`SELECT * FROM webhook_lookup_calendar_channel($1)`, [channelId]);
      return result.rows[0] ?? null;
    });

    if (!channel) {
      res.status(200).json({ status: 'ignored', reason: 'unknown_channel' });
      return;
    }

    const syncResult = await syncIncrementalFromGoogle(channel.tenant_id, channel.agent_id);
    res.status(200).json({ status: 'synced', ...syncResult });
  } catch (err) {
    next(err);
  }
});
