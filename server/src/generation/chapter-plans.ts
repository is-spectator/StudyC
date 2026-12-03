import type { Db, Transaction, Queryable } from "../db/db.js";
import { requireVisibleSet } from "../services/set-visibility.js";
import { requireCurrentMemoryContext } from "../letta/memory-records.js";
import { MaterialIndexService } from "../services/material-index.js";
import { sha256 } from "../services/material-chunks.js";
import {
  chapterSnapshot,
  chapterChild,
  validChapterSnapshot,
} from "./chapter-snapshot.js";
import {
  rawRetrievalResult,
  stableResult,
  validateRetrievalAuthority,
} from "./retrieval-snapshot.js";
import { validateGenerationOutput } from "./provider.js";
import {
  meterDirectProvider,
  type GenerationCallLedger,
} from "./call-ledger.js";
import {
  GenerationError,
  NOT_SENT_USAGE,
  UNKNOWN_USAGE,
  type ClaimedGeneration,
  type GenerationProvider,
  type GenerationSnapshot,
  type GenerationUsage,
  type GenerationResult,
  type OutlineConfig,
  type OutlineResult,
} from "./types.js";
const lock = "studyc:generations";
export async function buildChapterSnapshot(
  db: Db,
  q: Transaction,
  user: string,
  set: string,
  sources: { materialId: string; version: number }[],
  config: OutlineConfig,
) {
  const materials = [];
  for (const s of sources)
    materials.push(
      await new MaterialIndexService(db).ensureInTransaction(
        q,
        user,
        set,
        s.materialId,
        s.version,
        { currentOnly: true },
      ),
    );
  return chapterSnapshot(materials, config);
}
async function fence(q: Transaction, c: ClaimedGeneration) {
  await requireVisibleSet(q, c.userId, c.studySetId);
  await requireCurrentMemoryContext(q, c.userId, c.jobId);
  const [a] = await q.query(
    `SELECT a.id FROM study_generation_attempts a JOIN study_generation_jobs j ON j.id=a.job_id WHERE a.id=$1 AND j.id=$2 AND j.user_id=$3 AND j.study_set_id=$4 AND j.current_attempt_id=a.id AND j.status='running' AND a.status='running' AND a.lease_token=$5 AND a.lease_expires_at>clock_timestamp() AND j.input_snapshot=$6::jsonb`,
    [
      c.attemptId,
      c.jobId,
      c.userId,
      c.studySetId,
      c.leaseToken,
      JSON.stringify(c.snapshot),
    ],
  );
  if (!a)
    throw new GenerationError("job_conflict", "章节任务已停止或正在核对。");
  for (const s of c.snapshot.sources) {
    const [v] = await q.query<{ body: string }>(
      `SELECT v.body FROM study_material_versions v JOIN study_materials m ON m.id=v.material_id AND m.user_id=v.user_id AND m.study_set_id=v.study_set_id WHERE v.material_id=$1 AND v.version=$2 AND v.user_id=$3 AND v.study_set_id=$4`,
      [s.materialId, s.version, c.userId, c.studySetId],
    );
    if (!v) throw new GenerationError("not_found", "资料已移除。");
    validateRetrievalAuthority(s, v.body);
  }
}
const checked = (result: GenerationResult, snapshot: GenerationSnapshot) => {
  const valid = validateGenerationOutput(rawRetrievalResult(result), snapshot);
  if (stableResult(valid) !== stableResult(result))
    throw Error("invalid_chapter_citation");
  return valid as OutlineResult;
};
function sum(usages: GenerationUsage[]): GenerationUsage {
  if (usages.some((u) => u.state === "unknown")) return { ...UNKNOWN_USAGE };
  const sent = usages.filter((u) => u.state === "reported");
  return sent.length
    ? {
        state: "reported",
        inputTokens: sent.reduce((n, u) => n + u.inputTokens!, 0),
        outputTokens: sent.reduce((n, u) => n + u.outputTokens!, 0),
        totalTokens: sent.reduce((n, u) => n + u.totalTokens!, 0),
        costCredits: null,
        providerRequestId: null,
      }
    : { ...NOT_SENT_USAGE };
}
/** Bounded, serial child tasks live under the parent's persisted queue lease.
 * Every external child has its own ledger stage; successful source-only results
 * survive final-plan failure and are revalidated before a later cache hit. */
