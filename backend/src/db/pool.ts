import { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { env } from '../config/env';

const uuidSchema = z.string().uuid();

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on('error', (err) => {
  console.error('[db] Unexpected idle client error:', err.message);
});

/**
 * Executes a callback inside a PostgreSQL transaction scoped to a single tenant.
 * Switches to the non-superuser `app_user` role and sets `app.current_tenant_id`
 * so PostgreSQL Row-Level Security policies are strictly enforced on every statement.
 */
export async function withTenantContext<T>(
  tenantId: string,
  fn: (client: PoolClient) => Promise<T>
): Promise<T> {
  const validTenantId = uuidSchema.parse(tenantId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.current_tenant_id', $1, true)`, [validTenantId]);
    await client.query('SET LOCAL ROLE app_user');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Ignore rollback failure when connection is already broken
    }
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Executes a callback using a pooled connection without setting a tenant context.
 * Reserved strictly for healthchecks, migrations, and SECURITY DEFINER lookup functions.
 */
export async function withSystemClient<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

export async function closePool(): Promise<void> {
  await pool.end();
}
