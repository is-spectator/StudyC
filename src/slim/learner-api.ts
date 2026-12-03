import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";

export type LearnerFields = {
  nickname: string;
  ageMonths: number | null;
  language: "zh-CN" | "en" | null;
  readingSupport: "self_read" | "adult_read" | null;
  responseMode: "point" | "speak" | "write" | null;
  sessionMinutes: number | null;
  learningGoal: string;
  parentDescription: string;
  presentationPreference: "try_first" | "example_first" | "concise" | null;
};

export const learnerSkillIds = ["C1", "C2", "C3", "C4", "C5"] as const;
export type LearnerSkill = {
  id: (typeof learnerSkillIds)[number];
  unit: "segment_counting.v1";
  label: string;
  status: "unobserved";
  evidenceCount: 0;
};
export type Learner = {
  id: string | null;
  version: number;
  fields: LearnerFields;
  source: "parent" | null;
  confirmed: boolean;
  updatedAt: string | null;
  skills: LearnerSkill[];
  hypotheses: [];
};
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const fieldKeys = [
  "nickname", "ageMonths", "language", "readingSupport", "responseMode",
  "sessionMinutes", "learningGoal", "parentDescription", "presentationPreference",
] as const;
const object = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const integer = (value: unknown, min: number, max: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
const nullableChoice = (value: unknown, choices: readonly string[]) =>
  value === null || (typeof value === "string" && choices.includes(value));
export function validLearnerText(value: unknown, limit: number, multiline = false): value is string {
  if (typeof value !== "string") return false;
  const text = multiline ? value.replace(/\r\n/g, "\n") : value.trim();
  if (text.length > limit || (multiline
    ? /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(text)
    : /[\u0000-\u001f\u007f-\u009f]/.test(value))) return false;
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (character.length === 1 && code >= 0xd800 && code <= 0xdfff) return false;
  }
  return true;
}

function normalizedFields(fields: LearnerFields): LearnerFields {
  return {
    ...fields,
    nickname: fields.nickname.trim(),
    learningGoal: fields.learningGoal.replace(/\r\n/g, "\n"),
    parentDescription: fields.parentDescription.replace(/\r\n/g, "\n"),
  };
}

export function validLearnerFields(value: unknown): value is LearnerFields {
  return object(value) && Object.keys(value).length === fieldKeys.length &&
    fieldKeys.every((key) => Object.hasOwn(value, key)) &&
    validLearnerText(value.nickname, 40) &&
    (value.ageMonths === null || integer(value.ageMonths, 0, 1200)) &&
    nullableChoice(value.language, ["zh-CN", "en"]) &&
    nullableChoice(value.readingSupport, ["self_read", "adult_read"]) &&
    nullableChoice(value.responseMode, ["point", "speak", "write"]) &&
    (value.sessionMinutes === null || integer(value.sessionMinutes, 5, 60)) &&
    validLearnerText(value.learningGoal, 1000, true) && validLearnerText(value.parentDescription, 1000, true) &&
    nullableChoice(value.presentationPreference, ["try_first", "example_first", "concise"]);
}

function invalidResponse(): never {
  throw new AuthApiError("invalid_response", "孩子学习卡的回复不完整，请重新读取核对。");
}

export function parseLearnerResponse(value: unknown): Learner {
  if (!object(value) || !object(value.learner)) return invalidResponse();
  const learner = value.learner;
  if (!validLearnerFields(learner.fields) ||
      !integer(learner.version, 0, Number.MAX_SAFE_INTEGER) ||
      !(learner.id === null || (typeof learner.id === "string" && learner.id.length > 0 && learner.id.length <= 100)) ||
      !(learner.source === null || learner.source === "parent") ||
      typeof learner.confirmed !== "boolean" ||
      !(learner.updatedAt === null || (typeof learner.updatedAt === "string" &&
        /^\d{4}-\d{2}-\d{2}T/.test(learner.updatedAt) && Number.isFinite(Date.parse(learner.updatedAt)))) ||
      !Array.isArray(learner.skills) || learner.skills.length !== learnerSkillIds.length ||
      !Array.isArray(learner.hypotheses) || learner.hypotheses.length !== 0) return invalidResponse();
  const skills: LearnerSkill[] = [];
  for (const id of learnerSkillIds) {
    const matches = learner.skills.filter((skill) => object(skill) && skill.id === id);
    if (matches.length !== 1) return invalidResponse();
    const skill = matches[0] as Record<string, unknown>;
    if (skill.unit !== "segment_counting.v1" || skill.status !== "unobserved" ||
        skill.evidenceCount !== 0 || typeof skill.label !== "string" ||
        !skill.label.trim() || skill.label.length > 100) return invalidResponse();
    skills.push({ id, unit: "segment_counting.v1", label: skill.label, status: "unobserved", evidenceCount: 0 });
  }
  const empty = learner.id === null;
  if (empty ? learner.version !== 0 || learner.source !== null || learner.confirmed || learner.updatedAt !== null
    : learner.version === 0 || learner.source !== "parent" || !learner.confirmed || learner.updatedAt === null) {
    return invalidResponse();
  }
  return {
    id: learner.id as string | null,
    version: learner.version as number,
    fields: normalizedFields(learner.fields),
    source: learner.source as "parent" | null,
    confirmed: learner.confirmed,
    updatedAt: learner.updatedAt as string | null,
    skills,
    hypotheses: [],
  };
}

export function createLearnerApi(request: Request) {
  return {
    async load(signal?: AbortSignal): Promise<Learner> {
      throwIfAborted(signal);
      const result = await request<unknown>("/v1/study/learner", { signal });
      throwIfAborted(signal);
      return parseLearnerResponse(result);
    },
    async save(expectedVersion: number, fields: LearnerFields, signal?: AbortSignal): Promise<Learner> {
      throwIfAborted(signal);
      if (!integer(expectedVersion, 0, Number.MAX_SAFE_INTEGER) || !validLearnerFields(fields)) {
        throw new AuthApiError("invalid_request", "请检查孩子学习卡中的填写内容。");
      }
      const result = await request<unknown>("/v1/study/learner", {
        method: "PATCH", body: { expectedVersion, fields: normalizedFields(fields) }, signal,
      });
      throwIfAborted(signal);
      const saved = parseLearnerResponse(result);
      if (!saved.id || saved.version !== expectedVersion + 1) return invalidResponse();
      return saved;
    },
  };
}
