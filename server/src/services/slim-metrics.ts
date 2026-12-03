import { z } from "zod";
import type { Db, Queryable } from "../db/db.js";
import { requireActiveUser } from "./identity.js";
import { requireVisibleSet } from "./set-visibility.js";
export const slimEventInput = z
  .object({
    operationId: z.uuid(),
    kind: z.enum([
      "upload_started",
      "upload_succeeded",
      "upload_failed",
      "upload_unknown",
      "learning_visit",
    ]),
    studySetId: z.uuid().optional(),
  })
  .strict();
export async function recordSlimEvent(db: Db, user: string, raw: unknown) {
  const input = slimEventInput.parse(raw);
  return db.tx(async (q) => {
    await requireActiveUser(q, user);
    if (input.studySetId) await requireVisibleSet(q, user, input.studySetId);
    await q.query(
      "INSERT INTO study_slim_events(user_id,operation_id,kind,study_set_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,operation_id,kind) DO NOTHING",
      [user, input.operationId, input.kind, input.studySetId ?? null],
    );
    return { recorded: true };
  }, "studyc:metrics:" + user);
}
const number = (v: unknown) => Number(v ?? 0);
/** Operator-only aggregate, not a public cross-user analytics endpoint. No body,
 * title, question, answer, filename, email or capability token enters the report. */
export async function slimMetrics(q: Queryable, since: string) {
  const date = z.iso.datetime().parse(since);
  const [u] = await q.query<Record<string, unknown>>(
    `SELECT count(*) AS attempts,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM study_slim_events s WHERE s.user_id=e.user_id AND s.operation_id=e.operation_id AND s.kind='upload_succeeded')) AS success FROM study_slim_events e WHERE kind='upload_started' AND created_at>=$1`,
    [date],
  );
  const [m] = await q.query<Record<string, unknown>>(
    `SELECT count(*) AS materials,count(*) FILTER(WHERE EXISTS(SELECT 1 FROM study_generation_jobs j JOIN study_slim_plans p ON p.job_id=j.id WHERE j.user_id=m.user_id AND j.status='succeeded' AND EXISTS(SELECT 1 FROM jsonb_array_elements(j.input_snapshot->'sources') s WHERE s->>'materialId'=m.id::text))) AS converted FROM study_materials m WHERE created_at>=$1`,
    [date],
  );
  const [p] = await q.query<Record<string, unknown>>(
    `SELECT count(*) FILTER(WHERE j.status='succeeded') AS valid,count(*) FILTER(WHERE p.plan_id IS NOT NULL) AS saved,count(*) FILTER(WHERE p.plan_id IS NOT NULL AND EXISTS(SELECT 1 FROM study_plan_tasks t WHERE t.id=p.task_ids[1] AND t.user_id=p.user_id AND t.manual_completed_at IS NOT NULL)) AS first_complete FROM study_slim_plans p JOIN study_generation_jobs j ON j.id=p.job_id WHERE p.created_at>=$1`,
    [date],
  );
  const [r] = await q.query<Record<string, unknown>>(
    `SELECT count(*) AS users,count(*) FILTER(WHERE days>=2) AS returning FROM(SELECT user_id,count(DISTINCT(created_at AT TIME ZONE 'UTC')::date) AS days FROM study_slim_events WHERE kind='learning_visit' AND created_at>=$1 GROUP BY user_id)x`,
    [date],
  );
  const [c] = await q.query<Record<string, unknown>>(
    `SELECT count(*) FILTER(WHERE status IN('succeeded','failed','interrupted')) AS terminal,count(*) FILTER(WHERE status IN('failed','interrupted')) AS failed,count(*) FILTER(WHERE status='cancelled') AS cancelled FROM study_generation_jobs WHERE kind='chat_answer' AND created_at>=$1`,
    [date],
  );
  const costs = await q.query<Record<string, unknown>>(
    `SELECT c.provider,c.model,c.currency,c.status,count(*)::integer AS calls,coalesce(sum(c.accounted_cny_micros),0)::bigint AS cny_micros,coalesce(sum(c.reported_cost_credits::numeric),0)::text AS reported_openrouter_credits FROM study_ai_calls c JOIN study_slim_plans p ON p.job_id=c.job_id WHERE p.created_at>=$1 GROUP BY c.provider,c.model,c.currency,c.status ORDER BY c.provider,c.status`,
    [date],
  );
  const rate = (numerator: unknown, denominator: unknown) => ({
    numerator: number(numerator),
    denominator: number(denominator),
    rate: number(denominator) ? number(numerator) / number(denominator) : null,
  });
  const known = costs
      .filter((x) => x.currency === "CNY" && x.status === "reported")
      .reduce((n, x) => n + number(x.cny_micros), 0),
    unknown = costs
      .filter(
        (x) =>
          x.currency === "CNY" &&
          ["unknown", "sending", "reserved"].includes(String(x.status)),
      )
      .reduce((n, x) => n + number(x.cny_micros), 0);
  return {
    definitionVersion: "slim-business-metrics-v1",
    since: date,
    uploadSaveSuccess: rate(u?.success, u?.attempts),
    materialToValidPlan: rate(m?.converted, m?.materials),
    planSave: rate(p?.saved, p?.valid),
    firstTaskCompleted: rate(p?.first_complete, p?.saved),
    returningLearningUtcDays: rate(r?.returning, r?.users),
    chatFailure: rate(c?.failed, c?.terminal),
    chatCancelled: number(c?.cancelled),
    planCosts: {
      byProviderCurrency: costs,
      reportedUsageEstimatedCny: known / 1000000,
      reservedUnknownCny: unknown / 1000000,
      estimatedCnyPerValidPlan: number(p?.valid)
        ? known / 1000000 / number(p?.valid)
        : null,
    },
    notes: [
      "Upload is authenticated client-reported save-attempt telemetry; OCR validation is a separate stage.",
      "Returned learning means visits on at least two distinct UTC dates.",
      "Valid means succeeded and structurally/source-quote validated, not proven learning efficacy.",
      "CNY values are frozen-price estimates, not supplier invoices; unknown reserves are separate.",
    ],
  };
}
