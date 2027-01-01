import { NextFunction, Request, Response } from 'express';
import { AppError } from './errorHandler';
import { verifyAuthToken } from '../services/authService';
import { AuthContext } from '../types';

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
      rawBody?: Buffer;
    }
  }
}

function extractCookieToken(cookieHeader: string | undefined): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === 'auth_token') {
      return decodeURIComponent(rest.join('='));
    }
  }
  return null;
}

export function extractTokenFromRequest(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }

  const cookieToken = extractCookieToken(req.headers.cookie);
  if (cookieToken) {
    return cookieToken;
  }

  // EventSource cannot attach custom Authorization headers in browsers
  if (req.baseUrl === '/api/events' && typeof req.query.token === 'string') {
    return req.query.token;
  }

  return null;
}

export function requireAuth(req: Request, _res: Response, next: NextFunction): void {
  try {
    const token = extractTokenFromRequest(req);
    if (!token) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication token is required');
    }
    req.auth = verifyAuthToken(token);
    next();
  } catch (err) {
    next(err);
  }
}
