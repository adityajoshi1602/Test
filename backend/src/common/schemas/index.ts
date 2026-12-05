import { z } from 'zod';

export const questionTypeSchema = z.enum([
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
  'INTEGER',
  'DECIMAL',
]);
export type QuestionType = z.infer<typeof questionTypeSchema>;

export const markingSchemeSchema = z.object({
  positive: z.number().positive(),
  negative: z.number().nonnegative().default(0),
  partial: z.boolean().default(false),
  partialMark: z.number().nonnegative().optional(),
});
export type MarkingScheme = z.infer<typeof markingSchemeSchema>;

export const choiceAnswerSchema = z.object({
  optionIds: z.array(z.string().uuid()).min(1),
});

export const integerAnswerSchema = z.object({
  value: z.number().int(),
});

export const decimalRangeAnswerSchema = z
  .object({
    min: z.number().finite(),
    max: z.number().finite(),
  })
  .refine((d) => d.min <= d.max, { message: 'min must be <= max' });

export const decimalValueAnswerSchema = z.object({
  value: z.number().finite(),
});

export const correctAnswerSchema = z.union([
  choiceAnswerSchema,
  integerAnswerSchema,
  decimalRangeAnswerSchema,
]);
export type CorrectAnswer = z.infer<typeof correctAnswerSchema>;

export const selectedAnswerSchema = z.union([
  z.object({ optionIds: z.array(z.string().uuid()) }),
  integerAnswerSchema,
  decimalValueAnswerSchema,
]);
export type SelectedAnswer = z.infer<typeof selectedAnswerSchema>;

export const syncActionSchema = z.enum([
  'SAVE_ANSWER',
  'CLEAR_ANSWER',
  'MARK_REVIEW',
  'VISIT',
]);
export type SyncAction = z.infer<typeof syncActionSchema>;

export const syncAttemptSchema = z.object({
  activeQuestionId: z.string().uuid(),
  timeSpentDeltaSeconds: z.number().int().min(0).max(3600).default(0),
  action: syncActionSchema.optional().default('VISIT'),
  selectedAnswer: selectedAnswerSchema.nullable().optional(),
  idempotencyKey: z.string().uuid(),
});
export type SyncAttemptInput = z.infer<typeof syncAttemptSchema>;

export const uuidParamSchema = z.object({
  testId: z.string().uuid().optional(),
  attemptId: z.string().uuid().optional(),
});
