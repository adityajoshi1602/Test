# CBT Backend — Part 2 Complete Guide (25–30% Teammate Modules)

This document covers **Part 2** of your Node.js Computer-Based Testing (CBT) backend—the ~25–30% of endpoints that your teammates build on top of your **Part 1** database schema, authentication/RBAC middleware, test engine, and grading pipeline.

It is structured so teammates can build **Admin Test Authoring**, **Student Dashboard & Analysis**, and **Admin Live Monitoring & Audit** cleanly without touching core timer, state-machine, or evaluation internals.

---

## 1. Scope of Part 2 (~25–30% of Backend)

Teammates build three self-contained route modules under `/api/v1`:

1. **Admin Test Management & Media (~10%):** Create and publish tests, sections, questions, options, and `marking_scheme` / `correct_answer` configs, plus request presigned URLs for question/option diagram uploads.
2. **Student Dashboard & Detailed Analysis (~10%):** View test history, overall metrics, and question-by-question breakdowns (marks, accuracy, time spent, and personal answer-change logs).
3. **Admin Live Monitoring & Audit Trail (~5–10%):** Monitor active student attempts (`IN_PROGRESS`), heartbeats, remaining time, and inspect chronological `attempt_event_logs` for any attempt.

### Shared Foundation Provided by Part 1
Before teammates write route handlers, you provide:
* **Database Schema & Types (`src/db/schema.ts`):** All tables (`users`, `tests`, `sections`, `questions`, `question_options`, `test_attempts`, `attempt_responses`, `attempt_event_logs`) and exported TypeScript types.
* **Auth & RBAC Middleware (`src/middleware/authenticate.ts`, `src/middleware/authorize.ts`):** Verifies JWT access tokens and enforces `ADMIN` or `STUDENT` roles.
* **Error & Validation Standard (`src/common/errors.ts`, `zod`):** Consistent `AppError` handling and HTTP status codes (`400`, `401`, `403`, `404`, `409`).
* **Presigned Upload Helper (`src/common/storage.ts`):** Optional helper wrapping S3 / Cloudflare R2 presigned `PUT` URL generation.

---

## 2. Recommended Folder Structure for Part 2

```text
src/
├── common/
│   └── storage.ts                  # Presigned URL helper (S3 / R2) + MIME/size checks
└── modules/
    ├── admin-tests/
    │   ├── adminTests.schemas.ts   # Zod schemas for tests, sections, questions, media
    │   ├── adminTests.service.ts   # CRUD + cache invalidation + presigned URL logic
    │   └── adminTests.routes.ts    # ADMIN-only endpoints
    ├── student-analytics/
    │   ├── studentAnalytics.schemas.ts
    │   ├── studentAnalytics.service.ts
    │   └── studentAnalytics.routes.ts # STUDENT-only dashboard & analysis endpoints
    └── admin-monitoring/
        ├── adminMonitoring.schemas.ts
        ├── adminMonitoring.service.ts
        └── adminMonitoring.routes.ts  # ADMIN-only live roster & audit log endpoints
```

---

## 3. Module A: Admin Test Management & Media (`ADMIN` Role)

All routes in this module require `authenticate` and `authorize('ADMIN')`.

### 3.1 Endpoints

1. **`POST /api/v1/admin/tests`** — Create a new test.
   * **Body:**
     ```json
     {
       "title": "JEE Mock Test #1",
       "description": "Full syllabus mock test",
       "durationSeconds": 10800,
       "startWindow": "2026-12-10T04:00:00.000Z",
       "endWindow": "2026-12-10T14:00:00.000Z",
       "isPublished": false
     }
     ```
   * **Validation Rules:** `endWindow > startWindow`; `durationSeconds > 0`. Sets `createdBy = request.user.id`.
   * **Response (`201 Created`):** Created test record.

2. **`PATCH /api/v1/admin/tests/:testId`** — Update test details, `isPublished`, or `resultsPublished`.
   * **Behavior:** Validates `testId` exists (`404` if not). If `startWindow` or `endWindow` is updated, validates `endWindow > startWindow`. Invalidates any cached student paper for `testId` in Redis (`del test:student:${testId}`).
   * **Response (`200 OK`):** Updated test record.

3. **`GET /api/v1/admin/tests`** — List all tests (including unpublished drafts) for the admin portal.
   * **Response (`200 OK`):** Array of tests ordered by `createdAt DESC`.

4. **`POST /api/v1/admin/tests/:testId/sections`** — Create a section inside a test.
   * **Body:**
     ```json
     {
       "title": "Physics",
       "orderIndex": 1,
       "sectionTimeLimit": 3600
     }
     ```
   * **Validation Rules:** `testId` must exist (`404` if not). Handle unique `(testId, orderIndex)` conflict cleanly (`409 CONFLICT`).
   * **Response (`201 Created`):** Created section record.

