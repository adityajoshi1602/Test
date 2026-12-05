# CBT Backend — Part 1 Complete Architecture & Implementation Guide (70–75% Core)

This guide covers **Part 1** of your Node.js Computer-Based Testing (CBT) backend—the foundational ~70–75% of the system that you will build and own. It contains every detail needed to set up the project, design and migrate the PostgreSQL schema, enforce authentication and zero answer leakage, run the server-authoritative test engine with BullMQ auto-submit, record per-question time and answer-change audit trails, and evaluate scores, accuracy, ranks, and percentiles.

---

## 1. Scope of Part 1 vs. Part 2

### What You Build in Part 1 (~70–75%)
1. **Project Setup, Config & Database Foundation (~15%):** Fastify + TypeScript setup, Zod environment validation, PostgreSQL + Drizzle ORM schema and migrations, Redis client, and BullMQ queues.
2. **Authentication, RBAC & Answer-Key Protection (~10%):** Password hashing (`argon2`), JWT access tokens + rotating refresh tokens, `ADMIN` / `STUDENT` guards, attempt ownership checks, and strict removal of `correct_answer` / `is_correct` from active student responses.
3. **Test Engine, Server Timer & Auto-Submit (~20%):** `POST /tests/:testId/start`, idempotent `POST /attempts/:attemptId/sync` (answers, palette status, clamped per-question time deltas, and immutable `attempt_event_logs`), `POST /attempts/:attemptId/submit`, and the BullMQ `auto-submit` worker.
4. **Evaluation Engine & Ranks/Percentiles (~15–20%):** Pure grading logic for `SINGLE_CHOICE`, `MULTIPLE_CHOICE` (including partial and negative marking), `INTEGER`, and `DECIMAL` (range tolerance), plus accuracy, `RANK()`, and percentile calculation.
5. **Security, Error Handling & Integration (~5%):** Rate limiting, centralized error handling, health probes (`/health/live`, `/health/ready`), graceful shutdown (`SIGTERM`), and end-to-end edge-case testing before handing off Part 2 endpoints.

### What Teammates Build in Part 2 (~25–30%)
* **Admin Test Authoring Routes:** CRUD for tests, sections, questions, options, publishing/result flags, and presigned image upload URLs.
* **Student Dashboard & Analysis Read Routes:** Test history, summary stats, and question-by-question breakdown + answer-change history.
* **Admin Live Monitoring & Audit Read Routes:** Active student roster, heartbeat/remaining-time views, and full chronological attempt audit replay.

---

## 2. Recommended Tech Stack & Dependencies

* **Runtime & Language:** Node.js 20+ LTS, TypeScript (`strict: true`).
* **HTTP Framework:** `fastify` with `@fastify/helmet`, `@fastify/cors`, `@fastify/cookie`, `@fastify/rate-limit`.
* **Validation:** `zod` for request bodies, query params, path params, `JSONB` marking/answer schemas, and environment variables.
* **Database & ORM:** PostgreSQL 16+, `drizzle-orm` (`drizzle-orm/node-postgres`), `pg`, and `drizzle-kit` for versioned SQL migrations.
* **Cache & Queue:** Redis 7+ via `ioredis` and `bullmq`.
* **Auth & Crypto:** `jose` (JWT signing/verification) and `argon2` (password hashing) + `node:crypto` (`randomBytes`, `createHash`).
* **Logging:** `pino` for structured JSON logs with `requestId` and `attemptId` context.

