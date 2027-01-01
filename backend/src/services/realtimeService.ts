import { Response } from 'express';
import { Client } from 'pg';
import WebSocket from 'ws';
import { env } from '../config/env';
import { RealtimeEvent } from '../types';

const sseClientsByTenant = new Map<string, Set<Response>>();
const wsClientsByTenant = new Map<string, Set<WebSocket>>();

let pgListener: Client | null = null;
let reconnectTimer: NodeJS.Timeout | null = null;
let heartbeatTimer: NodeJS.Timeout | null = null;
let shuttingDown = false;

export function registerSseClient(tenantId: string, res: Response): () => void {
  let set = sseClientsByTenant.get(tenantId);
  if (!set) {
    set = new Set();
    sseClientsByTenant.set(tenantId, set);
  }
  set.add(res);

  sendSseFrame(res, {
    type: 'system.connected',
    tenantId,
    payload: { transport: 'sse', connectedAt: new Date().toISOString() },
    timestamp: new Date().toISOString(),
  });

  return () => {
    set?.delete(res);
    if (set && set.size === 0) {
      sseClientsByTenant.delete(tenantId);
    }
  };
}

export function registerWsClient(tenantId: string, ws: WebSocket): () => void {
  let set = wsClientsByTenant.get(tenantId);
  if (!set) {
    set = new Set();
    wsClientsByTenant.set(tenantId, set);
  }
  set.add(ws);

  if (ws.readyState === WebSocket.OPEN) {
    ws.send(
      JSON.stringify({
        type: 'system.connected',
        tenantId,
        payload: { transport: 'ws', connectedAt: new Date().toISOString() },
        timestamp: new Date().toISOString(),
      })
    );
  }

  return () => {
    set?.delete(ws);
    if (set && set.size === 0) {
      wsClientsByTenant.delete(tenantId);
    }
  };
}

function sendSseFrame(res: Response, event: RealtimeEvent): void {
  if (res.writableEnded) return;
  res.write(`event: ${event.type}\n`);
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

export function broadcastToTenant(event: RealtimeEvent): void {
  const enriched: RealtimeEvent = {
    ...event,
    timestamp: event.timestamp ?? new Date().toISOString(),
  };

  const sseClients = sseClientsByTenant.get(event.tenantId);
  if (sseClients) {
    for (const res of sseClients) {
      try {
        sendSseFrame(res, enriched);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  const wsClients = wsClientsByTenant.get(event.tenantId);
  if (wsClients) {
    const serialized = JSON.stringify(enriched);
    for (const ws of wsClients) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(serialized);
        } catch {
          wsClients.delete(ws);
        }
      }
    }
  }
}

async function connectPgListener(): Promise<void> {
  if (shuttingDown) return;

  const client = new Client({ connectionString: env.DATABASE_URL });
  pgListener = client;

  client.on('notification', (msg) => {
    if (msg.channel !== 'platform_events' || !msg.payload) return;
    try {
      const parsed = JSON.parse(msg.payload) as RealtimeEvent;
      if (parsed.tenantId && parsed.type) {
        broadcastToTenant(parsed);
      }
    } catch (err) {
      console.error('[realtime] Failed to parse PG notification:', err);
    }
  });

  client.on('error', (err) => {
    console.error('[realtime] PG listener error:', err.message);
    scheduleReconnect();
  });

  client.on('end', () => {
    if (!shuttingDown) {
      console.warn('[realtime] PG listener disconnected, reconnecting...');
      scheduleReconnect();
    }
  });

  try {
    await client.connect();
    await client.query('LISTEN platform_events');
    console.log('[realtime] Listening on PostgreSQL channel: platform_events');
  } catch (err) {
    console.error('[realtime] Failed to start PG listener:', (err as Error).message);
    scheduleReconnect();
  }
}

function scheduleReconnect(): void {
  if (shuttingDown || reconnectTimer) return;
  if (pgListener) {
    pgListener.removeAllListeners();
    pgListener.end().catch(() => undefined);
    pgListener = null;
  }
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectPgListener();
  }, 3000);
}

export async function startRealtimeService(): Promise<void> {
  shuttingDown = false;
  await connectPgListener();

  if (!heartbeatTimer) {
    heartbeatTimer = setInterval(() => {
      for (const clients of sseClientsByTenant.values()) {
        for (const res of clients) {
          if (!res.writableEnded) {
            res.write(`: heartbeat ${Date.now()}\n\n`);
          }
        }
      }
      for (const clients of wsClientsByTenant.values()) {
        for (const ws of clients) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.ping();
          }
        }
      }
    }, 25_000);
  }
}

export async function stopRealtimeService(): Promise<void> {
  shuttingDown = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (pgListener) {
    await pgListener.end().catch(() => undefined);
    pgListener = null;
  }
  for (const clients of sseClientsByTenant.values()) {
    for (const res of clients) {
      res.end();
    }
  }
  sseClientsByTenant.clear();
  for (const clients of wsClientsByTenant.values()) {
    for (const ws of clients) {
      ws.close();
    }
  }
  wsClientsByTenant.clear();
}
