import { randomUUID } from 'node:crypto';
import { db, closeDb } from './index.js';
import { users, tests, sections, questions, questionOptions } from './schema.js';
import { logger } from '../logger/index.js';

async function seed(): Promise<void> {
  logger.info('Seeding database...');

  const adminId = randomUUID();
  const student1Id = randomUUID();
  const student2Id = randomUUID();

  await db
    .insert(users)
    .values([
      {
        id: adminId,
        email: 'admin@cbt.local',
        passwordHash: 'dev-placeholder-hash',
        fullName: 'Exam Administrator',
        role: 'ADMIN',
      },
      {
        id: student1Id,
        email: 'student1@cbt.local',
        passwordHash: 'dev-placeholder-hash',
        fullName: 'Aarav Sharma',
        role: 'STUDENT',
      },
      {
        id: student2Id,
        email: 'student2@cbt.local',
        passwordHash: 'dev-placeholder-hash',
        fullName: 'Priya Nair',
        role: 'STUDENT',
      },
    ])
    .onConflictDoNothing();

  const testId = randomUUID();
  const now = new Date();
  const startWindow = new Date(now.getTime() - 60 * 60 * 1000);
  const endWindow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

  await db.insert(tests).values({
    id: testId,
    title: 'JEE Mock Test #1 — Physics & Mathematics',
    description: 'Full-featured sample CBT test covering all 4 question types.',
    durationSeconds: 3600,
    startWindow,
    endWindow,
    isPublished: true,
    resultsPublished: false,
    createdBy: adminId,
  });

  const physicsSectionId = randomUUID();
  const mathSectionId = randomUUID();

  await db.insert(sections).values([
    {
      id: physicsSectionId,
      testId,
      title: 'Physics',
      orderIndex: 1,
      sectionTimeLimitSeconds: 1800,
    },
    {
      id: mathSectionId,
      testId,
      title: 'Mathematics',
      orderIndex: 2,
      sectionTimeLimitSeconds: 1800,
    },
  ]);

  // Q1: SINGLE_CHOICE
  const q1Id = randomUUID();
  const q1OptA = randomUUID();
  const q1OptB = randomUUID();
  const q1OptC = randomUUID();
  const q1OptD = randomUUID();

  await db.insert(questions).values({
    id: q1Id,
    sectionId: physicsSectionId,
    questionType: 'SINGLE_CHOICE',
    contentText: 'A particle moves with constant acceleration $a$ from rest. What is its velocity after time $t$?',
    explanationText: 'Using $v = u + at$ with $u = 0$, we get $v = at$.',
    orderIndex: 1,
    markingScheme: { positive: 4, negative: 1, partial: false },
    correctAnswer: { optionIds: [q1OptA] },
  });

  await db.insert(questionOptions).values([
    { id: q1OptA, questionId: q1Id, optionText: '$at$', isCorrect: true, orderIndex: 0 },
    { id: q1OptB, questionId: q1Id, optionText: '$\\frac{1}{2}at^2$', isCorrect: false, orderIndex: 1 },
    { id: q1OptC, questionId: q1Id, optionText: '$a/t$', isCorrect: false, orderIndex: 2 },
    { id: q1OptD, questionId: q1Id, optionText: '$2at$', isCorrect: false, orderIndex: 3 },
  ]);

  // Q2: MULTIPLE_CHOICE (with partial marking)
  const q2Id = randomUUID();
  const q2OptA = randomUUID();
  const q2OptB = randomUUID();
  const q2OptC = randomUUID();
  const q2OptD = randomUUID();

  await db.insert(questions).values({
    id: q2Id,
    sectionId: physicsSectionId,
    questionType: 'MULTIPLE_CHOICE',
    contentText: 'Which of the following are vector quantities?',
    explanationText: 'Velocity and Acceleration have both magnitude and direction.',
    orderIndex: 2,
    markingScheme: { positive: 4, negative: 2, partial: true, partialMark: 2 },
    correctAnswer: { optionIds: [q2OptA, q2OptC] },
  });

  await db.insert(questionOptions).values([
    { id: q2OptA, questionId: q2Id, optionText: 'Velocity', isCorrect: true, orderIndex: 0 },
    { id: q2OptB, questionId: q2Id, optionText: 'Speed', isCorrect: false, orderIndex: 1 },
    { id: q2OptC, questionId: q2Id, optionText: 'Acceleration', isCorrect: true, orderIndex: 2 },
    { id: q2OptD, questionId: q2Id, optionText: 'Mass', isCorrect: false, orderIndex: 3 },
  ]);

  // Q3: INTEGER
  const q3Id = randomUUID();
  await db.insert(questions).values({
    id: q3Id,
    sectionId: mathSectionId,
    questionType: 'INTEGER',
    contentText: 'Find the derivative of $f(x) = 3x^2 + 6x$ at $x = 6$.',
    explanationText: "$f'(x) = 6x + 6 \\implies f'(6) = 42$.",
    orderIndex: 1,
    markingScheme: { positive: 4, negative: 0, partial: false },
    correctAnswer: { value: 42 },
  });

  // Q4: DECIMAL
  const q4Id = randomUUID();
  await db.insert(questions).values({
    id: q4Id,
    sectionId: mathSectionId,
    questionType: 'DECIMAL',
    contentText: 'Approximate $\\pi$ up to two decimal places.',
    explanationText: '$\\pi \\approx 3.14159$, accepted range $[3.13, 3.15]$.',
    orderIndex: 2,
    markingScheme: { positive: 4, negative: 1, partial: false },
    correctAnswer: { min: 3.13, max: 3.15 },
  });

  logger.info(
    { adminId, student1Id, student2Id, testId },
    'Database seed complete.',
  );
}

seed()
  .catch((err) => {
    logger.error({ err }, 'Database seed failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeDb();
  });