### Suggested Folder Structure
```text
backend/
├── drizzle/                        # Generated SQL migrations (commit to git)
├── src/
│   ├── config/
│   │   ├── env.ts                  # Zod-validated env vars
│   │   ├── db.ts                   # pg Pool + Drizzle instance
│   │   ├── redis.ts                # ioredis connection + health helpers
│   │   └── queues.ts               # BullMQ queues (attemptLifecycle, evaluation)
│   ├── common/
│   │   ├── errors.ts               # AppError class + consistent error serializer
│   │   ├── logger.ts               # Pino logger setup
│   │   └── sanitizer.ts            # Strips answer keys & explanations for students
│   ├── db/
│   │   └── schema.ts               # All Drizzle table definitions, relations, indexes
│   ├── middleware/
│   │   ├── authenticate.ts         # Verifies Bearer JWT access token
│   │   ├── authorize.ts            # Enforces role ('ADMIN' | 'STUDENT')
│   │   ├── idempotency.ts          # Redis Idempotency-Key guard for sync/submit
│   │   └── rateLimit.ts            # Route-specific Redis rate limit policies
│   ├── modules/
│   │   ├── auth/
│   │   │   ├── auth.schemas.ts
│   │   │   ├── auth.service.ts
│   │   │   └── auth.routes.ts
│   │   ├── attempts/
│   │   │   ├── attempts.schemas.ts
│   │   │   ├── attempts.service.ts # start, sync, submit, time clamping, event logs
│   │   │   └── attempts.routes.ts
│   │   └── evaluation/
│   │       ├── evaluator.service.ts# 4 question types + accuracy + rank/percentile
│   │       └── evaluation.service.ts
│   ├── workers/
│   │   ├── autoSubmit.worker.ts    # BullMQ worker for expired attempts
│   │   └── grading.worker.ts       # BullMQ worker for grading & rank updates
│   ├── app.ts                      # Fastify instance, hooks, routes, error handler
│   └── server.ts                   # Startup, /health/*, SIGTERM graceful drain
├── .env.example
├── package.json
└── tsconfig.json
```

---

## 3. Environment Configuration (`src/config/env.ts`)

Validate all required environment variables at startup using Zod so the process fails fast if a secret or URL is missing or malformed.

Required variables:
* `NODE_ENV`: `'development' | 'test' | 'production'`
* `PORT`: number (default `4000`)
* `HOST`: string (default `'0.0.0.0'`)
* `LOG_LEVEL`: `'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace'`
* `DATABASE_URL`: PostgreSQL connection string (`postgresql://user:pass@host:5432/cbt_db`)
* `REDIS_URL`: Redis connection string (`redis://localhost:6379`)
* `JWT_ACCESS_SECRET`: strong random secret (min 32 chars)
* `JWT_ACCESS_EXPIRES_IN`: e.g. `'15m'`
* `REFRESH_TOKEN_TTL_SECONDS`: e.g. `604800` (7 days)
* `COOKIE_SECRET`: strong secret for signing cookies
* `CORS_ORIGIN`: allowed frontend origin (e.g. `http://localhost:3000`)

---

## 4. Complete Database Schema & Design Rules

Use **PostgreSQL** with **UUID** primary keys for core entities and `BIGSERIAL` for high-volume `attempt_event_logs`. Always store timestamps in `TIMESTAMPTZ` (UTC).

### 4.1 `users`
* `id` (`UUID`, PK, default random)
* `email` (`VARCHAR(255)`, unique, not null, always stored lowercase)
* `password_hash` (`TEXT`, not null)
* `full_name` (`VARCHAR(150)`, not null)
* `role` (`VARCHAR(20)`, not null) — `'ADMIN'` or `'STUDENT'`
* `is_active` (`BOOLEAN`, not null, default `true`)
* `created_at` (`TIMESTAMPTZ`, not null, default `now()`)
* `updated_at` (`TIMESTAMPTZ`, not null, default `now()`)

### 4.2 `tests`
* `id` (`UUID`, PK, default random)
* `title` (`VARCHAR(255)`, not null)
* `description` (`TEXT`, nullable)
* `duration_seconds` (`INTEGER`, not null, `> 0`) — maximum allowed attempt duration
* `start_window` (`TIMESTAMPTZ`, not null) — when students can start
* `end_window` (`TIMESTAMPTZ`, not null) — hard exam window end (`end_window > start_window`)
* `is_published` (`BOOLEAN`, not null, default `false`)
* `results_published` (`BOOLEAN`, not null, default `false`) — gates answer keys & solutions after grading
* `created_by` (`UUID`, not null, FK $\rightarrow$ `users.id`)
* `created_at` (`TIMESTAMPTZ`, not null, default `now()`)

