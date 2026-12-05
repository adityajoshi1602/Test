import type {
  CorrectAnswer,
  MarkingScheme,
  QuestionType,
  SelectedAnswer,
} from '../../common/schemas/index.js';

export interface EvaluableQuestion {
  questionType: QuestionType;
  markingScheme: MarkingScheme;
  correctAnswer: CorrectAnswer;
}

export interface EvaluationResult {
  marksAwarded: number;
  isCorrect: boolean | null;
  isAttempted: boolean;
}

function roundTwoDecimals(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * Pure, side-effect-free evaluator for all 4 CBT question types.
 */
export function evaluateQuestion(
  question: EvaluableQuestion,
  selectedAnswer: SelectedAnswer | null | undefined,
): EvaluationResult {
  const { questionType, markingScheme, correctAnswer } = question;
  const positive = markingScheme.positive;
  const negativePenalty = -Math.abs(markingScheme.negative ?? 0);

  if (selectedAnswer === null || selectedAnswer === undefined) {
    return { marksAwarded: 0, isCorrect: null, isAttempted: false };
  }

  switch (questionType) {
    case 'SINGLE_CHOICE': {
      if (!('optionIds' in selectedAnswer) || selectedAnswer.optionIds.length === 0) {
        return { marksAwarded: 0, isCorrect: null, isAttempted: false };
      }
      const expectedIds = 'optionIds' in correctAnswer ? correctAnswer.optionIds : [];
      const isMatch =
        selectedAnswer.optionIds.length === 1 &&
        expectedIds.length === 1 &&
        selectedAnswer.optionIds[0] === expectedIds[0];

      return {
        marksAwarded: isMatch ? positive : negativePenalty,
        isCorrect: isMatch,
        isAttempted: true,
      };
    }

    case 'MULTIPLE_CHOICE': {
      if (!('optionIds' in selectedAnswer) || selectedAnswer.optionIds.length === 0) {
        return { marksAwarded: 0, isCorrect: null, isAttempted: false };
      }

      const expectedSet = new Set('optionIds' in correctAnswer ? correctAnswer.optionIds : []);
      const selectedSet = new Set(selectedAnswer.optionIds);

      const hasWrong = [...selectedSet].some((id) => !expectedSet.has(id));
      if (hasWrong) {
        return {
          marksAwarded: negativePenalty,
          isCorrect: false,
          isAttempted: true,
        };
      }

      const matchedCount = [...selectedSet].filter((id) => expectedSet.has(id)).length;
      if (matchedCount === expectedSet.size && selectedSet.size === expectedSet.size) {
        return {
          marksAwarded: positive,
          isCorrect: true,
          isAttempted: true,
        };
      }

      if (markingScheme.partial && matchedCount > 0 && expectedSet.size > 0) {
        const perOptionMark =
          markingScheme.partialMark !== undefined
            ? markingScheme.partialMark
            : positive / expectedSet.size;
        const partialScore = Math.min(positive, roundTwoDecimals(matchedCount * perOptionMark));
        return {
          marksAwarded: partialScore,
          isCorrect: false,
          isAttempted: true,
        };
      }

      return {
        marksAwarded: negativePenalty,
        isCorrect: false,
        isAttempted: true,
      };
    }

    case 'INTEGER': {
      if (!('value' in selectedAnswer) || !Number.isInteger(selectedAnswer.value)) {
        return {
          marksAwarded: negativePenalty,
          isCorrect: false,
          isAttempted: true,
        };
      }
      const expectedValue = 'value' in correctAnswer ? correctAnswer.value : NaN;
      const isMatch = selectedAnswer.value === expectedValue;
      return {
        marksAwarded: isMatch ? positive : negativePenalty,
        isCorrect: isMatch,
        isAttempted: true,
      };
    }

    case 'DECIMAL': {
      if (!('value' in selectedAnswer) || !Number.isFinite(selectedAnswer.value)) {
        return {
          marksAwarded: negativePenalty,
          isCorrect: false,
          isAttempted: true,
        };
      }
      if (!('min' in correctAnswer) || !('max' in correctAnswer)) {
        return {
          marksAwarded: negativePenalty,
          isCorrect: false,
          isAttempted: true,
        };
      }
      const isMatch =
        selectedAnswer.value >= correctAnswer.min && selectedAnswer.value <= correctAnswer.max;
      return {
        marksAwarded: isMatch ? positive : negativePenalty,
        isCorrect: isMatch,
        isAttempted: true,
      };
    }
  }
}
