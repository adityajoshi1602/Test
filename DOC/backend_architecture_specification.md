# Production Computer-Based Testing (CBT) Platform — Complete Backend & Database Architecture

## 1. System Overview & Production Goals

This document defines the complete, production-hardened backend architecture for a high-concurrency Computer-Based Testing (CBT) platform (modeled after JEE / GATE exams). It is engineered for **zero answer leakage**, **server-authoritative timers**, **network-resilient answer syncing**, **granular telemetry**, and **asynchronous grading/ranking** under heavy submission bursts.

### Core Capabilities
1. **Authentication & RBAC:** JWT access tokens + rotating HTTP-only refresh tokens with strict `ADMIN` and `STUDENT` role guards.
2. **Test Authoring & Media:** Multi-section tests, presigned S3/R2 diagram uploads, and `JSONB`-driven marking schemes (including partial marking).
3. **4 Question Types:** `SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `INTEGER`, and `DECIMAL` (range-tolerant).
4. **Resilient Test Engine:** Idempotent answer syncing, offline-tolerant heartbeat recovery, server-enforced deadlines, and crash-safe BullMQ auto-submit workers.
5. **Granular Telemetry:** Server-validated per-question time tracking and an immutable, chronological audit log of every question visit and answer modification.
6. **Evaluation & Analytics:** Deterministic grading engine, SQL window-function rank/percentile calculation, Student performance analysis, and Admin live exam proctoring/audit APIs.

---

## 2. High-Level System Architecture

```text
+-----------------------------------------------------------------------+
|                         Clients (Next.js App)                         |
|             [Admin Portal]                 [Student Exam UI]          |
+-----------------------------------------------------------------------+
                   |                                 |
                   | HTTPS / REST (JWT + Cookies)    |
                   v                                 v
+-----------------------------------------------------------------------+
|                    Node.js API Server (Fastify)                       |
|  - Helmet Security Headers, Strict CORS, Rate Limiting (Redis)        |
|  - Pino Structured Logging (requestId + attemptId correlation)        |
|  - Zod Schema Validation & Idempotency-Key Middleware                 |
|  - Auth & RBAC Guards (ADMIN / STUDENT + Ownership Verification)      |
+-----------------------------------------------------------------------+
           |                         |                         |
           | ACID Transactions       | Low-Latency State       | Presigned URLs
           v                         v                         v
+-------------------+     +-------------------+     +-------------------+
|   PostgreSQL 16   |     |      Redis 7      |     |  Object Storage   |
| - Users & Tests   |     | - Refresh Tokens  |     |  (AWS S3 / R2)    |
| - Attempt State   |     | - Sanitized Exam  |     | - Question/Option |
| - Audit Logs      |     |   Paper Cache     |     |   Images          |
| - Window Rankings |     | - Rate Limiters   |     +-------------------+
+-------------------+     +-------------------+
           ^                         |
           |                         | Delayed & Async Jobs
           |                         v
           |              +-------------------+
           +--------------|  BullMQ Workers   |
             Safe State   | - Auto-Submit     |
             Transitions  | - Grading Engine  |
                          | - Rank/Percentile |
                          +-------------------+
