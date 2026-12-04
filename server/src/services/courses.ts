import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Queryable } from "../db/db.js";
import { GenerationError } from "../generation/types.js";
import { requireVisibleSet } from "./set-visibility.js";
import { courseContentHash, coursePreview, reviewedSegmentCourse, studentStep, validateReviewedCourse, type ReviewedCourseTemplate } from "../teaching/segment-course-template.js";
import type { CourseSummary, ParentCourseView, StudentStepView } from "../teaching/course-contracts.js";

const uuid = z.uuid().transform((v) => v.toLowerCase());
export const courseCreate = z.object({
  clientRequestId: uuid,
  templateId: z.literal("segment-counting-v1"),
  expectedLearnerVersion: z.number().int().positive().max(2147483647),
}).strict();
export const courseConfirm = z.object({
  clientRequestId: uuid,
  expectedVersion: z.number().int().positive().max(2147483647),
}).strict();
interface CourseRow {
  id: string; user_id: string; study_set_id: string; learner_id: string; learner_card_version: number;
  version: number; title: string; template_id: "segment-counting-v1"; source_kind: "reviewed_template";
  status: "draft" | "confirmed"; created_at: Date | string; confirmed_at: Date | string | null;
  purpose:'formal'|'diagnostic';preparation_id:string|null;
}
interface Receipt { course_id: string; study_set_id: string; action: "create" | "confirm"; request_digest: string }
const missing = () => new GenerationError("not_found", "没有找到这份课程或学生任务。");
const conflict = () => new GenerationError("version_conflict", "课程或孩子学习卡版本已变化，请重新预览后再确认。");
const repeated = () => new GenerationError("idempotency_conflict", "同一次课程请求的内容已变化，请重新提交。");
const iso = (v: Date | string) => new Date(v).toISOString();
const summary = (r: CourseRow): CourseSummary => ({
  ...(r.preparation_id?{preparationId:r.preparation_id}:{}),
  id: r.id, version: r.version, learnerId: r.learner_id, learnerCardVersion: r.learner_card_version,
  title: r.title, templateId: r.template_id, sourceKind: r.source_kind, status: r.status,
  createdAt: iso(r.created_at), confirmedAt: r.confirmed_at === null ? null : iso(r.confirmed_at),
});