### 4.3 `sections`
* `id` (`UUID`, PK, default random)
* `test_id` (`UUID`, not null, FK $\rightarrow$ `tests.id` `ON DELETE CASCADE`)
* `title` (`VARCHAR(150)`, not null)
* `order_index` (`INTEGER`, not null)
* `section_time_limit` (`INTEGER`, nullable) — optional per-section duration in seconds
* Unique constraint: `(test_id, order_index)`

### 4.4 `questions`
* `id` (`UUID`, PK, default random)
* `section_id` (`UUID`, not null, FK $\rightarrow$ `sections.id` `ON DELETE CASCADE`)
* `question_type` (`VARCHAR(30)`, not null) — `'SINGLE_CHOICE' | 'MULTIPLE_CHOICE' | 'INTEGER' | 'DECIMAL'`
* `content_text` (`TEXT`, not null)
* `image_url` (`TEXT`, nullable)
* `explanation_text` (`TEXT`, nullable)
* `order_index` (`INTEGER`, not null)
* `marking_scheme` (`JSONB`, not null)
* `correct_answer` (`JSONB`, not null)
* Unique constraint: `(section_id, order_index)`

#### `marking_scheme` Contract (`JSONB`)
```json
{
  "positive": 4,
  "negative": -1,
  "unattempted": 0,
  "partialMode": "NONE",
  "partialMark": 0
}
```
Supported `partialMode` values:
* `"NONE"` (default): All correct options with zero wrong options gives `+positive`; any wrong/incomplete selection gives `negative` (or `0` if empty).
* `"PER_CORRECT_OPTION"`: If zero wrong options are selected and at least one correct option is selected—but not all correct options—award `Math.min(positive, selectedCorrectCount * partialMark)`.

#### `correct_answer` Contract (`JSONB`)
* `SINGLE_CHOICE`: `{ "optionId": "<uuid>" }`
* `MULTIPLE_CHOICE`: `{ "optionIds": ["<uuid1>", "<uuid2>"] }`
* `INTEGER`: `{ "value": 42 }`
* `DECIMAL`: `{ "min": 9.78, "max": 9.82 }` *(Using a `[min, max]` interval avoids floating-point equality issues like `0.1 + 0.2 !== 0.3` and supports exam tolerance windows.)*

### 4.5 `question_options`
* `id` (`UUID`, PK, default random)
* `question_id` (`UUID`, not null, FK $\rightarrow$ `questions.id` `ON DELETE CASCADE`)
* `option_text` (`TEXT`, nullable)
* `image_url` (`TEXT`, nullable)
* `order_index` (`INTEGER`, not null)
* Unique constraint: `(question_id, order_index)`

*(Note: Keep `is_correct` out of `question_options` so answer authority lives cleanly in `questions.correct_answer` without risking accidental column exposure.)*

### 4.6 `test_attempts`
* `id` (`UUID`, PK, default random)
* `test_id` (`UUID`, not null, FK $\rightarrow$ `tests.id`)
* `student_id` (`UUID`, not null, FK $\rightarrow$ `users.id`)
* `status` (`VARCHAR(25)`, not null, default `'IN_PROGRESS'`) — `'IN_PROGRESS' | 'SUBMITTED' | 'AUTO_SUBMITTED' | 'GRADED'`
* `started_at` (`TIMESTAMPTZ`, not null, default `now()`)
* `expires_at` (`TIMESTAMPTZ`, not null)
* `submitted_at` (`TIMESTAMPTZ`, nullable)
* `last_heartbeat_at` (`TIMESTAMPTZ`, not null, default `now()`)
* `total_score` (`NUMERIC(8,2)`, nullable)
* `max_score` (`NUMERIC(8,2)`, nullable)
* `correct_count` (`INTEGER`, nullable)
* `wrong_count` (`INTEGER`, nullable)
* `unattempted_count` (`INTEGER`, nullable)
* `accuracy_pct` (`NUMERIC(5,2)`, nullable)
* `rank` (`INTEGER`, nullable)
* `percentile` (`NUMERIC(5,2)`, nullable)
* Unique constraint: `(test_id, student_id)`
* Index: `(test_id, status, total_score DESC)`

