'use client';

import { useEffect, useRef, useState } from 'react';
import { API_BASE_URL } from '@/lib/api';
import { RealtimeEvent } from '@/lib/types';

export function useRealtimeEvents(
  token: string | null,
  onEvent?: (event: RealtimeEvent) => void
): { connected: boolean; lastEventAt: string | null } {
  const [connected, setConnected] = useState(false);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const handlerRef = useRef(onEvent);

  useEffect(() => {
    handlerRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (!token) {
      setConnected(false);
      return;
    }

    const url = `${API_BASE_URL}/api/events/stream?token=${encodeURIComponent(token)}`;
    const source = new EventSource(url, { withCredentials: true });

    const eventTypes: Array<RealtimeEvent['type']> = [
      'system.connected',
      'agent.status',
      'booking.created',
      'booking.updated',
      'log.created',
    ];

    const listener = (rawEvent: MessageEvent) => {
      try {
        const parsed = JSON.parse(rawEvent.data) as RealtimeEvent;
        if (parsed.type === 'system.connected') {
          setConnected(true);
        }
        setLastEventAt(parsed.timestamp || new Date().toISOString());
        handlerRef.current?.(parsed);
      } catch {
        // Ignore malformed event payload
      }
    };

    source.onopen = () => setConnected(true);
    source.onerror = () => setConnected(false);

    for (const type of eventTypes) {
      source.addEventListener(type, listener as EventListener);
    }

    return () => {
      for (const type of eventTypes) {
        source.removeEventListener(type, listener as EventListener);
      }
      source.close();
      setConnected(false);
    };
  }, [token]);

  return { connected, lastEventAt };
}
