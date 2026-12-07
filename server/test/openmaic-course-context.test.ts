import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { OpenMaicCourseContextService } from "../src/services/openmaic-course-context.js";
import { createStudySet, createTextMaterial, updateTextMaterial } from "../src/services/study-data.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { CourseClassroomService, type ClassroomView } from "../src/services/course-classrooms.js";
import { CourseService } from "../src/services/courses.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { KnowledgeEvaluationService } from "../src/services/knowledge-evaluations.js";
import { TrashService } from "../src/services/trash.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { enumerateSegments } from "../src/teaching/segment-counting.js";
import { EMPTY_LESSON_DRAFT } from "../src/teaching/lesson-session-contracts.js";
import { openTestDb } from "./database.js";

const sourceBody = "线段计数：原图分成10份，原题答案与解析为55条。";
describe("OM-001 owned immutable generation contexts", () => {
  let db: Db, user: string, other: string, set: string, material: string;
  let service: OpenMaicCourseContextService;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "只用于服务端的线段资料" })).studySet.id;
    material = (await createTextMaterial(db, user, set, { clientRequestId: randomUUID(), title: "答案55不能直接给孩子", body: sourceBody })).material.id;
    service = new OpenMaicCourseContextService(db);
  }, 30000);
  afterEach(async () => db.close());
  const input = (body = sourceBody, version = 1) => ({ studySetId: set, materialId: material, materialVersion: version, sourceSha256: courseContentHash(body) });
  const card = (nickname = "小禾") => new LearnerService(db).edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, nickname, ageMonths: 84, parentDescription: "家长私有描述", readingSupport: "self_read" } });
  const act = async (s: ClassroomView, action: string, fields: Record<string, unknown> = {}) =>
    (await new CourseClassroomService(db).act(user, s.id, { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action, ...fields })).session;

  it("deduplicates unchanged snapshots and preserves unknown facts without a second learner card", async () => {
    const contexts = await Promise.all([service.create(user, input()), service.create(user, input())]);
    expect(contexts[0]).toEqual(contexts[1]);
    const context = contexts[0]!;
    expect(context.snapshot).toMatchObject({ schemaVersion: "om-001.context.v1", visibility: "server_private", ownerId: user,
      learner: { cardVersion: null, source: null, confirmed: false, fields: EMPTY_LEARNER_FIELDS },
      material: { body: sourceBody, geometryStatus: "unverified", childExposure: "unknown", sourceFiles: [] } });
    expect(context.snapshot.knowledge.entries).toHaveLength(7);
    expect(context.snapshot.knowledge.entries.every(entry => entry.status === "unknown")).toBe(true);
    expect(context.snapshot.knowledge.recentVerifiedAttempts).toEqual([]);
    expect(await db.query("SELECT * FROM study_learners")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_learner_identities WHERE user_id=$1", [user])).toHaveLength(1);
    expect(await db.query("SELECT * FROM study_course_context_snapshots")).toHaveLength(1);
    expect(await db.query("SELECT * FROM study_knowledge_evaluations")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_classroom_sessions")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_generation_jobs")).toHaveLength(0);
    expect(await service.get(user, context.id)).toEqual(context);
  });

  it("retains one identity across concurrent card creation, edits and immutable source revisions", async () => {
    const [first, profile] = await Promise.all([service.create(user, input()), card()]);
    expect(first.snapshot.learner.id).toBe(profile.id);
    const before = await service.create(user, input());
    const updated = await new LearnerService(db).edit(user, { expectedVersion: 1, fields: { ...profile.fields, ageMonths: 85, nickname: "小禾改名" } });
    const second = await service.create(user, input());
    expect(second.snapshot.learner.id).toBe(updated.id);
    expect(second.snapshot.learner.cardVersion).toBe(2);
    expect(second.sha256).not.toBe(before.sha256);
    const nextBody = "线段计数：核对新上传的四点图。";
    await updateTextMaterial(db, user, set, material, { version: 1, body: nextBody });
    await expect(service.create(user, input())).rejects.toMatchObject({ code: "version_conflict" });
    const third = await service.create(user, input(nextBody, 2));
    expect(third.snapshot.material).toMatchObject({ version: 2, body: nextBody });
    expect(third.sha256).not.toBe(second.sha256);
    expect(await service.get(user, before.id)).toEqual(before);
    expect(await service.get(user, second.id)).toEqual(second);
    expect(await db.query("SELECT * FROM study_learners WHERE user_id=$1", [user])).toHaveLength(1);
    expect(await db.query("SELECT * FROM study_learner_card_versions WHERE user_id=$1", [user])).toHaveLength(2);
  });

  it("uses both verified evidence streams and all seven KS statuses without writing knowledge projections", async () => {
    await card();
    const courses = new CourseService(db), lessons = new LessonSessionService(db);
    const course = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courses.confirm(user, set, course.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    const lesson = (await lessons.start(user, set, course.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).session;
    const answer = { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", pairs: enumerateSegments(lesson.currentStep!.graph!) };
    await lessons.act(user, set, lesson.id, { clientRequestId: randomUUID(), expectedVersion: lesson.version, stepId: lesson.currentStep!.id, action: "submit", answer });
    const classroom = (await new CourseClassroomService(db).start(user, { clientRequestId: randomUUID(), courseId: "add-within-five-v1", presentationPreference: "try_first" })).session;
    await act(classroom, "submit", { answer: { kind: "number", value: 3 }, adultHelp: "none" });
    const context = await service.create(user, input());
    expect(context.snapshot.knowledge.verifiedAttemptCount).toBe(2);
    expect(new Set(context.snapshot.knowledge.recentVerifiedAttempts.map(attempt => attempt.stream))).toEqual(new Set(["segment", "curriculum"]));
    expect(context.snapshot.knowledge.recentVerifiedAttempts.find(attempt => attempt.stream === "segment")!.answer).toEqual(answer);
    expect(context.snapshot.knowledge.entries.find(entry => entry.knowledgeId === "studyc-count-segments")).toMatchObject({ status: "needs_practice", independentSuccesses: 1 });
    expect(context.snapshot.knowledge.entries.find(entry => entry.knowledgeId === "math-1a-u01-05")).toMatchObject({ status: "needs_practice", independentSuccesses: 1 });
    expect(await db.query("SELECT * FROM study_knowledge_evaluations")).toHaveLength(0);
    expect(context.snapshot.knowledge.entries).toEqual((await new KnowledgeEvaluationService(db).read(user)).entries);
    const otherSet = (await createStudySet(db, other, { clientRequestId: randomUUID(), title: "另一个账户" })).studySet.id;
    const otherMaterial = (await createTextMaterial(db, other, otherSet, { clientRequestId: randomUUID(), title: "同资料", body: sourceBody })).material.id;
    const otherContext = await service.create(other, { ...input(), studySetId: otherSet, materialId: otherMaterial });
    expect(otherContext.snapshot.knowledge.entries.every(entry => entry.status === "unknown")).toBe(true);
    expect(otherContext.snapshot.knowledge.recentVerifiedAttempts).toEqual([]);
    expect(otherContext.snapshot.exposure.eventCount).toBe(0);
  });

  it("records issued versus actually acknowledged help without needing an answer, including later help timing", async () => {
    const classrooms = new CourseClassroomService(db);
    let classroom = (await classrooms.start(user, { clientRequestId: randomUUID(), courseId: "add-within-five-v1", presentationPreference: "try_first" })).session;
    const initial = await service.create(user, input());
    classroom = await act(classroom, "request_help");
    const issued = await service.create(user, input());
    expect(issued.sha256).not.toBe(initial.sha256);
    expect(issued.snapshot.knowledge.verifiedAttemptCount).toBe(0);
    expect(issued.snapshot.knowledge.entries.every(entry => entry.status === "unknown")).toBe(true);
    expect(issued.snapshot.exposure.recentEvents.at(-1)).toMatchObject({ kind: "help_issued", display: "issued", deliveryId: classroom.delivery!.id });
    classroom = await act(classroom, "ack_help", { deliveryId: classroom.delivery!.id });
    const acknowledged = await service.create(user, input());
    expect(acknowledged.sha256).not.toBe(issued.sha256);
    expect(acknowledged.snapshot.exposure.recentEvents.at(-1)).toMatchObject({ kind: "help_acknowledged", display: "acknowledged" });
    classroom = await act(classroom, "submit", { answer: { kind: "number", value: 3 }, adultHelp: "none" });
    const answered = await service.create(user, input());
    expect(answered.snapshot.knowledge.recentVerifiedAttempts[0]!.observations[0]!.independent).toBe(false);
    classroom = await act(classroom, "request_help");
    await act(classroom, "ack_help", { deliveryId: classroom.delivery!.id });
    const later = await service.create(user, input());
    expect(later.snapshot.knowledge.recentVerifiedAttempts).toEqual(answered.snapshot.knowledge.recentVerifiedAttempts);
    expect(later.snapshot.exposure.sourceDigest).not.toBe(answered.snapshot.exposure.sourceDigest);
    expect(await service.get(user, issued.id)).toEqual(issued);
  });

  it("retains legacy grading feedback exposure without counting it as a displayed hint", async () => {
    await card();
    const courses = new CourseService(db), lessons = new LessonSessionService(db);
    const course = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courses.confirm(user, set, course.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    let lesson = (await lessons.start(user, set, course.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).session;
    const before = await service.create(user, input());
    lesson = (await lessons.act(user, set, lesson.id, { clientRequestId: randomUUID(), expectedVersion: lesson.version, stepId: lesson.currentStep!.id,
      action: "submit", answer: { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", pairs: [{ from: "A", to: "B" }] } })).session;
    const submitted = await service.create(user, input());
    const events = submitted.snapshot.exposure.recentEvents.filter(event => event.sessionId === lesson.id);
    expect(events.filter(event => event.kind === "grading_feedback_issued")).toEqual([expect.objectContaining({
      stream: "segment", kind: "grading_feedback_issued", display: "issued", helpLevel: "unknown", deliveryId: null,
    })]);
    expect(events.filter(event => event.kind === "help_issued" || event.kind === "help_acknowledged")).toHaveLength(0);
    expect(events.at(-1)!.kind).toBe("grading_feedback_issued");
    expect(submitted.snapshot.exposure.sourceDigest).not.toBe(before.snapshot.exposure.sourceDigest);
    expect(submitted.snapshot.knowledge.recentVerifiedAttempts[0]!.observations.every(observation => observation.helpLevel === "I")).toBe(true);
    lesson = (await lessons.act(user, set, lesson.id, { clientRequestId: randomUUID(), expectedVersion: lesson.version, stepId: lesson.currentStep!.id, action: "request_help" })).session;
    const requested = await service.create(user, input());
    expect(requested.snapshot.exposure.recentEvents.filter(event => event.kind === "help_issued")).toHaveLength(1);
    expect(requested.snapshot.exposure.recentEvents.filter(event => event.kind === "help_acknowledged")).toHaveLength(0);
    expect(requested.snapshot.exposure.recentEvents.filter(event => event.kind === "grading_feedback_issued")).toHaveLength(1);
    expect(requested.snapshot.knowledge.recentVerifiedAttempts).toEqual(submitted.snapshot.knowledge.recentVerifiedAttempts);
  });

  it("rejects foreign, stale and spoofed inputs before creating an identity or snapshot", async () => {
    await expect(service.create(other, input())).rejects.toMatchObject({ code: "not_found" });
    await expect(service.create(user, { ...input(), learnerId: randomUUID() })).rejects.toThrow();
    await expect(service.create(user, { ...input(), userId: other })).rejects.toThrow();
    await expect(service.create(user, { ...input(), sourceSha256: "f".repeat(64) })).rejects.toMatchObject({ code: "version_conflict" });
    await expect(service.create(user, { ...input(), materialVersion: 2 })).rejects.toMatchObject({ code: "version_conflict" });
    expect(await db.query("SELECT * FROM study_learner_identities")).toHaveLength(0);
    const context = await service.create(user, input());
    await expect(service.get(other, context.id)).rejects.toMatchObject({ code: "not_found" });
    await db.query("UPDATE users SET deleted_at=now() WHERE id=$1", [user]);
    await expect(service.get(user, context.id)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(service.create(user, input())).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("does not retroactively mark an independently submitted answer as helped after a later explanation", async () => {
    let classroom = (await new CourseClassroomService(db).start(user, { clientRequestId: randomUUID(), courseId: "add-within-five-v1", presentationPreference: "try_first" })).session;
    classroom = await act(classroom, "submit", { answer: { kind: "number", value: 3 }, adultHelp: "none" });
    const independent = await service.create(user, input());
    expect(independent.snapshot.knowledge.recentVerifiedAttempts[0]!.observations[0]!.independent).toBe(true);
    classroom = await act(classroom, "request_help");
    await act(classroom, "ack_help", { deliveryId: classroom.delivery!.id });
    const later = await service.create(user, input());
    expect(later.snapshot.knowledge.recentVerifiedAttempts).toEqual(independent.snapshot.knowledge.recentVerifiedAttempts);
    expect(later.snapshot.exposure.recentEvents.at(-1)!.display).toBe("acknowledged");
    expect(later.sha256).not.toBe(independent.sha256);
  });

  it("keeps owned original file/page references tied to the extracted version, not an edited body", async () => {
    const otherSet = (await createStudySet(db, other, { clientRequestId: randomUUID(), title: "另一个上传者" })).studySet.id;
    const original = randomUUID(), foreign = randomUUID();
    for (const [id, owner, sourceSet] of [[original, user, set], [foreign, other, otherSet]]) {
      // The older source_files FK is only material_id. Even a malformed foreign
      // attachment must not enter this account's generated context.
      await db.query(`INSERT INTO study_source_files(id,user_id,study_set_id,material_id,client_request_id,creation_digest,content_sha256,display_name,byte_size,status,page_count)
        VALUES($1,$2,$3,$4,$5,$6,$7,'线段图.pdf',512,'ready',1)`, [id, owner, sourceSet, material, randomUUID(), "a".repeat(64), "b".repeat(64)]);
      await db.query("INSERT INTO study_source_pages(source_file_id,user_id,page_number,char_start,char_end) VALUES($1,$2,1,0,$3)", [id, owner, sourceBody.length]);
    }
    const first = await service.create(user, input());
    expect(first.snapshot.material.sourceFiles).toEqual([{ id: original, sha256: "b".repeat(64), extractedMaterialVersion: 1, mapsCurrentVersion: true,
      pages: [{ pageNumber: 1, start: 0, end: sourceBody.length }] }]);
    const editedBody = "编辑后的材料不再对应原文件分页位置。";
    await updateTextMaterial(db, user, set, material, { version: 1, body: editedBody });
    const edited = await service.create(user, input(editedBody, 2));
    expect(edited.snapshot.material.sourceFiles[0]).toEqual({ ...first.snapshot.material.sourceFiles[0], mapsCurrentVersion: false });
    expect(await service.get(user, first.id)).toEqual(first);
  });

  it("hides recycled contexts, restores the frozen snapshot and follows physical material deletion", async () => {
    const context = await service.create(user, input()), trash = new TrashService(db);
    await trash.change(user, set, { clientRequestId: randomUUID(), version: 0, deleted: true });
    await expect(service.create(user, input())).rejects.toMatchObject({ code: "not_found" });
    await expect(service.get(user, context.id)).rejects.toMatchObject({ code: "not_found" });
    await trash.change(user, set, { clientRequestId: randomUUID(), version: 1, deleted: false });
    expect(await service.get(user, context.id)).toEqual(context);
    await db.query("DELETE FROM study_materials WHERE id=$1 AND user_id=$2", [material, user]);
    await expect(service.get(user, context.id)).rejects.toMatchObject({ code: "not_found" });
    expect(await db.query("SELECT * FROM study_course_context_snapshots")).toHaveLength(0);
  });

  it("sets repeatable-read before every query and retries the complete transaction after a serialization failure", async () => {
    const calls: string[][] = []; let failures = 1;
    const wrapped: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: (fn, key) => {
      expect(key).toBeUndefined(); const transaction: string[] = []; calls.push(transaction);
      return db.tx(q => fn({ exec: async sql => { transaction.push(sql); await q.exec(sql); }, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
        transaction.push(sql);
        if (sql.startsWith("INSERT INTO study_course_context_snapshots") && failures-- > 0) throw Object.assign(new Error("synthetic serialization failure"), { code: "40001" });
        return q.query<T>(sql, params);
      } }));
    } };
    const context = await new OpenMaicCourseContextService(wrapped).create(user, input());
    expect(calls).toHaveLength(2);
    expect(calls.every(call => call[0] === "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")).toBe(true);
    expect(context.snapshot.learner.id).toEqual(expect.any(String));
    expect(await db.query("SELECT * FROM study_learner_identities")).toHaveLength(1);
    expect(await db.query("SELECT * FROM study_course_context_snapshots")).toHaveLength(1);
  });

  it("bounds serialization retries and rolls back snapshots and identity allocation on persistent failure", async () => {
    let tries = 0;
    const wrapped: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: fn => db.tx(q => fn({ ...q, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
      if (sql.startsWith("INSERT INTO study_course_context_snapshots")) { tries++; throw Object.assign(new Error("synthetic serialization failure"), { code: "40001" }); }
      return q.query<T>(sql, params);
    } })) };
    await expect(new OpenMaicCourseContextService(wrapped).create(user, input())).rejects.toMatchObject({ code: "40001" });
    expect(tries).toBe(3);
    expect(await db.query("SELECT * FROM study_learner_identities")).toHaveLength(0);
    expect(await db.query("SELECT * FROM study_course_context_snapshots")).toHaveLength(0);
  });

  it("rejects a changed or unrecognized stored payload instead of silently rebuilding old context", async () => {
    const context = await service.create(user, input());
    for (const corruption of ["hash", "schema"] as const) {
      const wrapped: Db = { query: db.query.bind(db), exec: db.exec.bind(db), close: db.close.bind(db), tx: fn => db.tx(q => fn({ ...q, query: async <T>(sql: string, params?: unknown[]): Promise<T[]> => {
        const rows = await q.query<Record<string, unknown>>(sql, params);
        if (sql.startsWith("SELECT * FROM study_course_context_snapshots")) return rows.map(row => corruption === "hash" ? { ...row, content_sha256: "f".repeat(64) }
          : { ...row, snapshot: { ...row.snapshot as object, schemaVersion: "future-unknown" } }) as T[];
        return rows as T[];
      } })) };
      await expect(new OpenMaicCourseContextService(wrapped).get(user, context.id)).rejects.toMatchObject({ code: "service_unavailable" });
    }
    expect(await service.get(user, context.id)).toEqual(context);
  });
});
