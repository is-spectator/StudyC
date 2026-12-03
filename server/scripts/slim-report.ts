import { readFile, writeFile } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { openDb } from "../src/db/db.js";
import { slimMetrics } from "../src/services/slim-metrics.js";
const { values } = parseArgs({
    options: {
      "data-root": { type: "string" },
      since: { type: "string" },
      output: { type: "string" },
    },
    strict: true,
  }),
  root = values["data-root"];
if (!root || !isAbsolute(root) || resolve(root) !== root)
  throw Error("Absolute local data root required");
if (
  JSON.parse(await readFile(resolve(root, "local-only.json"), "utf8")).kind !==
  "studyc-local-acceptance-v1"
)
  throw Error("Only synthetic local state supported");
const db = await openDb("pglite://" + resolve(root, "database"));
try {
  const metrics = await slimMetrics(db, values.since ?? "2026-11-01T00:00:00Z"),
    states = await db.query(
      "SELECT status,count(*)::integer AS jobs FROM study_generation_jobs GROUP BY status ORDER BY status",
    ),
    external = await db.query(
      "SELECT status,count(*)::integer AS submissions FROM study_letta_submissions WHERE status IN('intent','accepted','running','unknown','cancel_requested','quarantined') GROUP BY status ORDER BY status",
    ),
    costs = await db.query(
      "SELECT provider,model,currency,purpose,status,count(*)::integer AS calls,coalesce(sum(total_tokens),0)::text AS reported_tokens,coalesce(sum(accounted_cny_micros),0)::text AS accounted_cny_micros,coalesce(sum(reported_cost_credits::numeric),0)::text AS reported_openrouter_credits FROM study_ai_calls GROUP BY provider,model,currency,purpose,status ORDER BY provider,purpose,status",
    ),
    unknown = await db.query(
      "SELECT id,job_id,attempt_id,provider,currency,status,reserved_tokens,reserved_cny_micros,accounted_cny_micros FROM study_ai_calls WHERE status IN('unknown','sending','reserved') ORDER BY created_at",
    );
  const report = {
    kind: "studyc-slim-operations-report-v1",
    scope: "synthetic_local_data_not_commercial_conversion_evidence",
    generatedAt: new Date().toISOString(),
    metrics,
    generationStates: states,
    unresolvedExternalRuns: external,
    costs,
    unknownCalls: unknown,
    cnyAmountsAre:
      "frozen-price estimates, not supplier invoices; unknown amounts stay reserved, not zero",
  };
  if (values.output)
    await writeFile(values.output, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
    });
  else console.log(JSON.stringify(report));
} finally {
  await db.close();
}