### 4.7 `attempt_responses`
Stores the current state of each question for an attempt.
* `id` (`UUID`, PK, default random)
* `attempt_id` (`UUID`, not null, FK $\rightarrow$ `test_attempts.id` `ON DELETE CASCADE`)
* `question_id` (`UUID`, not null, FK $\rightarrow$ `questions.id`)
* `selected_answer` (`JSONB`, nullable)
  * `SINGLE_CHOICE`: `{ "optionId": "<uuid>" }` or `null`
  * `MULTIPLE_CHOICE`: `{ "optionIds": ["<uuid1>", "..."] }` or `null`
  * `INTEGER`: `{ "value": 12 }` or `null`
  * `DECIMAL`: `{ "value": 3.14 }` or `null`
* `palette_status` (`VARCHAR(30)`, not null, default `'NOT_VISITED'`) — `'NOT_VISITED' | 'NOT_ANSWERED' | 'ANSWERED' | 'MARKED_REVIEW' | 'ANSWERED_MARKED_REVIEW'`
* `time_spent_seconds` (`INTEGER`, not null, default `0`)
* `change_count` (`INTEGER`, not null, default `0`)
* `marks_awarded` (`NUMERIC(6,2)`, nullable)
* `is_correct` (`BOOLEAN`, nullable)
* Unique constraint: `(attempt_id, question_id)`

### 4.8 `attempt_event_logs`
Append-only audit log of every question open, answer change, clear, or review toggle.
* `id` (`BIGSERIAL`, PK)
* `attempt_id` (`UUID`, not null, FK $\rightarrow$ `test_attempts.id` `ON DELETE CASCADE`)
* `question_id` (`UUID`, not null, FK $\rightarrow$ `questions.id`)
* `event_type` (`VARCHAR(30)`, not null) — `'QUESTION_OPENED' | 'ANSWER_SAVED' | 'ANSWER_CHANGED' | 'ANSWER_CLEARED' | 'MARKED_REVIEW'`
* `previous_answer` (`JSONB`, nullable)
* `new_answer` (`JSONB`, nullable)
* `duration_delta_sec` (`INTEGER`, not null, default `0`)
* `server_timestamp` (`TIMESTAMPTZ`, not null, default `now()`)
* Index: `(attempt_id, server_timestamp ASC)`

---

## 5. Authentication, RBAC & Answer-Key Protection

### 5.1 Password Hashing & Token Flow
1. **Registration (`POST /api/v1/auth/register`):**
   * Always assigns `role: 'STUDENT'` (never trusts a `role` field from public signup bodies).
   * Hashes password with `argon2.hash(password)` using Argon2id defaults.
   * Normalizes `email` to `email.trim().toLowerCase()`.
2. **Login (`POST /api/v1/auth/login`):**
   * Verifies user exists and `is_active === true`; verifies `argon2.verify(user.passwordHash, password)`.
   * Signs a short-lived **Access Token** (`15m`) containing `{ sub: user.id, role: user.role }`.
   * Generates a 32-byte random **Refresh Token**, stores its SHA-256 hash in Redis (`refresh:{tokenHash}`) with TTL `REFRESH_TOKEN_TTL_SECONDS` and value `{ userId: user.id, role: user.role, rotated: false }`, and sets it as an `HttpOnly`, `SameSite=Strict`, `Secure` (in production) cookie.
3. **Refresh Token Rotation (`POST /api/v1/auth/refresh`):**
   * Reads `refreshToken` from cookie, hashes it, and looks up `refresh:{tokenHash}` in Redis.
   * If missing or already marked `rotated: true`, **revoke all sessions for that `userId`** (token reuse detection) and return `401 Unauthorized`.
   * Otherwise, mark old token as used/delete it, generate a new refresh token in Redis, set the new cookie, and return a fresh access token.
4. **Logout (`POST /api/v1/auth/logout`):**
   * Deletes `refresh:{tokenHash}` from Redis and clears the refresh cookie.

