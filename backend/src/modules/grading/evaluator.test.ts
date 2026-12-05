import { describe, it, expect } from 'vitest';
import { evaluateQuestion } from './evaluator.js';

describe('evaluateQuestion', () => {
  const optA = '11111111-1111-1111-1111-111111111111';
  const optB = '22222222-2222-2222-2222-222222222222';
  const optC = '33333333-3333-3333-3333-333333333333';

  it('awards 0 and isCorrect=null when unattempted', () => {
    const res = evaluateQuestion(
      {
        questionType: 'SINGLE_CHOICE',
        markingScheme: { positive: 4, negative: 1, partial: false },
        correctAnswer: { optionIds: [optA] },
      },
      null,
    );
    expect(res).toEqual({ marksAwarded: 0, isCorrect: null, isAttempted: false });
  });

  it('grades SINGLE_CHOICE correctly and applies negative penalty', () => {
    const q = {
      questionType: 'SINGLE_CHOICE' as const,
      markingScheme: { positive: 4, negative: 1, partial: false },
      correctAnswer: { optionIds: [optA] },
    };

    expect(evaluateQuestion(q, { optionIds: [optA] })).toEqual({
      marksAwarded: 4,
      isCorrect: true,
      isAttempted: true,
    });

    expect(evaluateQuestion(q, { optionIds: [optB] })).toEqual({
      marksAwarded: -1,
      isCorrect: false,
      isAttempted: true,
    });
  });

  it('grades MULTIPLE_CHOICE with partial=true and zero wrong options', () => {
    const q = {
      questionType: 'MULTIPLE_CHOICE' as const,
      markingScheme: { positive: 4, negative: 2, partial: true, partialMark: 2 },
      correctAnswer: { optionIds: [optA, optC] },
    };

    // Full match
    expect(evaluateQuestion(q, { optionIds: [optA, optC] })).toEqual({
      marksAwarded: 4,
      isCorrect: true,
      isAttempted: true,
    });

    // Partial match (1 of 2 correct, 0 wrong)
    expect(evaluateQuestion(q, { optionIds: [optA] })).toEqual({
      marksAwarded: 2,
      isCorrect: false,
      isAttempted: true,
    });

    // Any wrong option => negative
    expect(evaluateQuestion(q, { optionIds: [optA, optB] })).toEqual({
      marksAwarded: -2,
      isCorrect: false,
      isAttempted: true,
    });

    // Empty optionIds => unattempted
    expect(evaluateQuestion(q, { optionIds: [] })).toEqual({
      marksAwarded: 0,
      isCorrect: null,
      isAttempted: false,
    });
  });

  it('grades INTEGER strictly', () => {
    const q = {
      questionType: 'INTEGER' as const,
      markingScheme: { positive: 4, negative: 1, partial: false },
      correctAnswer: { value: 42 },
    };

    expect(evaluateQuestion(q, { value: 42 })).toEqual({
      marksAwarded: 4,
      isCorrect: true,
      isAttempted: true,
    });
    expect(evaluateQuestion(q, { value: 41 })).toEqual({
      marksAwarded: -1,
      isCorrect: false,
      isAttempted: true,
    });
  });

  it('grades DECIMAL within inclusive [min, max] range', () => {
    const q = {
      questionType: 'DECIMAL' as const,
      markingScheme: { positive: 4, negative: 1, partial: false },
      correctAnswer: { min: 3.13, max: 3.15 },
    };

    expect(evaluateQuestion(q, { value: 3.14 })).toEqual({
      marksAwarded: 4,
      isCorrect: true,
      isAttempted: true,
    });
    expect(evaluateQuestion(q, { value: 3.13 })).toEqual({
      marksAwarded: 4,
      isCorrect: true,
      isAttempted: true,
    });
    expect(evaluateQuestion(q, { value: 3.16 })).toEqual({
      marksAwarded: -1,
      isCorrect: false,
      isAttempted: true,
    });
  });
});
