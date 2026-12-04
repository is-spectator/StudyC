import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { GenerationStore } from "../src/generation/store.js";
import { DEFAULT_GENERATION_POLICY } from "../src/generation/types.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { KnowledgePracticeService } from "../src/services/knowledge-practices.js";
import { createSegmentLessonPack } from "../src/teaching/segment-lesson-pack.js";
import { CourseService } from "../src/services/courses.js";
import { LessonPreparationService } from "../src/services/lesson-preparations.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { createStudySet } from "../src/services/study-data.js";
import { teachingToolData, validateTeachingSnapshot, type TeachingSnapshot } from "../src/teaching/agent-contracts.js";
import type { LessonSessionView } from "../src/teaching/lesson-session-contracts.js";
import { EMPTY_LESSON_DRAFT } from "../src/teaching/lesson-session-contracts.js";
import { openTestDb } from "./database.js";

describe("adaptive course and teaching Agent use the same authoritative classroom", () => {
  let db: Db, user: string, set: string, preparations: LessonPreparationService, courses: CourseService, lessons: LessonSessionService, store: GenerationStore;
  beforeEach(async () => {
    db = await openTestDb(); user = (await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT) RETURNING id"))[0]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "适配教学契约" })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, ageMonths: 84, readingSupport: "self_read" } });
    preparations = new LessonPreparationService(db); courses = new CourseService(db); lessons = new LessonSessionService(db);
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, lettaProviderConfig(), { lessonProviderConfig: lettaProviderConfig("letta-teaching-v1") });
  }, 30000);
  afterEach(async () => db.close());
  const operation = (expectedVersion: number) => ({ clientRequestId: randomUUID(), expectedVersion });
  const settings = (presentationPreference: "try_first" | "show_first", diagnosticMode: "skip" | "take" = "skip") => ({ adultAvailability: "present", sessionMinutes: 15, diagnosticMode, presentationPreference, expressionPreference: "point" });
  async function course(mode: "try_first" | "show_first" = "try_first") {
    const created = await preparations.create(user, set, { clientRequestId: randomUUID(), expectedLearnerVersion: 1, settings: settings(mode) });
    const built = await preparations.build(user, set, created.preparation.id, operation(created.preparation.version));
    await courses.confirm(user, set, built.course.id, operation(1));
    return (await lessons.start(user, set, built.course.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1, adultAvailability: "present" })).session;
  }
  async function act(s: LessonSessionView, action: string, extra: Record<string, unknown> = {}) {
    return (await lessons.act(user, set, s.id, { ...operation(s.version), stepId: s.currentStep!.id, action, ...extra })).session;
  }
  async function context(s: LessonSessionView) {
    const { turn } = await store.enqueueLessonTurn(user, set, s.id, { clientRequestId: randomUUID(), expectedSessionVersion: s.version });
    const [record] = await db.query<{ context_snapshot: TeachingSnapshot }>("SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1", [turn.id]);
    await store.cancelLessonTurn(user, set, s.id, turn.id);
    return validateTeachingSnapshot(record!.context_snapshot);
  }

  it("never starts model inference during the private reviewed diagnostic even when teaching is configured", async () => {
    const prep = (await preparations.create(user, set, { clientRequestId: randomUUID(), expectedLearnerVersion: 1, settings: settings("try_first", "take") })).preparation;
    const { session } = await preparations.startDiagnostic(user, set, prep.id, operation(prep.version));
    await expect(store.enqueueLessonTurn(user, set, session.id, { clientRequestId: randomUUID(), expectedSessionVersion: session.version })).rejects.toMatchObject({ code: "job_conflict" });
    expect(await db.query("SELECT id FROM study_generation_jobs")).toHaveLength(0);
    expect(await db.query("SELECT id FROM study_teaching_agent_bindings")).toHaveLength(0);
  });

  it("freezes the selected reviewed density and actual delivered instruction, without inventing a source or learner skill", async () => {
    let s = await course("show_first");
    expect(s.currentStep!.id).toBe("G02"); expect(s.currentStep!.presentation!.density).toBe("one_action");
    expect(s.delivery).toMatchObject({ kind: "instruction", level: "E", status: "issued" });
    await expect(context(s)).rejects.toMatchObject({ code: "job_conflict" });
    s = await act(s, "ack_help", { deliveryId: s.delivery!.deliveryId });
    const frozen = await context(s);
    expect(frozen.teachingVariant).toMatchObject({ ruleVersion: "segment-adaptation-v1", route: "unobserved", mode: "show_first", density: "one_action" });
    expect(frozen.lesson.step).toEqual(s.currentStep);
    expect(frozen.lesson.delivery!.text).toBe(s.delivery!.text);
    expect(frozen.allowedHelp[0]!.level).toBe("P");
    expect((await new LearnerService(db).get(user)).skills.every(skill => skill.status === "unobserved")).toBe(true);
    expect(await db.query("SELECT id FROM study_chat_turns")).toHaveLength(0);
    expect(await db.query("SELECT id FROM study_materials")).toHaveLength(0);
  });

  it("uses the actual standard teaching pack for short practice sourced from an adaptive course", async () => {
    const source=await course("show_first"),practices=new KnowledgePracticeService(db),recommendations=await practices.list(user);
    const candidate=recommendations.recommendations.find(item=>item.questionIds.length===1&&item.kind==="diagnostic")!;
    expect(candidate).toBeDefined();const question=candidate.questionIds[0]!,standard=createSegmentLessonPack()[question];
    let short=(await practices.start(user,{clientRequestId:randomUUID(),sourceDigest:recommendations.sourceDigest,candidateId:candidate.id,adultAvailability:"present"})).session;
    const [stored]=await db.query<any>("SELECT path_version,adaptation_snapshot,content_snapshot,pack_snapshot FROM study_lesson_sessions WHERE id=$1",[short.id]);
    expect(stored.path_version).toBe(3);expect(stored.adaptation_snapshot).toBeNull();expect(stored.content_snapshot.adaptivePlan).toBeDefined();
    expect(stored.pack_snapshot[question].hints).toEqual(standard.hints);
    const frozen=await context(short);
    expect(frozen).not.toHaveProperty("teachingVariant");expect(frozen.allowedHelp[0]).toEqual(standard.hints[0]);
    short=await act(short,"request_help");short=await act(short,"ack_help",{deliveryId:short.delivery!.deliveryId});
    const supported=await context(short);
    expect(supported).not.toHaveProperty("teachingVariant");expect(supported.lesson.delivery!.text).toBe(short.delivery!.text);
    expect(supported.allowedHelp[0]).toEqual(standard.hints[1]);
    expect((await lessons.get(user,set,source.id)).delivery!.status).toBe("issued");
  });

  it("keeps late exposure as practice in the child view, current Agent tool and later explanation context", async () => {
    // Both sessions select the then-unseen I01. Only the first can present it as
    // fresh; a later entry must retain that intervening learner-level exposure.
    let first = await course(), second = await course();
    for (let i = 0; i < 2; i++) first = await act(first, "skip", { draft: null });
    expect(first.currentStep!.id).toBe("I01"); expect(first.currentStep!.kind).toBe("assessment");
    for (let i = 0; i < 2; i++) second = await act(second, "skip", { draft: null });
    expect(second.currentStep).toMatchObject({ id: "I01", kind: "practice", title: "用见过的图再练一次" });
    expect(second.adaptation!.assessmentStatus).toBe("no_fresh_question");
    const current = await context(second), data = teachingToolData(current, "study_lesson_context", {}) as any;
    expect(data.currentStep.kind).toBe("practice"); expect(data.currentStep.presentation.notice).toContain("练习");
    second = await act(second, "skip", { draft: null });
    expect(second.currentStep!.id).toBe("I03"); expect(second.currentStep!.context!.step.kind).toBe("practice");
    const reflection = await context(second), explanation = teachingToolData(reflection, "study_lesson_context", {}) as any;
    expect(explanation.currentStep.context.step.kind).toBe("practice");
    expect((await lessons.record(user, set, second.id)).events.filter(event => event.kind === "assessment_reclassified")).toHaveLength(1);
  });

  it.each(["math_hint", "answer"] as const)("retains %s from an adult without turning the report into an invalid system delivery", async (adultHelp) => {
    let s = await course();
    s = await act(s, "pause", { draft: { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp, text: "大人补报了课堂外的帮助" } });
    s = await act(s, "resume", { adultAvailability: "present" });
    const frozen = await context(s), report = frozen.evidence.helpEvents.find(event => event.kind === "adult_help_reported");
    expect(report).toMatchObject({ adultHelp, helpId: null, level: null });
    const [stored] = await db.query<{ exposure_level: string }>("SELECT exposure_level FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [s.id]);
    expect(stored!.exposure_level).toBe(adultHelp === "answer" ? "E" : "P");
    expect(s.delivery).toBeNull();
  });
});