### 5.2 RBAC & Ownership Middleware
* `authenticate`: Extracts `Bearer <token>` from `Authorization` header, verifies JWT signature and expiry, attaches `request.user = { id, role }` to the Fastify request.
* `authorize(...allowedRoles)`: Checks `allowedRoles.includes(request.user.role)`; throws `403 FORBIDDEN` otherwise.
* **Ownership rule:** Any route operating on an attempt (`POST /attempts/:attemptId/sync`, `POST /attempts/:attemptId/submit`) must verify `attempt.studentId === request.user.id` (or `request.user.role === 'ADMIN'` for admin inspection routes).

### 5.3 Sanitization Helper (`src/common/sanitizer.ts`)
Never pass raw `questions` rows to student attempt/exam endpoints. Build a dedicated sanitizer that returns only:
* Test metadata (`id`, `title`, `description`, `durationSeconds`, `startWindow`, `endWindow`)
* Sections (`id`, `title`, `orderIndex`, `sectionTimeLimit`)
* Questions (`id`, `sectionId`, `questionType`, `contentText`, `imageUrl`, `orderIndex`, `markingScheme`)
* Options (`id`, `questionId`, `optionText`, `imageUrl`, `orderIndex`)

`correct_answer` and `explanation_text` are excluded until results are published.

---

## 6. Test Engine, Server Timer & Telemetry (`src/modules/attempts/`)

### 6.1 Starting or Resuming an Attempt (`POST /api/v1/tests/:testId/start`)
1. Authenticate student (`role === 'STUDENT'`).
2. Fetch test by `testId`. Verify:
   * Test exists (`404` if not).
   * `test.isPublished === true` (`403` or `400` if unpublished).
   * `now >= test.startWindow && now < test.endWindow` (`400` if outside active window).
3. Check if a `test_attempts` record already exists for `(testId, studentId)`:
   * If `status !== 'IN_PROGRESS'`, return `409 Conflict` (`ATTEMPT_ALREADY_SUBMITTED`).
   * If `status === 'IN_PROGRESS'` and `now >= attempt.expiresAt`, trigger/ensure auto-submit and return `409 Conflict` (`ATTEMPT_EXPIRED`).
   * If `status === 'IN_PROGRESS'` and `now < attempt.expiresAt`, load existing `attempt_responses` and return the active session so a page refresh or network drop resumes seamlessly.
4. For a brand-new attempt inside a PostgreSQL transaction (`db.transaction`):
   * Compute `expiresAt = new Date(Math.min(now.getTime() + test.durationSeconds * 1000, new Date(test.endWindow).getTime()))`.
   * Insert into `test_attempts` with `status: 'IN_PROGRESS'`, `startedAt: now`, `expiresAt`, `lastHeartbeatAt: now`.
   * Query all question IDs across all sections of `testId`, and bulk-insert `attempt_responses` rows with `paletteStatus: 'NOT_VISITED'`, `timeSpentSeconds: 0`, `changeCount: 0`.
5. Schedule BullMQ delayed job:
   * Queue: `attempt-lifecycle`
   * Job name: `'auto-submit'`
   * Job ID: `auto-submit:${attempt.id}`
   * Delay: `Math.max(0, expiresAt.getTime() - Date.now() + 1500)` (1.5s buffer after exact expiration).
6. Return `201 Created` with `{ attempt, paper, responses, serverNow: now.toISOString() }`.

### 6.2 Syncing Answers, Time Deltas & Event Logs (`POST /api/v1/attempts/:attemptId/sync`)
Supports `Idempotency-Key` header (recommended for every client sync/heartbeat).

Expected request body (`Zod` validated):
```json
{
  "questionId": "uuid-of-question",
  "selectedAnswer": { "optionId": "uuid-of-option" },
  "paletteStatus": "ANSWERED",
  "timeSpentDeltaSec": 14,
  "eventType": "ANSWER_SAVED"
}
```

