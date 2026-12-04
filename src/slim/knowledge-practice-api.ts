import { AuthApiError, throwIfAborted, type RequestOptions } from "../auth/api.ts";
import { captureStorageSession } from "../lib/account-storage.ts";
import { isCourseId } from "./reviewed-course-api.ts";
import { parseLessonSession, type LessonSession } from "./lesson-api.ts";
import { validLearnerText } from "./learner-api.ts";

export type KnowledgePracticeCandidate = {
  id: string; kind: "diagnostic" | "practice" | "review"; title: string; reason: string;
  knowledgeId: "math-2a-u01-04" | "studyc-count-segments"; criterionIds: string[]; questionIds: string[];
  notBefore: string | null; freshness: "fresh" | "seen"; estimatedMinutes: number; limitation: string;
};
export type KnowledgePractice = {
  id: string; studySetId: string; sessionId: string | null; status: "planned" | "started" | "completed" | "superseded";
  candidate: KnowledgePracticeCandidate; createdAt: string; source: "agent" | "learning_state";
};
export type KnowledgePracticeList = {
  availability: "ready" | "needs_profile" | "needs_course"; sourceDigest: string | null; reason: string;
  adultRequired: boolean; recommendations: KnowledgePracticeCandidate[]; items: KnowledgePractice[];
};
export type KnowledgePracticeStart = { clientRequestId: string; sourceDigest: string; candidateId: string; adultAvailability?: "present" | "start_only" | "none" };
export type SavedPracticeStart = { clientRequestId: string; adultAvailability?: "present" | "start_only" | "none" };
export type KnowledgePracticeResult = { practice: KnowledgePractice; session: LessonSession; replayed: boolean };
type Request = <T>(path: string, options?: RequestOptions) => Promise<T>;
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const only = (v: Record<string, unknown>, keys: string[]) => Object.keys(v).length === keys.length && keys.every(key=>Object.hasOwn(v,key));
const text = (v: unknown, max: number, empty = false): v is string => typeof v === "string" && validLearnerText(v, max, true) && (empty || !!v.trim());
const instant = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(Date.parse(v));
const digest = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const candidateId = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9._:-]{1,160}$/.test(v);
const questionId = (v: unknown): v is string => typeof v === "string" && /^(?:D0[1-4]|G0[1-6]|I0[1-4]|R0[12])$/.test(v);
const criteria: Record<string, readonly string[]> = {
  "math-2a-u01-04": ["segment.endpoints","segment.interior","segment.straight_finite","segment.distinguish_lines"],
  "studyc-count-segments": ["enumeration.valid_pairs","enumeration.coverage","enumeration.no_duplicates","enumeration.method","enumeration.group_counts","enumeration.total","enumeration.addition"],
};
function invalid(): never { throw new AuthApiError("invalid_response", "后续练习未能完整读取，请重新核对。"); }
function invalidInput(): never { throw new AuthApiError("invalid_request", "请重新读取当前的练习安排。"); }
export function parsePracticeCandidate(raw: unknown): KnowledgePracticeCandidate {
  if (!object(raw) || !only(raw,["id","kind","title","reason","knowledgeId","criterionIds","questionIds","notBefore","freshness","estimatedMinutes","limitation"])
    || !candidateId(raw.id) || !["diagnostic","practice","review"].includes(String(raw.kind)) || !text(raw.title,240) || !text(raw.reason,2000)
    || typeof raw.knowledgeId !== "string" || !Object.hasOwn(criteria,raw.knowledgeId)
    || !Array.isArray(raw.criterionIds) || raw.criterionIds.length < 1 || raw.criterionIds.length > 7 || new Set(raw.criterionIds).size !== raw.criterionIds.length || raw.criterionIds.some(id=>typeof id !== "string" || !criteria[raw.knowledgeId as string].includes(id))
    || !Array.isArray(raw.questionIds) || raw.questionIds.length < 1 || raw.questionIds.length > 3 || !raw.questionIds.every(questionId) || new Set(raw.questionIds).size !== raw.questionIds.length
    || !(raw.notBefore === null || instant(raw.notBefore)) || !["fresh","seen"].includes(String(raw.freshness))
    || !Number.isSafeInteger(raw.estimatedMinutes) || (raw.estimatedMinutes as number)<1 || (raw.estimatedMinutes as number)>60 || !text(raw.limitation,2000,true)) return invalid();
  if(raw.kind==="review" ? raw.notBefore===null || raw.freshness!=="fresh" || raw.questionIds.length!==1 || !["R01","R02"].includes(raw.questionIds[0]) : raw.notBefore!==null)return invalid();
  return structuredClone(raw) as KnowledgePracticeCandidate;
}
export function parseKnowledgePractice(raw: unknown): KnowledgePractice {
  if (!object(raw) || !only(raw,["id","studySetId","sessionId","status","candidate","createdAt","source"])
    || !isCourseId(raw.id) || !isCourseId(raw.studySetId) || !(raw.sessionId===null || isCourseId(raw.sessionId))
    || !["planned","started","completed","superseded"].includes(String(raw.status)) || !instant(raw.createdAt) || !["agent","learning_state"].includes(String(raw.source))
    || (["started","completed"].includes(String(raw.status)) !== (raw.sessionId!==null))) return invalid();
  return { ...(structuredClone(raw) as KnowledgePractice), candidate:parsePracticeCandidate(raw.candidate) };
}
export function parseKnowledgePracticeList(raw: unknown): KnowledgePracticeList {
  if (!object(raw) || !only(raw,["availability","sourceDigest","reason","adultRequired","recommendations","items"])
    || !["ready","needs_profile","needs_course"].includes(String(raw.availability)) || !(raw.sourceDigest===null || digest(raw.sourceDigest))
    || (raw.availability==="ready" && raw.sourceDigest===null) || !text(raw.reason,2000,true) || typeof raw.adultRequired!=="boolean"
    || !Array.isArray(raw.recommendations) || raw.recommendations.length>3 || !Array.isArray(raw.items) || raw.items.length>100) return invalid();
  const recommendations=raw.recommendations.map(parsePracticeCandidate),items=raw.items.map(parseKnowledgePractice);
  if(new Set(recommendations.map(item=>item.id)).size!==recommendations.length || new Set(items.map(item=>item.id)).size!==items.length) return invalid();
  return {availability:raw.availability as KnowledgePracticeList["availability"],sourceDigest:raw.sourceDigest as string|null,reason:raw.reason,adultRequired:raw.adultRequired,recommendations,items};
}
export function parseKnowledgePracticeResult(raw: unknown, expectedPracticeId?: string): KnowledgePracticeResult {
  if(!object(raw) || !only(raw,["practice","session","replayed"]) || typeof raw.replayed!=="boolean")return invalid();
  const practice=parseKnowledgePractice(raw.practice),session=parseLessonSession(raw.session);
  if((expectedPracticeId && practice.id!==expectedPracticeId) || practice.sessionId!==session.id || session.practice?.id!==practice.id
    || practice.candidate.title!==session.practice.title || practice.candidate.reason!==session.practice.reason || practice.candidate.kind!==session.practice.kind || practice.candidate.freshness!==session.practice.freshness
    || (practice.status==="completed")!==(session.status==="completed") || !["started","completed"].includes(practice.status))return invalid();
  return {practice,session,replayed:raw.replayed};
}
export function createKnowledgePracticeApi(request: Request) {
  const root="/v1/study/knowledge-practices";
  async function call(path:string,options:RequestOptions={}) {
    const current=captureStorageSession(); throwIfAborted(options.signal);
    if(!current())throw new DOMException("The account changed.","AbortError");
    const value=await request<unknown>(path,options);throwIfAborted(options.signal);
    if(!current())throw new DOMException("The account changed.","AbortError");
    return value;
  }
  function startInput(raw:SavedPracticeStart,keys:string[]) {
    if(!object(raw) || !only(raw,[...keys,...(Object.hasOwn(raw,"adultAvailability")?["adultAvailability"]:[])]) || !isCourseId(raw.clientRequestId)
      || (raw.adultAvailability!==undefined && !["present","start_only","none"].includes(raw.adultAvailability)))return invalidInput();
  }
  return {
    async load(signal?:AbortSignal){return parseKnowledgePracticeList(await call(root,{signal}));},
    async start(input:KnowledgePracticeStart,signal?:AbortSignal){
      startInput(input,["clientRequestId","sourceDigest","candidateId"]);
      if(!digest(input.sourceDigest)||!candidateId(input.candidateId))return invalidInput();
      return parseKnowledgePracticeResult(await call(root+"/start",{method:"POST",body:structuredClone(input),signal}));
    },
    async startSaved(practiceId:string,input:SavedPracticeStart,signal?:AbortSignal){
      if(!isCourseId(practiceId))return invalidInput();startInput(input,["clientRequestId"]);
      return parseKnowledgePracticeResult(await call(`${root}/${practiceId}/start`,{method:"POST",body:structuredClone(input),signal}),practiceId);
    },
  };
}
