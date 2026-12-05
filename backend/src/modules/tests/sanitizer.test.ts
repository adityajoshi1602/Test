import { describe, it, expect } from 'vitest';
import { sanitizeTestPaper } from './sanitizer.js';

describe('sanitizeTestPaper', () => {
  it('strips isCorrect, correctAnswer, and explanationText from student paper', () => {
    const sanitized = sanitizeTestPaper({
      id: 'test-1',
      title: 'Mock Test',
      description: null,
      durationSeconds: 3600,
      startWindow: new Date('2026-12-05T00:00:00Z'),
      endWindow: new Date('2026-12-06T00:00:00Z'),
      sections: [
        {
          id: 'sec-1',
          title: 'Physics',
          orderIndex: 1,
          sectionTimeLimitSeconds: 1800,
          questions: [
            {
              id: 'q-1',
              sectionId: 'sec-1',
              questionType: 'SINGLE_CHOICE',
              contentText: 'Sample Q',
              imageUrl: null,
              orderIndex: 1,
              markingScheme: { positive: 4, negative: 1, partial: false },
              explanationText: 'Secret solution',
              correctAnswer: { optionIds: ['opt-1'] },
              options: [
                {
                  id: 'opt-1',
                  optionText: 'A',
                  imageUrl: null,
                  orderIndex: 0,
                  isCorrect: true,
                },
              ],
            },
          ],
        },
      ],
    });

    const q = sanitized.sections[0]!.questions[0]!;
    const opt = q.options[0]!;

    expect('correctAnswer' in q).toBe(false);
    expect('explanationText' in q).toBe(false);
    expect('isCorrect' in opt).toBe(false);
  });
});
