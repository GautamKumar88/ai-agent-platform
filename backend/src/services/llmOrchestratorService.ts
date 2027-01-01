import { env } from '../config/env';
import { withTenantContext } from '../db/pool';
import { AppError } from '../middleware/errorHandler';
import { AgentRecord, BookingSource } from '../types';
import { updateAgentStatus } from './agentStatusService';
import { createBooking, getAvailableSlots, listBookings, updateBooking } from './bookingService';
import { recordAgentLog } from './logService';

interface LlmToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: LlmToolCall[];
  tool_call_id?: string;
}

interface OpenAiChatResponse {
  model?: string;
  choices?: Array<{
    message?: {
      role: 'assistant';
      content: string | null;
      tool_calls?: LlmToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

export interface OrchestratorResult {
  conversationId: string;
  reply: string;
  model: string;
  toolCallsExecuted: Array<{ name: string; args: unknown; result: unknown }>;
  latencyMs: number;
}

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'check_availability',
      description:
        'Check available appointment time slots for a date (YYYY-MM-DD) and optional number of days (1-7).',
      parameters: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'Date in YYYY-MM-DD format' },
          days: { type: 'integer', minimum: 1, maximum: 7, default: 1 },
        },
        required: ['date'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_booking',
      description:
        'Create a confirmed appointment booking. Uses database double-booking prevention and syncs to Google Calendar.',
      parameters: {
        type: 'object',
        properties: {
          customer_name: { type: 'string' },
          customer_phone: { type: 'string' },
          customer_email: { type: 'string' },
          title: { type: 'string', description: 'Appointment topic or service' },
          start_time: { type: 'string', description: 'ISO-8601 start timestamp' },
          end_time: { type: 'string', description: 'Optional ISO-8601 end timestamp' },
          notes: { type: 'string' },
        },
        required: ['customer_name', 'title', 'start_time'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_customer_bookings',
      description: 'List upcoming or existing bookings for the current customer phone number.',
      parameters: {
        type: 'object',
        properties: {
          customer_phone: { type: 'string' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'cancel_booking',
      description: 'Cancel an existing booking by its UUID.',
      parameters: {
        type: 'object',
        properties: {
          booking_id: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['booking_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'escalate_to_human',
      description: 'Escalate the conversation to a human operator when requested or stuck.',
      parameters: {
        type: 'object',
        properties: {
          reason: { type: 'string' },
        },
        required: ['reason'],
      },
    },
  },
];

async function getOrCreateConversation(
  tenantId: string,
  agentId: string,
  channel: 'whatsapp' | 'simulator' | 'api',
  externalContactId: string,
  contactName: string
): Promise<string> {
  return withTenantContext(tenantId, async (client) => {
    const res = await client.query<{ id: string }>(
      `INSERT INTO conversations (tenant_id, agent_id, channel, external_contact_id, contact_name, last_message_at)
       VALUES ($1, $2, $3, $4, $5, NOW())
       ON CONFLICT (tenant_id, agent_id, channel, external_contact_id) DO UPDATE
       SET contact_name = CASE WHEN EXCLUDED.contact_name <> '' THEN EXCLUDED.contact_name ELSE conversations.contact_name END,
           last_message_at = NOW()
       RETURNING id`,
      [tenantId, agentId, channel, externalContactId, contactName]
    );
    return res.rows[0].id;
  });
}

async function appendConversationMessage(
  tenantId: string,
  conversationId: string,
  msg: {
    role: 'system' | 'user' | 'assistant' | 'tool';
    content: string;
    toolCalls?: unknown;
    toolCallId?: string;
    externalMessageId?: string;
  }
): Promise<void> {
  await withTenantContext(tenantId, async (client) => {
    await client.query(
      `INSERT INTO conversation_messages (
         tenant_id, conversation_id, role, content, tool_calls, tool_call_id, external_message_id
       ) VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
      [
        tenantId,
        conversationId,
        msg.role,
        msg.content,
        msg.toolCalls ? JSON.stringify(msg.toolCalls) : null,
        msg.toolCallId ?? null,
        msg.externalMessageId ?? null,
      ]
    );
  });
}

async function getRecentMessages(tenantId: string, conversationId: string): Promise<ChatMessage[]> {
  return withTenantContext(tenantId, async (client) => {
    const res = await client.query<{
      role: 'system' | 'user' | 'assistant' | 'tool';
      content: string;
      tool_calls: LlmToolCall[] | null;
      tool_call_id: string | null;
    }>(
      `SELECT role, content, tool_calls, tool_call_id
       FROM (
         SELECT role, content, tool_calls, tool_call_id, created_at
         FROM conversation_messages
         WHERE conversation_id = $1
         ORDER BY created_at DESC
         LIMIT 20
       ) sub
       ORDER BY created_at ASC`,
      [conversationId]
    );

    return res.rows.map((r) => ({
      role: r.role,
      content: r.content,
      ...(r.tool_calls ? { tool_calls: r.tool_calls } : {}),
      ...(r.tool_call_id ? { tool_call_id: r.tool_call_id } : {}),
    }));
  });
}

async function executeAgentTool(
  tenantId: string,
  agent: AgentRecord,
  conversationId: string,
  contactPhone: string,
  contactName: string,
  bookingSource: BookingSource,
  toolName: string,
  rawArgs: Record<string, unknown>
): Promise<Record<string, unknown>> {
  await updateAgentStatus(tenantId, agent.id, 'tool_calling');
  await recordAgentLog(tenantId, {
    agentId: agent.id,
    conversationId,
    eventType: 'tool_call',
    level: 'info',
    message: `Executing tool: ${toolName}`,
    metadata: { toolName, args: rawArgs },
  });

  let result: Record<string, unknown>;

  try {
    switch (toolName) {
      case 'check_availability': {
        const date =
          typeof rawArgs.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawArgs.date)
            ? rawArgs.date
            : new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
        const days = typeof rawArgs.days === 'number' ? rawArgs.days : 1;
        const availability = await getAvailableSlots(tenantId, agent.id, date, days);
        result = {
          date,
          timezone: availability.timezone,
          slot_duration_minutes: availability.slotDurationMinutes,
          available_slots: availability.slots.slice(0, 12),
          total_open_slots: availability.slots.length,
        };
        break;
      }

      case 'create_booking': {
        const startTime = String(rawArgs.start_time ?? '');
        const customerName = String(rawArgs.customer_name || contactName || 'WhatsApp Guest');
        const title = String(rawArgs.title || 'AI Scheduled Appointment');
        try {
          const booking = await createBooking(tenantId, {
            agentId: agent.id,
            conversationId,
            customerName,
            customerPhone: String(rawArgs.customer_phone || contactPhone || ''),
            customerEmail:
              typeof rawArgs.customer_email === 'string' ? rawArgs.customer_email : null,
            title,
            notes: typeof rawArgs.notes === 'string' ? rawArgs.notes : '',
            startTime,
            endTime: typeof rawArgs.end_time === 'string' ? rawArgs.end_time : undefined,
            source: bookingSource,
          });
          result = {
            booked: true,
            booking_id: booking.id,
            start_time: booking.start_time,
            end_time: booking.end_time,
            calendar_sync_status: booking.calendar_sync_status,
            google_event_id: booking.google_event_id,
          };
        } catch (err) {
          if (err instanceof AppError && (err.code === 'SLOT_CONFLICT' || err.code === 'CALENDAR_BUSY_CONFLICT')) {
            const datePart = startTime.slice(0, 10) || new Date().toISOString().slice(0, 10);
            const alternatives = await getAvailableSlots(tenantId, agent.id, datePart, 1);
            result = {
              booked: false,
              conflict: true,
              reason: err.message,
              suggested_slots: alternatives.slots.slice(0, 5),
            };
          } else {
            throw err;
          }
        }
        break;
      }

      case 'list_customer_bookings': {
        const phone = String(rawArgs.customer_phone || contactPhone || '');
        const { bookings } = await listBookings(tenantId, {
          agentId: agent.id,
          customerPhone: phone || undefined,
          limit: 10,
        });
        result = {
          bookings: bookings.map((b) => ({
            id: b.id,
            title: b.title,
            status: b.status,
            start_time: b.start_time,
            end_time: b.end_time,
            calendar_sync_status: b.calendar_sync_status,
          })),
        };
        break;
      }

      case 'cancel_booking': {
        const bookingId = String(rawArgs.booking_id ?? '');
        const cancelled = await updateBooking(tenantId, bookingId, {
          status: 'cancelled',
          notes: typeof rawArgs.reason === 'string' ? `Cancelled: ${rawArgs.reason}` : undefined,
        });
        result = {
          cancelled: true,
          booking_id: cancelled.id,
          status: cancelled.status,
        };
        break;
      }

      case 'escalate_to_human': {
        const reason = String(rawArgs.reason || 'Customer requested human assistance');
        await withTenantContext(tenantId, async (client) => {
          await client.query(`UPDATE conversations SET status = 'escalated' WHERE id = $1`, [
            conversationId,
          ]);
        });
        result = { escalated: true, reason };
        break;
      }

      default:
        result = { error: `Unknown tool: ${toolName}` };
    }
  } catch (err) {
    result = { error: (err as Error).message };
  }

  await recordAgentLog(tenantId, {
    agentId: agent.id,
    conversationId,
    eventType: 'tool_result',
    level: 'error' in result ? 'warn' : 'info',
    message: `Tool ${toolName} completed`,
    metadata: { toolName, result },
  });

  return result;
}

function parseTargetDateFromText(text: string): string {
  const isoDateMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  if (isoDateMatch) return isoDateMatch[1];
  const lower = text.toLowerCase();
  const base = new Date();
  if (lower.includes('tomorrow')) {
    base.setUTCDate(base.getUTCDate() + 1);
  }
  return base.toISOString().slice(0, 10);
}

function parseTimeFromText(text: string): string | null {
  const isoMatch = text.match(/\b20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?\b/);
  if (isoMatch) return new Date(isoMatch[0]).toISOString();

  const hmMatch = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\s*(am|pm)?\b/i);
  if (!hmMatch) return null;

  let hour = Number(hmMatch[1]);
  const minute = Number(hmMatch[2]);
  const meridiem = hmMatch[3]?.toLowerCase();
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;

  const datePart = parseTargetDateFromText(text);
  return `${datePart}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;
}

async function runSandboxOrchestrator(
  tenantId: string,
  agent: AgentRecord,
  conversationId: string,
  contactPhone: string,
  contactName: string,
  userMessage: string,
  bookingSource: BookingSource
): Promise<{
  reply: string;
  toolCallsExecuted: Array<{ name: string; args: unknown; result: unknown }>;
}> {
  const lower = userMessage.toLowerCase();
  const executed: Array<{ name: string; args: unknown; result: unknown }> = [];

  if (lower.includes('human') || lower.includes('operator') || lower.includes('escalate')) {
    const args = { reason: userMessage };
    const result = await executeAgentTool(
      tenantId,
      agent,
      conversationId,
      contactPhone,
      contactName,
      bookingSource,
      'escalate_to_human',
      args
    );
    executed.push({ name: 'escalate_to_human', args, result });
    return {
      reply: `I have escalated this conversation to a human team member from ${agent.name}'s queue. Someone will follow up shortly.`,
      toolCallsExecuted: executed,
    };
  }

  const uuidMatch = userMessage.match(
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i
  );
  if (lower.includes('cancel') && uuidMatch) {
    const args = { booking_id: uuidMatch[0], reason: 'Requested via chat' };
    const result = await executeAgentTool(
      tenantId,
      agent,
      conversationId,
      contactPhone,
      contactName,
      bookingSource,
      'cancel_booking',
      args
    );
    executed.push({ name: 'cancel_booking', args, result });
    if (result.cancelled) {
      return {
        reply: `Booking ${uuidMatch[0]} has been cancelled and removed from the calendar.`,
        toolCallsExecuted: executed,
      };
    }
    return {
      reply: `I could not cancel that booking: ${String(result.error ?? 'Not found')}.`,
      toolCallsExecuted: executed,
    };
  }

  if (lower.includes('my booking') || lower.includes('list booking') || lower.includes('upcoming')) {
    const args = { customer_phone: contactPhone };
    const result = await executeAgentTool(
      tenantId,
      agent,
      conversationId,
      contactPhone,
      contactName,
      bookingSource,
      'list_customer_bookings',
      args
    );
    executed.push({ name: 'list_customer_bookings', args, result });
    const list = (result.bookings as Array<{ title: string; start_time: string; status: string }>) ?? [];
    if (list.length === 0) {
      return {
        reply: 'You have no bookings on file yet. Ask me to check availability or book a time!',
        toolCallsExecuted: executed,
      };
    }
    const summary = list
      .slice(0, 5)
      .map((b) => `- ${b.title} (${b.status}) at ${b.start_time}`)
      .join('\n');
    return {
      reply: `Here are your bookings:\n${summary}`,
      toolCallsExecuted: executed,
    };
  }

  if (lower.includes('book') || lower.includes('schedule') || lower.includes('reserve')) {
    const parsedStart = parseTimeFromText(userMessage);
    const targetDate = parseTargetDateFromText(userMessage);

    if (!parsedStart) {
      const checkArgs = { date: targetDate, days: 1 };
      const avail = await executeAgentTool(
        tenantId,
        agent,
        conversationId,
        contactPhone,
        contactName,
        bookingSource,
        'check_availability',
        checkArgs
      );
      executed.push({ name: 'check_availability', args: checkArgs, result: avail });
      const slots = (avail.available_slots as Array<{ startTime: string }>) ?? [];
      if (slots.length === 0) {
        return {
          reply: `No open slots were found on ${targetDate}. Please try another day.`,
          toolCallsExecuted: executed,
        };
      }
      const nextSlots = slots
        .slice(0, 4)
        .map((s) => s.startTime)
        .join(', ');
      return {
        reply: `I checked ${targetDate} and found open slots at: ${nextSlots}. Reply with a specific time (e.g., "Book 2027-01-05T10:00:00Z") to confirm!`,
        toolCallsExecuted: executed,
      };
    }

    const nameMatch = userMessage.match(/\bfor\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/);
    const customerName = nameMatch?.[1] || contactName || 'WhatsApp Customer';
    const bookArgs = {
      customer_name: customerName,
      customer_phone: contactPhone,
      title: 'Consultation Session',
      start_time: parsedStart,
    };
    const bookRes = await executeAgentTool(
      tenantId,
      agent,
      conversationId,
      contactPhone,
      contactName,
      bookingSource,
      'create_booking',
      bookArgs
    );
    executed.push({ name: 'create_booking', args: bookArgs, result: bookRes });

    if (bookRes.booked) {
      return {
        reply: `Confirmed! Booked "${bookArgs.title}" for ${customerName} at ${String(bookRes.start_time)} (Booking ID: ${String(bookRes.booking_id)}, Calendar sync: ${String(bookRes.calendar_sync_status)}).`,
        toolCallsExecuted: executed,
      };
    }

    if (bookRes.conflict) {
      const suggestions = ((bookRes.suggested_slots as Array<{ startTime: string }>) ?? [])
        .map((s) => s.startTime)
        .join(', ');
      return {
        reply: `That slot (${parsedStart}) is already booked! ${
          suggestions ? `Next open slots: ${suggestions}` : 'Please try another date.'
        }`,
        toolCallsExecuted: executed,
      };
    }

    return {
      reply: `Unable to complete booking: ${String(bookRes.error ?? 'Unknown error')}`,
      toolCallsExecuted: executed,
    };
  }

  if (
    lower.includes('availab') ||
    lower.includes('slot') ||
    lower.includes('free') ||
    lower.includes('open') ||
    lower.includes('when')
  ) {
    const targetDate = parseTargetDateFromText(userMessage);
    const args = { date: targetDate, days: 1 };
    const result = await executeAgentTool(
      tenantId,
      agent,
      conversationId,
      contactPhone,
      contactName,
      bookingSource,
      'check_availability',
      args
    );
    executed.push({ name: 'check_availability', args, result });
    const slots = (result.available_slots as Array<{ startTime: string }>) ?? [];
    if (slots.length === 0) {
      return {
        reply: `I checked ${targetDate} (${agent.timezone}) and there are no open slots remaining on that date.`,
        toolCallsExecuted: executed,
      };
    }
    const formatted = slots
      .slice(0, 5)
      .map((s) => `- ${s.startTime}`)
      .join('\n');
    return {
      reply: `Open ${agent.slot_duration_minutes}-minute slots on ${targetDate} (${agent.timezone}):\n${formatted}\nReply with "Book <timestamp> for <Your Name>" to reserve a slot.`,
      toolCallsExecuted: executed,
    };
  }

  return {
    reply: `Hi ${contactName || 'there'}! I am ${agent.name} (Sandbox LLM Mode). Ask me to check availability (e.g. "What slots are open tomorrow?"), book a slot (e.g. "Book tomorrow at 10:00 for Alex"), view your bookings, or escalate to a human.`,
    toolCallsExecuted: executed,
  };
}

export async function processIncomingMessage(input: {
  tenantId: string;
  agentId: string;
  channel: 'whatsapp' | 'simulator' | 'api';
  contactId: string;
  contactName: string;
  text: string;
  externalMessageId?: string;
}): Promise<OrchestratorResult> {
  const startedAt = Date.now();
  const agent = await withTenantContext(input.tenantId, async (client) => {
    const res = await client.query<AgentRecord>(`SELECT * FROM agents WHERE id = $1`, [
      input.agentId,
    ]);
    return res.rows[0];
  });

  if (!agent) {
    throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found');
  }

  const conversationId = await getOrCreateConversation(
    input.tenantId,
    input.agentId,
    input.channel,
    input.contactId,
    input.contactName
  );

  await appendConversationMessage(input.tenantId, conversationId, {
    role: 'user',
    content: input.text,
    externalMessageId: input.externalMessageId,
  });

  await updateAgentStatus(input.tenantId, agent.id, 'thinking');

  const bookingSource: BookingSource =
    input.channel === 'whatsapp' ? 'whatsapp_ai' : 'api';

  const useSandbox = !env.OPENAI_API_KEY || agent.llm_provider === 'sandbox';
  const toolCallsExecuted: Array<{ name: string; args: unknown; result: unknown }> = [];
  let finalReply = '';
  let usedModel = useSandbox ? 'sandbox-deterministic-v1' : agent.llm_model;

  try {
    if (useSandbox) {
      await recordAgentLog(input.tenantId, {
        agentId: agent.id,
        conversationId,
        eventType: 'llm_request',
        level: 'info',
        model: usedModel,
        message: `Dispatching prompt to sandbox orchestrator (${input.channel})`,
        metadata: { channel: input.channel, contactId: input.contactId, promptPreview: input.text.slice(0, 120) },
      });

      const sandboxOut = await runSandboxOrchestrator(
        input.tenantId,
        agent,
        conversationId,
        input.contactId,
        input.contactName,
        input.text,
        bookingSource
      );
      finalReply = sandboxOut.reply;
      toolCallsExecuted.push(...sandboxOut.toolCallsExecuted);

      const latencyMs = Date.now() - startedAt;
      await recordAgentLog(input.tenantId, {
        agentId: agent.id,
        conversationId,
        eventType: 'llm_response',
        level: 'info',
        model: usedModel,
        latencyMs,
        promptTokens: Math.ceil(input.text.length / 4),
        completionTokens: Math.ceil(finalReply.length / 4),
        message: `Sandbox orchestrator generated response (${toolCallsExecuted.length} tool call(s))`,
        metadata: { replyPreview: finalReply.slice(0, 200), toolCount: toolCallsExecuted.length },
      });
    } else {
      const history = await getRecentMessages(input.tenantId, conversationId);
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content: `${agent.system_prompt}\n\nContext:\n- Current UTC time: ${new Date().toISOString()}\n- Agent timezone: ${agent.timezone}\n- Slot duration: ${agent.slot_duration_minutes} minutes\n- Customer phone/contact: ${input.contactId}\n- Customer name: ${input.contactName || 'Unknown'}`,
        },
        ...history,
      ];

      for (let step = 0; step < 5; step += 1) {
        const llmStart = Date.now();
        await updateAgentStatus(input.tenantId, agent.id, 'thinking');

        await recordAgentLog(input.tenantId, {
          agentId: agent.id,
          conversationId,
          eventType: 'llm_request',
          level: 'debug',
          model: agent.llm_model,
          message: `Calling ${env.LLM_BASE_URL}/chat/completions (turn ${step + 1})`,
          metadata: { messageCount: messages.length, step: step + 1 },
        });

        const response = await fetch(`${env.LLM_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${env.OPENAI_API_KEY}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: agent.llm_model || env.LLM_DEFAULT_MODEL,
            temperature: Number(agent.temperature ?? 0.2),
            messages,
            tools: AGENT_TOOLS,
            tool_choice: 'auto',
          }),
        });

        if (!response.ok) {
          const errText = await response.text();
          throw new Error(`LLM API ${response.status}: ${errText}`);
        }

        const data = (await response.json()) as OpenAiChatResponse;
        usedModel = data.model ?? agent.llm_model;
        const choice = data.choices?.[0]?.message;
        const llmLatency = Date.now() - llmStart;

        await recordAgentLog(input.tenantId, {
          agentId: agent.id,
          conversationId,
          eventType: 'llm_response',
          level: 'info',
          model: usedModel,
          promptTokens: data.usage?.prompt_tokens ?? null,
          completionTokens: data.usage?.completion_tokens ?? null,
          latencyMs: llmLatency,
          message: `LLM turn ${step + 1} completed`,
          metadata: {
            hasToolCalls: Boolean(choice?.tool_calls?.length),
            toolNames: choice?.tool_calls?.map((tc) => tc.function.name) ?? [],
          },
        });

        if (!choice?.tool_calls || choice.tool_calls.length === 0) {
          finalReply = choice?.content?.trim() || 'Done.';
          break;
        }

        const assistantTurn: ChatMessage = {
          role: 'assistant',
          content: choice.content ?? '',
          tool_calls: choice.tool_calls,
        };
        messages.push(assistantTurn);

        await appendConversationMessage(input.tenantId, conversationId, {
          role: 'assistant',
          content: choice.content ?? '',
          toolCalls: choice.tool_calls,
        });

        for (const tc of choice.tool_calls) {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = JSON.parse(tc.function.arguments || '{}') as Record<string, unknown>;
          } catch {
            parsedArgs = {};
          }

          const toolResult = await executeAgentTool(
            input.tenantId,
            agent,
            conversationId,
            input.contactId,
            input.contactName,
            bookingSource,
            tc.function.name,
            parsedArgs
          );

          toolCallsExecuted.push({
            name: tc.function.name,
            args: parsedArgs,
            result: toolResult,
          });

          const serializedResult = JSON.stringify(toolResult);
          messages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: serializedResult,
          });

          await appendConversationMessage(input.tenantId, conversationId, {
            role: 'tool',
            content: serializedResult,
            toolCallId: tc.id,
          });
        }
      }

      if (!finalReply) {
        finalReply = 'I completed the requested checks. Please let me know how you would like to proceed.';
      }
    }

    await appendConversationMessage(input.tenantId, conversationId, {
      role: 'assistant',
      content: finalReply,
    });

    await updateAgentStatus(input.tenantId, agent.id, 'idle', null);

    return {
      conversationId,
      reply: finalReply,
      model: usedModel,
      toolCallsExecuted,
      latencyMs: Date.now() - startedAt,
    };
  } catch (err) {
    const message = (err as Error).message;
    await updateAgentStatus(input.tenantId, agent.id, 'error', message);
    await recordAgentLog(input.tenantId, {
      agentId: agent.id,
      conversationId,
      eventType: 'error',
      level: 'error',
      message: `Agent orchestration error: ${message}`,
      metadata: { error: message },
    });
    throw err;
  }
}