5. **`POST /api/v1/admin/sections/:sectionId/questions`** — Create a question and its options (if choice-based).
   * **Body Example (`SINGLE_CHOICE`):**
     ```json
     {
       "questionType": "SINGLE_CHOICE",
       "contentText": "A block of mass $m$ slides down a frictionless incline of angle $\\theta$. Find acceleration.",
       "imageUrl": "https://cdn.example.com/questions/q1.png",
       "explanationText": "Component of gravity along incline is $mg \\sin\\theta$, so $a = g \\sin\\theta$.",
       "orderIndex": 1,
       "markingScheme": {
         "positive": 4,
         "negative": -1,
         "unattempted": 0,
         "partialMode": "NONE",
         "partialMark": 0
       },
       "options": [
         { "optionText": "$g \\sin\\theta$", "orderIndex": 0 },
         { "optionText": "$g \\cos\\theta$", "orderIndex": 1 },
         { "optionText": "$g \\tan\\theta$", "orderIndex": 2 },
         { "optionText": "$g$", "orderIndex": 3 }
       ],
       "correctOptionIndex": 0
     }
     ```
   * **Validation Rules by `questionType`:**
     * `SINGLE_CHOICE` / `MULTIPLE_CHOICE`: Must provide `options` (at least 2 options) and valid `correct_answer` matching created option IDs (or validated index mapped to option ID inside a transaction).
     * `INTEGER`: `correctAnswer` must be `{ "value": <integer> }` (`Number.isInteger(value)`).
     * `DECIMAL`: `correctAnswer` must be `{ "min": <number>, "max": <number> }` with `min <= max`.
   * **Behavior:** Insert `questions` and `question_options` inside a single `db.transaction`, then invalidate `test:student:${testId}` in Redis.
   * **Response (`201 Created`):** Created question + options.

6. **`PATCH /api/v1/admin/questions/:questionId`** — Update question text, image, explanation, marking scheme, or answer key.
   * **Behavior:** Re-validates `correctAnswer` against `question.questionType`, updates inside a transaction, and invalidates `test:student:${testId}` in Redis.
   * **Response (`200 OK`):** Updated question record.

7. **`POST /api/v1/admin/media/presigned-url`** — Generate a short-lived upload URL for question/option diagrams.
   * **Body:**
     ```json
     {
       "fileName": "circuit-diagram.png",
       "contentType": "image/png",
       "fileSizeBytes": 245000
     }
     ```
   * **Validation Rules:**
     * `contentType`: allowlist only `image/png`, `image/jpeg`, `image/webp`.
     * `fileSizeBytes`: positive and `<= 5 * 1024 * 1024` (5 MB max).
   * **Response (`200 OK`):**
     ```json
     {
       "uploadUrl": "https://r2-presigned-put-url...",
       "fileUrl": "https://cdn.example.com/uploads/2026/12/uuid.png",
       "expiresInSeconds": 300
     }
     ```

---

## 4. Module B: Student Dashboard & Analysis (`STUDENT` Role)

All routes in this module require `authenticate` and `authorize('STUDENT')`, and must filter/verify by `request.user.id`.

### 4.1 Endpoints

1. **`GET /api/v1/student/dashboard`** — Student test history, overall stats, and available tests.
   * **Query Params (optional):** `?status=ALL|IN_PROGRESS|GRADED`
   * **Data to Return:**
     * **Summary Stats:** `totalAttempts` (graded), `averageScore`, `averageAccuracyPct`, `bestPercentile`.
     * **Attempt History:** List of attempts for `studentId = request.user.id` joined with `tests` (`title`, `durationSeconds`, `resultsPublished`), showing `attemptId`, `testId`, `status`, `startedAt`, `submittedAt`, `totalScore` (only if `resultsPublished` or when `status === 'GRADED'` and policy allows), `maxScore`, `accuracyPct`, `rank`, `percentile`.
     * **Available Tests:** Published tests (`isPublished = true`) with the student's current attempt status (`NOT_STARTED`, `IN_PROGRESS`, `SUBMITTED`, `AUTO_SUBMITTED`, `GRADED`).
   * **Response (`200 OK`):** `{ summary, attempts, availableTests }`.

