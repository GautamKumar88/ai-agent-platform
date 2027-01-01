import { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { validateBody, validateQuery } from '../middleware/validate';
import {
  createBooking,
  getAvailableSlots,
  getBookingById,
  listBookings,
  updateBooking,
} from '../services/bookingService';
import { syncBookingToCalendar } from '../services/googleCalendarService';

export const bookingsRouter = Router();
bookingsRouter.use(requireAuth);

const listQuerySchema = z.object({
  agentId: z.string().uuid().optional(),
  status: z.enum(['pending', 'confirmed', 'cancelled', 'completed', 'no_show']).optional(),
  customerPhone: z.string().max(50).optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const availabilityQuerySchema = z.object({
  agentId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  days: z.coerce.number().int().min(1).max(7).optional().default(1),
});

const createBookingSchema = z.object({
  agentId: z.string().uuid(),
  customerName: z.string().min(1).max(160),
  customerPhone: z.string().max(60).optional().default(''),
  customerEmail: z.string().email().max(255).nullable().optional(),
  title: z.string().min(1).max(200),
  notes: z.string().max(2000).optional().default(''),
  startTime: z.string().min(1),
  endTime: z.string().optional(),
  source: z.enum(['whatsapp_ai', 'dashboard', 'api', 'google_calendar']).optional().default('dashboard'),
  idempotencyKey: z.string().max(120).optional(),
});

const updateBookingSchema = z.object({
  status: z.enum(['pending', 'confirmed', 'cancelled', 'completed', 'no_show']).optional(),
  startTime: z.string().optional(),
  endTime: z.string().optional(),
  title: z.string().min(1).max(200).optional(),
  notes: z.string().max(2000).optional(),
});

bookingsRouter.get(
  '/',
  validateQuery(listQuerySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as unknown as z.infer<typeof listQuerySchema>;
      const result = await listBookings(req.auth!.tenantId, q);
      res.json(result);
    } catch (err) {
      next(err);
    }
  }
);

bookingsRouter.get(
  '/availability',
  validateQuery(availabilityQuerySchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const q = req.query as unknown as z.infer<typeof availabilityQuerySchema>;
      const availability = await getAvailableSlots(
        req.auth!.tenantId,
        q.agentId,
        q.date,
        q.days
      );
      res.json(availability);
    } catch (err) {
      next(err);
    }
  }
);

bookingsRouter.post(
  '/',
  validateBody(createBookingSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const booking = await createBooking(req.auth!.tenantId, req.body);
      res.status(201).json({ booking });
    } catch (err) {
      next(err);
    }
  }
);

bookingsRouter.patch(
  '/:id',
  validateBody(updateBookingSchema),
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const booking = await updateBooking(req.auth!.tenantId, req.params.id, req.body);
      res.json({ booking });
    } catch (err) {
      next(err);
    }
  }
);

bookingsRouter.delete('/:id', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const booking = await updateBooking(req.auth!.tenantId, req.params.id, {
      status: 'cancelled',
    });
    res.json({ booking });
  } catch (err) {
    next(err);
  }
});

bookingsRouter.post('/:id/sync', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const existing = await getBookingById(req.auth!.tenantId, req.params.id);
    const synced = await syncBookingToCalendar(req.auth!.tenantId, existing);
    res.json({ booking: synced });
  } catch (err) {
    next(err);
  }
});
