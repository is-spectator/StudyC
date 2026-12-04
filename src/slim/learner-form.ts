import { validLearnerText, type LearnerFields } from "./learner-api.ts";

export type LearnerDraft = Omit<LearnerFields, "ageMonths" | "sessionMinutes" | "language" | "readingSupport" | "responseMode" | "presentationPreference"> & {
  ageYears: string;
  ageRemainderMonths: string;
  sessionMinutes: string;
  language: NonNullable<LearnerFields["language"]> | "";
  readingSupport: NonNullable<LearnerFields["readingSupport"]> | "";
  responseMode: NonNullable<LearnerFields["responseMode"]> | "";
  presentationPreference: NonNullable<LearnerFields["presentationPreference"]> | "";
};
export type DraftErrors = Partial<Record<keyof LearnerDraft, string>>;

export function learnerDraft(fields: LearnerFields): LearnerDraft {
  return {
    nickname: fields.nickname,
    ageYears: fields.ageMonths === null ? "" : String(Math.floor(fields.ageMonths / 12)),
    ageRemainderMonths: fields.ageMonths === null ? "" : String(fields.ageMonths % 12),
    language: fields.language ?? "",
    readingSupport: fields.readingSupport ?? "",
    responseMode: fields.responseMode ?? "",
    sessionMinutes: fields.sessionMinutes === null ? "" : String(fields.sessionMinutes),
    learningGoal: fields.learningGoal,
    parentDescription: fields.parentDescription,
    presentationPreference: fields.presentationPreference ?? "",
  };
}

const wholeNumber = (value: string) => /^\d+$/.test(value) && Number.isSafeInteger(Number(value));

export function parseLearnerDraft(draft: LearnerDraft): { fields: LearnerFields; errors: DraftErrors } | { fields: null; errors: DraftErrors } {
  const errors: DraftErrors = {};
  if (!validLearnerText(draft.nickname, 40)) errors.nickname = "称呼最多 40 个字，请使用不含换行或控制字符的文字。";
  let ageMonths: number | null = null;
  if (draft.ageYears !== "" || draft.ageRemainderMonths !== "") {
    const years = draft.ageYears || "0", months = draft.ageRemainderMonths || "0";
    if (!wholeNumber(years) || Number(years) > 100) errors.ageYears = "岁数请填 0～100 的整数，也可以不填。";
    if (!wholeNumber(months) || Number(months) > 11) errors.ageRemainderMonths = "月数请填 0～11 的整数，也可以不填。";
    if (!errors.ageYears && !errors.ageRemainderMonths) {
      ageMonths = Number(years) * 12 + Number(months);
      if (ageMonths > 1200) errors.ageYears = "年龄不能超过 100 岁。";
    }
  }
  let sessionMinutes: number | null = null;
  if (draft.sessionMinutes !== "") {
    if (!wholeNumber(draft.sessionMinutes) || Number(draft.sessionMinutes) < 5 || Number(draft.sessionMinutes) > 60) {
      errors.sessionMinutes = "时间请填 5～60 分钟的整数，也可以不填。";
    } else sessionMinutes = Number(draft.sessionMinutes);
  }
  if (!validLearnerText(draft.learningGoal, 1000, true)) errors.learningGoal = "学习目标最多 1000 个字，可换行；请去掉无效字符。";
  if (!validLearnerText(draft.parentDescription, 1000, true)) errors.parentDescription = "家长原话最多 1000 个字，可换行；请去掉无效字符。";
  if (Object.keys(errors).length) return { fields: null, errors };
  return {
    errors,
    fields: {
      nickname: draft.nickname.trim(), ageMonths,
      language: draft.language || null,
      readingSupport: draft.readingSupport || null,
      responseMode: draft.responseMode || null,
      sessionMinutes, learningGoal: draft.learningGoal.replace(/\r\n/g, "\n"),
      parentDescription: draft.parentDescription.replace(/\r\n/g, "\n"),
      presentationPreference: draft.presentationPreference || null,
    },
  };
}

export function sameLearnerDraft(left: LearnerDraft, right: LearnerDraft) {
  return (Object.keys(left) as (keyof LearnerDraft)[]).every((key) => left[key] === right[key]);
}
