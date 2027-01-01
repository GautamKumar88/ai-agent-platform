import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

interface PgLikeError {
  code?: string;
  constraint?: string;
  detail?: string;
  message?: string;
}

export function isPgErrorCode(err: unknown, code: string): boolean {
  return typeof err === 'object' && err !== null && (err as PgLikeError).code === code;
}

export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (err instanceof AppError) {
    res.status(err.statusCode).json({
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof ZodError) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed',
        details: err.flatten(),
      },
    });
    return;
  }

  const pgErr = err as PgLikeError;

  // PostgreSQL 23P01: exclusion_violation (double-booking prevention)
  if (pgErr?.code === '23P01') {
    res.status(409).json({
      error: {
        code: 'SLOT_CONFLICT',
        message: 'The requested time slot overlaps an existing active booking for this agent.',
        details: { constraint: pgErr.constraint ?? 'bookings_no_double_booking' },
      },
    });
    return;
  }

  // PostgreSQL 23505: unique_violation
  if (pgErr?.code === '23505') {
    res.status(409).json({
      error: {
        code: 'DUPLICATE_RESOURCE',
        message: 'A record with this unique identifier already exists.',
        details: { constraint: pgErr.constraint },
      },
    });
    return;
  }

  // PostgreSQL 23503: foreign_key_violation
  if (pgErr?.code === '23503') {
    res.status(400).json({
      error: {
        code: 'INVALID_REFERENCE',
        message: 'Referenced resource does not exist or belongs to another workspace.',
      },
    });
    return;
  }

  // PostgreSQL 42501: insufficient_privilege (e.g. RLS violation)
  if (pgErr?.code === '42501') {
    res.status(403).json({
      error: {
        code: 'FORBIDDEN',
        message: 'Access denied by row-level security policy.',
      },
    });
    return;
  }

  console.error('[errorHandler] Unhandled error:', err);
  res.status(500).json({
    error: {
      code: 'INTERNAL_SERVER_ERROR',
      message: 'An unexpected error occurred.',
    },
  });
}
