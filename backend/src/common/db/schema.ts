import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  numeric,
  bigserial,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import { relations } from 'drizzle-orm';
import type {
  MarkingScheme,
  CorrectAnswer,
  SelectedAnswer,
} from '../schemas/index.js';

export const userRoleEnum = pgEnum('user_role', ['ADMIN', 'STUDENT']);
export const questionTypeEnum = pgEnum('question_type', [
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
  'INTEGER',
  'DECIMAL',
]);
export const attemptStatusEnum = pgEnum('attempt_status', [
  'IN_PROGRESS',
  'SUBMITTED',
  'AUTO_SUBMITTED',
  'GRADED',
]);
export const responseStatusEnum = pgEnum('response_status', [
  'NOT_VISITED',
  'NOT_ANSWERED',
  'ANSWERED',
  'MARKED_FOR_REVIEW',
]);
export const eventTypeEnum = pgEnum('event_type', [
  'OPENED',
  'ANSWER_CHANGED',
  'CLEARED',
  'MARKED_REVIEW',
  'HEARTBEAT',
]);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  fullName: varchar('full_name', { length: 150 }).notNull(),
  role: userRoleEnum('role').notNull().default('STUDENT'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tests = pgTable('tests', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: varchar('title', { length: 255 }).notNull(),
  description: text('description'),
  durationSeconds: integer('duration_seconds').notNull(),
  startWindow: timestamp('start_window', { withTimezone: true }).notNull(),
  endWindow: timestamp('end_window', { withTimezone: true }).notNull(),
  isPublished: boolean('is_published').notNull().default(false),
  resultsPublished: boolean('results_published').notNull().default(false),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const sections = pgTable(
  'sections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    testId: uuid('test_id')
      .notNull()
      .references(() => tests.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 150 }).notNull(),
    orderIndex: integer('order_index').notNull(),
    sectionTimeLimitSeconds: integer('section_time_limit_seconds'),
  },
  (table) => [uniqueIndex('sections_test_order_idx').on(table.testId, table.orderIndex)],
);

export const questions = pgTable(
  'questions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sectionId: uuid('section_id')
      .notNull()
      .references(() => sections.id, { onDelete: 'cascade' }),
    questionType: questionTypeEnum('question_type').notNull(),
    contentText: text('content_text').notNull(),
    imageUrl: text('image_url'),
    explanationText: text('explanation_text'),
    orderIndex: integer('order_index').notNull(),
    markingScheme: jsonb('marking_scheme').$type<MarkingScheme>().notNull(),
    correctAnswer: jsonb('correct_answer').$type<CorrectAnswer>().notNull(),
  },
  (table) => [uniqueIndex('questions_section_order_idx').on(table.sectionId, table.orderIndex)],
);

export const questionOptions = pgTable(
  'question_options',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    optionText: text('option_text'),
    imageUrl: text('image_url'),
    isCorrect: boolean('is_correct').notNull().default(false),
    orderIndex: integer('order_index').notNull(),
  },
  (table) => [uniqueIndex('options_question_order_idx').on(table.questionId, table.orderIndex)],
);

export const testAttempts = pgTable(
  'test_attempts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    testId: uuid('test_id')
      .notNull()
      .references(() => tests.id),
    studentId: uuid('student_id')
      .notNull()
      .references(() => users.id),
    status: attemptStatusEnum('status').notNull().default('IN_PROGRESS'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    submittedAt: timestamp('submitted_at', { withTimezone: true }),
    lastHeartbeatAt: timestamp('last_heartbeat_at', { withTimezone: true }).notNull().defaultNow(),
    totalScore: numeric('total_score', { precision: 8, scale: 2 }),
    maxScore: numeric('max_score', { precision: 8, scale: 2 }),
    accuracyPercentage: numeric('accuracy_percentage', { precision: 5, scale: 2 }),
    rank: integer('rank'),
    percentile: numeric('percentile', { precision: 5, scale: 2 }),
  },
  (table) => [
    uniqueIndex('attempts_test_student_uniq_idx').on(table.testId, table.studentId),
    index('attempts_test_status_score_idx').on(table.testId, table.status, table.totalScore),
  ],
);

export const attemptResponses = pgTable(
  'attempt_responses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => testAttempts.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id),
    selectedAnswer: jsonb('selected_answer').$type<SelectedAnswer | null>(),
    status: responseStatusEnum('status').notNull().default('NOT_VISITED'),
    timeSpentSeconds: integer('time_spent_seconds').notNull().default(0),
    changeCount: integer('change_count').notNull().default(0),
    marksAwarded: numeric('marks_awarded', { precision: 6, scale: 2 }),
    isCorrect: boolean('is_correct'),
  },
  (table) => [uniqueIndex('responses_attempt_question_idx').on(table.attemptId, table.questionId)],
);

export const attemptEventLogs = pgTable(
  'attempt_event_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    attemptId: uuid('attempt_id')
      .notNull()
      .references(() => testAttempts.id, { onDelete: 'cascade' }),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id),
    eventType: eventTypeEnum('event_type').notNull(),
    previousValue: jsonb('previous_value').$type<SelectedAnswer | null>(),
    newValue: jsonb('new_value').$type<SelectedAnswer | null>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('event_logs_attempt_created_idx').on(table.attemptId, table.createdAt)],
);

export const testsRelations = relations(tests, ({ many }) => ({
  sections: many(sections),
}));

export const sectionsRelations = relations(sections, ({ one, many }) => ({
  test: one(tests, { fields: [sections.testId], references: [tests.id] }),
  questions: many(questions),
}));

export const questionsRelations = relations(questions, ({ one, many }) => ({
  section: one(sections, { fields: [questions.sectionId], references: [sections.id] }),
  options: many(questionOptions),
}));

export const questionOptionsRelations = relations(questionOptions, ({ one }) => ({
  question: one(questions, { fields: [questionOptions.questionId], references: [questions.id] }),
}));

export type User = typeof users.$inferSelect;
export type Test = typeof tests.$inferSelect;
export type Section = typeof sections.$inferSelect;
export type Question = typeof questions.$inferSelect;
export type QuestionOption = typeof questionOptions.$inferSelect;
export type TestAttempt = typeof testAttempts.$inferSelect;
export type AttemptResponse = typeof attemptResponses.$inferSelect;
export type AttemptEventLog = typeof attemptEventLogs.$inferSelect;
