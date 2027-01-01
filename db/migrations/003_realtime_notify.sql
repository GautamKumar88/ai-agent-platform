-- ============================================================================
-- Migration 003: Real-Time PostgreSQL LISTEN/NOTIFY Triggers
-- ============================================================================

CREATE OR REPLACE FUNCTION notify_booking_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify(
    'platform_events',
    json_build_object(
      'type', CASE WHEN TG_OP = 'INSERT' THEN 'booking.created' ELSE 'booking.updated' END,
      'tenantId', NEW.tenant_id,
      'payload', json_build_object(
        'id', NEW.id,
        'agentId', NEW.agent_id,
        'customerName', NEW.customer_name,
        'title', NEW.title,
        'startTime', NEW.start_time,
        'endTime', NEW.end_time,
        'status', NEW.status,
        'source', NEW.source,
        'calendarSyncStatus', NEW.calendar_sync_status
      )
    )::text
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_booking_change ON bookings;
CREATE TRIGGER trg_notify_booking_change
  AFTER INSERT OR UPDATE ON bookings
  FOR EACH ROW EXECUTE FUNCTION notify_booking_change();

CREATE OR REPLACE FUNCTION notify_agent_log_insert()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM pg_notify(
    'platform_events',
    json_build_object(
      'type', 'log.created',
      'tenantId', NEW.tenant_id,
      'payload', json_build_object(
        'id', NEW.id,
        'agentId', NEW.agent_id,
        'bookingId', NEW.booking_id,
        'eventType', NEW.event_type,
        'level', NEW.level,
        'message', LEFT(NEW.message, 280),
        'model', NEW.model,
        'latencyMs', NEW.latency_ms,
        'createdAt', NEW.created_at
      )
    )::text
  );
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_agent_log_insert ON agent_logs;
CREATE TRIGGER trg_notify_agent_log_insert
  AFTER INSERT ON agent_logs
  FOR EACH ROW EXECUTE FUNCTION notify_agent_log_insert();

CREATE OR REPLACE FUNCTION notify_agent_status_change()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF (OLD.status IS DISTINCT FROM NEW.status) OR (OLD.last_error IS DISTINCT FROM NEW.last_error) THEN
    PERFORM pg_notify(
      'platform_events',
      json_build_object(
        'type', 'agent.status',
        'tenantId', NEW.tenant_id,
        'payload', json_build_object(
          'agentId', NEW.id,
          'name', NEW.name,
          'status', NEW.status,
          'lastError', NEW.last_error,
          'lastActivityAt', NEW.last_activity_at
        )
      )::text
    );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_notify_agent_status_change ON agents;
CREATE TRIGGER trg_notify_agent_status_change
  AFTER UPDATE ON agents
  FOR EACH ROW EXECUTE FUNCTION notify_agent_status_change();