Step-by-step execution:
1. Verify `request.user.role === 'STUDENT'`.
2. Load `test_attempts` by `attemptId`. Verify `attempt.studentId === request.user.id` (`403` if mismatch).
3. Verify `attempt.status === 'IN_PROGRESS'` (`409` if already submitted/graded).
4. Check deadline: `const now = new Date(); if (now > attempt.expiresAt)`:
   * Enqueue `auto-submit` immediately if needed and return `409 Conflict` (`ATTEMPT_EXPIRED`).
5. Verify `questionId` belongs to `attempt.testId` and validate `selectedAnswer` shape for `question.questionType` (e.g., for `SINGLE_CHOICE`, ensure `optionId` belongs to `questionId`; for `MULTIPLE_CHOICE`, ensure all `optionIds` belong to `questionId` with no duplicates; for `INTEGER`, ensure `Number.isInteger(value)`; for `DECIMAL`, ensure `Number.isFinite(value)`).
6. Clamp `timeSpentDeltaSec` to prevent time spoofing:
   * `const elapsedSinceHeartbeatSec = Math.max(0, Math.ceil((now.getTime() - new Date(attempt.lastHeartbeatAt).getTime()) / 1000) + 3);`
   * `const maxRemainingTotalTimeSec = Math.max(0, Math.floor((now.getTime() - new Date(attempt.startedAt).getTime()) / 1000) - totalTimeAlreadyRecordedSec);`
   * `const clampedDelta = Math.max(0, Math.min(payload.timeSpentDeltaSec ?? 0, elapsedSinceHeartbeatSec, maxRemainingTotalTimeSec));`
7. Inside `db.transaction`:
   * Lock the `attempt_responses` row (`SELECT ... FOR UPDATE`).
   * Compare `prevAnswer = existingResponse.selectedAnswer` vs `nextAnswer = payload.selectedAnswer ?? null`.
   * Determine if answer changed: `const answerChanged = JSON.stringify(prevAnswer) !== JSON.stringify(nextAnswer);`
   * Compute `nextChangeCount = existingResponse.changeCount + (answerChanged ? 1 : 0)`.
   * Update `attempt_responses`:
     * `selectedAnswer: nextAnswer`
     * `paletteStatus: payload.paletteStatus`
     * `timeSpentSeconds: existingResponse.timeSpentSeconds + clampedDelta`
     * `changeCount: nextChangeCount`
   * Insert into `attempt_event_logs`:
     * `attemptId`, `questionId`, `eventType: payload.eventType` (or `'ANSWER_CHANGED'` when `answerChanged` and `nextAnswer !== null`, `'ANSWER_CLEARED'` when `prevAnswer !== null && nextAnswer === null`), `previousAnswer: prevAnswer`, `newAnswer: nextAnswer`, `durationDeltaSec: clampedDelta`, `serverTimestamp: now`.
   * Update `test_attempts.lastHeartbeatAt = now`.
8. Return `200 OK` with updated response summary and `serverNow: now.toISOString()`.

### 6.3 Manual Submission & BullMQ Auto-Submit Worker
* **Manual Submit (`POST /api/v1/attempts/:attemptId/submit`):**
  1. Verify ownership and `role === 'STUDENT'`.
  2. Atomically transition inside a transaction/conditional update:
     ```sql
     UPDATE test_attempts
     SET status = 'SUBMITTED', submitted_at = NOW()
     WHERE id = :attemptId AND student_id = :studentId AND status = 'IN_PROGRESS'
     RETURNING id, test_id;
     ```
  3. If no row updated, return `409 Conflict` (`ATTEMPT_NOT_IN_PROGRESS`).
  4. Attempt to remove delayed job `auto-submit:${attemptId}` from `attempt-lifecycle` queue (ignore if already fired).
  5. Enqueue job `'grade-attempt'` with `{ attemptId }` in `evaluation` queue.
  6. Return `200 OK` (`{ attemptId, status: 'SUBMITTED', submittedAt }`).

