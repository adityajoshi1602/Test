# Dev 1 Backend — What Was Built & Verified

This document explains everything completed for the **core backend (Dev 1)** of our Computer-Based Testing (CBT) platform in plain, easy-to-follow language for teammates.

---

## 1. What This Backend Does (In Simple Terms)

Think of this backend as the **brain and referee** of the online exam system:

- **Fair & Cheat-Resistant:** When a student starts an exam, the server sends them the questions and options **without** the correct answers or solutions. The server also keeps the official clock—if a student's internet drops or they refresh the page, they can resume right where they left off, and if time runs out, the server automatically submits the exam for them.
- **Reliable on Slow or Spotty Internet:** Every answer click, review mark, or time update is saved with a unique ID (`idempotencyKey`). If the student's browser retries the same save request twice due to bad Wi-Fi, the server won't double-count their time or mess up their history.
- **Automatic Grading & Rankings:** As soon as an exam is submitted (either by the student or automatically when time expires), background workers grade all answers, calculate accuracy, and compute each student's **rank** and **percentile**. Results stay hidden until an admin publishes them.

---

## 2. Everything Built & Completed (Dev 1 Scope)

### Database & Setup
- **8 PostgreSQL Tables** (defined in `backend/src/common/db/schema.ts` with SQL migrations in `backend/drizzle/`):
  - `users` — Admin and Student accounts.
  - `tests` — Exam title, description, duration, start/end time window, and `is_published` / `results_published` flags.
  - `sections` — Subject sections inside a test (e.g., Physics, Math) with optional per-section time limits.
  - `questions` — Supports 4 question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `INTEGER`, `DECIMAL`), marking rules, and ground-truth answers.
  - `question_options` — Multiple-choice options linked to questions.
  - `test_attempts` — Tracks each student's exam session, start time, hard deadline (`expires_at`), last activity (`last_heartbeat_at`), final score, accuracy, rank, and percentile.
  - `attempt_responses` — Stores the student's current answer, palette status (`NOT_VISITED`, `NOT_ANSWERED`, `ANSWERED`, `MARKED_FOR_REVIEW`), time spent per question, and how many times they changed their answer.
  - `attempt_event_logs` — An uneditable, step-by-step history of every action a student takes during the exam (`OPENED`, `ANSWER_CHANGED`, `CLEARED`, `MARKED_REVIEW`, `HEARTBEAT`).
- **Database Scripts & Queues:**
  - `npm run db:reset` and `npm run db:seed` to set up a clean database with sample users, a published test, and all 4 question types.
  - Redis + BullMQ background job queues (`attempt-auto-submit`, `attempt-grading`, `test-ranking`).

### Exam Paper Protection
- **Zero Answer Leakage:** Before sending an exam paper to a student, `sanitizeTestPaper` (`backend/src/modules/tests/sanitizer.ts`) removes `isCorrect`, `correctAnswer`, and `explanationText`.
- **Fast Dual Caching:** Redis stores two separate copies of each test—one safe copy for students (`paper:student:<testId>`) and one full copy for the server's grading worker (`paper:grading:<testId>`).
- **Edit Lock:** Once at least one student starts a test, `assertTestEditable` prevents editing the test structure, questions, options, or marking rules mid-exam.

### Test-Taking Engine (`start`, `sync`, `submit`)
- **Start / Resume (`POST /api/v1/tests/:testId/start`):**
  - Checks that the test is published and currently within its allowed start/end window.
  - If the student already has an active session, resumes it seamlessly. If they already finished the test, blocks restarting with `409 ATTEMPT_ALREADY_COMPLETED`.
  - Sets the hard deadline (`expires_at`) and schedules an automatic submission job in BullMQ.
- **Sync Answers & Time (`POST /api/v1/attempts/:attemptId/sync`):**
  - Handles `VISIT`, `SAVE_ANSWER`, `MARK_REVIEW`, and `CLEAR_ANSWER` actions.
  - Uses Redis `idempotencyKey` tracking so retried requests return the previous result without double-counting time or change counts.
  - **Anti-Cheat Time Clamping:** Even if a modified client claims it spent 5,000 seconds in a 5-second window, `clampTimeDelta` caps the time to actual wall-clock time elapsed.
  - **Section Time Limits:** If a section has a time limit configured, saving an answer after that limit is reached returns `422 SECTION_TIME_EXCEEDED`.
  - Records every action in `attempt_event_logs`.
- **Manual Submit (`POST /api/v1/attempts/:attemptId/submit`):**
  - Safely marks the attempt as `SUBMITTED` (clamping `submitted_at` to `expires_at` if needed), cancels the scheduled auto-submit job, and queues the attempt for grading.

### Automatic Submission & Grading Workers (`backend/src/workers/index.ts`)
- **Auto-Submit Worker:** Runs when a student's exam deadline + grace period expires. If the student hasn't submitted yet, it automatically marks the attempt `AUTO_SUBMITTED` and sends it for grading.
- **Grading Worker (`evaluator.ts` & `grading.service.ts`):** Grades all 4 question types cleanly:
  - `SINGLE_CHOICE`: Full positive marks for the right option, negative marks for a wrong one, `0` if skipped.
  - `MULTIPLE_CHOICE`: Full marks if all correct options are picked with no wrong ones; negative marks if any wrong option is picked; **partial positive marks** (when enabled) if a subset of correct options is picked with zero wrong ones.
  - `INTEGER`: Exact whole-number match.
  - `DECIMAL`: Checks if the student's number falls within the allowed `[min, max]` range.
