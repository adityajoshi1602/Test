import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { eq, inArray } from 'drizzle-orm';
import { db, closeDb } from '../src/common/db/index.js';
import {
  users,
  tests,
  sections,
  questions,
  questionOptions,
  testAttempts,
  attemptEventLogs,
} from '../src/common/db/schema.js';
import { closeRedis, redis } from '../src/common/redis/index.js';
import { env } from '../src/common/config/env.js';

const BASE_URL = process.env['VERIFY_BASE_URL'] ?? `http://127.0.0.1:${env.PORT}`;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api<T = Record<string, unknown>>(
  path: string,
  options: {
    method?: string;
    userId?: string;
    role?: 'ADMIN' | 'STUDENT';
    body?: unknown;
  } = {},
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.userId && options.role) {
    headers['x-user-id'] = options.userId;
    headers['x-user-role'] = options.role;
  }
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const text = await res.text();
  const data = (text ? JSON.parse(text) : {}) as T;
  return { status: res.status, data };
}

async function waitFor<T>(
  fn: () => Promise<T | null>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await sleep(400);
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
}

async function main(): Promise<void> {
  console.log(`\n=== Dev 1 E2E Verification Suite (${BASE_URL}) ===\n`);

  // 1. Health Probes
  console.log('1. Checking health probes...');
  const h1 = await api('/health');
  assert.equal(h1.status, 200);
  assert.equal(h1.data['status'], 'ok');

  const h2 = await api('/health/live');
  assert.equal(h2.status, 200);
  assert.equal(h2.data['status'], 'ok');

  const h3 = await api('/health/ready');
  assert.equal(h3.status, 200);
  assert.equal(h3.data['status'], 'ready');
  console.log('   [PASS] /health, /health/live, /health/ready');

  // Fixture IDs
  const adminId = randomUUID();
  const student1Id = randomUUID();
  const student2Id = randomUUID();
  const student3Id = randomUUID();
  const mainTestId = randomUUID();
  const sectionLimitTestId = randomUUID();
  const autoSubmitTestId = randomUUID();

  try {
    // Seed isolated test users & tests
    await db.insert(users).values([
      {
        id: adminId,
        email: `verify-admin-${adminId}@cbt.local`,
        passwordHash: 'hash',
        fullName: 'Verify Admin',
        role: 'ADMIN',
      },
      {
        id: student1Id,
        email: `verify-s1-${student1Id}@cbt.local`,
        passwordHash: 'hash',
        fullName: 'Verify Student 1',
        role: 'STUDENT',
      },
      {
        id: student2Id,
        email: `verify-s2-${student2Id}@cbt.local`,
        passwordHash: 'hash',
        fullName: 'Verify Student 2',
        role: 'STUDENT',
      },
      {
        id: student3Id,
        email: `verify-s3-${student3Id}@cbt.local`,
        passwordHash: 'hash',
        fullName: 'Verify Student 3',
        role: 'STUDENT',
      },
    ]);

    const now = Date.now();
    const startWindow = new Date(now - 60_000);
    const endWindow = new Date(now + 3_600_000);

    // Main test with all 4 question types
    await db.insert(tests).values({
      id: mainTestId,
      title: 'Verify E2E Main Test',
      description: 'Automated verification test',
      durationSeconds: 1800,
      startWindow,
      endWindow,
      isPublished: true,
      resultsPublished: false,
      createdBy: adminId,
    });

    const sec1Id = randomUUID();
    const sec2Id = randomUUID();
    await db.insert(sections).values([
      { id: sec1Id, testId: mainTestId, title: 'Physics', orderIndex: 1 },
      { id: sec2Id, testId: mainTestId, title: 'Math', orderIndex: 2 },
    ]);

    const q1Id = randomUUID();
    const q1OptA = randomUUID();
    const q1OptB = randomUUID();
    const q2Id = randomUUID();
    const q2OptA = randomUUID();
    const q2OptB = randomUUID();
    const q2OptC = randomUUID();
    const q3Id = randomUUID();
    const q4Id = randomUUID();

    await db.insert(questions).values([
      {
        id: q1Id,
        sectionId: sec1Id,
        questionType: 'SINGLE_CHOICE',
        contentText: 'Q1 Single Choice',
        explanationText: 'Option A is correct',
        orderIndex: 1,
        markingScheme: { positive: 4, negative: 1, partial: false },
        correctAnswer: { optionIds: [q1OptA] },
      },
      {
        id: q2Id,
        sectionId: sec1Id,
        questionType: 'MULTIPLE_CHOICE',
        contentText: 'Q2 Multiple Choice',
        explanationText: 'A and C are correct',
        orderIndex: 2,
        markingScheme: { positive: 4, negative: 2, partial: true, partialMark: 2 },
        correctAnswer: { optionIds: [q2OptA, q2OptC] },
      },
      {
        id: q3Id,
        sectionId: sec2Id,
        questionType: 'INTEGER',
        contentText: 'Q3 Integer',
        explanationText: 'Answer is 42',
        orderIndex: 1,
        markingScheme: { positive: 4, negative: 1, partial: false },
        correctAnswer: { value: 42 },
      },
      {
        id: q4Id,
        sectionId: sec2Id,
        questionType: 'DECIMAL',
        contentText: 'Q4 Decimal',
        explanationText: 'Range [3.13, 3.15]',
        orderIndex: 2,
        markingScheme: { positive: 4, negative: 1, partial: false },
        correctAnswer: { min: 3.13, max: 3.15 },
      },
    ]);

    await db.insert(questionOptions).values([
      { id: q1OptA, questionId: q1Id, optionText: 'A', isCorrect: true, orderIndex: 0 },
      { id: q1OptB, questionId: q1Id, optionText: 'B', isCorrect: false, orderIndex: 1 },
      { id: q2OptA, questionId: q2Id, optionText: 'A', isCorrect: true, orderIndex: 0 },
      { id: q2OptB, questionId: q2Id, optionText: 'B', isCorrect: false, orderIndex: 1 },
      { id: q2OptC, questionId: q2Id, optionText: 'C', isCorrect: true, orderIndex: 2 },
    ]);

    // 2. Attempt Lifecycle (Start, Sanitized Paper, Resume)
    console.log('2. Testing attempt start, sanitization, and resume...');
    const start1 = await api<{
      resumed: boolean;
      attempt: { id: string };
      paper: {
        sections: Array<{
          questions: Array<Record<string, unknown> & { options: Array<Record<string, unknown>> }>;
        }>;
      };
      responses: unknown[];
    }>(`/api/v1/tests/${mainTestId}/start`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
    });
    assert.equal(start1.status, 201);
    assert.equal(start1.data.resumed, false);
    assert.equal(start1.data.responses.length, 4);

    // Verify zero answer leakage
    for (const sec of start1.data.paper.sections) {
      for (const q of sec.questions) {
        assert.equal('correctAnswer' in q, false, 'correctAnswer leaked in paper');
        assert.equal('explanationText' in q, false, 'explanationText leaked in paper');
        for (const opt of q.options) {
          assert.equal('isCorrect' in opt, false, 'isCorrect leaked in option');
        }
      }
    }

    const attempt1Id = start1.data.attempt.id;

    // Resume
    const resume1 = await api<{ resumed: boolean; attempt: { id: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', userId: student1Id, role: 'STUDENT' },
    );
    assert.equal(resume1.status, 200);
    assert.equal(resume1.data.resumed, true);
    assert.equal(resume1.data.attempt.id, attempt1Id);
    console.log('   [PASS] Start, sanitized paper, and resume');

    // 3. Sync Engine (VISIT, SAVE_ANSWER, MARK_REVIEW, CLEAR_ANSWER, Idempotency, Clamping)
    console.log('3. Testing sync engine, idempotency, and time clamping...');
    await sleep(2100); // allow ~2s wall-clock elapsed time

    const visitRes = await api<{ response: { status: string } }>(
      `/api/v1/attempts/${attempt1Id}/sync`,
      {
        method: 'POST',
        userId: student1Id,
        role: 'STUDENT',
        body: {
          activeQuestionId: q1Id,
          timeSpentDeltaSeconds: 1,
          action: 'VISIT',
          idempotencyKey: randomUUID(),
        },
      },
    );
    assert.equal(visitRes.status, 200);
    assert.equal(visitRes.data.response.status, 'NOT_ANSWERED');

    const saveIdemKey = randomUUID();
    const save1 = await api<{
      response: { status: string; changeCount: number; timeSpentSeconds: number };
      clampedDeltaSeconds: number;
    }>(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q1Id,
        timeSpentDeltaSeconds: 3600, // should be clamped
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q1OptA] },
        idempotencyKey: saveIdemKey,
      },
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.data.response.status, 'ANSWERED');
    assert.equal(save1.data.response.changeCount, 1);
    assert.ok(save1.data.clampedDeltaSeconds <= 10, 'timeSpentDeltaSeconds should be clamped');

    // Replay same idempotencyKey
    const replay1 = await api<{
      response: { changeCount: number; timeSpentSeconds: number };
    }>(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q1Id,
        timeSpentDeltaSeconds: 5,
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q1OptA] },
        idempotencyKey: saveIdemKey,
      },
    });
    assert.equal(replay1.status, 200);
    assert.equal(replay1.data.response.changeCount, save1.data.response.changeCount);
    assert.equal(replay1.data.response.timeSpentSeconds, save1.data.response.timeSpentSeconds);

    // MARK_REVIEW & CLEAR_ANSWER on Q2
    const markRes = await api<{ response: { status: string } }>(
      `/api/v1/attempts/${attempt1Id}/sync`,
      {
        method: 'POST',
        userId: student1Id,
        role: 'STUDENT',
        body: {
          activeQuestionId: q2Id,
          timeSpentDeltaSeconds: 0,
          action: 'MARK_REVIEW',
          idempotencyKey: randomUUID(),
        },
      },
    );
    assert.equal(markRes.status, 200);
    assert.equal(markRes.data.response.status, 'MARKED_FOR_REVIEW');

    await api(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q2Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q2OptA, q2OptB] },
        idempotencyKey: randomUUID(),
      },
    });

    const clearRes = await api<{ response: { status: string; selectedAnswer: unknown } }>(
      `/api/v1/attempts/${attempt1Id}/sync`,
      {
        method: 'POST',
        userId: student1Id,
        role: 'STUDENT',
        body: {
          activeQuestionId: q2Id,
          timeSpentDeltaSeconds: 0,
          action: 'CLEAR_ANSWER',
          idempotencyKey: randomUUID(),
        },
      },
    );
    assert.equal(clearRes.status, 200);
    assert.equal(clearRes.data.response.status, 'NOT_ANSWERED');
    assert.equal(clearRes.data.response.selectedAnswer, null);

    // Finalize Student 1 answers: Q1=+4, Q2=partial(+2), Q3=42(+4), Q4=3.14(+4) => Total 14/16
    await api(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q2Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q2OptA] },
        idempotencyKey: randomUUID(),
      },
    });
    await api(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q3Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { value: 42 },
        idempotencyKey: randomUUID(),
      },
    });
    await api(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q4Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { value: 3.14 },
        idempotencyKey: randomUUID(),
      },
    });
    console.log('   [PASS] Sync actions, idempotency replay, and time clamping');

    // 4. Section Time Limit Enforcement
    console.log('4. Testing section time limit enforcement...');
    await db.insert(tests).values({
      id: sectionLimitTestId,
      title: 'Verify Section Limit Test',
      durationSeconds: 300,
      startWindow,
      endWindow,
      isPublished: true,
      resultsPublished: false,
      createdBy: adminId,
    });
    const slSecId = randomUUID();
    const slQId = randomUUID();
    await db.insert(sections).values({
      id: slSecId,
      testId: sectionLimitTestId,
      title: 'Timed Section',
      orderIndex: 1,
      sectionTimeLimitSeconds: 2,
    });
    await db.insert(questions).values({
      id: slQId,
      sectionId: slSecId,
      questionType: 'INTEGER',
      contentText: 'Section limit Q',
      orderIndex: 1,
      markingScheme: { positive: 4, negative: 0, partial: false },
      correctAnswer: { value: 1 },
    });

    const slStart = await api<{ attempt: { id: string } }>(
      `/api/v1/tests/${sectionLimitTestId}/start`,
      { method: 'POST', userId: student1Id, role: 'STUDENT' },
    );
    assert.equal(slStart.status, 201);
    const slAttemptId = slStart.data.attempt.id;
    await sleep(3100);
    const slSync = await api<{ error: { code: string } }>(
      `/api/v1/attempts/${slAttemptId}/sync`,
      {
        method: 'POST',
        userId: student1Id,
        role: 'STUDENT',
        body: {
          activeQuestionId: slQId,
          timeSpentDeltaSeconds: 3,
          action: 'SAVE_ANSWER',
          selectedAnswer: { value: 1 },
          idempotencyKey: randomUUID(),
        },
      },
    );
    assert.equal(slSync.status, 422);
    assert.equal(slSync.data.error.code, 'SECTION_TIME_EXCEEDED');
    console.log('   [PASS] Section time limit enforced (422 SECTION_TIME_EXCEEDED)');

    // 5. Submit & Audit Logs & Results Gating
    console.log('5. Testing submit, restart guard, audit logs, and results gating...');
    const sub1 = await api<{ status: string }>(`/api/v1/attempts/${attempt1Id}/submit`, {
      method: 'POST',
      userId: student1Id,
      role: 'STUDENT',
    });
    assert.equal(sub1.status, 200);
    assert.equal(sub1.data.status, 'SUBMITTED');

    const restartBlocked = await api<{ error: { code: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', userId: student1Id, role: 'STUDENT' },
    );
    assert.equal(restartBlocked.status, 409);
    assert.equal(restartBlocked.data.error.code, 'ATTEMPT_ALREADY_COMPLETED');

    const logs = await db
      .select()
      .from(attemptEventLogs)
      .where(eq(attemptEventLogs.attemptId, attempt1Id));
    const eventTypes = new Set(logs.map((l) => l.eventType));
    assert.ok(eventTypes.has('OPENED'), 'Missing OPENED audit log');
    assert.ok(eventTypes.has('ANSWER_CHANGED'), 'Missing ANSWER_CHANGED audit log');
    assert.ok(eventTypes.has('MARKED_REVIEW'), 'Missing MARKED_REVIEW audit log');
    assert.ok(eventTypes.has('CLEARED'), 'Missing CLEARED audit log');

    // Wait for Student 1 to be GRADED
    await waitFor(
      async () => {
        const [a] = await db
          .select()
          .from(testAttempts)
          .where(eq(testAttempts.id, attempt1Id))
          .limit(1);
        return a?.status === 'GRADED' ? a : null;
      },
      10_000,
      'Student 1 attempt to be GRADED',
    );

    const gatedRes = await api<{ error: { code: string } }>(
      `/api/v1/attempts/${attempt1Id}/results`,
      { userId: student1Id, role: 'STUDENT' },
    );
    assert.equal(gatedRes.status, 403);
    assert.equal(gatedRes.data.error.code, 'RESULTS_NOT_PUBLISHED');
    console.log('   [PASS] Submit, restart guard, audit logs, and RESULTS_NOT_PUBLISHED gating');

    // 6. Multi-Student Grading & Ranking
    console.log('6. Testing multi-student grading and debounced ranking...');
    // Student 2: Q1 wrong (-1), Q2 full (+4), Q3 wrong (-1), Q4 wrong (-1) => Total 1
    const start2 = await api<{ attempt: { id: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', userId: student2Id, role: 'STUDENT' },
    );
    const attempt2Id = start2.data.attempt.id;
    await api(`/api/v1/attempts/${attempt2Id}/sync`, {
      method: 'POST',
      userId: student2Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q1Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q1OptB] },
        idempotencyKey: randomUUID(),
      },
    });
    await api(`/api/v1/attempts/${attempt2Id}/sync`, {
      method: 'POST',
      userId: student2Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q2Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q2OptA, q2OptC] },
        idempotencyKey: randomUUID(),
      },
    });
    await api(`/api/v1/attempts/${attempt2Id}/sync`, {
      method: 'POST',
      userId: student2Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q3Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { value: 99 },
        idempotencyKey: randomUUID(),
      },
    });
    await api(`/api/v1/attempts/${attempt2Id}/sync`, {
      method: 'POST',
      userId: student2Id,
      role: 'STUDENT',
      body: {
        activeQuestionId: q4Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { value: 3.16 },
        idempotencyKey: randomUUID(),
      },
    });
    await api(`/api/v1/attempts/${attempt2Id}/submit`, {
      method: 'POST',
      userId: student2Id,
      role: 'STUDENT',
    });

    // Student 3: all unattempted => Total 0
    const start3 = await api<{ attempt: { id: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', userId: student3Id, role: 'STUDENT' },
    );
    const attempt3Id = start3.data.attempt.id;
    await api(`/api/v1/attempts/${attempt3Id}/submit`, {
      method: 'POST',
      userId: student3Id,
      role: 'STUDENT',
    });

    // Wait for all 3 attempts to be GRADED with non-null rank
    await waitFor(
      async () => {
        const rows = await db
          .select()
          .from(testAttempts)
          .where(eq(testAttempts.testId, mainTestId));
        if (rows.length === 3 && rows.every((r) => r.status === 'GRADED' && r.rank !== null)) {
          return rows;
        }
        return null;
      },
      env.RANK_DEBOUNCE_MS + 10_000,
      'All 3 attempts GRADED and ranked',
    );

    // Publish results and verify /results payload
    await db
      .update(tests)
      .set({ resultsPublished: true })
      .where(eq(tests.id, mainTestId));

    const res1 = await api<{
      attempt: {
        totalScore: number;
        maxScore: number;
        accuracyPercentage: number;
        rank: number;
        percentile: number;
      };
      questions: Array<{ correctAnswer: unknown; explanationText: string | null }>;
    }>(`/api/v1/attempts/${attempt1Id}/results`, {
      userId: student1Id,
      role: 'STUDENT',
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.data.attempt.totalScore, 14);
    assert.equal(res1.data.attempt.maxScore, 16);
    assert.equal(res1.data.attempt.accuracyPercentage, 75);
    assert.equal(res1.data.attempt.rank, 1);
    assert.equal(res1.data.attempt.percentile, 66.67);
    assert.ok(res1.data.questions[0]?.correctAnswer !== undefined);
    assert.ok(res1.data.questions[0]?.explanationText !== null);

    const res2 = await api<{
      attempt: { totalScore: number; rank: number; percentile: number };
    }>(`/api/v1/attempts/${attempt2Id}/results`, {
      userId: student2Id,
      role: 'STUDENT',
    });
    assert.equal(res2.status, 200);
    assert.equal(res2.data.attempt.totalScore, 1);
    assert.equal(res2.data.attempt.rank, 2);
    assert.equal(res2.data.attempt.percentile, 33.33);

    const res3 = await api<{
      attempt: { totalScore: number; accuracyPercentage: number; rank: number; percentile: number };
    }>(`/api/v1/attempts/${attempt3Id}/results`, {
      userId: student3Id,
      role: 'STUDENT',
    });
    assert.equal(res3.status, 200);
    assert.equal(res3.data.attempt.totalScore, 0);
    assert.equal(res3.data.attempt.accuracyPercentage, 0);
    assert.equal(res3.data.attempt.rank, 3);
    assert.equal(res3.data.attempt.percentile, 0);
    console.log('   [PASS] Grading (4 types + partial), rank, percentile, and results payload');

    // 7. Auto-Submit & Expiry
    console.log('7. Testing BullMQ auto-submit past expiresAt + grace window...');
    await db.insert(tests).values({
      id: autoSubmitTestId,
      title: 'Verify Auto-Submit Test',
      durationSeconds: 3,
      startWindow,
      endWindow,
      isPublished: true,
      resultsPublished: true,
      createdBy: adminId,
    });
    const asSecId = randomUUID();
    const asQId = randomUUID();
    await db.insert(sections).values({
      id: asSecId,
      testId: autoSubmitTestId,
      title: 'Quick Section',
      orderIndex: 1,
    });
    await db.insert(questions).values({
      id: asQId,
      sectionId: asSecId,
      questionType: 'INTEGER',
      contentText: 'Auto-submit Q',
      orderIndex: 1,
      markingScheme: { positive: 4, negative: 0, partial: false },
      correctAnswer: { value: 7 },
    });

    const asStart = await api<{ attempt: { id: string } }>(
      `/api/v1/tests/${autoSubmitTestId}/start`,
      { method: 'POST', userId: student1Id, role: 'STUDENT' },
    );
    assert.equal(asStart.status, 201);
    const asAttemptId = asStart.data.attempt.id;

    // Wait for auto-submit worker + grading worker
    const autoGraded = await waitFor(
      async () => {
        const [a] = await db
          .select()
          .from(testAttempts)
          .where(eq(testAttempts.id, asAttemptId))
          .limit(1);
        return a?.status === 'GRADED' ? a : null;
      },
      3000 + env.AUTO_SUBMIT_GRACE_MS + 8000,
      'Auto-submitted attempt to become GRADED',
    );
    assert.ok(autoGraded.submittedAt !== null, 'submittedAt must be set by auto-submit');
    assert.equal(
      autoGraded.submittedAt!.getTime(),
      autoGraded.expiresAt.getTime(),
      'Auto-submitted submittedAt must equal expiresAt',
    );
    console.log('   [PASS] BullMQ auto-submit worker transitioned and graded expired attempt');

    console.log('\n=== ALL DEV 1 E2E CHECKS PASSED ===\n');
  } finally {
    // Cleanup test fixtures
    const testIds = [mainTestId, sectionLimitTestId, autoSubmitTestId];
    await db.delete(testAttempts).where(inArray(testAttempts.testId, testIds));
    await db.delete(tests).where(inArray(tests.id, testIds));
    await db
      .delete(users)
      .where(inArray(users.id, [adminId, student1Id, student2Id, student3Id]));
    await redis.del(
      ...testIds.flatMap((id) => [`paper:student:${id}`, `paper:grading:${id}`]),
    );
    await closeRedis();
    await closeDb();
  }
}

main().catch((err) => {
  console.error('\n[FAIL] Verification failed:', err);
  process.exit(1);
});