export function withChapterPlans(
  db: Db,
  raw: GenerationProvider,
  ledger: GenerationCallLedger,
): GenerationProvider {
  const direct = meterDirectProvider(raw, ledger);
  return {
    config: raw.config,
    ...(raw.supports ? { supports: raw.supports.bind(raw) } : {}),
    async generate(claim, signal, progress) {
      if (claim.snapshot.schemaVersion !== 3)
        return direct.generate(claim, signal, progress);
      const usages: GenerationUsage[] = [],
        guidance: NonNullable<GenerationSnapshot["chapterPlan"]>["guidance"] =
          [];
      const fail = (code: string) => ({
        status: signal.aborted ? ("cancelled" as const) : ("failed" as const),
        result: null,
        errorCode: code,
        usage: sum(usages),
      });
      if (
        !validChapterSnapshot(claim.snapshot) ||
        claim.snapshot.promptVersion !== "chapter-plan-v1"
      )
        return fail("invalid_snapshot");
      try {
        for (const chapter of claim.snapshot.chapterPlan!.chapters.filter(
          (x) => x.selected,
        )) {
          if (signal.aborted) return fail("cancelled");
          const child = chapterChild(claim.snapshot, chapter.key),
            inputHash = sha256(stableResult([claim.providerConfig, child])),
            cacheKey = sha256("chapter-summary-v1:" + inputHash);
          const cached = await db.tx(async (q) => {
            await fence(q, claim);
            const [cache] = await q.query<{
              result: OutlineResult;
              result_sha256: string;
              input_sha256: string;
              user_id: string;
              chapter_key: string;
            }>(
              "SELECT * FROM study_chapter_summaries WHERE cache_key=$1 AND user_id=$2 AND study_set_id=$3",
              [cacheKey, claim.userId, claim.studySetId],
            );
            if (
              cache &&
              (cache.input_sha256 !== inputHash ||
                cache.chapter_key !== chapter.key ||
                sha256(stableResult(cache.result)) !== cache.result_sha256)
            )
              throw Error("chapter_cache_corrupt");
            const result = cache ? checked(cache.result, child) : null;
            await q.query(
              `INSERT INTO study_chapter_runs(attempt_id,job_id,user_id,study_set_id,chapter_key,cache_key,status,finished_at) VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $7='cached' THEN now() ELSE NULL END)`,
              [
                claim.attemptId,
                claim.jobId,
                claim.userId,
                claim.studySetId,
                chapter.key,
                cacheKey,
                result ? "cached" : "running",
              ],
            );
            return result;
          }, lock);
          let result = cached;
          if (!result) {
            const outcome = await meterDirectProvider(raw, ledger, {
              stageKey: "chapter:" + chapter.key,
              purpose: "chapter_summary",
            }).generate({ ...claim, snapshot: child }, signal);
            usages.push(outcome.usage);
            if (outcome.status !== "succeeded" || !outcome.result) {
              await db.tx(async (q) => {
                await q.query(
                  `UPDATE study_chapter_runs SET status=$3,error_code=$4,finished_at=now() WHERE attempt_id=$1 AND chapter_key=$2`,
                  [
                    claim.attemptId,
                    chapter.key,
                    signal.aborted ? "cancelled" : "failed",
                    outcome.errorCode ?? "chapter_failed",
                  ],
                );
              }, lock);
              return fail(outcome.errorCode ?? "chapter_failed");
            }
            result = checked(outcome.result, child);
            const frozen = result;
            await db.tx(async (q) => {
              await fence(q, claim);
              if (signal.aborted)
                throw new GenerationError("job_conflict", "章节任务已停止。");
              const s = child.sources[0]!;
              await q.query(
                `INSERT INTO study_chapter_summaries(cache_key,chapter_key,user_id,study_set_id,material_id,version,input_sha256,result,result_sha256,origin_attempt_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) ON CONFLICT(cache_key) DO NOTHING`,
                [
                  cacheKey,
                  chapter.key,
                  claim.userId,
                  claim.studySetId,
                  s.materialId,
                  s.version,
                  inputHash,
                  JSON.stringify(frozen),
                  sha256(stableResult(frozen)),
                  claim.attemptId,
                ],
              );
              await q.query(
                `UPDATE study_chapter_runs SET status='succeeded',finished_at=now() WHERE attempt_id=$1 AND chapter_key=$2`,
                [claim.attemptId, chapter.key],
              );
            }, lock);
          }
          guidance.push({
            chapterKey: chapter.key,
            cacheKey,
            text: result.points[0]!.text,
          });
        }
        if (!guidance.length) return fail("insufficient_evidence");
        if (signal.aborted) return fail("cancelled");
        await db.tx((q) => fence(q, claim), lock);
        const final = await meterDirectProvider(raw, ledger, {
          stageKey: "chapter-plan-v1",
          purpose: "outline",
        }).generate(
          {
            ...claim,
            snapshot: {
              ...claim.snapshot,
              chapterPlan: { ...claim.snapshot.chapterPlan!, guidance },
            },
          },
          signal,
          progress,
        );
        usages.push(final.usage);
        return { ...final, usage: sum(usages) };
      } catch (error) {
        return fail(
          error instanceof GenerationError ? error.code : "chapter_failed",
        );
      }
    },
  };
}
export async function chapterCoverage(
  q: Queryable,
  snapshot: GenerationSnapshot,
  jobId: string,
  attemptId: string | null,
  result: GenerationResult | null,
) {
  if (snapshot.schemaVersion !== 3 || !snapshot.chapterPlan) return undefined;
  const p = snapshot.chapterPlan,
    runs = attemptId
      ? await q.query<{
          chapter_key: string;
          status: string;
          error_code: string | null;
        }>(
          "SELECT chapter_key,status,error_code FROM study_chapter_runs WHERE job_id=$1 AND attempt_id=$2",
          [jobId, attemptId],
        )
      : [],
    citations =
      result && "points" in result
        ? result.points.flatMap((p) => p.citations)
        : [];
  const chapters = p.chapters.map((c) => {
    const s = snapshot.sources.find((s) => s.sourceId === c.sourceId)!,
      run = runs.find((r) => r.chapter_key === c.key);
    return {
      key: c.key,
      title: c.title,
      materialTitle: s.title,
      selected: c.selected,
      status: run?.status ?? (c.selected ? "pending" : "not_selected"),
      errorCode: run?.error_code ?? null,
      covered: citations.some(
        (x) =>
          x.sourceId === c.sourceId && x.start >= c.start && x.end <= c.end,
      ),
      originalCharacters: c.end - c.start,
      usedCharacters: s
        .retrieval!.segments.filter((x) => c.fragmentKeys.includes(x.chunkKey))
        .reduce((n, x) => n + x.originalEnd - x.originalStart, 0),
    };
  });
  return {
    strategy: p.strategy,
    totalChapters: p.materials.reduce((n, m) => n + m.totalChapters, 0),
    unlistedChapters: p.materials.reduce((n, m) => n + m.unlistedChapters, 0),
    processedChapters: chapters.filter((c) =>
      ["succeeded", "cached"].includes(c.status),
    ).length,
    coveredChapters: chapters.filter((c) => c.covered).length,
    chapters,
  };
}
