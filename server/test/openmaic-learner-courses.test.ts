import { describe, expect, it } from "vitest";
import { learnerCourseFixture } from "./fixtures/openmaic-learner-courses.js";
import { courseContentHash } from "../src/teaching/segment-course-template.js";
import { deriveTaskAssessment, projectCurrentCourseStep, taskSemanticFingerprint } from "../src/openmaic/course-contracts.js";

describe("OM-001 two-account teaching contract examples", () => {
  it("expresses different teaching paths for the same material, not a name substitution", () => {
    const a = learnerCourseFixture("concept"), b = learnerCourseFixture("method");
    expect(a.ownerId).not.toBe(b.ownerId);
    expect(a.learnerId).not.toBe(b.learnerId);
    expect(a.source.body).toBe(b.source.body);
    expect(a.course.sourceReferences[0]!.sourceSha256).toBe(b.course.sourceReferences[0]!.sourceSha256);
    expect(a.course.brief.startingPoint).toBe("segment_concept");
    expect(b.course.brief.startingPoint).toBe("ordered_enumeration");
    expect(a.course.brief.plannedPath).not.toEqual(b.course.brief.plannedPath);
    expect(a.course.steps.filter(s => s.phase === "explanation")).toHaveLength(2);
    expect(b.course.steps.filter(s => s.phase === "explanation")).toHaveLength(1);
    const firstA = a.course.steps.find(s => s.phase === "action")!;
    const firstB = b.course.steps.find(s => s.phase === "action")!;
    if (firstA.phase !== "action" || firstB.phase !== "action") throw new Error("missing fixture tasks");
    expect(firstA.task.kind).toBe("endpoints");
    expect(firstB.task.kind).toBe("same_segment");
    expect(deriveTaskAssessment(firstB.task).objectives.every(o => o.use === "supporting")).toBe(true);
  });

  it("keeps source solutions, private card facts and future tasks out of each stage", () => {
    for (const variant of ["concept", "method"] as const) {
      const f = learnerCourseFixture(variant);
      const review = { status: "approved" as const, courseSha256: courseContentHash(f.course) }; // Test-owned review only.
      const opening = JSON.stringify(projectCurrentCourseStep(f.course, { phase: "opening", stepId: "welcome" }, review));
      expect(opening).not.toContain(f.card.parentDescription);
      expect(opening).not.toContain("55");
      expect(opening).not.toContain("transfer-pairs");
      const action = projectCurrentCourseStep(f.course, { phase: "action", stepId: "new-diagram" }, review);
      expect(action).not.toHaveProperty("sourceReferences");
      expect(action).not.toHaveProperty("brief");
      expect(JSON.stringify(action)).not.toContain("expected");
      expect(projectCurrentCourseStep(f.course, { phase: "report", stepId: "feedback" }, review)).not.toHaveProperty("mastered");
    }
  });

  it("does not turn the same transfer into a new task merely because the learner/course changed", () => {
    const a = learnerCourseFixture("concept").course.steps.find(s => s.id === "new-diagram")!;
    const b = learnerCourseFixture("method").course.steps.find(s => s.id === "new-diagram")!;
    if (a.phase !== "action" || b.phase !== "action") throw new Error("missing fixture transfer");
    expect(taskSemanticFingerprint(a.task)).toBe(taskSemanticFingerprint(b.task));
    expect(deriveTaskAssessment(a.task).expected).toEqual(deriveTaskAssessment(b.task).expected);
  });
});
