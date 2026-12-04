import type { LearnerFields } from "./learner-api.ts";

export type AdultAvailability = "present" | "start_only" | "none";
export type ChildLessonChoice = { presentationPreference?: "try_first" | "show_first"; expressionPreference?: "point" | "written" };
export type PreparationSettings = {
  adultAvailability: AdultAvailability; sessionMinutes: number; diagnosticMode: "take" | "skip";
  presentationPreference: "try_first" | "show_first" | "unspecified";
  expressionPreference: "point" | "written" | "unspecified";
};
export type PreparationSettingsDraft = Omit<PreparationSettings, "adultAvailability" | "sessionMinutes"> & { adultAvailability: AdultAvailability | ""; sessionMinutes: string };
export const adultAvailabilityLabels: Record<AdultAvailability, string> = { present: "可以陪完这节课", start_only: "只能开头陪一会", none: "现在没空陪" };
export function initialPreparationSettings(fields?: Pick<LearnerFields, "sessionMinutes">): PreparationSettingsDraft {
  return { adultAvailability: "", sessionMinutes: String(fields?.sessionMinutes ?? 10), diagnosticMode: "take", presentationPreference: "unspecified", expressionPreference: "unspecified" };
}
export function validPreparationSettings(value: unknown): value is PreparationSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as PreparationSettings;
  return Object.keys(v).length === 5 && ["present", "start_only", "none"].includes(v.adultAvailability) && Number.isSafeInteger(v.sessionMinutes) && v.sessionMinutes >= 5 && v.sessionMinutes <= 60 &&
    ["take", "skip"].includes(v.diagnosticMode) && ["try_first", "show_first", "unspecified"].includes(v.presentationPreference) && ["point", "written", "unspecified"].includes(v.expressionPreference);
}
export function parsePreparationSettingsDraft(draft: PreparationSettingsDraft): PreparationSettings | null {
  if (!/^[1-9]\d?$/.test(draft.sessionMinutes)) return null;
  const value = { ...draft, sessionMinutes: Number(draft.sessionMinutes) };
  return validPreparationSettings(value) ? value : null;
}
export function preparationSettingsDraft(settings: PreparationSettings): PreparationSettingsDraft { return { ...settings, sessionMinutes: String(settings.sessionMinutes) }; }
export function validChildLessonChoice(value: unknown): value is ChildLessonChoice {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as ChildLessonChoice;
  return Object.keys(v).every((key) => key === "presentationPreference" || key === "expressionPreference") &&
    (v.presentationPreference === undefined || ["try_first", "show_first"].includes(v.presentationPreference)) &&
    (v.expressionPreference === undefined || ["point", "written"].includes(v.expressionPreference));
}
export function learnerAgeLabel(ageMonths: number | null) {
  if (ageMonths === null) return "年龄未填";
  const years = Math.floor(ageMonths / 12), months = ageMonths % 12;
  return months ? `${years}岁${months}个月` : `${years}岁`;
}
