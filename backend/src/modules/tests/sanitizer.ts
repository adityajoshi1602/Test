import type { MarkingScheme, QuestionType } from '../../common/schemas/index.js';

export interface SanitizedOption {
  id: string;
  optionText: string | null;
  imageUrl: string | null;
  orderIndex: number;
}

export interface SanitizedQuestion {
  id: string;
  sectionId: string;
  questionType: QuestionType;
  contentText: string;
  imageUrl: string | null;
  orderIndex: number;
  markingScheme: MarkingScheme;
  options: SanitizedOption[];
}

export interface SanitizedSection {
  id: string;
  title: string;
  orderIndex: number;
  sectionTimeLimitSeconds: number | null;
  questions: SanitizedQuestion[];
}

export interface SanitizedTestPaper {
  id: string;
  title: string;
  description: string | null;
  durationSeconds: number;
  startWindow: string;
  endWindow: string;
  sections: SanitizedSection[];
}

export function sanitizeTestPaper(raw: {
  id: string;
  title: string;
  description: string | null;
  durationSeconds: number;
  startWindow: Date | string;
  endWindow: Date | string;
  sections: Array<{
    id: string;
    title: string;
    orderIndex: number;
    sectionTimeLimitSeconds: number | null;
    questions: Array<{
      id: string;
      sectionId: string;
      questionType: QuestionType;
      contentText: string;
      imageUrl: string | null;
      orderIndex: number;
      markingScheme: MarkingScheme;
      explanationText?: string | null;
      correctAnswer?: unknown;
      options: Array<{
        id: string;
        optionText: string | null;
        imageUrl: string | null;
        orderIndex: number;
        isCorrect?: boolean;
      }>;
    }>;
  }>;
}): SanitizedTestPaper {
  return {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    durationSeconds: raw.durationSeconds,
    startWindow:
      raw.startWindow instanceof Date ? raw.startWindow.toISOString() : raw.startWindow,
    endWindow: raw.endWindow instanceof Date ? raw.endWindow.toISOString() : raw.endWindow,
    sections: raw.sections.map((sec) => ({
      id: sec.id,
      title: sec.title,
      orderIndex: sec.orderIndex,
      sectionTimeLimitSeconds: sec.sectionTimeLimitSeconds,
      questions: sec.questions.map((q) => ({
        id: q.id,
        sectionId: q.sectionId,
        questionType: q.questionType,
        contentText: q.contentText,
        imageUrl: q.imageUrl,
        orderIndex: q.orderIndex,
        markingScheme: q.markingScheme,
        options: q.options.map((opt) => ({
          id: opt.id,
          optionText: opt.optionText,
          imageUrl: opt.imageUrl,
          orderIndex: opt.orderIndex,
        })),
      })),
    })),
  };
}
