import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { withTenantContext } from '../db/pool';
import { requireAuth } from '../middleware/auth';
import { validateQuery } from '../middleware/validate';
import { getLogMetrics, listAgentLogs } from '../services/logService';

export const logsRouter = Router();
logsRouter.use(requireAuth);

const listLogsQuerySchema = z.object({
  agentId: z.string().uuid().optional(),
  level: z.enum(['debug', 'info', 'warn', 'error']).optional(),
  eventType: z.string().max(80).optional(),
  conversationId: z.string().uuid().optional(),
  search: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

logsRouter.get(
  '/',
  validateQuery(listLogsQuerySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as unknown as z.infer<typeof listLogsQuerySchema>;
      const result = await listAgentLogs(req.auth!.tenantId, q);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

logsRouter.get('/stats', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const logMetrics = await getLogMetrics(req.auth!.tenantId);
    const bookingStats = await withTenantContext(req.auth!.tenantId, async (client) => {
      const bRes = await client.query<{
        confirmed_count: string;
        synced_count: string;
        whatsapp_count: string;
        active_agents: string;
      }>(
        `SELECT
           (SELECT COUNT(*)::text FROM bookings WHERE status IN ('pending', 'confirmed')) AS confirmed_count,
           (SELECT COUNT(*)::text FROM bookings WHERE calendar_sync_status = 'synced' AND status IN ('pending', 'confirmed')) AS synced_count,
           (SELECT COUNT(*)::text FROM bookings WHERE source = 'whatsapp_ai' AND status IN ('pending', 'confirmed')) AS whatsapp_count,
           (SELECT COUNT(*)::text FROM agents WHERE is_active = TRUE) AS active_agents`
      );
      const row = bRes.rows[0];
      return {
        confirmedBookings: Number(row?.confirmed_count ?? 0),
        calendarSyncedBookings: Number(row?.synced_count ?? 0),
        whatsappBookings: Number(row?.whatsapp_count ?? 0),
        activeAgents: Number(row?.active_agents ?? 0),
      };
    });

    res.json({
      ...logMetrics,
      ...bookingStats,
    });
  } catch (err) {
    next(err);
  }
});
