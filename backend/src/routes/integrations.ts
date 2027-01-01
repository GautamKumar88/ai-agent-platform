import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { env } from '../config/env';
import { withTenantContext } from '../db/pool';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import {
  buildGoogleAuthUrl,
  handleGoogleOAuthCallback,
  isGoogleOAuthConfigured,
  syncIncrementalFromGoogle,
  upsertSandboxCalendarConnection,
} from '../services/googleCalendarService';
import { encryptSecret } from '../utils/crypto';

export const integrationsRouter = Router();

const whatsappUpsertSchema = z.object({
  agentId: z.string().uuid(),
  phoneNumberId: z.string().min(3).max(80),
  displayPhoneNumber: z.string().max(40).optional().default(''),
  businessAccountId: z.string().max(80).optional().default(''),
  verifyToken: z.string().min(4).max(160),
  accessToken: z.string().max(1000).optional(),
  appSecret: z.string().max(500).optional(),
  sandboxMode: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

const googleSandboxSchema = z.object({
  agentId: z.string().uuid(),
  calendarId: z.string().min(1).max(200).optional().default('primary'),
  accountEmail: z.string().email().max(255).nullable().optional(),
  sandboxMode: z.boolean().optional().default(true),
  isActive: z.boolean().optional().default(true),
});

const googleSyncSchema = z.object({
  agentId: z.string().uuid(),
});

// Public OAuth2 redirect callback from Google
integrationsRouter.get('/google/callback', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!code || !state) {
      throw new AppError(400, 'MISSING_OAUTH_PARAMS', 'Missing OAuth code or state');
    }
    await handleGoogleOAuthCallback(code, state);
    const primaryOrigin = env.CORS_ORIGIN.split(',')[0].trim();
    res.redirect(`${primaryOrigin}/dashboard/integrations?google=connected`);
  } catch (err) {
    next(err);
  }
});

integrationsRouter.use(requireAuth);

integrationsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const data = await withTenantContext(req.auth!.tenantId, async (client) => {
      const waRes = await client.query<{
        id: string;
        agent_id: string;
        agent_name: string;
        phone_number_id: string;
        display_phone_number: string;
        business_account_id: string;
        verify_token: string;
        access_token_encrypted: string | null;
        app_secret_encrypted: string | null;
        sandbox_mode: boolean;
        is_active: boolean;
        updated_at: string;
      }>(
        `SELECT wc.*, a.name AS agent_name
         FROM whatsapp_channels wc
         INNER JOIN agents a ON a.id = wc.agent_id
         ORDER BY wc.created_at DESC`
      );

      const calRes = await client.query<{
        id: string;
        agent_id: string;
        agent_name: string;
        provider: string;
        calendar_id: string;
        account_email: string | null;
        sandbox_mode: boolean;
        is_active: boolean;
        last_synced_at: string | null;
      }>(
        `SELECT cc.*, a.name AS agent_name
         FROM calendar_connections cc
         INNER JOIN agents a ON a.id = cc.agent_id
         ORDER BY cc.created_at DESC`
      );

      return {
        whatsappChannels: waRes.rows.map((row) => ({
          id: row.id,
          agentId: row.agent_id,
          agentName: row.agent_name,
          phoneNumberId: row.phone_number_id,
          displayPhoneNumber: row.display_phone_number,
          businessAccountId: row.business_account_id,
          verifyToken: row.verify_token,
          hasAccessToken: Boolean(row.access_token_encrypted),
          hasAppSecret: Boolean(row.app_secret_encrypted),
          sandboxMode: row.sandbox_mode,
          isActive: row.is_active,
          updatedAt: row.updated_at,
        })),
        calendarConnections: calRes.rows.map((row) => ({
          id: row.id,
          agentId: row.agent_id,
          agentName: row.agent_name,
          provider: row.provider,
          calendarId: row.calendar_id,
          accountEmail: row.account_email,
          sandboxMode: row.sandbox_mode,
          isActive: row.is_active,
          lastSyncedAt: row.last_synced_at,
        })),
      };
    });

    res.json({
      ...data,
      environment: {
        openaiConfigured: Boolean(env.OPENAI_API_KEY),
        googleOAuthConfigured: isGoogleOAuthConfigured(),
        whatsappVerifyTokenDefault: env.WHATSAPP_VERIFY_TOKEN,
      },
    });
  } catch (err) {
    next(err);
  }
});

integrationsRouter.put(
  '/whatsapp',
  validateBody(whatsappUpsertSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof whatsappUpsertSchema>;
      const accessEnc = body.accessToken ? encryptSecret(body.accessToken) : null;
      const secretEnc = body.appSecret ? encryptSecret(body.appSecret) : null;

      const channel = await withTenantContext(req.auth!.tenantId, async (client) => {
        const agentCheck = await client.query(`SELECT id FROM agents WHERE id = $1`, [body.agentId]);
        if (!agentCheck.rows[0]) {
          throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
        }

        const result = await client.query(
          `INSERT INTO whatsapp_channels (
             tenant_id, agent_id, phone_number_id, display_phone_number, business_account_id,
             verify_token, access_token_encrypted, app_secret_encrypted, sandbox_mode, is_active
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT (phone_number_id) DO UPDATE
           SET agent_id = EXCLUDED.agent_id,
               display_phone_number = EXCLUDED.display_phone_number,
               business_account_id = EXCLUDED.business_account_id,
               verify_token = EXCLUDED.verify_token,
               access_token_encrypted = COALESCE(EXCLUDED.access_token_encrypted, whatsapp_channels.access_token_encrypted),
               app_secret_encrypted = COALESCE(EXCLUDED.app_secret_encrypted, whatsapp_channels.app_secret_encrypted),
               sandbox_mode = EXCLUDED.sandbox_mode,
               is_active = EXCLUDED.is_active
           WHERE whatsapp_channels.tenant_id = $1
           RETURNING id, agent_id, phone_number_id, display_phone_number, business_account_id, verify_token, sandbox_mode, is_active, updated_at`,
          [
            req.auth!.tenantId,
            body.agentId,
            body.phoneNumberId.trim(),
            body.displayPhoneNumber.trim(),
            body.businessAccountId.trim(),
            body.verifyToken.trim(),
            accessEnc,
            secretEnc,
            body.sandboxMode,
            body.isActive,
          ]
        );
        if (!result.rows[0]) {
          throw new AppError(409, 'PHONE_NUMBER_IN_USE', 'This WhatsApp phone_number_id belongs to another workspace');
        }
        return result.rows[0];
      });

      res.json({ channel });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.get('/google/auth-url', (req: Request, res: Response, next: NextFunction) => {
  try {
    const agentId = z.string().uuid().parse(req.query.agentId);
    const authUrl = buildGoogleAuthUrl(req.auth!.tenantId, agentId);
    res.json({ authUrl });
  } catch (err) {
    next(err);
  }
});

integrationsRouter.put(
  '/google/sandbox',
  validateBody(googleSandboxSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof googleSandboxSchema>;
      const connection = await upsertSandboxCalendarConnection(req.auth!.tenantId, body.agentId, {
        calendarId: body.calendarId,
        accountEmail: body.accountEmail,
        sandboxMode: body.sandboxMode,
        isActive: body.isActive,
      });
      res.json({ connection });
    } catch (err) {
      next(err);
    }
  }
);

integrationsRouter.post(
  '/google/sync',
  validateBody(googleSyncSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof googleSyncSchema>;
      const result = await syncIncrementalFromGoogle(req.auth!.tenantId, body.agentId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);