```

### Production Technology Stack

| Layer | Technology | Justification |
| :--- | :--- | :--- |
| **Runtime** | Node.js 20+ LTS (TypeScript) | Non-blocking event loop handles high-frequency sync heartbeats efficiently. |
| **HTTP Framework** | Fastify | Low overhead, schema-based fast JSON serialization, native plugin ecosystem. |
| **Validation** | Zod | End-to-end runtime input validation and TypeScript type inference. |
| **Database** | PostgreSQL 16+ | Strict ACID guarantees, `JSONB` for flexible marking schemes, window functions for rankings. |
| **ORM / Migrations** | Drizzle ORM + `drizzle-kit` | Type-safe SQL queries, zero-magic control over transactions, versioned SQL migrations. |
| **Cache & Broker** | Redis 7+ (`ioredis`) | Refresh token store, sanitized test paper cache, sliding-window rate limiter, BullMQ backend. |
| **Job Queue** | BullMQ | Persistent delayed jobs (`auto-submit` at `expires_at`) and decoupled grading/ranking pipelines. |
| **Security & Auth** | `jose` + `argon2` + `@fastify/helmet` | Asymmetric/HMAC JWTs, Argon2id password hashing, hardened HTTP headers. |
| **Object Storage** | AWS S3 / Cloudflare R2 | Direct client uploads via short-lived presigned URLs with strict MIME/size bounds. |
| **Observability** | Pino (`pino-http`) | High-speed JSON structured logging with request/attempt correlation IDs. |

---

## 3. Repository Structure

```text
backend/
├── drizzle/                     # Versioned SQL migration files (never use db:push in prod)
├── src/
│   ├── config/
│   │   ├── env.ts               # Zod-validated environment variables
│   │   ├── db.ts                # PostgreSQL connection pool (pg + Drizzle)
│   │   ├── redis.ts             # ioredis client + graceful shutdown hooks
│   │   └── queues.ts            # BullMQ queue definitions (lifecycle, evaluation)
│   ├── common/
│   │   ├── errors.ts            # Standardized AppError class & HTTP error codes
│   │   ├── logger.ts            # Pino logger configuration
│   │   └── sanitizer.ts         # Strips correct_answer & explanations for student payloads
│   ├── middleware/
│   │   ├── authenticate.ts      # JWT access token verification
│   │   ├── authorize.ts         # Role guard (ADMIN | STUDENT)
│   │   ├── idempotency.ts       # Redis-backed Idempotency-Key handler for /sync & /submit
│   │   └── rateLimit.ts         # Per-IP and per-user Redis rate limiters
│   ├── modules/
│   │   ├── auth/                # Register, login, refresh rotation, logout, /me
│   │   ├── tests/               # Admin test/section/question CRUD + presigned media URLs
│   │   ├── attempts/            # Start, sync (answers + time + audit logs), manual submit
│   │   ├── evaluation/          # Pure grading service + rank/percentile SQL aggregator
│   │   └── analytics/           # Student dashboard/analysis + Admin live monitor/audit
│   ├── workers/
│   │   ├── autoSubmit.worker.ts # Triggered at expires_at to finalize unsubmitted attempts
│   │   └── grading.worker.ts    # Grades responses and triggers rank/percentile recalculation
│   ├── app.ts                   # Fastify app assembly, plugins, global error handler
│   └── server.ts                # HTTP server startup, health checks, SIGTERM graceful drain
├── package.json
└── tsconfig.json
```

---

## 4. Database Schema (PostgreSQL)

The schema separates **Test Definitions** (authored once by admins) from **Test Attempts** (isolated per-student execution state and immutable audit logs).

### Entity-Relationship Overview

```text
[users] 1 ────────< [test_attempts] >──────── 1 [tests]
                           │                       │
                           │                       ├──< [sections] ──< [questions] ──< [question_options]
                           │                                                │
                           ├──< [attempt_responses] >───────────────────────┘
                           └──< [attempt_event_logs]
