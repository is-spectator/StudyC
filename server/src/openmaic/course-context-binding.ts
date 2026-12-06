import { z } from "zod";
import { courseContentHash } from "../teaching/segment-course-template.js";
import { COURSE_CONTEXT_SCHEMA_VERSION, type SavedCourseContext } from "./context-contracts.js";
import { courseSpecSchema, type TeachingBrief } from "./course-contracts.js";

type DecisionBasis = TeachingBrief["decisions"][number]["basis"][number];

/** References only; no parent descriptions, source solutions or answers. The
 * planner resolves these against the private frozen input, never a model's
 * invented observation. Semantic interpretation remains OM-003's responsibility. */
export function availableCourseDecisionBasis(saved: SavedCourseContext): DecisionBasis[] {
  const { learner, material, knowledge } = saved.snapshot;
  const refs: DecisionBasis[] = [
    { kind: "material", ref: `material:${material.id}:v${material.version}` },
    { kind: "unknown", ref: "material.geometry" },
    { kind: "unknown", ref: "material.child_exposure" },
    ...knowledge.entries.map(entry => ({ kind: "knowledge_evidence" as const, ref: `knowledge:${entry.knowledgeId}` })),
    ...knowledge.recentVerifiedAttempts.map(attempt => ({ kind: "knowledge_evidence" as const, ref: `attempt:${attempt.attemptId}` })),
  ];
  if (learner.cardVersion !== null) refs.push({ kind: "learner_card", ref: `learner:${learner.id}:v${learner.cardVersion}` });
  for (const [field, value] of Object.entries(learner.fields)) {
    if (value === null || value === "") refs.push({ kind: "unknown", ref: `learner.${field}` });
  }
  return refs;
}

/** Internal composition boundary for the future generator. `saved` must be
 * loaded by OpenMaicCourseContextService for this authenticated account, never
 * accepted from an HTTP body. Binding establishes provenance, not mathematical
 * or pedagogical approval: OM-002/004 still need to verify the source/content. */
export function bindCourseToContext(user: string, rawCourse: unknown, saved: SavedCourseContext) {
  z.uuid().parse(user);
  const snapshot = saved.snapshot;
  if (snapshot.schemaVersion !== COURSE_CONTEXT_SCHEMA_VERSION || snapshot.visibility !== "server_private"
    || snapshot.ownerId !== user || saved.sha256 !== courseContentHash(snapshot)
    || snapshot.material.sourceSha256 !== courseContentHash(snapshot.material.body)) {
    throw new Error("course_context_binding_mismatch");
  }
  const course = courseSpecSchema.parse(rawCourse);
  if (course.contextSha256 !== saved.sha256
    || course.schemaVersion !== snapshot.contracts.courseSpecVersion
    || course.brief.schemaVersion !== snapshot.contracts.teachingBriefVersion) throw new Error("course_context_binding_mismatch");
  for (const source of course.sourceReferences) {
    if (source.materialId !== snapshot.material.id || source.materialVersion !== snapshot.material.version
      || source.sourceSha256 !== snapshot.material.sourceSha256) throw new Error("course_source_binding_mismatch");
    if (source.region !== null && source.page === null) throw new Error("course_source_region_requires_page");
    if (source.page !== null && !snapshot.material.sourceFiles.some(file => file.mapsCurrentVersion
      && file.pages.some(page => page.pageNumber === source.page))) throw new Error("course_source_page_unverified");
  }
  const allowed = new Set(availableCourseDecisionBasis(saved).map(item => `${item.kind}:${item.ref}`));
  for (const decision of course.brief.decisions) {
    if (decision.basis.some(item => !allowed.has(`${item.kind}:${item.ref}`))) throw new Error("course_decision_basis_unbound");
  }
  return {
    contextId: saved.id, contextSha256: saved.sha256,
    // A clean-looking model tag cannot certify that the uploaded solution was
    // unseen or that an OCR-derived graph was correct.
    sourceGeometry: snapshot.material.geometryStatus,
    sourceChildExposure: snapshot.material.childExposure,
    contentStatus: "candidate" as const,
    course,
  };
}
