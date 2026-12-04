import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { ensureLearnerIdentity } from "../src/services/learner-identity.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { CourseClassroomService, type ClassroomView } from "../src/services/course-classrooms.js";
import { buildCoursePlan } from "../src/curriculum/index.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";

describe("stable child identity independent from parent facts", () => {
  let db: Db, user: string, other: string;
  beforeEach(async () => {
    db = await openTestDb();
    const rows = await db.query<{id:string}>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = rows[0]!.id; other = rows[1]!.id;
  }, 30000);
  afterEach(async () => db.close());
  const start = (who = user) => new CourseClassroomService(db).start(who, {clientRequestId:randomUUID(),courseId:"compare-quantities-v1"});
  const complete = async (initial: ClassroomView) => {
    const service = new CourseClassroomService(db);
    let session = initial;
    while (session.status !== "completed") session = (await service.act(user, session.id, {
      clientRequestId:randomUUID(),expectedVersion:session.version,stepId:session.currentStep!.id,action:"skip",
    })).session;
    return session;
  };

  it("read-only pages do not allocate identities or fabricate a confirmed card", async () => {
    expect((await new LearnerService(db).get(user)).id).toBeNull();
    await new CourseClassroomService(db).market(user);
    await new CourseClassroomService(db).list(user);
    expect(await db.query("SELECT * FROM study_learner_identities")).toEqual([]);
    expect(await db.query("SELECT * FROM study_learners")).toEqual([]);
  });

  it("starts without parent facts, then keeps the same identity when the parent supplies a card", async () => {
    const first = (await start()).session;
    expect(first.learnerId).toEqual(expect.any(String));
    expect(first.learnerCardVersion).toBeNull();
    expect((await new LearnerService(db).get(user))).toMatchObject({id:null,version:0,confirmed:false,source:null});
    expect(await db.query("SELECT * FROM study_learner_card_versions")).toEqual([]);
    const profile = await new LearnerService(db).edit(user,{expectedVersion:0,fields:{...EMPTY_LEARNER_FIELDS,nickname:"小禾"}});
    expect(profile.id).toBe(first.learnerId);
    await complete(first);
    const next = (await start()).session;
    expect(next).toMatchObject({learnerId:profile.id,learnerCardVersion:1});
    expect((await new CourseClassroomService(db).get(user, first.id))).toMatchObject({learnerId:profile.id,learnerCardVersion:null});
    expect(await db.query("SELECT id FROM study_learner_identities WHERE user_id=$1",[user])).toEqual([{id:profile.id}]);
  });

  it("concurrent first classroom and profile creation converge on one child, isolated from other accounts", async () => {
    const [classroom,profile] = await Promise.all([
      start(),
      new LearnerService(db).edit(user,{expectedVersion:0,fields:EMPTY_LEARNER_FIELDS}),
    ]);
    expect(classroom.session.learnerId).toBe(profile.id);
    const second = (await start(other)).session;
    expect(second.learnerId).not.toBe(profile.id);
    expect(await db.query("SELECT id FROM study_learner_identities WHERE user_id=$1",[user])).toHaveLength(1);
    await expect(db.query("UPDATE study_learner_identities SET user_id=$2 WHERE id=$1",[profile.id,other])).rejects.toBeTruthy();
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1",[other]);
    await expect(db.tx(q=>ensureLearnerIdentity(q,other))).rejects.toMatchObject({code:"unauthorized"});
  });

  it("v39 upgrade preserves profile IDs and card versions while leaving old unattributed sessions alone", async () => {
    await dropAdditionsAfter(db,39);
    const id=randomUUID(), legacyId=randomUUID(), plan=buildCoursePlan("compare-quantities-v1",{presentationPreference:"try_first",density:"one_action"});
    await db.query("INSERT INTO study_learners(id,user_id,version,fields,source,confirmed) VALUES($1,$2,1,$3,'parent',true)",[id,user,JSON.stringify(EMPTY_LEARNER_FIELDS)]);
    await db.query("INSERT INTO study_learner_card_versions(learner_id,user_id,version,fields,source,confirmed) VALUES($1,$2,1,$3,'parent',true)",[id,user,JSON.stringify(EMPTY_LEARNER_FIELDS)]);
    await db.query("INSERT INTO study_classroom_sessions(id,user_id,course_id,course_version,step_ids,content_snapshot,content_sha256,preferences) VALUES($1,$2,$3,1,$4,$5,$6,$7)",[legacyId,other,plan.courseId,JSON.stringify(plan.steps.map(s=>s.id)),JSON.stringify(plan),courseContentHash(plan),JSON.stringify({presentationPreference:"try_first",density:"one_action",source:"default"})]);
    const profiles=await db.query("SELECT * FROM study_learners"),versions=await db.query("SELECT * FROM study_learner_card_versions"),legacy=await db.query("SELECT * FROM study_classroom_sessions WHERE id=$1",[legacyId]),history=await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    await migrate(db);await migrate(db);await checkMigrations(db);
    expect(await db.query("SELECT * FROM study_learners")).toEqual(profiles);
    expect(await db.query("SELECT * FROM study_learner_card_versions")).toEqual(versions);
    expect(await db.query("SELECT * FROM study_classroom_sessions WHERE id=$1",[legacyId])).toEqual(legacy);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=39 ORDER BY version")).toEqual(history);
    expect(await db.query("SELECT id FROM study_learner_identities WHERE user_id=$1",[user])).toEqual([{id}]);
    expect(await db.query("SELECT id FROM study_learner_identities WHERE user_id=$1",[other])).toEqual([]);
    await expect(db.query("INSERT INTO study_classroom_sessions(id,user_id,course_id,course_version,step_ids,content_snapshot,content_sha256,preferences) VALUES($1,$2,$3,1,$4,$5,$6,$7)",[randomUUID(),user,plan.courseId,JSON.stringify(plan.steps.map(s=>s.id)),JSON.stringify(plan),courseContentHash(plan),JSON.stringify({presentationPreference:"try_first",density:"one_action",source:"default"})])).rejects.toMatchObject({code:"23514",message:"New classrooms require a learner identity"});
    // Resuming/reopening the pre-identity session must not adopt it into a new child.
    const reopened=await start(other);
    expect(reopened.session.learnerId).toBeNull();
    expect(await db.query("SELECT id FROM study_learner_identities WHERE user_id=$1",[other])).toEqual([]);
  });

  it("the identity migration detects ownership constraint or immutable-guard drift", async () => {
    await db.exec("ALTER TABLE study_learners DROP CONSTRAINT learner_profile_identity");
    await expect(checkMigrations(db)).rejects.toThrow(/drift/);
  });
});
