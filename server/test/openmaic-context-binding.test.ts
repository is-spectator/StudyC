import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { openTestDb } from "./database.js";
import { createStudySet, createTextMaterial, updateTextMaterial } from "../src/services/study-data.js";
import { OpenMaicCourseContextService } from "../src/services/openmaic-course-context.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { availableCourseDecisionBasis, bindCourseToContext } from "../src/openmaic/course-context-binding.js";
import { learnerCourseFixture } from "./fixtures/openmaic-learner-courses.js";

describe("OM-001 course-to-context ownership and version binding", () => {
  let db: Db;
  afterEach(async () => db?.close());

  it("binds only owned frozen sources and known decision references, preserving old versions", async () => {
    db = await openTestDb();
    const [a, b] = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    const user = a!.id;
    const set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "线段输入" })).studySet.id;
    const material = (await createTextMaterial(db, user, set, { clientRequestId: randomUUID(), title: "线段", body: "原图答案：55条。" })).material;
    const service = new OpenMaicCourseContextService(db);
    const saved = await service.create(user, { studySetId: set, materialId: material.id, materialVersion: 1, sourceSha256: courseContentHash(material.body) });
    const course = learnerCourseFixture("concept").course;
    course.contextSha256 = saved.sha256;
    course.brief.contextSha256 = saved.sha256;
    for (const decision of course.brief.decisions) decision.basis = [{ kind: "material", ref: `material:${material.id}:v1` }];
    course.sourceReferences[0] = { ...course.sourceReferences[0]!, materialId: material.id, sourceSha256: courseContentHash(material.body) };
    const bound = bindCourseToContext(user, course, saved);
    expect(bound).toMatchObject({ contextId: saved.id, contentStatus: "candidate", sourceGeometry: "unverified", sourceChildExposure: "unknown" });
    expect(availableCourseDecisionBasis(saved)).not.toContainEqual(expect.objectContaining({ kind: "learner_card" }));
    expect(() => bindCourseToContext(b!.id, course, saved)).toThrow("course_context_binding_mismatch");
    const corrupt = structuredClone(saved);
    corrupt.snapshot.material.body = "把原文换了";
    expect(() => bindCourseToContext(user, course, corrupt)).toThrow("course_context_binding_mismatch");
    for (const patch of [{ materialId: randomUUID() }, { materialVersion: 2 }, { sourceSha256: "f".repeat(64) }]) {
      const wrong = structuredClone(course);
      Object.assign(wrong.sourceReferences[0]!, patch);
      expect(() => bindCourseToContext(user, wrong, saved)).toThrow("course_source_binding_mismatch");
    }
    const invented = structuredClone(course);
    invented.brief.decisions[0]!.basis = [{ kind: "knowledge_evidence", ref: "attempt:invented-success" }];
    expect(() => bindCourseToContext(user, invented, saved)).toThrow("course_decision_basis_unbound");
    const fakePage = structuredClone(course);
    fakePage.sourceReferences[0]!.page = 1;
    expect(() => bindCourseToContext(user, fakePage, saved)).toThrow("course_source_page_unverified");
    const fakeRegion = structuredClone(course);
    fakeRegion.sourceReferences[0]!.region = { x: 0, y: 0, width: 0.4, height: 0.4 };
    expect(() => bindCourseToContext(user, fakeRegion, saved)).toThrow("course_source_region_requires_page");
    // containsSolution is a candidate annotation; it never certifies exposure.
    const guessedClean = structuredClone(course);
    guessedClean.sourceReferences[0]!.containsSolution = "no";
    expect(bindCourseToContext(user, guessedClean, saved).sourceChildExposure).toBe("unknown");
    const updated = await updateTextMaterial(db, user, set, material.id, { version: 1, body: "新的三点图资料" });
    const next = await service.create(user, { studySetId: set, materialId: material.id, materialVersion: 2, sourceSha256: courseContentHash(updated.body) });
    expect(() => bindCourseToContext(user, course, next)).toThrow("course_context_binding_mismatch");
    expect(bindCourseToContext(user, course, await service.get(user, saved.id)).contextSha256).toBe(saved.sha256);
  }, 30000);
});
