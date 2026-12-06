import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import argon2 from 'argon2';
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
    token?: string;
    cookie?: string;
    body?: unknown;
  } = {},
): Promise<{ status: number; data: T; setCookie: string | null }> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers['authorization'] = `Bearer ${options.token}`;
  }
  if (options.cookie) {
    headers['cookie'] = options.cookie;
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
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data, setCookie };
}

function extractRefreshCookie(setCookie: string | null): string {
  assert.ok(setCookie, 'Expected Set-Cookie header');
  const match = setCookie.match(/refreshToken=[^;]+/);
  assert.ok(match, 'Expected refreshToken in Set-Cookie header');
  return match[0];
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
  console.log(`\n=== Full Backend (Dev 1 + Dev 2) E2E Verification (${BASE_URL}) ===\n`);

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

  const adminId = randomUUID();
  const adminEmail = `verify-admin-${adminId}@cbt.local`;
  const testPassword = 'VerifyPass123!';

  const s1Email = `verify-s1-${randomUUID()}@cbt.local`;
  const s2Email = `verify-s2-${randomUUID()}@cbt.local`;
  const s3Email = `verify-s3-${randomUUID()}@cbt.local`;

  const createdUserIds: string[] = [adminId];
  const createdTestIds: string[] = [];

  try {
    // Seed admin user with real Argon2id password hash
    const adminPasswordHash = await argon2.hash(testPassword, { type: argon2.argon2id });
    await db.insert(users).values({
      id: adminId,
      email: adminEmail,
      passwordHash: adminPasswordHash,
      fullName: 'Verify Admin',
      role: 'ADMIN',
    });

    // 2. Auth Flow (Register, Login, /me, Refresh Rotation, Logout)
    console.log('2. Testing JWT auth flow (register, login, /me, refresh, logout)...');
    const adminLogin = await api<{ accessToken: string; user: { id: string; role: string } }>(
      '/api/v1/auth/login',
      {
        method: 'POST',
        body: { email: adminEmail, password: testPassword },
      },
    );
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'ADMIN');
    const adminToken = adminLogin.data.accessToken;
    const adminCookie1 = extractRefreshCookie(adminLogin.setCookie);

    const meRes = await api<{ user: { id: string; email: string; role: string } }>(
      '/api/v1/auth/me',
      { token: adminToken },
    );
    assert.equal(meRes.status, 200);
    assert.equal(meRes.data.user.email, adminEmail);

    const refreshRes = await api<{ accessToken: string }>('/api/v1/auth/refresh', {
      method: 'POST',
      cookie: adminCookie1,
    });
    assert.equal(refreshRes.status, 200);
    assert.ok(refreshRes.data.accessToken);
    const adminCookie2 = extractRefreshCookie(refreshRes.setCookie);

    // Register 3 students via /auth/register
    const reg1 = await api<{ accessToken: string; user: { id: string } }>(
      '/api/v1/auth/register',
      {
        method: 'POST',
        body: { email: s1Email, password: testPassword, fullName: 'Verify Student 1' },
      },
    );
    assert.equal(reg1.status, 201);
    const student1Id = reg1.data.user.id;
    const student1Token = reg1.data.accessToken;
    createdUserIds.push(student1Id);

    const reg2 = await api<{ accessToken: string; user: { id: string } }>(
      '/api/v1/auth/register',
      {
        method: 'POST',
        body: { email: s2Email, password: testPassword, fullName: 'Verify Student 2' },
      },
    );
    assert.equal(reg2.status, 201);
    const student2Id = reg2.data.user.id;
    const student2Token = reg2.data.accessToken;
    createdUserIds.push(student2Id);

    const reg3 = await api<{ accessToken: string; user: { id: string } }>(
      '/api/v1/auth/register',
      {
        method: 'POST',
        body: { email: s3Email, password: testPassword, fullName: 'Verify Student 3' },
      },
    );
    assert.equal(reg3.status, 201);
    const student3Id = reg3.data.user.id;
    const student3Token = reg3.data.accessToken;
    createdUserIds.push(student3Id);

    // Test logout on rotated admin cookie (use a separate login so adminToken stays valid)
    const logoutRes = await api<{ status: string }>('/api/v1/auth/logout', {
      method: 'POST',
      cookie: adminCookie2,
    });
    assert.equal(logoutRes.status, 200);
    assert.equal(logoutRes.data.status, 'logged_out');
    console.log('   [PASS] Auth register, login, /me, refresh rotation, and logout');

    // 3. Admin Test Authoring (Dev 2 CRUD + Publish)
    console.log('3. Testing admin test authoring (test, sections, questions, publish)...');
    const now = Date.now();
    const startWindow = new Date(now - 60_000).toISOString();
    const endWindow = new Date(now + 3_600_000).toISOString();

    const createTestRes = await api<{ test: { id: string; isPublished: boolean } }>(
      '/api/v1/admin/tests',
      {
        method: 'POST',
        token: adminToken,
        body: {
          title: 'Verify E2E Main Test',
          description: 'Automated verification test',
          durationSeconds: 1800,
          startWindow,
          endWindow,
          isPublished: false,
        },
      },
    );
    assert.equal(createTestRes.status, 201);
    const mainTestId = createTestRes.data.test.id;
    createdTestIds.push(mainTestId);

    const sec1Res = await api<{ section: { id: string } }>(
      `/api/v1/admin/tests/${mainTestId}/sections`,
      {
        method: 'POST',
        token: adminToken,
        body: { title: 'Physics', orderIndex: 1 },
      },
    );
    assert.equal(sec1Res.status, 201);
    const sec1Id = sec1Res.data.section.id;

    const sec2Res = await api<{ section: { id: string } }>(
      `/api/v1/admin/tests/${mainTestId}/sections`,
      {
        method: 'POST',
        token: adminToken,
        body: { title: 'Math', orderIndex: 2 },
      },
    );
    assert.equal(sec2Res.status, 201);
    const sec2Id = sec2Res.data.section.id;

    // Create all 4 question types via Admin API
    const q1Create = await api<{
      question: { id: string; options: Array<{ id: string; isCorrect: boolean }> };
    }>(`/api/v1/admin/sections/${sec1Id}/questions`, {
      method: 'POST',
      token: adminToken,
      body: {
        questionType: 'SINGLE_CHOICE',
        contentText: 'Q1 Single Choice',
        explanationText: 'Option A is correct',
        orderIndex: 1,
        markingScheme: { positive: 4, negative: 1, partial: false },
        options: [
          { optionText: 'A', isCorrect: true, orderIndex: 0 },
          { optionText: 'B', isCorrect: false, orderIndex: 1 },
        ],
      },
    });
    assert.equal(q1Create.status, 201);
    const q1Id = q1Create.data.question.id;
    const q1OptA = q1Create.data.question.options.find((o) => o.isCorrect)!.id;
    const q1OptB = q1Create.data.question.options.find((o) => !o.isCorrect)!.id;

    const q2Create = await api<{
      question: { id: string; options: Array<{ id: string; isCorrect: boolean; orderIndex: number }> };
    }>(`/api/v1/admin/sections/${sec1Id}/questions`, {
      method: 'POST',
      token: adminToken,
      body: {
        questionType: 'MULTIPLE_CHOICE',
        contentText: 'Q2 Multiple Choice',
        explanationText: 'A and C are correct',
        orderIndex: 2,
        markingScheme: { positive: 4, negative: 2, partial: true, partialMark: 2 },
        options: [
          { optionText: 'A', isCorrect: true, orderIndex: 0 },
          { optionText: 'B', isCorrect: false, orderIndex: 1 },
          { optionText: 'C', isCorrect: true, orderIndex: 2 },
        ],
      },
    });
    assert.equal(q2Create.status, 201);
    const q2Id = q2Create.data.question.id;
    const q2CorrectOpts = q2Create.data.question.options.filter((o) => o.isCorrect);
    const q2OptA = q2CorrectOpts[0]!.id;
    const q2OptC = q2CorrectOpts[1]!.id;
    const q2OptB = q2Create.data.question.options.find((o) => !o.isCorrect)!.id;

    const q3Create = await api<{ question: { id: string } }>(
      `/api/v1/admin/sections/${sec2Id}/questions`,
      {
        method: 'POST',
        token: adminToken,
        body: {
          questionType: 'INTEGER',
          contentText: 'Q3 Integer',
          explanationText: 'Answer is 42',
          orderIndex: 1,
          markingScheme: { positive: 4, negative: 1, partial: false },
          correctAnswer: { value: 42 },
        },
      },
    );
    assert.equal(q3Create.status, 201);
    const q3Id = q3Create.data.question.id;

    const q4Create = await api<{ question: { id: string } }>(
      `/api/v1/admin/sections/${sec2Id}/questions`,
      {
        method: 'POST',
        token: adminToken,
        body: {
          questionType: 'DECIMAL',
          contentText: 'Q4 Decimal',
          explanationText: 'Range [3.13, 3.15]',
          orderIndex: 2,
          markingScheme: { positive: 4, negative: 1, partial: false },
          correctAnswer: { min: 3.13, max: 3.15 },
        },
      },
    );
    assert.equal(q4Create.status, 201);
    const q4Id = q4Create.data.question.id;

    // Publish test
    const publishRes = await api<{ test: { isPublished: boolean } }>(
      `/api/v1/admin/tests/${mainTestId}`,
      {
        method: 'PATCH',
        token: adminToken,
        body: { isPublished: true },
      },
    );
    assert.equal(publishRes.status, 200);
    assert.equal(publishRes.data.test.isPublished, true);

    const testsFeed = await api<{ tests: Array<{ id: string }> }>('/api/v1/tests', {
      token: student1Token,
    });
    assert.equal(testsFeed.status, 200);
    assert.ok(testsFeed.data.tests.some((t) => t.id === mainTestId));
    console.log('   [PASS] Admin test/section/question CRUD, publish, and /api/v1/tests feed');

    // 4. Attempt Lifecycle (Start, Sanitized Paper, Resume)
    console.log('4. Testing attempt start, sanitization, and resume...');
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
      token: student1Token,
    });
    assert.equal(start1.status, 201);
    assert.equal(start1.data.resumed, false);
    assert.equal(start1.data.responses.length, 4);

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

    const resume1 = await api<{ resumed: boolean; attempt: { id: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', token: student1Token },
    );
    assert.equal(resume1.status, 200);
    assert.equal(resume1.data.resumed, true);
    assert.equal(resume1.data.attempt.id, attempt1Id);
    console.log('   [PASS] Start, sanitized paper, and resume');

    // 5. Sync Engine (VISIT, SAVE_ANSWER, MARK_REVIEW, CLEAR_ANSWER, Idempotency, Clamping)
    console.log('5. Testing sync engine, idempotency, and time clamping...');
    await sleep(2100);

    const visitRes = await api<{ response: { status: string } }>(
      `/api/v1/attempts/${attempt1Id}/sync`,
      {
        method: 'POST',
        token: student1Token,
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
      token: student1Token,
      body: {
        activeQuestionId: q1Id,
        timeSpentDeltaSeconds: 3600,
        action: 'SAVE_ANSWER',
        selectedAnswer: { optionIds: [q1OptA] },
        idempotencyKey: saveIdemKey,
      },
    });
    assert.equal(save1.status, 200);
    assert.equal(save1.data.response.status, 'ANSWERED');
    assert.equal(save1.data.response.changeCount, 1);
    assert.ok(save1.data.clampedDeltaSeconds <= 10, 'timeSpentDeltaSeconds should be clamped');

    const replay1 = await api<{
      response: { changeCount: number; timeSpentSeconds: number };
    }>(`/api/v1/attempts/${attempt1Id}/sync`, {
      method: 'POST',
      token: student1Token,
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

    const markRes = await api<{ response: { status: string } }>(
      `/api/v1/attempts/${attempt1Id}/sync`,
      {
        method: 'POST',
        token: student1Token,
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
      token: student1Token,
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
        token: student1Token,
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
      token: student1Token,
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
      token: student1Token,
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
      token: student1Token,
      body: {
        activeQuestionId: q4Id,
        timeSpentDeltaSeconds: 0,
        action: 'SAVE_ANSWER',
        selectedAnswer: { value: 3.14 },
        idempotencyKey: randomUUID(),
      },
    });
    console.log('   [PASS] Sync actions, idempotency replay, and time clamping');

    // Check Admin Live Monitor while Student 1 is IN_PROGRESS
    const liveRes = await api<{ roster: Array<{ attemptId: string }> }>(
      `/api/v1/admin/tests/${mainTestId}/live`,
      { token: adminToken },
    );
    assert.equal(liveRes.status, 200);
    assert.ok(liveRes.data.roster.some((a) => a.attemptId === attempt1Id));

    // 6. Section Time Limit Enforcement
    console.log('6. Testing section time limit enforcement...');
    const sectionLimitTestId = randomUUID();
    createdTestIds.push(sectionLimitTestId);
    await db.insert(tests).values({
      id: sectionLimitTestId,
      title: 'Verify Section Limit Test',
      durationSeconds: 300,
      startWindow: new Date(startWindow),
      endWindow: new Date(endWindow),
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
      { method: 'POST', token: student1Token },
    );
    assert.equal(slStart.status, 201);
    const slAttemptId = slStart.data.attempt.id;
    await sleep(3100);
    const slSync = await api<{ error: { code: string } }>(
      `/api/v1/attempts/${slAttemptId}/sync`,
      {
        method: 'POST',
        token: student1Token,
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

    // 7. Submit & Audit Logs & Results Gating
    console.log('7. Testing submit, restart guard, audit logs, and results gating...');
    const sub1 = await api<{ status: string }>(`/api/v1/attempts/${attempt1Id}/submit`, {
      method: 'POST',
      token: student1Token,
    });
    assert.equal(sub1.status, 200);
    assert.equal(sub1.data.status, 'SUBMITTED');

    const restartBlocked = await api<{ error: { code: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', token: student1Token },
    );
    assert.equal(restartBlocked.status, 409);
    assert.equal(restartBlocked.data.error.code, 'ATTEMPT_ALREADY_COMPLETED');

    const logs = await db
      .select()
      .from(attemptEventLogs)
      .where(eq(attemptEventLogs.attemptId, attempt1Id));
    const eventTypes = new Set(logs.map((l) => l.eventType));
    assert.ok(eventTypes.has('OPENED'));
    assert.ok(eventTypes.has('ANSWER_CHANGED'));
    assert.ok(eventTypes.has('MARKED_REVIEW'));
    assert.ok(eventTypes.has('CLEARED'));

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
      { token: student1Token },
    );
    assert.equal(gatedRes.status, 403);
    assert.equal(gatedRes.data.error.code, 'RESULTS_NOT_PUBLISHED');
    console.log('   [PASS] Submit, restart guard, audit logs, and RESULTS_NOT_PUBLISHED gating');

    // 8. Multi-Student Grading, Ranking & Dev 2 Analytics
    console.log('8. Testing multi-student grading, ranking, and Dev 2 analytics...');
    const start2 = await api<{ attempt: { id: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', token: student2Token },
    );
    const attempt2Id = start2.data.attempt.id;
    await api(`/api/v1/attempts/${attempt2Id}/sync`, {
      method: 'POST',
      token: student2Token,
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
      token: student2Token,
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
      token: student2Token,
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
      token: student2Token,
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
      token: student2Token,
    });

    const start3 = await api<{ attempt: { id: string } }>(
      `/api/v1/tests/${mainTestId}/start`,
      { method: 'POST', token: student3Token },
    );
    const attempt3Id = start3.data.attempt.id;
    await api(`/api/v1/attempts/${attempt3Id}/submit`, {
      method: 'POST',
      token: student3Token,
    });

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

    // Toggle resultsPublished via Admin PATCH endpoint
    const pubResultsRes = await api<{ test: { resultsPublished: boolean } }>(
      `/api/v1/admin/tests/${mainTestId}`,
      {
        method: 'PATCH',
        token: adminToken,
        body: { resultsPublished: true },
      },
    );
    assert.equal(pubResultsRes.status, 200);
    assert.equal(pubResultsRes.data.test.resultsPublished, true);

    const res1 = await api<{
      attempt: {
        totalScore: number;
        maxScore: number;
        accuracyPercentage: number;
        rank: number;
        percentile: number;
      };
      questions: Array<{ correctAnswer: unknown; explanationText: string | null }>;
    }>(`/api/v1/attempts/${attempt1Id}/results`, { token: student1Token });
    assert.equal(res1.status, 200);
    assert.equal(res1.data.attempt.totalScore, 14);
    assert.equal(res1.data.attempt.maxScore, 16);
    assert.equal(res1.data.attempt.accuracyPercentage, 75);
    assert.equal(res1.data.attempt.rank, 1);
    assert.equal(res1.data.attempt.percentile, 66.67);
    assert.ok(res1.data.questions[0]?.correctAnswer !== undefined);
    assert.ok(res1.data.questions[0]?.explanationText !== null);

    // Dev 2 Student Dashboard & Analysis
    const dashRes = await api(`/api/v1/student/dashboard`, { token: student1Token });
    assert.equal(dashRes.status, 200);

    const analysisRes = await api(`/api/v1/student/attempts/${attempt1Id}/analysis`, {
      token: student1Token,
    });
    assert.equal(analysisRes.status, 200);

    // Dev 2 Admin Audit, Overview & Question Stats
    const auditRes = await api(`/api/v1/admin/attempts/${attempt1Id}/audit`, {
      token: adminToken,
    });
    assert.equal(auditRes.status, 200);

    const overviewRes = await api(`/api/v1/admin/tests/${mainTestId}/overview`, {
      token: adminToken,
    });
    assert.equal(overviewRes.status, 200);

    const qStatsRes = await api(`/api/v1/admin/tests/${mainTestId}/question-stats`, {
      token: adminToken,
    });
    assert.equal(qStatsRes.status, 200);

    console.log('   [PASS] Grading, ranking, /results, and all Dev 2 analytics/admin endpoints');

    // 9. Auto-Submit & Expiry
    console.log('9. Testing BullMQ auto-submit past expiresAt + grace window...');
    const autoSubmitTestId = randomUUID();
    createdTestIds.push(autoSubmitTestId);
    await db.insert(tests).values({
      id: autoSubmitTestId,
      title: 'Verify Auto-Submit Test',
      durationSeconds: 3,
      startWindow: new Date(startWindow),
      endWindow: new Date(endWindow),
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
      { method: 'POST', token: student1Token },
    );
    assert.equal(asStart.status, 201);
    const asAttemptId = asStart.data.attempt.id;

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
    assert.ok(autoGraded.submittedAt !== null);
    assert.equal(autoGraded.submittedAt!.getTime(), autoGraded.expiresAt.getTime());
    console.log('   [PASS] BullMQ auto-submit worker transitioned and graded expired attempt');

    console.log('\n=== ALL DEV 1 + DEV 2 E2E CHECKS PASSED ===\n');
  } finally {
    if (createdTestIds.length > 0) {
      await db.delete(testAttempts).where(inArray(testAttempts.testId, createdTestIds));
      await db.delete(tests).where(inArray(tests.id, createdTestIds));
      await redis.del(
        ...createdTestIds.flatMap((id) => [`paper:student:${id}`, `paper:grading:${id}`]),
      );
    }
    if (createdUserIds.length > 0) {
      await db.delete(users).where(inArray(users.id, createdUserIds));
    }
    await closeRedis();
    await closeDb();
  }
}

main().catch((err) => {
  console.error('\n[FAIL] Verification failed:', err);
  process.exit(1);
});
