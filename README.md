# AgentOps — Full-Stack AI Agent Management Platform

Multi-tenant AI agent control plane built with **Next.js 15 (React 19 + Tailwind CSS)**, **Node.js (Express + TypeScript + WebSockets/SSE)**, and **PostgreSQL 16**.

## Core Capabilities

- **Multi-Tenant Authentication & PostgreSQL Row-Level Security (RLS)**
  - `scrypt` password hashing (`crypto.scryptSync` + `crypto.timingSafeEqual`), JWT auth (`Bearer` + `httpOnly` cookie), and AES-256-GCM encryption at rest for WhatsApp/Google tokens.
  - `FORCE ROW LEVEL SECURITY` across all 10 tenant-scoped tables, executed inside `withTenantContext(tenantId)` transactions via `SET LOCAL ROLE app_user` (`NOBYPASSRLS`) and `app.current_tenant_id`.
  - Pre-auth & public webhook lookups run strictly through scoped `SECURITY DEFINER` PostgreSQL functions.

- **Database-Enforced Double-Booking Prevention**
  - `bookings.slot_range` stored generated column (`tstzrange(start_time, end_time, '[)')`) paired with `EXCLUDE USING gist (agent_id WITH =, slot_range WITH &&) WHERE (status IN ('pending', 'confirmed'))`.
  - Half-open `[)` range bounds permit contiguous back-to-back slots (`10:00–10:30` and `10:30–11:00`) while atomically rejecting overlapping slots (`409 SLOT_CONFLICT`) even under concurrent parallel requests, reinforced with `pg_advisory_xact_lock`.

- **WhatsApp Cloud API Webhook Integration**
  - `GET /api/webhooks/whatsapp` Meta verification challenge (`hub.mode`, `hub.verify_token`, `hub.challenge`).
  - `POST /api/webhooks/whatsapp` with raw-body `X-Hub-Signature-256` HMAC-SHA256 verification, idempotent `webhook_events` deduplication (`wamid.*`), and Graph API / Sandbox outbound replies.

- **OpenAI / LLM Tool-Calling Orchestration**
  - Multi-turn tool-calling engine (`check_availability`, `create_booking`, `list_customer_bookings`, `cancel_booking`, `escalate_to_human`) compatible with OpenAI Chat Completions (`OPENAI_API_KEY` + `LLM_BASE_URL`).
  - Built-in **Interactive Sandbox Mode** when `OPENAI_API_KEY` is omitted so every dashboard workflow, tool call, double-booking check, and calendar sync works immediately out-of-the-box.

- **Google Calendar API Sync**
  - OAuth2 authorization & refresh token flow, `freeBusy` availability checking, event creation/update/cancellation, incremental `syncToken` polling, and `POST /api/webhooks/google-calendar` push notification handler — plus Sandbox Calendar mode.

- **Real-Time Dashboard Updates**
  - PostgreSQL `LISTEN/NOTIFY` triggers on `bookings`, `agent_logs`, and `agents.status` stream over Server-Sent Events (`GET /api/events/stream`) and WebSockets (`/ws`) filtered strictly per `tenantId`.

---

## Architecture

```
Next.js Frontend (:3000) ──REST + SSE/WS──▶ Node.js Express Backend (:4000) ──withTenantContext (RLS)──▶ PostgreSQL 16 (:5432)
                                                │             │                                                 │
                                                ▼             ▼                                                 ▼
                                         OpenAI / LLM   WhatsApp & Google Calendar                    EXCLUDE USING gist +
                                         Tool Calling   Webhook / Sync APIs                           LISTEN/NOTIFY Triggers
```

---

## Quick Start (Docker Compose)

1. Copy environment template:
   ```bash
   cp .env.example .env
   ```
2. Launch PostgreSQL, Backend (auto-runs migrations), and Frontend:
   ```bash
   docker compose up --build
   ```
3. Optionally seed demo workspace (`admin@acme.dev` / `DemoPass123!`):
   ```bash
   docker compose exec backend node dist/db/seed.js
   ```
4. Open [http://localhost:3000](http://localhost:3000).

---

## Local Development (Without Docker for Node/Next)

Prerequisites: **Node.js 20+** and **PostgreSQL 16+** (with `pgcrypto` and `btree_gist` extensions).

```bash
# 1. Start PostgreSQL (or only Postgres container: docker compose up -d postgres)
cp .env.example .env

# 2. Install dependencies
npm run install:all

# 3. Apply SQL migrations & seed demo data
npm run db:migrate
npm run db:seed

# 4. Start backend (port 4000) and frontend (port 3000) in separate terminals
npm run dev:backend
npm run dev:frontend
```

### Running Tests

```bash
# Unit tests (crypto, JWT, HMAC, slot math, timezone conversion)
npm --prefix backend run test:unit

# Full PostgreSQL integration tests (RLS tenant isolation, concurrent double-booking, WhatsApp webhook idempotency)
npm --prefix backend test
```

---

## Key API Endpoints

| Method & Path | Auth | Purpose |
|---|---|---|
| `POST /api/auth/register` | Public | Create tenant workspace, owner user, and default AI agent |
| `POST /api/auth/login` | Public | Authenticate user and issue JWT + cookie |
| `GET /api/agents` | JWT | List tenant AI agents and live statuses |
| `POST /api/agents/:id/simulate` | JWT | Simulate inbound chat / LLM tool execution |
| `GET /api/bookings/availability` | JWT | Compute open slots (working hours − DB bookings − GCal FreeBusy) |
| `POST /api/bookings` | JWT | Create booking with GiST double-booking protection + GCal sync |
| `GET /api/logs` | JWT | Query structured execution, LLM, webhook, and conflict logs |
| `GET/POST /api/webhooks/whatsapp` | Meta Token / HMAC | WhatsApp Cloud API verification & inbound webhook handler |
| `GET /api/integrations/google/auth-url` | JWT | Start Google Calendar OAuth2 flow |
| `POST /api/webhooks/google-calendar` | Google Channel | Incremental sync triggered by Google push notification |
| `GET /api/events/stream` | JWT | Real-time SSE stream backed by PostgreSQL `LISTEN/NOTIFY` |