```

### 4.1 `users`
Stores both administrators and students.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique user ID. |
| `email` | `VARCHAR(255)` | `UNIQUE NOT NULL` | Normalized lowercase email. |
| `password_hash` | `TEXT` | `NOT NULL` | Argon2id password hash. |
| `full_name` | `VARCHAR(150)` | `NOT NULL` | Full display name. |
| `role` | `VARCHAR(20)` | `NOT NULL CHECK (role IN ('ADMIN', 'STUDENT'))` | RBAC role. |
| `is_active` | `BOOLEAN` | `NOT NULL DEFAULT TRUE` | Account status flag. |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Account creation time. |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Last update time. |

### 4.2 `tests`
Defines test metadata, scheduling windows, and result publication flags.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique test ID. |
| `title` | `VARCHAR(255)` | `NOT NULL` | Test title. |
| `description` | `TEXT` | `NULL` | Exam instructions and syllabus. |
| `duration_seconds` | `INTEGER` | `NOT NULL CHECK (duration_seconds > 0)` | Allowed duration in seconds (e.g., `10800`). |
| `start_window` | `TIMESTAMPTZ` | `NOT NULL` | Earliest start timestamp. |
| `end_window` | `TIMESTAMPTZ` | `NOT NULL` | Global test closing timestamp (`end_window > start_window`). |
| `is_published` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Makes test visible to students. |
| `results_published` | `BOOLEAN` | `NOT NULL DEFAULT FALSE` | Controls release of scores, keys, and ranks. |
| `created_by` | `UUID` | `NOT NULL REFERENCES users(id)` | Authoring admin ID. |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Creation timestamp. |

### 4.3 `sections`
Logical subject groupings inside a test.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique section ID. |
| `test_id` | `UUID` | `NOT NULL REFERENCES tests(id) ON DELETE CASCADE` | Parent test. |
| `title` | `VARCHAR(150)` | `NOT NULL` | Section name (e.g., "Physics"). |
| `order_index` | `INTEGER` | `NOT NULL` | Display sequence (`1, 2, 3...`). |
| `section_time_limit` | `INTEGER` | `NULL` | Optional per-section time cap in seconds. |

*Constraints & Indexes:* `UNIQUE (test_id, order_index)`

### 4.4 `questions`
Stores question content, diagrams, `JSONB` marking rules, and ground-truth answers.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique question ID. |
| `section_id` | `UUID` | `NOT NULL REFERENCES sections(id) ON DELETE CASCADE` | Parent section. |
| `question_type` | `VARCHAR(30)` | `NOT NULL` | `'SINGLE_CHOICE'`, `'MULTIPLE_CHOICE'`, `'INTEGER'`, `'DECIMAL'` |
| `content_text` | `TEXT` | `NOT NULL` | Question text (Markdown / LaTeX). |
| `image_url` | `TEXT` | `NULL` | CDN URL for diagram image. |
| `explanation_text` | `TEXT` | `NULL` | Detailed solution (hidden until `results_published`). |
| `order_index` | `INTEGER` | `NOT NULL` | Display order within section. |
| `marking_scheme` | `JSONB` | `NOT NULL` | Scoring rules (validated via Zod). |
| `correct_answer` | `JSONB` | `NOT NULL` | Ground-truth answer (never exposed during active exam). |

#### `marking_scheme` JSONB Schemas
* **Standard Marking:**
  ```json
  { "positive": 4, "negative": -1, "unattempted": 0 }
  ```
* **Partial Marking (JEE Advanced Multiple Choice):**
  ```json
  {
    "positive": 4,
    "negative": -2,
    "unattempted": 0,
    "partialMode": "PER_CORRECT_OPTION",
    "partialMark": 1
  }
  ```

#### `correct_answer` JSONB Schemas
* **`SINGLE_CHOICE`:** `{ "optionId": "uuid-of-correct-option" }`
* **`MULTIPLE_CHOICE`:** `{ "optionIds": ["uuid-1", "uuid-2"] }`
* **`INTEGER`:** `{ "value": 42 }`
* **`DECIMAL`:** `{ "min": 9.80, "max": 9.82 }` *(Interval range prevents floating-point rounding bugs)*

### 4.5 `question_options`
Options for `SINGLE_CHOICE` and `MULTIPLE_CHOICE` questions.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique option ID. |
| `question_id` | `UUID` | `NOT NULL REFERENCES questions(id) ON DELETE CASCADE` | Parent question. |
| `option_text` | `TEXT` | `NULL` | Option text (Markdown / LaTeX). |
| `image_url` | `TEXT` | `NULL` | Optional diagram URL for option. |
| `order_index` | `INTEGER` | `NOT NULL` | Display order (`0, 1, 2, 3`). |

*Constraints & Indexes:* `UNIQUE (question_id, order_index)`

### 4.6 `test_attempts`
Tracks a student's attempt lifecycle, strict expiration deadline, and final scores.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique attempt ID. |
| `test_id` | `UUID` | `NOT NULL REFERENCES tests(id)` | Test being attempted. |
| `student_id` | `UUID` | `NOT NULL REFERENCES users(id)` | Student ID. |
| `status` | `VARCHAR(25)` | `NOT NULL DEFAULT 'IN_PROGRESS'` | `'IN_PROGRESS'`, `'SUBMITTED'`, `'AUTO_SUBMITTED'`, `'GRADED'` |
| `started_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Server start timestamp. |
| `expires_at` | `TIMESTAMPTZ` | `NOT NULL` | Hard cutoff: `MIN(started_at + duration, test.end_window)`. |
| `submitted_at` | `TIMESTAMPTZ` | `NULL` | Final submission timestamp. |
| `last_heartbeat_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Last sync timestamp (for anti-cheat & live monitoring). |
| `total_score` | `NUMERIC(8,2)` | `NULL` | Total marks obtained. |
| `max_score` | `NUMERIC(8,2)` | `NULL` | Maximum possible marks. |
| `accuracy_pct` | `NUMERIC(5,2)` | `NULL` | `(correct_count / attempted_count) * 100`. |
| `rank` | `INTEGER` | `NULL` | Rank among all graded attempts for this test. |
| `percentile` | `NUMERIC(5,2)` | `NULL` | Percentile (`0.00` to `100.00`). |

*Constraints & Indexes:*
* `UNIQUE (test_id, student_id)` (prevents duplicate attempts)
* `INDEX idx_attempts_test_status_score ON test_attempts (test_id, status, total_score DESC)`

### 4.7 `attempt_responses`
Stores current selected answer, question palette state, cumulative time spent, and awarded marks.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | `PRIMARY KEY DEFAULT gen_random_uuid()` | Unique response ID. |
| `attempt_id` | `UUID` | `NOT NULL REFERENCES test_attempts(id) ON DELETE CASCADE` | Parent attempt. |
| `question_id` | `UUID` | `NOT NULL REFERENCES questions(id)` | Target question. |
| `selected_answer` | `JSONB` | `NULL` | Student's current answer (`null` if unattempted). |
| `palette_status` | `VARCHAR(30)` | `NOT NULL DEFAULT 'NOT_VISITED'` | `'NOT_VISITED'`, `'NOT_ANSWERED'`, `'ANSWERED'`, `'MARKED_REVIEW'`, `'ANSWERED_MARKED_REVIEW'` |
| `time_spent_seconds` | `INTEGER` | `NOT NULL DEFAULT 0` | Cumulative seconds spent on this question. |
| `change_count` | `INTEGER` | `NOT NULL DEFAULT 0` | Count of answer modifications. |
| `marks_awarded` | `NUMERIC(6,2)` | `NULL` | Marks awarded after grading. |
| `is_correct` | `BOOLEAN` | `NULL` | `true`, `false`, or `null` (unattempted). |

*Constraints & Indexes:* `UNIQUE (attempt_id, question_id)`

### 4.8 `attempt_event_logs`
Append-only chronological audit trail of every question visit, answer selection, edit, or clear action.

| Column | Type | Constraints | Description |
| :--- | :--- | :--- | :--- |
| `id` | `BIGSERIAL` | `PRIMARY KEY` | High-throughput sequential log ID. |
| `attempt_id` | `UUID` | `NOT NULL REFERENCES test_attempts(id) ON DELETE CASCADE` | Parent attempt. |
| `question_id` | `UUID` | `NOT NULL REFERENCES questions(id)` | Target question. |
| `event_type` | `VARCHAR(30)` | `NOT NULL` | `'QUESTION_OPENED'`, `'ANSWER_SAVED'`, `'ANSWER_CHANGED'`, `'ANSWER_CLEARED'`, `'MARKED_REVIEW'` |
| `previous_answer` | `JSONB` | `NULL` | Answer value before this event. |
| `new_answer` | `JSONB` | `NULL` | Answer value after this event. |
| `duration_delta_sec` | `INTEGER` | `NOT NULL DEFAULT 0` | Validated seconds spent during this interaction. |
| `server_timestamp` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | Authoritative server timestamp. |

*Indexes:* `INDEX idx_event_logs_attempt_time ON attempt_event_logs (attempt_id, server_timestamp ASC)`

---

## 5. Security, Anti-Cheat & Reliability Hardening

### 5.1 Zero Answer Leakage Policy
* Every query fetching test data for a student during an active exam (`GET /tests/:id`, `POST /tests/:id/start`) passes through `sanitizeTestForStudent()`, which strips `correct_answer` and `explanation_text` at the data-access layer.
* Redis caches two separate representations of a test:
  * `test:admin:{testId}` (full structure with keys)
  * `test:student:{testId}` (sanitized structure without keys)
* Solutions and correct answers are only served via `GET /student/attempts/:id/analysis` when `attempt.status === 'GRADED'` **and** `test.results_published === true`.

### 5.2 Authentication & Token Rotation
* **Access Token:** Short-lived JWT (`15m`), signed with `HS256` or `RS256`, sent in `Authorization: Bearer <token>`. Contains `{ sub: userId, role }`.
* **Refresh Token:** Opaque cryptographically random string (`7d`), stored in an `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth` cookie and hashed in Redis (`refresh:{tokenHash} -> userId`).
* **Reuse Detection:** If a rotated refresh token is reused, all active refresh tokens for that user are immediately invalidated in Redis to prevent session hijacking.

### 5.3 Idempotent Syncing (`Idempotency-Key`)
* Spotty mobile/Wi-Fi networks cause clients to retry `POST /attempts/:id/sync` requests.
* The client sends a UUID header `Idempotency-Key: <uuid>` per sync event.
* Middleware checks Redis (`idemp:{attemptId}:{key}`):
  * If present and completed, returns the cached `200 OK` JSON response immediately without re-incrementing `time_spent_seconds` or duplicating `attempt_event_logs`.
  * If in-flight, returns `409 Conflict` ("Request currently processing").

### 5.4 Server-Authoritative Timer & Anti-Spoofing
* **Deadline Enforcement:** Every `/sync` request checks `NOW() <= attempt.expires_at`. If expired, it rejects with `403 ATTEMPT_EXPIRED` and ensures grading is queued.
* **Time Delta Clamping:** A malicious client cannot claim `timeSpentDeltaSec: 5000` in a 5-second interval. The backend clamps the delta:
  $$\text{validatedDelta} = \min\Big(\text{payload.timeSpentDeltaSec},\ \lceil \text{NOW()} - \text{attempt.last\_heartbeat\_at} \rceil + 3\Big)$$
  and ensures total time across all questions never exceeds `NOW() - attempt.started_at`.

### 5.5 Rate Limiting
Redis-backed sliding window rate limiters (`@fastify/rate-limit`):
* `POST /auth/login`: `10 requests / minute` per IP + email pair (brute-force protection).
* `POST /attempts/:id/sync`: `60 requests / minute` per user (allows rapid question navigation while blocking flood attacks).
* `POST /admin/media/presigned-url`: `30 requests / minute` per admin.

---

## 6. Core Engine & Worker Workflows

### 6.1 Starting an Attempt (`POST /api/v1/tests/:testId/start`)
1. Validate `test.is_published === true` and `test.start_window <= NOW() < test.end_window`.
2. Check existing `test_attempts` row for `(testId, studentId)`:
   * If `IN_PROGRESS` and `NOW() < expires_at`: Resume session, return sanitized paper + existing `attempt_responses`.
   * If terminal (`SUBMITTED`, `AUTO_SUBMITTED`, `GRADED`): Return `409 ATTEMPT_ALREADY_COMPLETED`.
3. Inside a PostgreSQL transaction:
   * Compute `expires_at = new Date(Math.min(Date.now() + test.duration_seconds * 1000, test.end_window.getTime()))`.
   * Insert `test_attempts` row.
   * Pre-populate `attempt_responses` for every question in the test (`palette_status = 'NOT_VISITED'`).
4. Enqueue BullMQ delayed job in `attempt-lifecycle`:
   * **Job Name:** `auto-submit`
   * **Payload:** `{ attemptId }`
   * **Options:** `{ delay: Math.max(0, expiresAt.getTime() - Date.now() + 2000), jobId: 'auto-submit:' + attemptId, removeOnComplete: true }`
5. Return `{ attempt, testPaper, responses, serverTime: new Date().toISOString() }`.

### 6.2 Syncing Answers & Audit Trail (`POST /api/v1/attempts/:id/sync`)
1. Verify ownership (`attempt.student_id === user.id`), status (`IN_PROGRESS`), and deadline (`NOW() <= attempt.expires_at`).
2. Validate `selectedAnswer` structure against the target question's `question_type` (e.g., verify `optionIds` actually belong to that `questionId`).
3. Inside a PostgreSQL transaction (`SELECT ... FOR UPDATE` on `attempt_responses` row):
   * Compare `previous_answer` vs `new_answer`.
   * If different, increment `change_count` and insert a row into `attempt_event_logs` (`ANSWER_SAVED`, `ANSWER_CHANGED`, or `ANSWER_CLEARED`).
   * If only viewing/marking, log `QUESTION_OPENED` or `MARKED_REVIEW` without incrementing `change_count`.
   * Add `validatedDelta` to `attempt_responses.time_spent_seconds`.
   * Update `attempt_responses.selected_answer` and `palette_status`.
   * Update `test_attempts.last_heartbeat_at = NOW()`.

### 6.3 Manual Submit & BullMQ Auto-Submit Worker
* **Manual Submit (`POST /api/v1/attempts/:id/submit`):**
  1. Atomically run:
     ```sql
     UPDATE test_attempts
     SET status = 'SUBMITTED', submitted_at = NOW()
     WHERE id = $1 AND student_id = $2 AND status = 'IN_PROGRESS'
     RETURNING id;
     ```
  2. If `rowCount === 0`, return `409 Conflict` (already submitted or expired).
  3. Remove the scheduled BullMQ job `auto-submit:{attemptId}` so it doesn't fire redundantly.
  4. Enqueue `{ attemptId }` into the `grading-queue`.
* **BullMQ Auto-Submit Worker:**
  1. Executes at `expires_at + 2s` (or immediately on worker recovery if server restarted).
  2. Atomically run:
     ```sql
     UPDATE test_attempts
     SET status = 'AUTO_SUBMITTED', submitted_at = expires_at
     WHERE id = $1 AND status = 'IN_PROGRESS'
     RETURNING id;
     ```
  3. If `rowCount === 1`, enqueue `{ attemptId }` into `grading-queue`.

---

## 7. Evaluation, Ranking & Percentile Engine

### 7.1 Grading Rules (`evaluator.service.ts`)

| Question Type | Grading Logic |
| :--- | :--- |
| **`SINGLE_CHOICE`** | • `selectedAnswer == null` $\rightarrow$ `0` (`is_correct = null`)<br>• `selected.optionId === correct.optionId` $\rightarrow$ `+positive` (`is_correct = true`)<br>• Otherwise $\rightarrow$ `negative` (`is_correct = false`) |
| **`MULTIPLE_CHOICE`** | • `selectedAnswer == null` or `optionIds.length === 0` $\rightarrow$ `0` (`is_correct = null`)<br>• Any selected ID is **not** in `correct.optionIds` $\rightarrow$ `negative` (`is_correct = false`)<br>• All `correct.optionIds` selected and zero wrong $\rightarrow$ `+positive` (`is_correct = true`)<br>• Strict subset of `correct.optionIds` and zero wrong:<br>  - If `partialMode === 'PER_CORRECT_OPTION'` $\rightarrow$ `selected.length * partialMark` (`is_correct = false`)<br>  - Otherwise $\rightarrow$ `negative` (`is_correct = false`) |
| **`INTEGER`** | • `selectedAnswer == null` $\rightarrow$ `0` (`is_correct = null`)<br>• `Number.isInteger(selected.value) && selected.value === correct.value` $\rightarrow$ `+positive` (`is_correct = true`)<br>• Otherwise $\rightarrow$ `negative` (`is_correct = false`) |
| **`DECIMAL`** | • `selectedAnswer == null` $\rightarrow$ `0` (`is_correct = null`)<br>• `Number.isFinite(selected.value) && selected.value >= correct.min && selected.value <= correct.max` $\rightarrow$ `+positive` (`is_correct = true`)<br>• Otherwise $\rightarrow$ `negative` (`is_correct = false`) |

### 7.2 Ranks & Percentiles Computation
Triggered asynchronously by the grading worker (debounced per `testId` every 5 seconds during submission bursts so the DB isn't hammered by $N$ simultaneous rank recalculations):

```sql
WITH ranked_attempts AS (
  SELECT
    id,
    RANK() OVER (ORDER BY total_score DESC) AS computed_rank,
    COUNT(*) OVER () AS total_candidates
  FROM test_attempts
  WHERE test_id = $1
    AND status = 'GRADED'
)
UPDATE test_attempts AS ta
SET
  rank = ra.computed_rank,
  percentile = ROUND(
    ((ra.total_candidates - ra.computed_rank)::numeric / GREATEST(ra.total_candidates, 1)) * 100,
    2
  )
