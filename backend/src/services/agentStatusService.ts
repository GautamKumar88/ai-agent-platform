import { withTenantContext } from '../db/pool';
import { AgentStatus } from '../types';

export async function updateAgentStatus(
  tenantId: string,
  agentId: string,
  status: AgentStatus,
  lastError: string | null = null
): Promise<void> {
  await withTenantContext(tenantId, async (client) => {
    await client.query(
      `UPDATE agents
       SET status = $1,
           last_error = $2,
           last_activity_at = NOW()
       WHERE id = $3`,
      [status, lastError, agentId]
    );
  });
}