* **Auto-Submit Worker (`src/workers/autoSubmit.worker.ts`):**
  1. Listens to `attempt-lifecycle` queue for `'auto-submit'`.
  2. Atomically updates only if still `IN_PROGRESS`:
     ```sql
     UPDATE test_attempts
     SET status = 'AUTO_SUBMITTED', submitted_at = expires_at
     WHERE id = :attemptId AND status = 'IN_PROGRESS'
     RETURNING id, test_id;
     ```
  3. If updated, enqueues `'grade-attempt'` with `{ attemptId }` in `evaluation` queue. If already `SUBMITTED` or `GRADED`, exits cleanly (idempotent).

---

## 7. Evaluation, Accuracy, Ranks & Percentiles (`src/modules/evaluation/`)

Keep `evaluator.service.ts` **pure** (no DB calls inside question grading functions) so you can unit-test every question type and edge case easily.

### 7.1 Grading Each Question Type
Given a question (`questionType`, `markingScheme`, `correctAnswer`) and `selectedAnswer`:

1. **Unattempted Check:**
   * If `selectedAnswer === null` or `selectedAnswer === undefined`, or for `MULTIPLE_CHOICE` `(!Array.isArray(selectedAnswer.optionIds) || selectedAnswer.optionIds.length === 0)`:
     * `marksAwarded = markingScheme.unattempted ?? 0`
     * `isCorrect = null` (counts as unattempted, **not** wrong).

2. **`SINGLE_CHOICE`:**
   * Expected: `{ optionId: string }`, Selected: `{ optionId: string }`.
   * If `selected.optionId === correct.optionId`: `marks = markingScheme.positive`, `isCorrect = true`.
   * Else: `marks = markingScheme.negative`, `isCorrect = false`.

3. **`MULTIPLE_CHOICE`:**
   * Expected set: `correctSet = new Set(correct.optionIds)`.
   * Selected set: `selectedSet = new Set(selected.optionIds)`.
   * Check for any wrong selection: `hasWrong = [...selectedSet].some(id => !correctSet.has(id))`.
   * Count matched correct options: `matchedCorrect = [...selectedSet].filter(id => correctSet.has(id)).length`.
   * If `hasWrong`:
     * `marks = markingScheme.negative`, `isCorrect = false`.
   * Else if `matchedCorrect === correctSet.size && selectedSet.size === correctSet.size`:
     * `marks = markingScheme.positive`, `isCorrect = true`.
   * Else (strict subset of correct options, zero wrong options):
     * If `markingScheme.partialMode === 'PER_CORRECT_OPTION'`:
       * `marks = Math.min(markingScheme.positive, matchedCorrect * (markingScheme.partialMark ?? 0))`
       * `isCorrect = false` (not full credit)
     * Else:
       * `marks = markingScheme.negative`, `isCorrect = false`.

4. **`INTEGER`:**
   * Expected: `{ value: number }`, Selected: `{ value: number }`.
   * If `typeof selected.value === 'number' && Number.isInteger(selected.value) && selected.value === correct.value`:
     * `marks = markingScheme.positive`, `isCorrect = true`.
   * Else:
     * `marks = markingScheme.negative`, `isCorrect = false`.

5. **`DECIMAL`:**
   * Expected: `{ min: number, max: number }`, Selected: `{ value: number }`.
   * If `typeof selected.value === 'number' && Number.isFinite(selected.value) && selected.value >= correct.min && selected.value <= correct.max`:
     * `marks = markingScheme.positive`, `isCorrect = true`.
   * Else:
     * `marks = markingScheme.negative`, `isCorrect = false`.

### 7.2 Attempt Totals & Accuracy
After grading all `attempt_responses` for an attempt:
* `totalScore`: sum of `marksAwarded` across all questions in the attempt.
* `maxScore`: sum of `markingScheme.positive` across all questions in the test.
* `correctCount`: count of responses where `isCorrect === true`.
* `wrongCount`: count of responses where `isCorrect === false`.
* `unattemptedCount`: count of responses where `isCorrect === null`.
* `attemptedCount = correctCount + wrongCount`.
* `accuracyPct`:
  $$\text{accuracyPct} = \begin{cases} 0.00 & \text{if } \text{attemptedCount} = 0 \\ \text{round}\left(\frac{\text{correctCount}}{\text{attemptedCount}} \times 100,\ 2\right) & \text{otherwise} \end{cases}$$

