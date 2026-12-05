# CBT Backend — Dev 1 API Contract

All application routes are prefixed with `/api/v1`.

## Authentication (Dev 1 Temporary Guard)
Until Dev 2 integrates JWT (`jose`), pass these headers on authenticated endpoints:
- `x-user-id`: `<uuid>`
- `x-user-role`: `ADMIN` | `STUDENT`

## Error Format
All errors return:
```json
{
  "error": {
    "code": "STRING_CODE",
    "message": "Human readable message",
    "details": null
  }
}
```

---

## 1. Health Probes

### `GET /health/live`
- **200 OK**: `{ "status": "ok", "timestamp": "ISO-8601" }`

### `GET /health/ready`
- **200 OK**: `{ "status": "ready", "checks": { "postgres": "up", "redis": "up" } }`
- **503 Service Unavailable**: `{ "status": "not_ready", "checks": { ... } }`

---

## 2. Attempts Engine (`STUDENT` Role)

### `POST /api/v1/tests/:testId/start`
Starts a new attempt or resumes an existing `IN_PROGRESS` attempt.
- **201 Created** (new) / **200 OK** (resumed):
  ```json
  {
    "resumed": false,
    "attempt": { "id": "uuid", "testId": "uuid", "studentId": "uuid", "status": "IN_PROGRESS", "startedAt": "...", "expiresAt": "...", "lastHeartbeatAt": "..." },
    "paper": { "id": "uuid", "title": "...", "durationSeconds": 3600, "sections": [] },
    "responses": [],
    "serverNow": "ISO-8601"
  }
  ```
  *Note: `isCorrect`, `correctAnswer`, and `explanationText` are stripped from `paper`.*
- **400**: `OUTSIDE_TEST_WINDOW`
- **403**: `TEST_NOT_PUBLISHED`
- **404**: `TEST_NOT_FOUND`
- **409**: `ATTEMPT_ALREADY_COMPLETED` | `ATTEMPT_EXPIRED`

### `POST /api/v1/attempts/:attemptId/sync`
Idempotently saves answers, updates palette status, clamps per-question time delta, and appends an immutable `attempt_event_logs` row.
- **Body:**
  ```json
  {
    "activeQuestionId": "uuid",
    "timeSpentDeltaSeconds": 12,
    "action": "SAVE_ANSWER",
    "selectedAnswer": { "optionIds": ["uuid"] },
    "idempotencyKey": "uuid"
  }
  ```
  - `action`: `"SAVE_ANSWER" | "CLEAR_ANSWER" | "MARK_REVIEW" | "VISIT"` (default `"VISIT"`).
  - `selectedAnswer`:
    - `SINGLE_CHOICE`: `{ "optionIds": ["uuid"] }`
    - `MULTIPLE_CHOICE`: `{ "optionIds": ["uuid1", "uuid2"] }`
    - `INTEGER`: `{ "value": 42 }`
    - `DECIMAL`: `{ "value": 3.14 }`
    - or `null`
- **200 OK**: `{ "response": { ... }, "clampedDeltaSeconds": 12, "serverNow": "ISO-8601" }`
- **400**: `VALIDATION_ERROR` | `INVALID_QUESTION_ID` | `INVALID_ANSWER_FORMAT` | `INVALID_OPTION_ID`
- **403**: `ATTEMPT_OWNERSHIP_DENIED`
- **409**: `ATTEMPT_NOT_IN_PROGRESS` | `ATTEMPT_EXPIRED` | `SYNC_IN_PROGRESS`
- **422**: `SECTION_TIME_EXCEEDED`

### `POST /api/v1/attempts/:attemptId/submit`
Atomically submits an `IN_PROGRESS` attempt, cancels pending auto-submit, and queues grading.
- **200 OK**: `{ "attemptId": "uuid", "status": "SUBMITTED", "submittedAt": "ISO-8601" }`
- **403**: `ATTEMPT_OWNERSHIP_DENIED`
- **404**: `ATTEMPT_NOT_FOUND`
- **409**: `ATTEMPT_NOT_IN_PROGRESS`

---

## 3. Results (`STUDENT` | `ADMIN` Role)

### `GET /api/v1/attempts/:attemptId/results`
Returns full graded results, rank, percentile, and question-by-question breakdown (including `correctAnswer` and `explanationText`).
- **200 OK**: `{ "attempt": { ... }, "questions": [ ... ] }`
- **403**: `ATTEMPT_OWNERSHIP_DENIED` | `RESULTS_NOT_PUBLISHED`
- **404**: `ATTEMPT_NOT_FOUND`
- **409**: `ATTEMPT_NOT_GRADED`
