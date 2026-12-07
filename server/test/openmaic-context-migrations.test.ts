import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { checkMigrations, migrate } from "../src/db/migrations.js";
import { ensureLearnerIdentity } from "../src/services/learner-identity.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { createStudySet, createTextMaterial } from "../src/services/study-data.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { dropAdditionsAfter, openTestDb } from "./database.js";

describe("OM-001 immutable context migration", () => {
  let db: Db;
  afterEach(async () => db?.close());

  it("upgrades v43 without changing learner history and detects weakened guards", async () => {
    db = await openTestDb();
    await dropAdditionsAfter(db, 43);
    const user = (await db.query<{ id: string }>("INSERT INTO users DEFAULT VALUES RETURNING id"))[0]!.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, nickname: "小禾" } });
    const before = await db.query("SELECT * FROM study_learner_card_versions");
    const migrations = await db.query("SELECT * FROM studyc_schema_migrations ORDER BY version");
    await migrate(db);
    await migrate(db);
    await checkMigrations(db);
    expect(await db.query("SELECT * FROM study_learner_card_versions")).toEqual(before);
    expect(await db.query("SELECT * FROM studyc_schema_migrations WHERE version<=43 ORDER BY version")).toEqual(migrations);
    expect(await db.query("SELECT * FROM study_course_context_snapshots")).toEqual([]);
    await db.exec("CREATE OR REPLACE FUNCTION studyc_course_context_guard() RETURNS trigger AS $$BEGIN RETURN NEW; END;$$ LANGUAGE plpgsql");
    await expect(checkMigrations(db)).rejects.toThrow(/course context function drift/);
  }, 30000);

  it("rejects foreign materials, mismatched parent facts, rewrites and deleted-owner writes", async () => {
    db = await openTestDb();
    const [a, b] = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    const user = a!.id, other = b!.id;
    const learner = await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    const otherLearner = await db.tx(q => ensureLearnerIdentity(q, other));
    const set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "线段" })).studySet.id;
    const material = (await createTextMaterial(db, user, set, { clientRequestId: randomUUID(), title: "题目", body: "图上有三个点。" })).material;
    // A minimal database-boundary fixture; service schema validation is covered separately.
    const payload = {
      schemaVersion: "om-001.context.v1", ownerId: user,
      learner: { id: learner.id, cardVersion: 1, source: "parent", confirmed: true, fields: EMPTY_LEARNER_FIELDS },
      material: { studySetId: set, id: material.id, version: 1, title: material.title, body: material.body },
    };
    const insert = (snapshot = payload, owner = user, child = learner.id) => db.query(
      `INSERT INTO study_course_context_snapshots(user_id,learner_id,study_set_id,material_id,material_version,schema_version,content_sha256,snapshot)
       VALUES($1,$2,$3,$4,1,'om-001.context.v1',$5,$6) RETURNING id`,
      [owner, child, set, material.id, courseContentHash(snapshot), JSON.stringify(snapshot)],
    );
    await insert();
    await expect(insert({ ...payload, ownerId: other, learner: { ...payload.learner, id: otherLearner } }, other, otherLearner))
      .rejects.toThrow(/material ownership/);
    await expect(insert({ ...payload, learner: { ...payload.learner, fields: { ...EMPTY_LEARNER_FIELDS, nickname: "伪造" } } }))
      .rejects.toThrow(/card version mismatch/);
    await expect(insert({ ...payload, material: { ...payload.material, body: "篡改原始资料" } }))
      .rejects.toThrow(/material ownership or version mismatch/);
    await expect(db.query("UPDATE study_course_context_snapshots SET content_sha256=$1", ["f".repeat(64)]))
      .rejects.toThrow(/immutable/);
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    await expect(insert()).rejects.toThrow(/no longer accepts writes/);
  }, 30000);
});