- **Ranking Worker:** Waits a short debounce window (`RANK_DEBOUNCE_MS`) so simultaneous submissions are grouped together, then calculates `rank` and `percentile` for all graded attempts on that test.

### Results Gating & Server Health
- **Results Endpoint (`GET /api/v1/attempts/:attemptId/results`):** Only returns scores, ranks, correct answers, and explanations after the attempt is `GRADED` **and** `tests.results_published` is `true` (otherwise returns `403 RESULTS_NOT_PUBLISHED`).
- **Health Checks & Clean Shutdown:** Includes `/health`, `/health/live`, and `/health/ready` (which verifies PostgreSQL and Redis are both reachable), plus `SIGTERM`/`SIGINT` handlers so the API server and workers finish active work before shutting down.

---

## 3. Bugs Caught & Fixed During Testing

During our end-to-end audit on Windows, we found and fixed five issues:
1. **Windows BullMQ Job IDs:** Changed BullMQ job IDs to use hyphens (`autosubmit-<id>`, `grade-<id>`, `rank-<id>`) instead of colons, which avoids key/ID parsing issues in BullMQ on Windows/Memurai.
2. **PostgreSQL Array Query Fix (`attempts.service.ts`):** Replaced `= ANY(...)` with Drizzle's `sql.join(...)` for section question time queries so PostgreSQL executes `IN (...)` reliably.
3. **Per-Test Ranking Debounce Fix (`grading.service.ts`):** Fixed an escaped template string (`rank-$\{attempt.testId}` → `rank-${attempt.testId}`) so each test gets its own separate ranking debounce job.
4. **Strict Section Time Limit Check (`attempts.service.ts`):** Removed an extra `clampedDelta > 0` condition so `SAVE_ANSWER` is still blocked with `422 SECTION_TIME_EXCEEDED` once a section's time limit is reached, even on a `0`-second delta request.
5. **Health Endpoint Alias (`app.ts`):** Added `GET /health` alongside `GET /health/live` and `GET /health/ready`.

---

## 4. How Everything Was Tested & Verified

All automated checks passed against the live local API server, BullMQ workers, PostgreSQL (`cbt_db`), and Redis (Memurai):

- **End-to-End Verification Suite (`npm run verify:dev1` via `backend/scripts/verify-dev1.ts`):** Passed all 7 live test scenarios:
  1. Health probes (`/health`, `/health/live`, `/health/ready`).
  2. Starting an attempt, confirming zero answer leakage in the paper, resuming an active attempt, and blocking restarts after submission.
  3. Syncing (`VISIT`, `SAVE_ANSWER`, `MARK_REVIEW`, `CLEAR_ANSWER`), replaying the same `idempotencyKey` without double-counting, and clamping inflated time deltas.
  4. Enforcing section time limits (`422 SECTION_TIME_EXCEEDED`).
  5. Verifying `attempt_event_logs` audit entries and `403 RESULTS_NOT_PUBLISHED` gating.
  6. Multi-student grading across all 4 question types (including partial credit), `RANK()`, and `percentile` calculation.
  7. BullMQ auto-submit worker automatically submitting and grading an expired attempt past `expiresAt`.
- **Unit Tests (`npm test` via Vitest):** 3 test files, 8 tests passed (`timeClamp.test.ts`, `sanitizer.test.ts`, `evaluator.test.ts`).
- **TypeScript Typecheck (`npm run typecheck`):** Passed with 0 errors.
- **Production Build (`npm run build`):** Passed (`dist/` compiled cleanly).

---

## 5. How Teammates Can Run & Connect to It (Dev 2 Handoff)

### Running Locally (Windows, No Docker)
1. **Start Services:**
   - Ensure **PostgreSQL 16** is running with database `cbt_db`.
   - Ensure **Redis 7 / Memurai** is running on `127.0.0.1:6379` (with `maxmemory-policy noeviction` and `appendonly yes`).
2. **Configure & Seed (from `backend/`):**
   ```powershell
   cp .env.example .env
   npm install
   npm run db:reset
   npm run db:seed
   ```
3. **Start API & Workers (in two separate terminals inside `backend/`):**
   ```powershell
   # Terminal 1: Fastify HTTP API (default port 4000)
   npm run dev

   # Terminal 2: BullMQ Background Workers (auto-submit, grading, ranking)
   npm run worker:dev
   ```
4. **Run Verification Anytime:**
   ```powershell
   npm run verify:dev1
   npm test
   npm run typecheck
   ```

### Notes for Dev 2 Integration
- **Auth Guard (`backend/src/modules/auth/auth.guard.ts`):** Dev 1 currently reads `x-user-id` and `x-user-role` (`ADMIN` | `STUDENT`) headers in `authenticate` and `authorize(...)`. Dev 2 can replace `authenticate` with real JWT verification without changing any Dev 1 route handlers.
- **Test & Analytics Routes:** Full endpoint contracts are documented in `backend/API_CONTRACT.md`. Student `/results` responses remain automatically gated until `tests.results_published = true` and `status === 'GRADED'`.
