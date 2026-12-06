# CBT Platform — JEE / GATE-Style Online Examination System

A production-ready Computer-Based Testing (CBT) backend designed for competitive examinations such as JEE and GATE.

Built using **Node.js 22, TypeScript, Fastify 5, PostgreSQL 16, Drizzle ORM, Redis 7 (Memurai), and BullMQ**.

## Key Features

- **Authentication & Role-Based Access (ADMIN / STUDENT):** Argon2id password hashing, short-lived JWT access tokens using `jose`, rotating HTTP-only refresh token cookies stored in Redis, and route-level role and ownership guards.

- **Zero Answer Leakage:** Student examination payloads are sanitized to remove `correct_answer`, `is_correct`, and `explanation_text` until `results_published` is enabled.

- **Admin Test Authoring & Media Management:** Create and manage tests, sections, questions, and marking schemes. Supports `SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `INTEGER`, and `DECIMAL` question types, including partial and negative marking. S3/R2 presigned URLs support diagram uploads.

- **Resilient Student Examination Engine:**
  - Start or seamlessly resume `IN_PROGRESS` attempts within the examination window.
  - Idempotent `/sync` endpoint using Redis-based `idempotencyKey` tracking.
  - Synchronization of answers, question review status, and per-question time deltas.
  - Server-enforced examination deadlines, wall-clock time clamping, and section-level time limits.
  - Immutable `attempt_event_logs` audit trail.

- **Automated Background Workers (BullMQ):**
  - Automatically submit expired attempts using `expires_at`.
  - Deterministic grading for all four question types.
  - Calculate accuracy, rankings using SQL `RANK()`, and percentiles across graded attempts.

- **Student & Admin Analytics:** Student performance dashboards, question-by-question post-examination analysis, admin live examination monitoring, attempt audit log replay, and question difficulty statistics.

## Technology Stack

| Category | Technologies |
|---|---|
| Runtime | Node.js 22 |
| Language | TypeScript |
| Backend Framework | Fastify 5 |
| Validation | Zod |
| Logging | Pino |
| Database | PostgreSQL 16 |
| ORM | Drizzle ORM |
| Migrations | drizzle-kit |
| Cache | Redis 7 / Memurai |
| Queue Processing | BullMQ |
| Redis Client | ioredis |
| Authentication | jose, Argon2 |
| Cookies | @fastify/cookie |
| Object Storage | AWS S3 / Cloudflare R2 |
| Testing | Vitest |

## Project Structure

```text
├── backend/
│   ├── drizzle/                  # PostgreSQL migrations
│   ├── scripts/
│   │   └── verify-dev1.ts        # Full end-to-end verification suite
│   ├── src/
│   │   ├── common/               # Environment config, DB schema/seed,
│   │   │                         # Redis, BullMQ queues, errors, logger
│   │   ├── modules/
│   │   │   ├── auth/             # Registration, login, refresh rotation,
│   │   │   │                     # logout, JWT guards
│   │   │   ├── tests/            # Admin test, section and question CRUD,
│   │   │   │                     # presigned URLs, response sanitizer
│   │   │   ├── attempts/         # Start/resume, idempotent sync,
│   │   │   │                     # submission, time clamping
│   │   │   ├── grading/          # Four-type evaluator and grading service
│   │   │   └── analytics/        # Student dashboards, analysis,
│   │   │                         # admin monitoring and audit
│   │   ├── workers/              # BullMQ auto-submit, grading and ranking
│   │   ├── app.ts                # Fastify app setup, plugins, health probes
│   │   └── server.ts             # HTTP server and graceful shutdown
│   ├── API_CONTRACT.md           # REST API endpoint specifications
│   ├── SETUP.md                  # Local setup instructions
│   ├── .env.example              # Environment variable template
│   └── package.json
└── DOC/                          # Architecture specifications
                                  # and implementation guides
```

## Getting Started (Local Setup)

### Prerequisites

- Node.js 20+ (Node.js 22 LTS recommended).
- PostgreSQL 16 running locally with a database named `cbt_db`.
- Redis 7 or Memurai on Windows, running at `127.0.0.1:6379`.

### 1. Install Dependencies & Configure Environment

```bash
cd backend
cp .env.example .env
npm install
```

Update `backend/.env` with your local `DATABASE_URL`, `REDIS_URL`, `JWT_SECRET`, and `COOKIE_SECRET`.

### 2. Initialize & Seed the Database

```bash
npm run db:reset
npm run db:seed
```

### 3. Run the API Server & Background Workers

Open two terminals inside the `backend/` directory.

**Terminal 1 — API Server**

```bash
npm run dev
```

API server: `http://localhost:4000`

**Terminal 2 — Background Workers**

```bash
npm run worker:dev
```

The workers handle automatic submission, grading, and ranking.

## Verification & Testing

Ensure PostgreSQL, Redis/Memurai, the API server, and background workers are running.

Execute the following commands from the `backend/` directory:

```bash
npm run typecheck     # TypeScript validation
npm run build         # Production build
npm test              # Unit tests using Vitest
npm run verify:dev1   # Full end-to-end verification
```

The end-to-end verification covers authentication, test authoring, examination workflows, grading, and automatic submission.

## Health Checks & Documentation

**Health Check Endpoints:**

- `GET /health` — General application health.
- `GET /health/live` — Application liveness.
- `GET /health/ready` — Application readiness.

**API Documentation:** `backend/API_CONTRACT.md`

**Setup Guide:** `backend/SETUP.md`

**Architecture Documentation:** `DOC/backend_architecture_specification.md`