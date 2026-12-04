import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Db, Queryable } from "../src/db/db.js";
import { CourseService } from "../src/services/courses.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { LessonPreparationService } from "../src/services/lesson-preparations.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { readKnowledgeGuidance } from "../src/services/knowledge-teaching-context.js";
import { createStudySet } from "../src/services/study-data.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import { reviewedSegmentCourse, studentStep } from "../src/teaching/segment-course-template.js";
import { EMPTY_LESSON_DRAFT, type LessonSessionView } from "../src/teaching/lesson-session-contracts.js";
import { openTestDb } from "./database.js";

const databases:Db[]=[];
afterEach(async()=>{for(const db of databases.splice(0))await db.close();});
async function fixture(db:Db) {
  const user=(await db.query<{id:string}>("INSERT INTO users(id) VALUES(DEFAULT) RETURNING id"))[0]!.id;
  const set=(await createStudySet(db,user,{clientRequestId:randomUUID(),title:"无图题曝光回归"})).studySet.id;
  await new LearnerService(db).edit(user,{expectedVersion:0,fields:{...EMPTY_LEARNER_FIELDS,readingSupport:"self_read",ageMonths:95}});
  const preparations=new LessonPreparationService(db),lessons=new LessonSessionService(db);
  const created=await preparations.create(user,set,{clientRequestId:randomUUID(),expectedLearnerVersion:1,
    settings:{adultAvailability:"present",sessionMinutes:15,diagnosticMode:"take",presentationPreference:"try_first",expressionPreference:"point"}});
  const diagnostic=await preparations.startDiagnostic(user,set,created.preparation.id,{clientRequestId:randomUUID(),expectedVersion:1});
  const act=async(session:LessonSessionView,action:string,fields:Record<string,unknown>={})=>(await lessons.act(user,set,session.id,
    {clientRequestId:randomUUID(),expectedVersion:session.version,stepId:session.currentStep!.id,action,...fields})).session;
  let session=diagnostic.session;
  for(const total of [3,5]){
    session=await act(session,"submit",{answer:{...structuredClone(EMPTY_LESSON_DRAFT),adultHelp:"none",pairs:enumerateSegments(session.currentStep!.graph!),total}});
    session=await act(session,"next");
  }
  const built=await preparations.build(user,set,created.preparation.id,{clientRequestId:randomUUID(),expectedVersion:diagnostic.preparation.version});
  expect(built.preparation.adaptation!.route).toBe("addition");
  await new CourseService(db).confirm(user,set,built.course.id,{clientRequestId:randomUUID(),expectedVersion:1});
  const read=(q:Queryable=db)=>readKnowledgeGuidance(q,user,session.learnerId,{currentQuestionId:"G05"});
  const start=()=>lessons.start(user,set,built.course.id,{clientRequestId:randomUUID(),expectedCourseVersion:1,adultAvailability:"present"});
  return{user,set,read,start};
}
const sumCandidate=(plan:Awaited<ReturnType<typeof readKnowledgeGuidance>>)=>plan.candidates.find(candidate=>candidate.questionIds.includes("G05"))!;

describe("KS-003 no-graph exposure from registered frozen questions",()=>{
  it("recognizes the same printed sum after reviewed age-appropriate wording changes",async()=>{
    const db=await openTestDb();databases.push(db);const f=await fixture(db);
    const before=await f.read();expect(sumCandidate(before)).toMatchObject({freshness:"fresh",questionIds:["G05"]});
    const started=await f.start();expect(started.session.currentStep!.id).toBe("G05");
    expect(started.session.currentStep!.prompt).not.toBe(studentStep(reviewedSegmentCourse(),"G05")!.prompt);
    const after=await f.read();expect(sumCandidate(after)).toMatchObject({freshness:"seen",questionIds:["G05"]});
    expect(after.sourceDigest).not.toBe(before.sourceDigest);
    expect(after.sourceDigest).toBe((await f.read()).sourceDigest);
  },30000);

  it("does not borrow another learner's exposure or trust an unlinked question ID or corrupt frozen content",async()=>{
    const db=await openTestDb();databases.push(db);const owner=await fixture(db),other=await fixture(db);
    await other.start();expect(sumCandidate(await owner.read()).freshness).toBe("fresh");
    await owner.start();expect(sumCandidate(await owner.read()).freshness).toBe("seen");
    const tampered=(mode:"step"|"fingerprint"|"snapshot"):Queryable=>({async query<T>(sql:string,params?:unknown[]):Promise<T[]> {
      const rows=await db.query<Record<string,unknown>>(sql,params);
      if(sql.startsWith("SELECT e.session_id,e.step_index,e.question_id"))return rows.map(row=>row.question_id!=="G05"?row:
        mode==="step"?{...row,step_index:1}:mode==="fingerprint"?{...row,question_fingerprint:"f".repeat(64)}:row) as T[];
      if(mode==="snapshot"&&sql.startsWith("SELECT s.id,s.mainline,s.context_question_id"))return rows.map(row=>({...row,content_sha256:"f".repeat(64)})) as T[];
      return rows as T[];
    }});
    for(const mode of ["step","fingerprint","snapshot"] as const)expect(sumCandidate(await owner.read(tampered(mode))).freshness).toBe("fresh");
  },30000);
});
