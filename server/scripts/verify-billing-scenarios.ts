/** Explicit transport fixtures, never calls a supplier; exercises real provider,
 * queue, per-call ledger and PostgreSQL/PGlite settlement semantics. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { openTestDb } from "../test/database.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
import { GenerationStore } from "../src/generation/store.js";
import {
  DEFAULT_GENERATION_POLICY,
  UNKNOWN_USAGE,
} from "../src/generation/types.js";
import {
  GenerationCallLedger,
  meterDirectProvider,
} from "../src/generation/call-ledger.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { createBailianGenerationProvider } from "../src/generation/provider.js";
const db = await openTestDb(),
  rows = [];
try {
  for (const name of [
    "success",
    "supplier_429",
    "timeout",
    "cancel",
    "retry",
    "recovery_unknown",
  ] as const) {
    const user = (
        await db.query<{ id: string }>(
          "INSERT INTO users DEFAULT VALUES RETURNING id",
        )
      )[0]!.id,
      set = (
        await createStudySet(db, user, {
          clientRequestId: randomUUID(),
          title: "隔离费用夹具",
        })
      ).studySet.id,
      material = (
        await createTextMaterial(db, user, set, {
          clientRequestId: randomUUID(),
          title: "夹具原文",
          body: "太阳辐射为水的蒸发提供能量，降水可以补充地下水和产生地表径流。",
        })
      ).material.id,
      config = {
        ...generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
        timeoutMs: 100,
      },
      store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config),
      ledger = new GenerationCallLedger(db);
    await store.create(user, set, {
      clientRequestId: randomUUID(),
      kind: "study_outline",
      sources: [{ materialId: material, version: 1 }],
      config: { language: "zh-CN", pointCount: 1 },
    });
    const claim = (await store.claim())!;
    let transports = 0;
    const provider = meterDirectProvider(
      createBailianGenerationProvider({
        config,
        apiKey: "fixture-only-not-a-real-secret",
        fetch: async (_url, options) => {
          transports++;
          if (name === "supplier_429" || (name === "retry" && transports === 1))
            return Response.json(
              { error: { code: "rate_limit" } },
              { status: 429 },
            );
          if (name === "timeout" || name === "cancel")
            return new Promise((_resolve, reject) => {
              options?.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("aborted", "AbortError")),
                { once: true },
              );
            });
          return Response.json({
            id: "req-fixture",
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    title: "原文目标",
                    points: [
                      {
                        text: "阅读原文并解释水循环中的能量来源。",
                        citations: [{ evidenceId: "s1-p1" }],
                      },
                    ],
                  }),
                },
              },
            ],
            usage: {
              prompt_tokens: 100,
              completion_tokens: 20,
              total_tokens: 120,
            },
          });
        },
      }),
      ledger,
    );
    if (name === "recovery_unknown") {
      const r = await ledger.reserve(claim, {
        stageKey: "recovery-fixture",
        purpose: "outline",
        requestDigest: "a".repeat(64),
        inputLimit: 100,
        outputLimit: 100,
      });
      await ledger.markSending(claim, r.call.id);
      await db.query(
        "UPDATE study_generation_attempts SET lease_expires_at=clock_timestamp()-interval '1 second' WHERE id=$1",
        [claim.attemptId],
      );
      await store.recoverExpired();
      await ledger.settle(claim, r.call.id, { ...UNKNOWN_USAGE });
      assert.equal(transports, 0);
    } else {
      const controller = new AbortController();
      if (name === "cancel") setTimeout(() => controller.abort(), 10);
      const out = await provider.generate(claim, controller.signal);
      await store.settle(claim, out);
      if (name === "success") assert.equal(out.status, "succeeded");
      if (name === "supplier_429" || name === "retry")
        assert.equal(out.errorCode, "provider_rate_limited");
      if (name === "timeout") assert.equal(out.errorCode, "provider_timeout");
      if (name === "cancel") assert.equal(out.status, "cancelled");
      if (name === "retry") {
        await store.retry(user, set, claim.jobId, {
          clientRequestId: randomUUID(),
        });
        const retry = (await store.claim())!;
        const done = await provider.generate(
          retry,
          new AbortController().signal,
        );
        await store.settle(retry, done);
        assert.equal(done.status, "succeeded");
      }
    }
    const calls = await db.query<{
      status: string;
      accounted_cny_micros: string;
      total_tokens: number | null;
    }>(
      "SELECT status,accounted_cny_micros,total_tokens FROM study_ai_calls WHERE job_id=$1 ORDER BY created_at",
      [claim.jobId],
    );
    assert(calls.length > 0);
    if (name !== "success")
      assert(
        calls.some(
          (c) => c.status === "unknown" && Number(c.accounted_cny_micros) > 0,
        ),
      );
    rows.push({
      scenario: name,
      transportFixtureRequests: transports,
      calls: calls.map((c) => ({
        status: c.status,
        reportedTokens: c.total_tokens,
        accountedEstimatedCnyMicros: Number(c.accounted_cny_micros),
      })),
    });
  }
  const report = {
    passed: true,
    mode: "explicit_synthetic_supplier_transport_real_queue_and_ledger",
    database: process.env.TEST_DATABASE_URL
      ? "PostgreSQL_TLS_isolated_schema"
      : "PGlite",
    actualSupplierCalls: 0,
    rows,
    note: "Actual user success/cancel/retry/recovery/memory evidence is reported separately; 429 and timeout fixtures are not live supplier incidents.",
  };
  await writeFile(
    "docs/slim/evidence/sl-015-billing-fixtures.json",
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(
    JSON.stringify({
      passed: true,
      scenarios: rows.length,
      database: report.database,
      actualSupplierCalls: 0,
    }),
  );
} finally {
  await db.close();
}
