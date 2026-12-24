import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Db, Queryable } from "../src/db/db.js";
import { assertLearningMigrationOrder, checkMigrations, LEARNING_MIGRATIONS, migrate } from "../src/db/migrations.js";
import { PA_TABLES } from "../src/db/pa-schema.js";
import { ensureLearnerIdentity } from "../src/services/learner-identity.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { createStudySet } from "../src/services/study-data.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";

const completed = "2026-12-01T07:00:00Z";
const available = "2026-12-01T22:00:00Z"; // Dec 2, 06:00 in Shanghai
const hash = (letter: string) => letter.repeat(64);
type Owner = { user: string; learner: string };
async function owner(db: Db, preferences = true): Promise<Owner> {
  const user = (await db.query<{ id: string }>("INSERT INTO users DEFAULT VALUES RETURNING id"))[0]!.id;
  const learner = await db.tx(q => ensureLearnerIdentity(q, user));
  if (preferences) await db.query("INSERT INTO study_pa_preferences(user_id,learner_id) VALUES($1,$2)", [user, learner]);
  return { user, learner };
}
async function classroom(db: Db, who: Owner) {
  const session = randomUUID(), attempt = randomUUID();
  await db.query(`INSERT INTO study_classroom_sessions(id,user_id,learner_id,course_id,course_version,step_ids,
    content_snapshot,content_sha256,preferences) VALUES($1,$2,$3,'fraction-bottles',1,'["fraction-bottles:transfer"]','{}',$4,'{}')`,
    [session, who.user, who.learner, hash("a")]);
  await db.query(`INSERT INTO study_classroom_attempts(id,user_id,session_id,step_index,step_id,number,response,grade,help_level)
    VALUES($1,$2,$3,0,'fraction-bottles:transfer',1,'{}','{}','I')`, [attempt, who.user, session]);
  await db.query("UPDATE study_classroom_sessions SET status='completed',step_index=1,version=2,completed_at=$2 WHERE id=$1",
    [session, completed]);
  return { ...who, session, attempt };
}
type Source = Awaited<ReturnType<typeof classroom>>;
function reserve(q: Queryable, who: Source, fingerprint: string, round = 1, start = available) {
  const snapshot = { id: "flour-bags", version: 1, targetId: "measurement-division-transfer", variationFingerprint: fingerprint };
  return q.query<{ id: string }>(`INSERT INTO study_pa_tasks(user_id,learner_id,epoch,source_session_id,target_id,kind,round,
    question_id,question_version,variation_fingerprint,question_snapshot,available_at,expires_at)
    VALUES($1,$2,1,$3,$4,$5,$6,$7,1,$8,$9,$10::timestamptz,$10::timestamptz+interval '7 days') RETURNING id`,
    [who.user, who.learner, who.session, snapshot.targetId, round === 0 ? "today" : "followup", round,
      snapshot.id, fingerprint, JSON.stringify(snapshot), start]);
}

