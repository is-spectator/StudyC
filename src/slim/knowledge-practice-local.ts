import { appStorage } from "../lib/account-storage.ts";
import { isCourseId } from "./reviewed-course-api.ts";
import type { KnowledgePracticeStart, SavedPracticeStart } from "./knowledge-practice-api.ts";

export type PendingPracticeStart = { schema:1; kind:"recommendation"; practiceId:null; input:KnowledgePracticeStart }
  | { schema:1; kind:"saved"; practiceId:string; input:SavedPracticeStart };
const key="sf-k12:knowledge-practice-start:v1";
export function readPendingPractice():PendingPracticeStart|null {
  try{
    const raw=JSON.parse(appStorage.getItem(key)??"null");
    if(!raw || raw.schema!==1 || !["recommendation","saved"].includes(raw.kind) || Object.keys(raw).sort().join()!=="input,kind,practiceId,schema"
      || !raw.input || !isCourseId(raw.input.clientRequestId) || (raw.input.adultAvailability!==undefined && !["present","start_only","none"].includes(raw.input.adultAvailability)))return null;
    const fields=["clientRequestId",...(raw.input.adultAvailability!==undefined?["adultAvailability"]:[])];
    if(raw.kind==="recommendation"){
      fields.push("sourceDigest","candidateId");
      if(raw.practiceId!==null || typeof raw.input.sourceDigest!=="string" || !/^[a-f0-9]{64}$/.test(raw.input.sourceDigest) || typeof raw.input.candidateId!=="string" || !/^[a-zA-Z0-9._:-]{1,160}$/.test(raw.input.candidateId))return null;
    }else if(!isCourseId(raw.practiceId))return null;
    if(Object.keys(raw.input).sort().join()!==fields.sort().join())return null;
    return raw as PendingPracticeStart;
  }catch{return null;}
}
export function savePendingPractice(value:PendingPracticeStart):boolean {
  try{appStorage.setItem(key,JSON.stringify(value));return JSON.stringify(readPendingPractice())===JSON.stringify(value);}catch{return false;}
}
export function clearPendingPractice(value:PendingPracticeStart){
  if(readPendingPractice()?.input.clientRequestId===value.input.clientRequestId)appStorage.removeItem(key);
}