export class CourseService {
  constructor(private readonly db: Db) {}
  private lock(user: string) { return `studyc:courses:${user}`; }
  private async row(q: Queryable, user: string, set: string, id: string): Promise<CourseRow> {
    const [row] = await q.query<CourseRow>("SELECT * FROM study_courses WHERE id=$1 AND user_id=$2 AND study_set_id=$3 AND purpose='formal'", [id, user, set]);
    if (!row) throw missing();
    return row;
  }
  private async content(q: Queryable, row: CourseRow): Promise<ReviewedCourseTemplate> {
    const [v] = await q.query<{ content_snapshot: ReviewedCourseTemplate; content_sha256: string }>(
      "SELECT content_snapshot,content_sha256 FROM study_course_versions WHERE course_id=$1 AND user_id=$2 AND study_set_id=$3 AND version=$4",
      [row.id, row.user_id, row.study_set_id, row.version],
    );
    if (!v || courseContentHash(v.content_snapshot) !== v.content_sha256) throw new GenerationError("job_conflict", "课程内容需要重新核对，暂时无法展示。");
    validateReviewedCourse(v.content_snapshot);
    return v.content_snapshot;
  }
  private async view(q: Queryable, row: CourseRow): Promise<ParentCourseView> {
    const preview=coursePreview(await this.content(q,row));
    if(row.preparation_id){
      const [adaptive]=await q.query<{plan_snapshot:NonNullable<ParentCourseView['preview']['adaptivePlan']>;plan_sha256:string;mainline:string[]}>('SELECT plan_snapshot,plan_sha256,mainline FROM study_adaptive_course_plans WHERE course_id=$1 AND user_id=$2 AND study_set_id=$3',[row.id,row.user_id,row.study_set_id]);
      if(!adaptive||courseContentHash(adaptive.plan_snapshot)!==adaptive.plan_sha256)throw new GenerationError('job_conflict','适配课程内容需要核对。');
      preview.adaptivePlan=adaptive.plan_snapshot;preview.steps=adaptive.mainline.map(id=>preview.steps.find(s=>s.id===id)!);
    }
    return { ...summary(row), preview };
  }
  private async receipt(q: Queryable, user: string, key: string, action: Receipt["action"], digest: string): Promise<Receipt | null> {
    const [r] = await q.query<Receipt>("SELECT course_id,study_set_id,action,request_digest FROM study_course_commands WHERE user_id=$1 AND client_request_id=$2", [user, key]);
    if (r && (r.action !== action || r.request_digest !== digest)) throw repeated();
    return r ?? null;
  }
  private async record(q: Queryable, user: string, set: string, course: string, key: string, action: Receipt["action"], digest: string) {
    await q.query("INSERT INTO study_course_commands(user_id,client_request_id,study_set_id,course_id,action,request_digest) VALUES($1,$2,$3,$4,$5,$6)", [user, key, set, course, action, digest]);
  }
  async list(user: string, set: string): Promise<{ items: CourseSummary[] }> {
    uuid.parse(set);
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const rows = await q.query<CourseRow>("SELECT * FROM study_courses WHERE user_id=$1 AND study_set_id=$2 AND purpose='formal' ORDER BY created_at DESC,id DESC LIMIT 100", [user, set]);
      return { items: rows.map(summary) };
    });
  }
  async get(user: string, set: string, id: string): Promise<ParentCourseView> {
    uuid.parse(set); uuid.parse(id);
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      return this.getInTransaction(q,user,set,id);
    });
  }
  async getInTransaction(q:Queryable,user:string,set:string,id:string):Promise<ParentCourseView>{await requireVisibleSet(q,user,set);return this.view(q,await this.row(q,user,set,id));}
  async create(user: string, set: string, raw: unknown): Promise<{ course: ParentCourseView; replayed: boolean }> {
    const input = courseCreate.parse(raw);
    set = uuid.parse(set);
    const hash = courseContentHash({ set, templateId: input.templateId, expectedLearnerVersion: input.expectedLearnerVersion });
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const old = await this.receipt(q, user, input.clientRequestId, "create", hash);
      if (old) return { course: await this.view(q, await this.row(q, user, set, old.course_id)), replayed: true };
      // This lock shares the learner writer's order through the row lock. A later
      // edit cannot change the historical version bound to the new course.
      const [learner] = await q.query<{ id: string; version: number }>("SELECT id,version FROM study_learners WHERE user_id=$1 FOR SHARE", [user]);
      if (!learner) throw new GenerationError("job_conflict", "请先保存孩子学习卡，再创建这门样板课程。");
      if (learner.version !== input.expectedLearnerVersion) throw conflict();
      const [count] = await q.query<{ n: string }>("SELECT count(*) AS n FROM study_courses WHERE user_id=$1 AND study_set_id=$2 AND purpose='formal'", [user, set]);
      if (Number(count!.n) >= 100) throw new GenerationError("quota_exceeded", "这个学习集已保存100份课程，请使用已保存的课程。");
      const template = reviewedSegmentCourse();
      validateReviewedCourse(template);
      const id = randomUUID();
      await q.query("INSERT INTO study_courses(id,user_id,study_set_id,learner_id,learner_card_version,version,title,template_id,source_kind) VALUES($1,$2,$3,$4,$5,1,$6,$7,'reviewed_template')", [id, user, set, learner.id, learner.version, template.title, template.templateId]);
      await q.query("INSERT INTO study_course_versions(course_id,user_id,study_set_id,version,content_snapshot,content_sha256) VALUES($1,$2,$3,1,$4,$5)", [id, user, set, JSON.stringify(template), courseContentHash(template)]);
      await this.record(q, user, set, id, input.clientRequestId, "create", hash);
      return { course: await this.view(q, await this.row(q, user, set, id)), replayed: false };
    }, this.lock(user));
  }
  async confirm(user: string, set: string, id: string, raw: unknown): Promise<{ course: ParentCourseView; replayed: boolean }> {
    const input = courseConfirm.parse(raw);
    set = uuid.parse(set); id = uuid.parse(id);
    const hash = courseContentHash({ set, course: id, expectedVersion: input.expectedVersion });
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const old = await this.receipt(q, user, input.clientRequestId, "confirm", hash);
      if (old) return { course: await this.view(q, await this.row(q, user, set, old.course_id)), replayed: true };
      const row = await this.row(q, user, set, id);
      if (row.version !== input.expectedVersion) throw conflict();
      if(row.preparation_id){const [learner]=await q.query<{version:number}>('SELECT version FROM study_learners WHERE id=$1 AND user_id=$2 FOR SHARE',[row.learner_id,user]);if(learner?.version!==row.learner_card_version)throw conflict();}
      await this.content(q, row);
      if (row.status === "draft") {
        const changed = await q.query("UPDATE study_courses SET status='confirmed',confirmed_at=clock_timestamp() WHERE id=$1 AND user_id=$2 AND version=$3 AND status='draft' RETURNING id", [id, user, input.expectedVersion]);
        if (!changed.length) throw conflict();
      }
      await this.record(q, user, set, id, input.clientRequestId, "confirm", hash);
      return { course: await this.view(q, await this.row(q, user, set, id)), replayed: row.status === "confirmed" };
    }, this.lock(user));
  }
  async step(user: string, set: string, id: string, version: number, stepId: string): Promise<StudentStepView> {
    uuid.parse(set); uuid.parse(id);
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const row = await this.row(q, user, set, id);
      if (row.version !== version) throw missing();
      if (row.status !== "confirmed") throw new GenerationError("job_conflict", "请先由家长预览并确认课程，再查看学生任务。");
      const [open]=await q.query<{id:string}>('SELECT id FROM study_lesson_sessions WHERE course_id=$1 AND user_id=$2 AND study_set_id=$3 AND status IN(\'active\',\'paused\')',[id,user,set]);
      if(!open)throw new GenerationError('job_conflict','请先开始课堂，再读取当前学生任务。');
      const {LessonSessionService}=await import('./lesson-sessions.js');
      const session=await new LessonSessionService(this.db).getInTransaction(q,user,set,open.id),current=session.currentStep;
      if(!current||current.id!==stepId)throw missing();
      // Only the positive student projection crosses this boundary. No template
      // object spread, grading result, parent script or future hint is returned.
      return{id:current.id,questionId:current.questionId,title:current.title,kind:current.kind,graph:current.graph,prompt:current.prompt,scaffold:current.scaffold,usesPreviousGraph:current.usesPreviousGraph,...(current.presentation?{presentation:current.presentation}:{})};
    }, `studyc:lessons:${user}`);
  }
}