describe("PA-04 additive schema", () => {
  let db: Db;
  afterEach(async () => { await db?.close(); });

  it("catches occupied migration numbers and only allows the next contiguous slot", () => {
    const pa = LEARNING_MIGRATIONS.find(m => m.name === "studyc_pa")!;
    const before = LEARNING_MIGRATIONS.filter(m => m.version < pa.version);
    const competing = { version: pa.version };
    expect(() => assertLearningMigrationOrder([...before, competing, pa])).toThrow(/Expected StudyC migration/);
    expect(() => assertLearningMigrationOrder([...before, { ...pa, version: pa.version + 1 }])).toThrow();
    expect(() => assertLearningMigrationOrder([...before, competing, { ...pa, version: pa.version + 1 }])).not.toThrow();
  });

  it("upgrades a populated v44 twice without changing older rows, checksums, or completed-session protection", async () => {
    db = await openTestDb({ migrate: false });
    await migrate(db);
    await checkMigrations(db);
    await dropAdditionsAfter(db, 44);
    const child = await owner(db, false);
    const { user } = child;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, nickname: "小禾" } });
    const set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "我的计划" })).studySet.id;
    await db.query("INSERT INTO study_plans(user_id,study_set_id,title,goal) VALUES($1,$2,'资料计划','预习')", [user,set]);
    await classroom(db, child);
    const snapshot = async () => ({
      history: await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=44 ORDER BY version"),
      plans: await db.query("SELECT * FROM study_plans"),
      cards: await db.query("SELECT * FROM study_learner_card_versions"),
      classroom: await db.query("SELECT * FROM study_classroom_sessions"),
    });
    const before = await snapshot();
    expect(before.history).toHaveLength(44);
    await migrate(db);
    const receipt = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    await migrate(db);
    await checkMigrations(db);
    expect(await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version")).toEqual(receipt);
    expect(await snapshot()).toEqual(before);
    for (const table of PA_TABLES) expect(await db.query(`SELECT * FROM ${table}`)).toEqual([]);
    await expect(db.exec("UPDATE study_classroom_sessions SET version=version+1")).rejects.toThrow(/classroom transition/);
  }, 30000);

  it("rejects a different v45, gaps and partial installs without rewriting the registry", async () => {
    db = await openTestDb();
    await dropAdditionsAfter(db, 44);
    await db.exec(`INSERT INTO studyc_schema_migrations(version,name,checksum,schema_fingerprint,adopted)
      VALUES(45,'other_feature',repeat('e',64),repeat('a',64),false)`);
    await expect(migrate(db)).rejects.toThrow(/history mismatch/);
    expect(await db.query("SELECT name FROM studyc_schema_migrations WHERE version=45")).toEqual([{ name: "other_feature" }]);
    await db.exec("UPDATE studyc_schema_migrations SET version=46 WHERE version=45");
    await expect(checkMigrations(db)).rejects.toThrow(/history mismatch/);
    await expect(migrate(db)).rejects.toThrow(/history mismatch/);
    await db.exec("DELETE FROM studyc_schema_migrations WHERE version=46; CREATE TABLE study_pa_events(id uuid)");
    await expect(migrate(db)).rejects.toThrow(/Partial/);
    expect(await db.query("SELECT to_regclass('study_pa_tasks') AS tasks")).toEqual([{ tasks: null }]);
  }, 30000);

  it("detects registry, index and trigger drift in both check-only and migrate modes", async () => {
    db = await openTestDb();
    const [receipt] = await db.query<{ schema_fingerprint: string }>("SELECT schema_fingerprint FROM studyc_schema_migrations WHERE name='studyc_pa'");
    await db.exec("UPDATE studyc_schema_migrations SET schema_fingerprint=repeat('d',64) WHERE name='studyc_pa'");
    await expect(checkMigrations(db)).rejects.toThrow(/drift/);
    await expect(migrate(db)).rejects.toThrow(/drift/);
    await db.query("UPDATE studyc_schema_migrations SET schema_fingerprint=$1 WHERE name='studyc_pa'", [receipt!.schema_fingerprint]);
    await db.exec("DROP INDEX study_pa_reserved_math");
    await expect(checkMigrations(db)).rejects.toThrow(/drift/);
    await expect(migrate(db)).rejects.toThrow(/drift/);
    await db.exec("CREATE OR REPLACE FUNCTION studyc_pa_guard() RETURNS trigger AS $$BEGIN RETURN NEW; END;$$ LANGUAGE plpgsql");
    await expect(checkMigrations(db)).rejects.toThrow(/PA function drift/);
    await expect(migrate(db)).rejects.toThrow(/PA function drift/);
  }, 30000);

  it("binds identities, requests, visits, event sources and enrollment to owned evidence", async () => {
    db = await openTestDb();
    const a = await classroom(db, await owner(db)), b = await classroom(db, await owner(db));
    await expect(db.query("INSERT INTO study_pa_preferences(user_id,learner_id) VALUES($1,$2)", [a.user,b.learner]))
      .rejects.toMatchObject({ code: "23503" });
    await expect(reserve(db, { ...a, session: b.session }, hash("a"))).rejects.toThrow(/classroom ownership/);
    const task = (await reserve(db, a, hash("a")))[0]!.id;
    const visit = (source: string) => db.query<{id:string}>(`INSERT INTO study_pa_lesson_visits(user_id,learner_id,epoch,
      source_session_id,source_attempt_id,draft_revision,variation_fingerprint,lesson_sha256,lesson_fingerprints)
      VALUES($1,$2,1,$3,$4,2,$5,$6,$7) RETURNING id`,
      [a.user,a.learner,a.session,source,hash("f"),hash("b"),["1","2","3","4"].map(hash)]);
    await expect(visit(b.attempt)).rejects.toThrow(/attempt mismatch/);
    const visitId = (await visit(a.attempt))[0]!.id;
    await db.exec("UPDATE study_pa_lesson_visits SET confirmed_at=now()");
    await expect(db.exec("UPDATE study_pa_lesson_visits SET confirmed_at=NULL")).rejects.toThrow(/Immutable/);
    const request = randomUUID();
    const command = (s: Source, link: string | null) => db.query(`INSERT INTO study_pa_commands(user_id,learner_id,epoch,
      source_session_id,visit_id,client_request_id,action,request_digest,result) VALUES($1,$2,1,$3,$4,$5,'confirm',$6,'{}')`,
      [s.user,s.learner,s.session,link,request,hash("a")]);
    await command(a, visitId);
    await expect(command(a, visitId)).rejects.toMatchObject({ code: "23505" });
    await expect(command(b, visitId)).rejects.toMatchObject({ code: "23503" });
    await command(b,null);
    await expect(db.exec("UPDATE study_pa_commands SET action='request'")).rejects.toThrow(/Immutable/);
    const event = (s: Source, kind: string) => db.query(`INSERT INTO study_pa_events(user_id,learner_id,epoch,source_session_id,
      task_id,event_id,origin,kind) VALUES($1,$2,1,$3,$4,$5,'client',$6)`, [s.user,s.learner,s.session,task,request,kind]);
    await expect(event(b,"click")).rejects.toMatchObject({ code: "23503" });
    await expect(event(a,"completed")).rejects.toMatchObject({ code: "23514" });
    const feedback = (evidence: string) => db.query(`INSERT INTO study_pa_events(user_id,learner_id,epoch,
      source_session_id,evidence_id,origin,kind) VALUES($1,$2,1,$3,$4,'server','feedback')`, [a.user,a.learner,a.session,evidence]);
    await expect(feedback(b.attempt)).rejects.toThrow(/event evidence mismatch/);
    await feedback(a.attempt);
    await event(a,"click");
    await expect(event(a,"click")).rejects.toMatchObject({ code: "23505" });
    const enroll = (s: Source) => db.query(`INSERT INTO study_pa_enrollments(user_id,learner_id,epoch,source_session_id,task_id,
      source_attempt_id,reserved_fingerprint,experiment_version,cohort,reason_code,completed_at)
      VALUES($1,$2,1,$3,$4,$5,$6,'v1','control','first_incorrect',$7)`, [s.user,s.learner,s.session,task,s.attempt,hash("a"),completed]);
    await expect(enroll(b)).rejects.toMatchObject({ code: "23503" });
    await enroll(a);
    await expect(db.exec("UPDATE study_pa_enrollments SET cohort='treatment'")).rejects.toThrow(/Immutable/);
    await db.query("UPDATE study_pa_preferences SET epoch=2,version=2 WHERE user_id=$1", [a.user]);
    await expect(db.query("UPDATE study_pa_preferences SET epoch=1,version=3 WHERE user_id=$1", [a.user])).rejects.toThrow(/transition/);
    expect(await db.query("SELECT epoch FROM study_pa_enrollments")).toEqual([{ epoch: 1 }]);
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [a.user]);
    await expect(db.query("UPDATE study_pa_preferences SET version=version+1 WHERE user_id=$1", [a.user])).rejects.toThrow(/no longer/);
  }, 30000);

  it("freezes time and exposed questions, versions drafts and allows only consecutive immutable attempts", async () => {
    db = await openTestDb();
    const a = await classroom(db, await owner(db));
    await expect(reserve(db,a,hash("a"),3)).rejects.toMatchObject({ code: "23514" });
    await expect(reserve(db,a,"bad")).rejects.toMatchObject({ code: "23514" });
    const task = (await reserve(db,a,hash("a")))[0]!.id;
    const attempt = (number: number) => db.query(`INSERT INTO study_pa_attempts(user_id,learner_id,epoch,source_session_id,
      task_id,number,draft_revision,response,grade,help_level,adult_help) VALUES($1,$2,1,$3,$4,$5,1,'{}','{}','I','none')`,
      [a.user,a.learner,a.session,task,number]);
    await expect(attempt(1)).rejects.toThrow(/sequence or task/);
    await expect(db.exec("UPDATE study_pa_tasks SET expires_at=expires_at+interval '1 day',version=2")).rejects.toThrow(/Immutable/);
    const replace = (fp: string) => db.query(`UPDATE study_pa_tasks SET variation_fingerprint=$1,
      question_snapshot=jsonb_set(question_snapshot,'{variationFingerprint}',to_jsonb($1::text)),
      replacement_count=replacement_count+1,replacement_reason='seen',version=version+1`, [fp]);
    await replace(hash("b"));
    await db.exec("UPDATE study_pa_tasks SET status='active',shown_at=available_at,version=version+1");
    await expect(replace(hash("c"))).rejects.toThrow(/Immutable/);
    const other = await classroom(db,a);
    await expect(reserve(db,other,hash("b"))).rejects.toMatchObject({ code: "23505" });
    await expect(db.exec("UPDATE study_pa_tasks SET draft='{}',version=version+1")).rejects.toThrow(/transition/);
    await db.exec("UPDATE study_pa_tasks SET draft='{}',draft_revision=1,version=version+1");
    await expect(attempt(2)).rejects.toThrow(/sequence or task/);
    await attempt(1);
    await expect(attempt(1)).rejects.toMatchObject({ code: "23505" });
    await attempt(2);
    await expect(db.exec("UPDATE study_pa_attempts SET help_level='E'")).rejects.toThrow(/Immutable/);
    await db.exec("UPDATE study_pa_tasks SET status='completed',finished_at=shown_at,version=version+1");
    await expect(attempt(3)).rejects.toThrow(/sequence or task/);
    await expect(db.exec("UPDATE study_pa_tasks SET version=version+1")).rejects.toThrow(/transition/);
  }, 30000);

  it("serializes conflicting reservations and counts today by Shanghai date across sessions", async () => {
    db = await openTestDb();
    const child = await owner(db);
    const a = await classroom(db, child), b = await classroom(db, child);
    async function race(left: Source, right: Source, fp: string, other: string) {
      const pids = new Set<number>();
      let release!: () => void;
      const both = new Promise<void>(resolve => { release = resolve; });
      let timedOut = false;
      const fallback = setTimeout(() => { timedOut = true; release(); }, 10000);
      const contender = (s: Source, fingerprint: string) => db.tx(async q => {
        if (process.env.TEST_DATABASE_URL) {
          // A real two-client barrier. PGlite serializes all transactions on one connection.
          const [connection] = await q.query<{pid:number}>("SELECT pg_backend_pid() AS pid");
          pids.add(connection!.pid);
          if (pids.size === 2) release();
          await both;
        }
        return reserve(q,s,fingerprint);
      });
      const outcomes = await Promise.allSettled([contender(left,fp), contender(right,other)]);
      clearTimeout(fallback);
      expect(timedOut).toBe(false);
      if (process.env.TEST_DATABASE_URL) expect(pids.size).toBe(2);
      expect(outcomes.filter(x => x.status === "fulfilled")).toHaveLength(1);
      expect(outcomes.find(x => x.status === "rejected")?.reason).toMatchObject({ code: "23505" });
    }
    await race(a,a,hash("a"),hash("b")); // Same round, different content.
    await db.exec("UPDATE study_pa_tasks SET status='cancelled',finished_at=now(),version=2");
    const c = await classroom(db,child);
    await race(b,c,hash("a"),hash("a")); // Different sessions, same content.
    await db.exec("UPDATE study_pa_tasks SET status='expired',finished_at=expires_at,version=2 WHERE status='reserved'");
    await reserve(db,a,hash("a"),0,"2026-12-01T16:00:00Z");
    await expect(reserve(db,b,hash("b"),0,"2026-12-02T15:59:59Z")).rejects.toMatchObject({ code: "23505" });
    await reserve(db,b,hash("b"),0,"2026-12-02T16:00:00Z");
  }, 30000);
});
