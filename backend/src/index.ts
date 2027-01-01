import http from 'http';
import { URL } from 'url';
import WebSocket, { WebSocketServer } from 'ws';
import { createApp } from './app';
import { env } from './config/env';
import { runMigrations } from './db/migrate';
import { closePool } from './db/pool';
import { verifyAuthToken } from './services/authService';
import {
  registerWsClient,
  startRealtimeService,
  stopRealtimeService,
} from './services/realtimeService';

async function bootstrap(): Promise<void> {
  await runMigrations();
  await startRealtimeService();

  const app = createApp();
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    try {
      const parsedUrl = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      if (parsedUrl.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const token =
        parsedUrl.searchParams.get('token') ??
        (request.headers.authorization?.startsWith('Bearer ')
          ? request.headers.authorization.slice(7).trim()
          : '');

      if (!token) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }

      const auth = verifyAuthToken(token);
      wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
        const unregister = registerWsClient(auth.tenantId, ws);
        ws.on('close', unregister);
        ws.on('error', unregister);
      });
    } catch {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
    }
  });

  server.listen(env.PORT, () => {
    console.log(`[server] AI Agent Platform backend listening on http://localhost:${env.PORT}`);
  });

  const shutdown = async (signal: string) => {
    console.log(`[server] Received ${signal}, shutting down gracefully...`);
    server.close();
    wss.close();
    await stopRealtimeService();
    await closePool();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

bootstrap().catch(async (err) => {
  console.error('[server] Fatal startup error:', err);
  await closePool();
  process.exit(1);
});