Update each `attempt_responses` row (`marksAwarded`, `isCorrect`) and update `test_attempts` (`totalScore`, `maxScore`, `correctCount`, `wrongCount`, `unattemptedCount`, `accuracyPct`, `status: 'GRADED'`).

### 7.3 Ranks & Percentiles
Schedule a debounced or queued job `'recalculate-rankings'` with `{ testId }` after an attempt transitions to `'GRADED'`.

Using PostgreSQL window functions across all `'GRADED'` attempts for `testId`:
```sql
WITH ranked AS (
  SELECT
    id,
    RANK() OVER (ORDER BY total_score DESC) AS computed_rank,
    COUNT(*) OVER () AS total_candidates
  FROM test_attempts
  WHERE test_id = :testId
    AND status = 'GRADED'
)
UPDATE test_attempts AS ta
SET
  rank = ranked.computed_rank,
  percentile = ROUND(
    ((ranked.total_candidates - ranked.computed_rank)::numeric / GREATEST(ranked.total_candidates, 1)) * 100,
    2
  )
FROM ranked
WHERE ta.id = ranked.id;
```

---

## 8. Error Handling, Rate Limiting & Operations

### 8.1 Consistent Error Shape
All errors thrown in services or route handlers should map to a clean JSON response:
```json
{
  "error": {
    "code": "ATTEMPT_EXPIRED",
    "message": "The test attempt time limit has expired.",
    "details": null
  }
}
```
Map Zod validation failures to `400 VALIDATION_ERROR` with field-level issues, authentication failures to `401 UNAUTHORIZED`, role/ownership violations to `403 FORBIDDEN`, missing records to `404 NOT_FOUND`, and invalid state transitions/duplicates to `409 CONFLICT`.

### 8.2 Rate Limiting (`@fastify/rate-limit` + Redis)
* Global baseline: e.g. `120` requests per minute per IP.
* `POST /api/v1/auth/login`: strict limit (e.g. `10` requests per minute per IP) to slow credential stuffing.
* `POST /api/v1/attempts/:attemptId/sync`: higher limit (e.g. `120` requests per minute per user) so rapid question switching and periodic heartbeats never get throttled during normal exam taking.

### 8.3 Health Checks & Graceful Shutdown (`src/server.ts`)
* `GET /health/live`: Returns `200 { status: 'ok' }` if Node event loop is responsive.
* `GET /health/ready`: Runs a quick DB check (`SELECT 1`) and Redis `PING`; returns `200 { status: 'ready' }` or `503 { status: 'not_ready' }`.
* On `SIGTERM` / `SIGINT`:
  1. Stop accepting new HTTP requests (`await app.close()`).
  2. Close BullMQ workers (`await autoSubmitWorker.close()`, `await gradingWorker.close()`).
  3. Close Redis and PostgreSQL pool connections so in-flight queries finish cleanly.

---

## 9. Handoff Checklist for Part 2 (Teammates)

Once your Part 1 foundation (`db/schema.ts`, `auth/*`, `attempts/*`, `evaluation/*`, `workers/*`, and `app.ts`) is working locally:
1. Export your Drizzle schema types and helper types (`MarkingScheme`, `StudentAnswer`, `PaletteStatus`) so teammates get full TypeScript autocomplete.
2. Provide `authenticate` and `authorize('ADMIN')` / `authorize('STUDENT')` middleware.
3. Give teammates exact endpoint contracts for:
   * **Test Authoring (`ADMIN`):** `POST /api/v1/tests`, `PATCH /api/v1/tests/:testId`, `POST /api/v1/tests/:testId/sections`, `POST /api/v1/sections/:sectionId/questions`, `POST /api/v1/media/presigned-url`.
   * **Student Analytics (`STUDENT`):** `GET /api/v1/student/dashboard`, `GET /api/v1/student/attempts/:attemptId/analysis`.
   * **Admin Proctoring & Audit (`ADMIN`):** `GET /api/v1/admin/tests/:testId/live`, `GET /api/v1/admin/attempts/:attemptId/audit`.