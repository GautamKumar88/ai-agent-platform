import { Request, Response, Router } from 'express';
import { requireAuth } from '../middleware/auth';
import { registerSseClient } from '../services/realtimeService';

export const realtimeRouter = Router();

realtimeRouter.get('/stream', requireAuth, (req: Request, res: Response) => {
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const unregister = registerSseClient(req.auth!.tenantId, res);

  req.on('close', () => {
    unregister();
    res.end();
  });
});
