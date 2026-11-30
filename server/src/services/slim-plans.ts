import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { Db, Transaction } from "../db/db.js";
import { GenerationStore } from "../generation/store.js";
import { GenerationError, type OutlineResult } from "../generation/types.js";
import { requireVisibleSet } from "./set-visibility.js";
const uuid = z.uuid().transform((s) => s.toLowerCase());
const plain = z.string().refine((s) => !/[\u0000\uD800-\uDFFF]/u.test(s));
export const slimPlanInput = z
  .object({
    clientRequestId: uuid,
    goal: plain.trim().max(1000),
    days: z.number().int().min(1).max(7),
    dailyMinutes: z.union([
      z.literal(15),
      z.literal(30),
      z.literal(45),
      z.literal(60),
    ]),
    startDate: z.iso.date(),
    sources: z
      .array(
        z
          .object({
            materialId: uuid,
            version: z.number().int().min(1).max(2147483646),
          })
          .strict(),
      )
      .min(1)
      .max(5)
      .refine((s) => new Set(s.map((x) => x.materialId)).size === s.length),
  })
  .strict();
type Row = {
  job_id: string;
  user_id: string;
  study_set_id: string;
  days: number;
  daily_minutes: number;
  start_date: Date | string;
  goal: string;
  plan_id: string | null;
  task_ids: string[] | null;
  request_digest: string;
  created_at: Date;
};
const missing = () =>
  new GenerationError("not_found", "没有找到这份学习计划。");
export class SlimPlanService {
  constructor(
    private db: Db,
    private store: GenerationStore,
  ) {}
  private async row(q: Transaction, user: string, set: string, id: string) {
    await requireVisibleSet(q, user, set);
    const [r] = await q.query<Row>(
      "SELECT *,to_char(start_date,$$YYYY-MM-DD$$) AS start_date FROM study_slim_plans WHERE job_id=$1 AND user_id=$2 AND study_set_id=$3",
      [id, user, set],
    );
    if (!r) throw missing();
    return r;
  }
  private async view(q: Transaction, r: Row) {
    const job = await this.store.getInTransaction(
      q,
      r.user_id,
      r.study_set_id,
      r.job_id,
    );
    return {
      id: r.job_id,
      studySetId: r.study_set_id,
      days: r.days,
      dailyMinutes: r.daily_minutes,
      startDate: r.start_date,
      goal: r.goal,
      planId: r.plan_id,
      taskIds: r.task_ids ?? [],
      createdAt: r.created_at.toISOString(),
      job,
    };
  }
  async list(user: string, set: string) {
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const rows = await q.query<Row>(
        "SELECT *,to_char(start_date,$$YYYY-MM-DD$$) AS start_date FROM study_slim_plans WHERE user_id=$1 AND study_set_id=$2 ORDER BY created_at DESC,job_id DESC LIMIT 20",
        [user, set],
      );
      return { items: await Promise.all(rows.map((r) => this.view(q, r))) };
    }, "studyc:generations");
  }
  async get(user: string, set: string, id: string) {
    uuid.parse(id);
    return this.db.tx(
      async (q) => this.view(q, await this.row(q, user, set, id)),
      "studyc:generations",
    );
  }
  async create(user: string, set: string, raw: unknown) {
    const input = slimPlanInput.parse(raw),
      hash = createHash("sha256").update(JSON.stringify(input)).digest("hex");
    return this.db.tx(async (q) => {
      await requireVisibleSet(q, user, set);
      const result = await this.store.createInTransaction(q, user, set, {
        clientRequestId: input.clientRequestId,
        kind: "study_outline",
        sources: input.sources,
        config: {
          language: "zh-CN",
          pointCount: input.days,
          learningGoal: input.goal,
          dailyMinutes: input.dailyMinutes,
        },
      });
      let [r] = await q.query<Row>(
        "SELECT *,to_char(start_date,$$YYYY-MM-DD$$) AS start_date FROM study_slim_plans WHERE job_id=$1",
        [result.job.id],
      );
      if (r && r.request_digest !== hash)
        throw new GenerationError(
          "idempotency_conflict",
          "这次生成的设置已变化，请先核对原请求。",
        );
      if (!r)
        [r] = await q.query<Row>(
          "INSERT INTO study_slim_plans(job_id,user_id,study_set_id,days,daily_minutes,start_date,goal,request_digest) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *,to_char(start_date,$$YYYY-MM-DD$$) AS start_date",
          [
            result.job.id,
            user,
            set,
            input.days,
            input.dailyMinutes,
            input.startDate,
            input.goal,
            hash,
          ],
        );
      return { build: await this.view(q, r!), replayed: result.replayed };
    }, "studyc:generations");
  }
  async save(user: string, set: string, id: string) {
    uuid.parse(id);
    return this.db.tx(async (q) => {
      const r = await this.row(q, user, set, id);
      if (r.plan_id) return { build: await this.view(q, r), replayed: true };
      const job = await this.store.getInTransaction(q, user, set, id);
      if (
        job.status !== "succeeded" ||
        !job.result ||
        !("points" in job.result) ||
        job.result.points.length !== r.days
      )
        throw new GenerationError("job_conflict", "计划还没有生成完成。");
      const result = job.result as OutlineResult,
        planId = randomUUID(),
        tasks: string[] = [];
      await q.query(
        "INSERT INTO study_plans(id,user_id,study_set_id,title,goal,due_date) VALUES($1,$2,$3,$4,$5,$6::date+($7::integer-1))",
        [
          planId,
          user,
          set,
          result.title.trim().slice(0, 160),
          r.goal,
          r.start_date,
          r.days,
        ],
      );
      for (const [index, point] of result.points.entries()) {
        const source = job.inputSnapshot!.sources.find(
          (s) => s.sourceId === point.citations[0]?.sourceId,
        );
        if (!source) throw missing();
        const [material] = await q.query(
          "SELECT id FROM study_materials WHERE id=$1 AND user_id=$2 AND study_set_id=$3",
          [source.materialId, user, set],
        );
        if (!material)
          throw new GenerationError(
            "not_found",
            "计划来源已删除，请重新选择资料。",
          );
        const task = randomUUID();
        tasks.push(task);
        await q.query(
          "INSERT INTO study_plan_tasks(id,user_id,study_set_id,plan_id,title,due_date,activity_kind,activity_id,activity_title) VALUES($1,$2,$3,$4,$5,$6::date+$7::integer,'material',$8,$9)",
          [
            task,
            user,
            set,
            planId,
            point.text.slice(0, 160),
            r.start_date,
            index,
            source.materialId,
            source.title,
          ],
        );
      }
      await q.query(
        "UPDATE study_slim_plans SET plan_id=$2,task_ids=$3 WHERE job_id=$1",
        [id, planId, tasks],
      );
      return {
        build: await this.view(q, await this.row(q, user, set, id)),
        replayed: false,
      };
    }, "studyc:generations");
  }
}
