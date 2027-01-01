import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { withTenantContext } from '../db/pool';
import { requireAuth } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { validateBody } from '../middleware/validate';
import { processIncomingMessage } from '../services/llmOrchestratorService';
import { AgentRecord } from '../types';

export const agentsRouter = Router();
agentsRouter.use(requireAuth);

const dayHoursSchema = z.object({
  start: z.string().regex(/^\d{2}:\d{2}$/),
  end: z.string().regex(/^\d{2}:\d{2}$/),
});

const workingHoursSchema = z.object({
  sun: dayHoursSchema.optional(),
  mon: dayHoursSchema.optional(),
  tue: dayHoursSchema.optional(),
  wed: dayHoursSchema.optional(),
  thu: dayHoursSchema.optional(),
  fri: dayHoursSchema.optional(),
  sat: dayHoursSchema.optional(),
});

const createAgentSchema = z.object({
  name: z.string().min(2).max(120),
  description: z.string().max(500).optional().default(''),
  systemPrompt: z.string().min(5).max(8000).optional(),
  llmProvider: z.enum(['openai', 'openai_compatible', 'sandbox']).optional().default('openai'),
  llmModel: z.string().min(1).max(100).optional().default('gpt-4o-mini'),
  temperature: z.coerce.number().min(0).max(2).optional().default(0.2),
  timezone: z.string().min(1).max(80).optional().default('UTC'),
  slotDurationMinutes: z.coerce.number().int().min(5).max(480).optional().default(30),
  bufferMinutes: z.coerce.number().int().min(0).max(120).optional().default(0),
  workingHours: workingHoursSchema.optional(),
});

const updateAgentSchema = createAgentSchema.partial().extend({
  isActive: z.boolean().optional(),
});

const simulateSchema = z.object({
  text: z.string().min(1).max(4000),
  contactId: z.string().min(1).max(100).optional().default('+15550199999'),
  contactName: z.string().max(120).optional().default('Dashboard Simulator'),
});

agentsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const agents = await withTenantContext(req.auth!.tenantId, async (client) => {
      const result = await client.query<
        AgentRecord & {
          active_bookings_count: string;
          whatsapp_connected: boolean;
          calendar_connected: boolean;
        }
      >(
        `SELECT a.*,
                (SELECT COUNT(*)::text FROM bookings b WHERE b.agent_id = a.id AND b.status IN ('pending', 'confirmed')) AS active_bookings_count,
                EXISTS (SELECT 1 FROM whatsapp_channels wc WHERE wc.agent_id = a.id AND wc.is_active = TRUE) AS whatsapp_connected,
                EXISTS (SELECT 1 FROM calendar_connections cc WHERE cc.agent_id = a.id AND cc.is_active = TRUE) AS calendar_connected
         FROM agents a
         ORDER BY a.created_at ASC`
      );
      return result.rows.map((r) => ({
        ...r,
        temperature: Number(r.temperature),
        active_bookings_count: Number(r.active_bookings_count),
      }));
    });
    res.json({ agents });
  } catch (err) {
    next(err);
  }
});

agentsRouter.post(
  '/',
  validateBody(createAgentSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof createAgentSchema>;
      const agent = await withTenantContext(req.auth!.tenantId, async (client) => {
        const result = await client.query<AgentRecord>(
          `INSERT INTO agents (
             tenant_id, name, description, system_prompt,
             llm_provider, llm_model, temperature, timezone,
             slot_duration_minutes, buffer_minutes, working_hours
           ) VALUES (
             $1, $2, $3, COALESCE($4, 'You are an AI appointment booking assistant. Check slot availability before confirming bookings, ask for the customer name when missing, and respond concisely.'),
             $5, $6, $7, $8, $9, $10, COALESCE($11::jsonb, '{"mon":{"start":"09:00","end":"17:00"},"tue":{"start":"09:00","end":"17:00"},"wed":{"start":"09:00","end":"17:00"},"thu":{"start":"09:00","end":"17:00"},"fri":{"start":"09:00","end":"17:00"}}'::jsonb)
           )
           RETURNING *`,
          [
            req.auth!.tenantId,
            body.name,
            body.description,
            body.systemPrompt ?? null,
            body.llmProvider,
            body.llmModel,
            body.temperature,
            body.timezone,
            body.slotDurationMinutes,
            body.bufferMinutes,
            body.workingHours ? JSON.stringify(body.workingHours) : null,
          ]
        );
        return result.rows[0];
      });
      res.status(201).json({ agent });
    } catch (err) {
      next(err);
    }
  }
);

agentsRouter.patch(
  '/:id',
  validateBody(updateAgentSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const agentId = req.params.id;
      const body = req.body as z.infer<typeof updateAgentSchema>;

      const agent = await withTenantContext(req.auth!.tenantId, async (client) => {
        const existingRes = await client.query<AgentRecord>(`SELECT * FROM agents WHERE id = $1`, [
          agentId,
        ]);
        const existing = existingRes.rows[0];
        if (!existing) {
          throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
        }

        const result = await client.query<AgentRecord>(
          `UPDATE agents
           SET name = $1,
               description = $2,
               system_prompt = $3,
               llm_provider = $4,
               llm_model = $5,
               temperature = $6,
               timezone = $7,
               slot_duration_minutes = $8,
               buffer_minutes = $9,
               working_hours = $10::jsonb,
               is_active = $11
           WHERE id = $12
           RETURNING *`,
          [
            body.name ?? existing.name,
            body.description ?? existing.description,
            body.systemPrompt ?? existing.system_prompt,
            body.llmProvider ?? existing.llm_provider,
            body.llmModel ?? existing.llm_model,
            body.temperature ?? existing.temperature,
            body.timezone ?? existing.timezone,
            body.slotDurationMinutes ?? existing.slot_duration_minutes,
            body.bufferMinutes ?? existing.buffer_minutes,
            JSON.stringify(body.workingHours ?? existing.working_hours),
            body.isActive ?? existing.is_active,
            agentId,
          ]
        );
        return result.rows[0];
      });

      res.json({ agent });
    } catch (err) {
      next(err);
    }
  }
);

agentsRouter.post(
  '/:id/simulate',
  validateBody(simulateSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const body = req.body as z.infer<typeof simulateSchema>;
      const result = await processIncomingMessage({
        tenantId: req.auth!.tenantId,
        agentId: req.params.id,
        channel: 'simulator',
        contactId: body.contactId,
        contactName: body.contactName,
        text: body.text,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);
