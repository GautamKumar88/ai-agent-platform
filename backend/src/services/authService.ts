import jwt, { SignOptions } from 'jsonwebtoken';
import crypto from 'crypto';
import { env } from '../config/env';
import { withSystemClient, withTenantContext } from '../db/pool';
import { AppError, isPgErrorCode } from '../middleware/errorHandler';
import { AuthContext } from '../types';
import { hashPassword, verifyPassword } from '../utils/crypto';

interface JwtPayload {
  sub: string;
  tenantId: string;
  email: string;
  fullName: string;
  role: 'owner' | 'admin' | 'member';
  tenantName: string;
  tenantSlug: string;
}

function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `${base || 'workspace'}-${crypto.randomBytes(2).toString('hex')}`;
}

export function signAuthToken(ctx: AuthContext): string {
  const payload: JwtPayload = {
    sub: ctx.userId,
    tenantId: ctx.tenantId,
    email: ctx.email,
    fullName: ctx.fullName,
    role: ctx.role,
    tenantName: ctx.tenantName,
    tenantSlug: ctx.tenantSlug,
  };
  return jwt.sign(payload, env.JWT_SECRET, {
    expiresIn: env.JWT_EXPIRES_IN as SignOptions['expiresIn'],
  });
}

export function verifyAuthToken(token: string): AuthContext {
  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as JwtPayload;
    if (!decoded.sub || !decoded.tenantId) {
      throw new AppError(401, 'INVALID_TOKEN', 'Authentication token is malformed');
    }
    return {
      userId: decoded.sub,
      tenantId: decoded.tenantId,
      email: decoded.email,
      fullName: decoded.fullName,
      role: decoded.role,
      tenantName: decoded.tenantName,
      tenantSlug: decoded.tenantSlug,
    };
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(401, 'UNAUTHORIZED', 'Invalid or expired authentication token');
  }
}

export async function registerTenantAndOwner(input: {
  tenantName: string;
  email: string;
  password: string;
  fullName: string;
}): Promise<{ token: string; user: AuthContext }> {
  const passwordHash = hashPassword(input.password);
  const slug = slugify(input.tenantName);

  try {
    const row = await withSystemClient(async (client) => {
      const result = await client.query<{
        user_id: string;
        tenant_id: string;
        email: string;
        full_name: string;
        role: 'owner' | 'admin' | 'member';
        tenant_name: string;
        tenant_slug: string;
      }>(
        `SELECT * FROM auth_create_tenant_and_owner($1, $2, $3, $4, $5)`,
        [input.tenantName.trim(), slug, input.email.trim().toLowerCase(), passwordHash, input.fullName.trim()]
      );
      return result.rows[0];
    });

    if (!row) {
      throw new AppError(500, 'REGISTRATION_FAILED', 'Unable to create workspace');
    }

    const user: AuthContext = {
      userId: row.user_id,
      tenantId: row.tenant_id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      tenantName: row.tenant_name,
      tenantSlug: row.tenant_slug,
    };

    const token = signAuthToken(user);
    return { token, user };
  } catch (err) {
    if (isPgErrorCode(err, '23505')) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }
    throw err;
  }
}

export async function loginUser(input: {
  email: string;
  password: string;
}): Promise<{ token: string; user: AuthContext }> {
  const row = await withSystemClient(async (client) => {
    const result = await client.query<{
      id: string;
      tenant_id: string;
      email: string;
      password_hash: string;
      full_name: string;
      role: 'owner' | 'admin' | 'member';
      tenant_name: string;
      tenant_slug: string;
    }>(`SELECT * FROM auth_lookup_user_by_email($1)`, [input.email.trim().toLowerCase()]);
    return result.rows[0];
  });

  if (!row || !verifyPassword(input.password, row.password_hash)) {
    throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const user: AuthContext = {
    userId: row.id,
    tenantId: row.tenant_id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    tenantName: row.tenant_name,
    tenantSlug: row.tenant_slug,
  };

  const token = signAuthToken(user);
  return { token, user };
}

export async function getCurrentUserProfile(auth: AuthContext): Promise<AuthContext> {
  return withTenantContext(auth.tenantId, async (client) => {
    const result = await client.query<{
      id: string;
      tenant_id: string;
      email: string;
      full_name: string;
      role: 'owner' | 'admin' | 'member';
      tenant_name: string;
      tenant_slug: string;
    }>(
      `SELECT u.id, u.tenant_id, u.email, u.full_name, u.role, t.name AS tenant_name, t.slug AS tenant_slug
       FROM users u
       INNER JOIN tenants t ON t.id = u.tenant_id
       WHERE u.id = $1`,
      [auth.userId]
    );

    const row = result.rows[0];
    if (!row) {
      throw new AppError(401, 'USER_NOT_FOUND', 'Authenticated user no longer exists');
    }

    return {
      userId: row.id,
      tenantId: row.tenant_id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      tenantName: row.tenant_name,
      tenantSlug: row.tenant_slug,
    };
  });
}