FROM ranked_attempts AS ra
WHERE ta.id = ra.id;
```

---

## 8. REST API Specification (`/api/v1`)

### 8.1 Authentication (`/auth`)
* `POST /auth/register` — Create student account (Admin accounts seeded or created by super-admin).
* `POST /auth/login` — Authenticate credentials; returns `{ accessToken, user }` + sets `refreshToken` cookie.
* `POST /auth/refresh` — Rotates refresh cookie and issues a new `accessToken`.
* `POST /auth/logout` — Revokes refresh token in Redis and clears cookie.
* `GET /auth/me` — Returns authenticated user profile and role.

### 8.2 Admin Test Management (`/admin/tests`) — *Requires `ADMIN`*
* `POST /admin/tests` — Create test metadata, duration, and start/end windows.
* `PATCH /admin/tests/:testId` — Update test details, publish test (`is_published`), or release results (`results_published`).
* `POST /admin/tests/:testId/sections` — Add a section to a test.
* `POST /admin/sections/:sectionId/questions` — Create question with type, options, `marking_scheme`, and `correct_answer`.
* `PATCH /admin/questions/:questionId` — Edit question or re-key answer (invalidates `test:student:{testId}` Redis cache).
* `POST /admin/media/presigned-url` — Validates `{ fileName, contentType, fileSizeBytes }` (`<= 5MB`, PNG/JPEG/WEBP) and returns S3/R2 `uploadUrl` + `publicCdnUrl`.

### 8.3 Student Test Engine (`/tests` & `/attempts`) — *Requires `STUDENT`*
* `GET /tests` — List published upcoming, active, and completed tests with student attempt status.
* `POST /tests/:testId/start` — Initialize or resume attempt, schedule BullMQ auto-submit, return sanitized paper.
* `POST /attempts/:attemptId/sync` — Save answer/palette status, record validated time delta, append audit log. *(Supports `Idempotency-Key`)*
* `POST /attempts/:attemptId/submit` — Finalize attempt and enqueue grading.

### 8.4 Student Dashboard & Analytics (`/student`) — *Requires `STUDENT`*
* `GET /student/dashboard` — Aggregate stats (tests taken, average accuracy, average percentile) + chronological attempt history.
* `GET /student/attempts/:attemptId/analysis` — Available once `GRADED` and `results_published === true`:
  * Section-wise score, accuracy, and time spent.
  * Question-by-question breakdown: student answer, correct answer, marks awarded, explanation, time spent vs. average/topper time on that question, and personal answer-change history.

### 8.5 Admin Monitoring & Proctoring (`/admin/analytics`) — *Requires `ADMIN`*
* `GET /admin/tests/:testId/overview` — Total registered/started/submitted counts, average score, highest score, and score distribution histogram.
* `GET /admin/tests/:testId/live` — Real-time roster of active students (`IN_PROGRESS`), `started_at`, `expires_at`, `last_heartbeat_at`, questions answered count, and connection health (`ONLINE` if heartbeat `< 30s` ago, else `IDLE/OFFLINE`).
* `GET /admin/attempts/:attemptId/audit` — Complete chronological replay from `attempt_event_logs` showing exact timestamps of every question opened, answer changed, and time spent per interval.
* `GET /admin/tests/:testId/question-stats` — Per-question difficulty index (% correct), average time spent, and distractor selection breakdown.

---

## 9. Production Deployment & Operations Checklist

1. **Database Migrations:** Run `drizzle-kit migrate` as an isolated pre-deploy step before rolling out new container revisions.
2. **Process Separation:** Run the **Fastify API Server** and **BullMQ Workers** in separate containers/processes so CPU-heavy batch grading never blocks incoming HTTP answer syncs.
3. **Health Probes:**
   * `GET /health/live` $\rightarrow$ `200 OK` (process event loop responsive).
   * `GET /health/ready` $\rightarrow$ Pings PostgreSQL (`SELECT 1`) and Redis (`PING`); returns `503 Service Unavailable` if either dependency is unreachable.
4. **Graceful Shutdown (`SIGTERM` / `SIGINT`):**
   * Stop accepting new HTTP connections (`fastify.close()`).
   * Pause BullMQ workers and wait for active DB transactions to commit (`worker.close()`).
   * Close PostgreSQL pool and Redis connections cleanly.
5. **Automated Backups:** Enable PostgreSQL Point-in-Time Recovery (PITR) and daily snapshots, plus Redis AOF (`appendonly yes`) persistence so scheduled BullMQ `auto-submit` delayed jobs survive Redis restarts.