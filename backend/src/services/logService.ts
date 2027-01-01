import { PoolClient } from 'pg';
import { withTenantContext } from '../db/pool';
import { AgentLogRecord, LogLevel } from '../types';

export interface CreateLogInput {
  agentId?: string | null;
  conversationId?: string | null;
  bookingId?: string | null;
  eventType: string;
  level?: LogLevel;
  message: string;
  metadata?: Record<string, unknown>;
  model?: string | null;
  promptTokens?: number | null;
  completionTokens?: number | null;
  latencyMs?: number | null;
}

async function insertLogWithClient(
  client: PoolClient,
  tenantId: string,
  input: CreateLogInput
): Promise<AgentLogRecord> {
  const result = await client.query<AgentLogRecord>(
    `INSERT INTO agent_logs (
       tenant_id, agent_id, conversation_id, booking_id,
       event_type, level, message, metadata,
       model, prompt_tokens, completion_tokens, latency_ms
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12)
     RETURNING *`,
    [
      tenantId,
      input.agentId ?? null,
      input.conversationId ?? null,
      input.bookingId ?? null,
      input.eventType,
      input.level ?? 'info',
      input.message,
      JSON.stringify(input.metadata ?? {}),
      input.model ?? null,
      input.promptTokens ?? null,
      input.completionTokens ?? null,
      input.latencyMs ?? null,
    ]
  );
  return result.rows[0];
}

export async function recordAgentLog(
  tenantId: string,
  input: CreateLogInput,
  existingClient?: PoolClient
): Promise<AgentLogRecord> {
  if (existingClient) {
    return insertLogWithClient(existingClient, tenantId, input);
  }
  return withTenantContext(tenantId, (client) => insertLogWithClient(client, tenantId, input));
}

export interface ListLogsFilter {
  agentId?: string;
  level?: LogLevel;
  eventType?: string;
  conversationId?: string;
  search?: string;
  limit?: number;
  offset?: number;
}

export async function listAgentLogs(
  tenantId: string,
  filter: ListLogsFilter
): Promise<{ logs: AgentLogRecord[]; total: number }> {
  return withTenantContext(tenantId, async (client) => {
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (filter.agentId) {
      params.push(filter.agentId);
      conditions.push(`l.agent_id = $${params.length}`);
    }
    if (filter.level) {
      params.push(filter.level);
      conditions.push(`l.level = $${params.length}`);
    }
    if (filter.eventType) {
      params.push(filter.eventType);
      conditions.push(`l.event_type = $${params.length}`);
    }
    if (filter.conversationId) {
      params.push(filter.conversationId);
      conditions.push(`l.conversation_id = $${params.length}`);
    }
    if (filter.search) {
      params.push(`%${filter.search}%`);
      conditions.push(`(l.message ILIKE $${params.length} OR l.event_type ILIKE $${params.length})`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
    const offset = Math.max(filter.offset ?? 0, 0);

    const countResult = await client.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM agent_logs l ${whereClause}`,
      params
    );

    const dataParams = [...params, limit, offset];
    const rowsResult = await client.query<AgentLogRecord>(
      `SELECT l.*, a.name AS agent_name
       FROM agent_logs l
       LEFT JOIN agents a ON a.id = l.agent_id
       ${whereClause}
       ORDER BY l.created_at DESC
       LIMIT $${dataParams.length - 1} OFFSET $${dataParams.length}`,
      dataParams
    );

    return {
      logs: rowsResult.rows,
      total: Number(countResult.rows[0]?.total ?? 0),
    };
  });
}

export async function getLogMetrics(tenantId: string): Promise<{
  totalLogs24h: number;
  errorCount24h: number;
  avgLatencyMs: number;
  totalTokens24h: number;
}> {
  return withTenantContext(tenantId, async (client) => {
    const res = await client.query<{
      total_logs: string;
      error_count: string;
      avg_latency: string | null;
      total_tokens: string | null;
    }>(
      `SELECT
         COUNT(*)::text AS total_logs,
         COUNT(*) FILTER (WHERE level = 'error')::text AS error_count,
         ROUND(AVG(latency_ms))::text AS avg_latency,
         COALESCE(SUM(COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0)), 0)::text AS total_tokens
       FROM agent_logs
       WHERE created_at >= NOW() - INTERVAL '24 hours'`
    );
    const row = res.rows[0];
    return {
      totalLogs24h: Number(row?.total_logs ?? 0),
      errorCount24h: Number(row?.error_count ?? 0),
      avgLatencyMs: Number(row?.avg_latency ?? 0),
      totalTokens24h: Number(row?.total_tokens ?? 0),
    };
  });
}
