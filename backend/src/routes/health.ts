import { NextFunction, Request, Response, Router } from 'express';
import { env } from '../config/env';
import { withSystemClient } from '../db/pool';

export const healthRouter = Router();

healthRouter.get('/', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    await withSystemClient((client) => client.query('SELECT 1'));
    res.json({
      status: 'ok',
      timestamp: new Date().toISOString(),
      database: 'connected',
      integrations: {
        openaiConfigured: Boolean(env.OPENAI_API_KEY),
        googleOAuthConfigured: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
        whatsappAppSecretConfigured: Boolean(env.WHATSAPP_APP_SECRET),
      },
    });
  } catch (err) {
    next(err);
  }
});
