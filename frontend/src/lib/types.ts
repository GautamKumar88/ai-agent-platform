export type AgentStatus =
  | 'idle'
  | 'receiving'
  | 'thinking'
  | 'tool_calling'
  | 'syncing_calendar'
  | 'error';

export type BookingStatus =
  | 'pending'
  | 'confirmed'
  | 'cancelled'
  | 'completed'
  | 'no_show';

export type CalendarSyncStatus = 'pending' | 'synced' | 'failed' | 'skipped';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface AuthUser {
  userId: string;
  tenantId: string;
  email: string;
  fullName: string;
  role: 'owner' | 'admin' | 'member';
  tenantName: string;
  tenantSlug: string;
}

export interface Agent {
  id: string;
  tenant_id: string;
  name: string;
  description: string;
  system_prompt: string;
  llm_provider: 'openai' | 'openai_compatible' | 'sandbox';
  llm_model: string;
  temperature: number;
  timezone: string;
  slot_duration_minutes: number;
  buffer_minutes: number;
  working_hours: Record<string, { start: string; end: string } | undefined>;
  status: AgentStatus;
  last_error: string | null;
  last_activity_at: string | null;
  is_active: boolean;
  active_bookings_count?: number;
  whatsapp_connected?: boolean;
  calendar_connected?: boolean;
  created_at: string;
  updated_at: string;
}

export interface Booking {
  id: string;
  tenant_id: string;
  agent_id: string;
  agent_name?: string;
  customer_name: string;
  customer_phone: string;
  customer_email: string | null;
  title: string;
  notes: string;
  start_time: string;
  end_time: string;
  status: BookingStatus;
  source: 'whatsapp_ai' | 'dashboard' | 'api' | 'google_calendar';
  google_event_id: string | null;
  google_calendar_id: string | null;
  calendar_sync_status: CalendarSyncStatus;
  calendar_sync_error: string | null;
  created_at: string;
}

export interface AgentLog {
  id: string;
  tenant_id: string;
  agent_id: string | null;
  agent_name?: string | null;
  conversation_id: string | null;
  booking_id: string | null;
  event_type: string;
  level: LogLevel;
  message: string;
  metadata: Record<string, unknown>;
  model: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  latency_ms: number | null;
  created_at: string;
}

export interface DashboardStats {
  totalLogs24h: number;
  errorCount24h: number;
  avgLatencyMs: number;
  totalTokens24h: number;
  confirmedBookings: number;
  calendarSyncedBookings: number;
  whatsappBookings: number;
  activeAgents: number;
}

export interface WhatsAppChannel {
  id: string;
  agentId: string;
  agentName: string;
  phoneNumberId: string;
  displayPhoneNumber: string;
  businessAccountId: string;
  verifyToken: string;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  sandboxMode: boolean;
  isActive: boolean;
  updatedAt: string;
}

export interface CalendarConnection {
  id: string;
  agentId: string;
  agentName: string;
  provider: string;
  calendarId: string;
  accountEmail: string | null;
  sandboxMode: boolean;
  isActive: boolean;
  lastSyncedAt: string | null;
}

export interface RealtimeEvent {
  type: 'booking.created' | 'booking.updated' | 'log.created' | 'agent.status' | 'system.connected';
  tenantId: string;
  payload: Record<string, unknown>;
  timestamp?: string;
}