2. **`GET /api/v1/student/attempts/:attemptId/analysis`** — Detailed post-test breakdown for a student's own attempt.
   * **Authorization & Guard Checks:**
     1. Fetch `test_attempts` by `attemptId` (`404` if not found).
     2. Verify `attempt.studentId === request.user.id` (`403 FORBIDDEN` if another student).
     3. Verify `attempt.status === 'GRADED'` (`409 CONFLICT` if still `IN_PROGRESS` or awaiting grading).
     4. Check parent `tests.resultsPublished`:
        * If `resultsPublished === false`, return `403 FORBIDDEN` (`RESULTS_NOT_PUBLISHED`) with a clear message that results are not yet released.
   * **Data to Return:**
     * **Attempt Overview:** `totalScore`, `maxScore`, `correctCount`, `wrongCount`, `unattemptedCount`, `accuracyPct`, `rank`, `percentile`, total time taken (`submittedAt - startedAt` or sum of question time).
     * **Section-wise Breakdown:** Per section: `sectionId`, `title`, `score`, `maxScore`, `correctCount`, `wrongCount`, `unattemptedCount`, `timeSpentSeconds`, `accuracyPct`.
     * **Question-wise Breakdown:** For each question in order:
       * `questionId`, `questionType`, `contentText`, `imageUrl`, `options`
       * `selectedAnswer` (student's submitted answer)
       * `correctAnswer` (ground truth)
       * `explanationText`
       * `marksAwarded`, `maxMarks` (`markingScheme.positive`), `isCorrect` (`true` | `false` | `null`)
       * `timeSpentSeconds`, `changeCount`
       * `answerHistory`: ordered events from `attempt_event_logs` for `(attemptId, questionId)` where answers changed/cleared/saved (`eventType`, `previousAnswer`, `newAnswer`, `durationDeltaSec`, `serverTimestamp`).
   * **Response (`200 OK`):** Structured analysis payload.

---

## 5. Module C: Admin Live Monitoring & Audit Trail (`ADMIN` Role)

All routes in this module require `authenticate` and `authorize('ADMIN')`.

### 5.1 Endpoints

1. **`GET /api/v1/admin/tests/:testId/live`** — Monitor student attempts, timestamps, and live progress.
   * **Query Params (optional):** `?status=ALL|IN_PROGRESS|SUBMITTED|AUTO_SUBMITTED|GRADED`
   * **Data to Return:**
     * **Test Summary:** `testId`, `title`, `startWindow`, `endWindow`, `durationSeconds`, counts by status (`inProgressCount`, `submittedCount`, `autoSubmittedCount`, `gradedCount`).
     * **Student Rows:** Joined with `users` (`id`, `fullName`, `email`) and aggregated `attempt_responses`:
       * `attemptId`, `studentId`, `studentName`, `studentEmail`
       * `status`, `startedAt`, `expiresAt`, `submittedAt`, `lastHeartbeatAt`
       * `remainingSeconds`: `Math.max(0, Math.floor((new Date(attempt.expiresAt).getTime() - Date.now()) / 1000))` when `status === 'IN_PROGRESS'`, else `0`.
       * `connectionStatus`: for `IN_PROGRESS`, `'ACTIVE'` if `(now - lastHeartbeatAt) <= 30_000` (30s), else `'STALE'`.
       * `answeredCount` and `totalQuestionsCount` (from `attempt_responses`).
       * If graded: `totalScore`, `accuracyPct`, `rank`, `percentile`.
   * **Response (`200 OK`):** `{ test, summary, attempts }`.

2. **`GET /api/v1/admin/attempts/:attemptId/audit`** — Full question-level activity and answer-change timeline for an attempt.
   * **Guard Checks:** Fetch `test_attempts` by `attemptId` (`404` if not found).
   * **Data to Return:**
     * **Attempt & Student Info:** `attemptId`, `testId`, `studentId`, `studentName`, `studentEmail`, `status`, `startedAt`, `expiresAt`, `submittedAt`, `lastHeartbeatAt`.
     * **Question-Level Summary:** Per question: `questionId`, `orderIndex`, `sectionTitle`, `questionType`, `paletteStatus`, `selectedAnswer`, `timeSpentSeconds`, `changeCount`, `marksAwarded`, `isCorrect`.
     * **Chronological Event Timeline:** All rows from `attempt_event_logs` for `attemptId` ordered by `serverTimestamp ASC, id ASC`, enriched with `questionOrderIndex` and `sectionTitle` so admins can see exact timestamps of every question opened, answer changed, cleared, or marked for review.
   * **Response (`200 OK`):** `{ attempt, questionSummary, timeline }`.

---

## 6. Teammate Workflow & Guardrails

To keep integration smooth and avoid conflicts with Part 1:

1. **Never bypass `authenticate` or `authorize`:** Every route in `admin-tests` and `admin-monitoring` must use `authorize('ADMIN')`; every route in `student-analytics` must use `authorize('STUDENT')`.
2. **Always validate inputs with Zod:** Reject malformed UUIDs, invalid enums, or out-of-range numbers with `400` before hitting PostgreSQL.
3. **Use parameterized Drizzle queries:** Never interpolate user strings into raw SQL.
4. **Respect `resultsPublished`:** On student analysis routes, never return `correctAnswer` or `explanationText` if `test.resultsPublished === false`.
5. **Invalidate student cache on edits:** Whenever an admin creates/updates a test, section, question, or option, delete `test:student:${testId}` in Redis so students never receive stale questions.