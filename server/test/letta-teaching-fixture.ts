import { randomBytes, randomUUID } from "node:crypto";
import { openTestDb } from "./database.js";
import { GenerationStore } from "../src/generation/store.js";
import { DEFAULT_GENERATION_POLICY } from "../src/generation/types.js";
import { GenerationCallLedger } from "../src/generation/call-ledger.js";
import { LettaMappings } from "../src/letta/mappings.js";
import { TeachingMappings } from "../src/letta/teaching-mappings.js";
import { LettaExecutionStore } from "../src/letta/execution-store.js";
import { TeachingToolGateway } from "../src/letta/teaching-tools.js";
import { lettaProviderConfig } from "../src/letta/config.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { CourseService } from "../src/services/courses.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { createStudySet } from "../src/services/study-data.js";

/** Real empty-material lesson data; only runtime/model transport are synthetic. */
export async function teachingFixture(options: { activate?: boolean; send?: boolean; qaCanonical?: boolean; exhaustedHelp?: boolean } = {}) {
  const db = await openTestDb();
  try {
    const user = (await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT) RETURNING id"))[0]!.id;
    const set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "教学动作" })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: EMPTY_LEARNER_FIELDS });
    const courses = new CourseService(db);
    const course = (await courses.create(user, set, { clientRequestId: randomUUID(), templateId: "segment-counting-v1", expectedLearnerVersion: 1 })).course;
    await courses.confirm(user, set, course.id, { clientRequestId: randomUUID(), expectedVersion: 1 });
    const lessons = new LessonSessionService(db);
    let lesson = (await lessons.start(user, set, course.id, { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).session;
    if (options.exhaustedHelp) {
      for (let index = 0; index < 2; index++) {
        lesson = (await lessons.act(user, set, lesson.id, { clientRequestId: randomUUID(), expectedVersion: lesson.version, stepId: "D01", action: "request_help" })).session;
        lesson = (await lessons.act(user, set, lesson.id, { clientRequestId: randomUUID(), expectedVersion: lesson.version, stepId: "D01", action: "ack_help", deliveryId: lesson.delivery!.deliveryId })).session;
      }
    }
    const config = lettaProviderConfig("letta-teaching-v1");
    const store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, null, { lessonProviderConfig: config });
    const { turn } = await store.enqueueLessonTurn(user, set, lesson.id, { clientRequestId: randomUUID(), expectedSessionVersion: lesson.version });
    const claim = (await store.claim())!;
    const mapping = new LettaMappings(db), teaching = new TeachingMappings(db), execution = new LettaExecutionStore(db);
    let runtime = await mapping.ensureRuntime(user);
    const token = randomBytes(32).toString("base64url");
    const binding = await teaching.ensureBinding(user, claim.snapshot.teaching!.scope.learnerId, runtime.epoch);
    if (options.qaCanonical) runtime = await mapping.bindAgent(user, runtime.id, "qa-fixture");
    if (options.activate !== false) {
      if (runtime.status !== "ready") {
        await db.query("UPDATE study_letta_runtimes SET status='ready' WHERE id=$1", [runtime.id]);
        runtime = await mapping.runtime(user, runtime.id);
      }
      await teaching.bindAgent(user, binding.id, "teaching-fixture");
      const context = await teaching.ensureConversation(claim);
      await teaching.bindConversation(user, context.id, "teaching-conversation-fixture");
      const submission = (await teaching.intent(claim, context.id)).submission;
      await execution.catalog(runtime, token);
      await execution.activate(claim, submission);
      if (options.send !== false) await execution.beforeSend(claim, submission.id);
      return { db, user, set, lessons, lesson, config, store, turn, claim, mapping, teaching, runtime, binding, token, execution, context, submission,
        ledger: new GenerationCallLedger(db), tools: new TeachingToolGateway(db, claim, submission.id, undefined, true) };
    }
    return { db, user, set, lessons, lesson, config, store, turn, claim, mapping, teaching, runtime, binding, token, execution, context: null, submission: null,
      ledger: new GenerationCallLedger(db), tools: null };
  } catch (error) { await db.close(); throw error; }
}
