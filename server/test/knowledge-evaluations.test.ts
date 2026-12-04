import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { CourseService } from "../src/services/courses.js";
import { KnowledgeEvaluationService } from "../src/services/knowledge-evaluations.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { CourseClassroomService } from "../src/services/course-classrooms.js";
import { readKnowledgeEvidence } from "../src/services/knowledge-evidence-source.js";
import { aggregateKnowledgeEvidence } from "../src/teaching/knowledge-state.js";
import { createStudySet } from "../src/services/study-data.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import { EMPTY_LESSON_DRAFT, type LessonDraft, type LessonSessionView } from "../src/teaching/lesson-session-contracts.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";

const draft = (fields: Partial<LessonDraft> = {}): LessonDraft => ({ ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", ...fields });
describe("KS-002 committed answers to durable knowledge projections", () => {
  let db: Db, user: string, other: string, set: string, course: string;
  let lessons: LessonSessionService, evaluations: KnowledgeEvaluationService;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{id:string}>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    set = (await createStudySet(db, user, {clientRequestId:randomUUID(),title:"KS-002 自动状态验收"})).studySet.id;
    await new LearnerService(db).edit(user, {expectedVersion:0,fields:EMPTY_LEARNER_FIELDS});
    const courses = new CourseService(db);
    course = (await courses.create(user,set,{clientRequestId:randomUUID(),templateId:"segment-counting-v1",expectedLearnerVersion:1})).course.id;
    await courses.confirm(user,set,course,{clientRequestId:randomUUID(),expectedVersion:1});
    lessons = new LessonSessionService(db); evaluations = new KnowledgeEvaluationService(db);
  }, 30000);
  afterEach(async () => db.close());
  const start = async () => (await lessons.start(user,set,course,{clientRequestId:randomUUID(),expectedCourseVersion:1})).session;
  const action = async (s: LessonSessionView, action: string, fields: Record<string,unknown> = {}) =>
    (await lessons.act(user,set,s.id,{clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,action,...fields})).session;
  const correct = (s: LessonSessionView) => draft({pairs:enumerateSegments(s.currentStep!.graph!)});
  const point = (view: Awaited<ReturnType<KnowledgeEvaluationService["read"]>>, id="studyc-count-segments") => view.entries.find(e=>e.knowledgeId===id)!;

  it("consumes actual scored attempts; keeps other children and unobserved targets separate", async () => {
    let s = await start();
    expect(point(await evaluations.rebuild(user)).status).toBe("unknown");
    s = await action(s,"submit",{answer:correct(s)});
    const first = await evaluations.read(user);
    expect(point(first)).toMatchObject({status:"needs_practice",observedAttempts:1,independentAttempts:1,independentSuccesses:1});
    expect(point(first).criteria.find(c=>c.id==="enumeration.method")).toMatchObject({status:"unobserved",assessmentCoverage:"not_assessed"});
    expect(point(first,"math-2a-u01-04").status).toBe("unknown");
    s = await action(s,"next");
    s = await action(s,"submit",{answer:draft({endpointIds:["E","G"],betweenIds:["F"]})});
    const second = await evaluations.read(user);
    expect(point(second,"math-2a-u01-04")).toMatchObject({status:"needs_practice",observedAttempts:1});
    expect((await evaluations.read(other)).entries.every(e=>e.status==="unknown"&&e.observedAttempts===0)).toBe(true);
    expect(await db.query("SELECT * FROM study_knowledge_projections WHERE user_id=$1",[other])).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_memory_candidates")).toHaveLength(0);
  });

  it("replays commands, outbox deliveries and reads without multiplying evidence or changing raw records", async () => {
    const s = await start(), command = {clientRequestId:randomUUID(),expectedVersion:s.version,stepId:s.currentStep!.id,action:"submit",answer:correct(s)};
    await lessons.act(user,set,s.id,command); await lessons.act(user,set,s.id,command);
    const originals = await db.query("SELECT * FROM study_lesson_attempts ORDER BY id");
    const outbox = await db.query("SELECT * FROM study_lesson_outbox ORDER BY id");
    const first = await evaluations.read(user);
    expect(await Promise.all([evaluations.read(user),evaluations.read(user)])).toEqual([first,first]);
    expect(await evaluations.consumePending()).toEqual({scanned:0,rebuilt:0,failed:0});
    expect(await db.query("SELECT * FROM study_knowledge_evaluations")).toHaveLength(1);
    expect(await db.query("SELECT revision FROM study_knowledge_projections")).toEqual([{revision:1}]);
    expect(await db.query("SELECT * FROM study_knowledge_outbox_receipts")).toHaveLength(outbox.length);
    expect(await db.query("SELECT * FROM study_lesson_attempts ORDER BY id")).toEqual(originals);
    expect(await db.query("SELECT * FROM study_lesson_outbox ORDER BY id")).toEqual(outbox);
  });

  it("preserves first mistakes; successful correction stays helped/repeated evidence", async () => {
    let s = await start();
    s = await action(s,"submit",{answer:draft({pairs:[{from:"A",to:"B"}]})});
    const before = await evaluations.read(user);
    expect(point(before).independentSuccesses).toBe(0);
    s = await action(s,"submit",{answer:correct(s)});
    const after = await evaluations.read(user);
    expect(point(after)).toMatchObject({status:"needs_practice",observedAttempts:2,independentAttempts:1,independentSuccesses:0});
    expect(point(after).criteria.find(c=>c.id==="enumeration.coverage")!.incorrectCount).toBe(1);
    expect(await db.query("SELECT * FROM study_knowledge_evaluations")).toHaveLength(2);
    expect(await db.query("SELECT revision FROM study_knowledge_projections")).toEqual([{revision:2}]);
  });

  it("rolls back failed projections, retries durably, and never rolls back child answers", async () => {
    let s = await start(); s = await action(s,"submit",{answer:correct(s)});
    const broken = new KnowledgeEvaluationService(db,{beforeCommit:async()=>{throw Error("synthetic rebuild failure");}});
    expect(await broken.consumePending()).toEqual({scanned:1,rebuilt:0,failed:1});
    expect(await db.query("SELECT * FROM study_lesson_attempts")).toHaveLength(1);
    expect(await db.query("SELECT * FROM study_knowledge_evaluations")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_knowledge_outbox_receipts")).toHaveLength(0);
    expect(await db.query("SELECT attempts,error_code,next_attempt_at>now() AS later FROM study_knowledge_rebuild_failures")).toEqual([{attempts:1,error_code:"rebuild_failed",later:true}]);
    expect(await evaluations.consumePending()).toEqual({scanned:0,rebuilt:0,failed:0});
    await db.query("UPDATE study_knowledge_rebuild_failures SET next_attempt_at=now()-interval '1 second'");
    expect(await evaluations.consumePending()).toEqual({scanned:1,rebuilt:1,failed:0});
    expect(await db.query("SELECT * FROM study_knowledge_rebuild_failures")).toHaveLength(0);
    expect(point(await evaluations.read(user)).status).toBe("needs_practice");
    await expect(broken.read(user)).rejects.toMatchObject({code:"service_unavailable"});
  });

  it("recomputes after source removal instead of serving a stale stored judgment", async () => {
    let s = await start(); s = await action(s,"submit",{answer:correct(s)});
    expect(point(await evaluations.read(user)).status).toBe("needs_practice");
    await db.query("DELETE FROM study_lesson_sessions WHERE id=$1",[s.id]);
    expect(point(await evaluations.read(user))).toMatchObject({status:"unknown",observedAttempts:0});
    expect(await db.query("SELECT revision FROM study_knowledge_projections")).toEqual([{revision:2}]);
    // Previous decisions remain immutable audit history, not current authority.
    expect(await db.query("SELECT * FROM study_knowledge_evaluations")).toHaveLength(2);
    await expect(db.query("UPDATE study_knowledge_evaluations SET entries='[]'::jsonb")).rejects.toThrow();
  });

  it("upgrades v40 additively and backfills real outbox work without rewriting lesson history", async () => {
    let s = await start(); s = await action(s,"submit",{answer:correct(s)});
    const originals = await db.query("SELECT * FROM study_lesson_attempts");
    await dropAdditionsAfter(db,40);
    const history = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    await migrate(db); await migrate(db); await checkMigrations(db);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=40 ORDER BY version")).toEqual(history);
    expect(await evaluations.consumePending()).toEqual({scanned:1,rebuilt:1,failed:0});
    expect(point(await evaluations.read(user)).status).toBe("needs_practice");
    expect(await db.query("SELECT * FROM study_lesson_attempts")).toEqual(originals);
  });

  it("backfills existing market classrooms on v42 upgrade without inventing independent old answers", async () => {
    const market = new CourseClassroomService(db);
    const classroom = (await market.start(user, {clientRequestId:randomUUID(),courseId:'add-within-five-v1',presentationPreference:'try_first'})).session;
    await market.act(user,classroom.id,{clientRequestId:randomUUID(),expectedVersion:classroom.version,stepId:classroom.currentStep!.id,
      action:'submit',answer:{kind:'number',value:3}});
    const attempts = await db.query('SELECT * FROM study_classroom_attempts');
    const events = await db.query('SELECT * FROM study_classroom_events ORDER BY sequence');
    await dropAdditionsAfter(db,42);
    const history = await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');
    await migrate(db); await migrate(db); await checkMigrations(db);
    expect(await db.query('SELECT * FROM studyc_schema_migrations WHERE version<=42 ORDER BY version')).toEqual(history);
    expect(await evaluations.consumePending()).toEqual({scanned:1,rebuilt:1,failed:0});
    expect(point(await evaluations.read(user),'math-1a-u01-05')).toMatchObject({status:'needs_practice',observedAttempts:1,independentSuccesses:0,reasonCodes:expect.arrayContaining(['helped_or_uncertain'])});
    expect(await db.query('SELECT * FROM study_classroom_attempts')).toEqual(attempts);
    expect(await db.query('SELECT * FROM study_classroom_events ORDER BY sequence')).toEqual(events);
    expect(await db.query('SELECT * FROM study_curriculum_outbox')).toHaveLength(1);
  });

  it("upgrades v42 with soft-deleted classroom owners while backfilling only active owners", async () => {
    const market = new CourseClassroomService(db);
    const classrooms = [];
    for (const owner of [user, other]) {
      const classroom = (await market.start(owner,{clientRequestId:randomUUID(),courseId:'add-within-five-v1',presentationPreference:'try_first'})).session;
      expect(classroom.learnerId).not.toBeNull();
      await market.act(owner,classroom.id,{clientRequestId:randomUUID(),expectedVersion:classroom.version,stepId:classroom.currentStep!.id,
        action:'submit',answer:{kind:'number',value:3},adultHelp:'none'});
      classrooms.push(classroom);
    }
    await dropAdditionsAfter(db,42);
    await db.query('UPDATE users SET deleted_at=now() WHERE id=$1',[other]);
    const sessions = await db.query('SELECT * FROM study_classroom_sessions ORDER BY id');
    const attempts = await db.query('SELECT * FROM study_classroom_attempts ORDER BY id');
    const events = await db.query('SELECT * FROM study_classroom_events ORDER BY id');
    const history = await db.query('SELECT * FROM studyc_schema_migrations ORDER BY version');
    await migrate(db); await migrate(db); await checkMigrations(db);
    expect(await db.query('SELECT * FROM studyc_schema_migrations WHERE version<=42 ORDER BY version')).toEqual(history);
    expect(await db.query('SELECT user_id,session_id FROM study_curriculum_outbox')).toEqual([{user_id:user,session_id:classrooms[0]!.id}]);
    expect(await evaluations.consumePending()).toEqual({scanned:1,rebuilt:1,failed:0});
    expect(point(await evaluations.read(user),'math-1a-u01-05')).toMatchObject({status:'needs_practice',observedAttempts:1,independentSuccesses:1});
    expect(await db.query('SELECT * FROM study_curriculum_outbox_receipts WHERE user_id=$1',[other])).toHaveLength(0);
    expect(await db.query('SELECT * FROM study_knowledge_evaluations WHERE user_id=$1',[other])).toHaveLength(0);
    expect(await db.query('SELECT * FROM study_classroom_sessions ORDER BY id')).toEqual(sessions);
    expect(await db.query('SELECT * FROM study_classroom_attempts ORDER BY id')).toEqual(attempts);
    expect(await db.query('SELECT * FROM study_classroom_events ORDER BY id')).toEqual(events);
  });

  it("checks receipt ownership and projection revision at the database boundary", async () => {
    const s = await start(); await action(s,"submit",{answer:correct(s)}); await evaluations.read(user);
    const [evaluation] = await db.query<{id:string;learner_id:string;policy_version:string}>("SELECT * FROM study_knowledge_evaluations");
    const [outbox] = await db.query<{id:string}>("SELECT id FROM study_lesson_outbox");
    await expect(db.query(`INSERT INTO study_knowledge_outbox_receipts(outbox_id,policy_version,user_id,learner_id,evaluation_id) VALUES($1,$2,$3,$4,$5)`,[outbox!.id,"wrong-version",user,evaluation!.learner_id,evaluation!.id])).rejects.toThrow();
    await expect(db.query("UPDATE study_knowledge_projections SET revision=revision+2")).rejects.toThrow();
    await expect(db.query("UPDATE study_knowledge_evaluations SET user_id=$1",[other])).rejects.toThrow();
    await db.exec("DROP TRIGGER knowledge_evaluation_guard ON study_knowledge_projections");
    await expect(checkMigrations(db)).rejects.toThrow("drift");
  });

  it("skips deleted accounts and cannot read their historical projections", async () => {
    await start(); await db.query("UPDATE users SET deleted_at=now() WHERE id=$1",[user]);
    expect(await evaluations.consumePending()).toEqual({scanned:0,rebuilt:0,failed:0});
    await expect(evaluations.read(user)).rejects.toMatchObject({code:"unauthorized"});
  });

  it("rebuilds both classroom streams once and preserves the original segment result alongside new goals",async()=>{
    const segment=await start();await action(segment,'submit',{answer:correct(segment)});
    const market=new CourseClassroomService(db),classroom=(await market.start(user,{clientRequestId:randomUUID(),courseId:'compare-quantities-v1',presentationPreference:'try_first'})).session;
    const before=await evaluations.read(user);
    expect(before.entries).toHaveLength(7);expect(point(before,'math-1a-u01-02').status).toBe('unknown');
    const input={clientRequestId:randomUUID(),expectedVersion:classroom.version,stepId:classroom.currentStep!.id,action:'submit',answer:{kind:'choice',choiceId:'right'},adultHelp:'none'};
    await market.act(user,classroom.id,input);await market.act(user,classroom.id,input);
    const raw=await db.query('SELECT * FROM study_classroom_attempts');
    expect(await evaluations.consumePending()).toEqual({scanned:1,rebuilt:1,failed:0});
    const after=await evaluations.read(user),entry=point(after,'math-1a-u01-02');
    expect(entry).toMatchObject({status:'needs_practice',observedAttempts:1,independentSuccesses:1,standardVersion:'ks-004.curriculum.v1'});
    expect(entry.criteria.find(c=>c.id==='quantity.symbols')).toMatchObject({status:'unobserved',assessmentCoverage:'not_assessed'});
    const source=await readKnowledgeEvidence(db,user,segment.learnerId);
    expect(after.entries.slice(0,2)).toEqual(aggregateKnowledgeEvidence(source.evidence));
    expect(after.entries.slice(0,2)).toEqual(before.entries.slice(0,2));
    expect(await db.query('SELECT * FROM study_classroom_attempts')).toEqual(raw);
    const oldNotifications=await db.query('SELECT id FROM study_lesson_outbox'),newNotifications=await db.query('SELECT id FROM study_curriculum_outbox');
    expect(await db.query('SELECT id FROM study_knowledge_evaluations')).toHaveLength(2);
    expect(await db.query('SELECT outbox_id FROM study_knowledge_outbox_receipts')).toHaveLength(oldNotifications.length);
    expect(await db.query('SELECT outbox_id FROM study_curriculum_outbox_receipts')).toHaveLength(newNotifications.length);
    expect(await evaluations.consumePending()).toEqual({scanned:0,rebuilt:0,failed:0});
  });

  it("rolls back and retries curriculum-only notifications without touching the market answer",async()=>{
    const market=new CourseClassroomService(db),classroom=(await market.start(user,{clientRequestId:randomUUID(),courseId:'add-within-five-v1',presentationPreference:'try_first'})).session;
    await market.act(user,classroom.id,{clientRequestId:randomUUID(),expectedVersion:classroom.version,stepId:classroom.currentStep!.id,action:'submit',answer:{kind:'number',value:3},adultHelp:'access_only'});
    const raw=await db.query('SELECT * FROM study_classroom_attempts');
    const broken=new KnowledgeEvaluationService(db,{beforeCommit:async()=>{throw Error('synthetic curriculum projection interruption');}});
    expect(await broken.consumePending()).toEqual({scanned:1,rebuilt:0,failed:1});
    expect(await db.query('SELECT outbox_id FROM study_curriculum_outbox_receipts')).toHaveLength(0);
    expect(await db.query('SELECT id FROM study_knowledge_evaluations')).toHaveLength(0);
    expect(await db.query('SELECT * FROM study_classroom_attempts')).toEqual(raw);
    await db.query("UPDATE study_knowledge_rebuild_failures SET next_attempt_at=now()-interval '1 second'");
    expect(await evaluations.consumePending()).toEqual({scanned:1,rebuilt:1,failed:0});
    expect(point(await evaluations.read(user),'math-1a-u01-05')).toMatchObject({status:'needs_practice',observedAttempts:1,independentSuccesses:1});
    expect(await db.query('SELECT * FROM study_knowledge_rebuild_failures')).toHaveLength(0);
  });
});
