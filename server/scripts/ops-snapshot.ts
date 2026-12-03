/** Offline local snapshot receipt: hashes/counts only, never source/chat text.
 * Requires the explicit synthetic local marker; no shared/production DB access. */
import { readFile, writeFile, lstat } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { parseArgs } from "node:util";
import { openDb, type Db } from "../src/db/db.js";
const { values } = parseArgs({
  options: { "data-root": { type: "string" }, output: { type: "string" } },
  strict: true,
});
const root = values["data-root"],
  output = values.output;
if (
  !root ||
  !output ||
  !isAbsolute(root) ||
  resolve(root) !== root ||
  !isAbsolute(output)
)
  throw Error("Absolute offline paths required");
const stat = await lstat(root);
if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0)
  throw Error("Private local data required");
if (
  JSON.parse(await readFile(resolve(root, "local-only.json"), "utf8")).kind !==
  "studyc-local-acceptance-v1"
)
  throw Error("Only explicitly synthetic local state is supported");
const db = await openDb("pglite://" + resolve(root, "database"));
try {
  const active = await db.query<{ n: number }>(
    "SELECT count(*)::integer AS n FROM study_generation_attempts WHERE status IN('queued','running')",
  );
  const external = await db.query<{ n: number }>(
    "SELECT count(*)::integer AS n FROM study_letta_submissions WHERE status IN('intent','accepted','running','unknown','cancel_requested','quarantined')",
  );
  if (active[0]!.n || external[0]!.n)
    throw Error("Drain and reconcile generation work before taking a backup");
  const names = await db.query<{ tablename: string }>(
      "SELECT tablename FROM pg_tables WHERE schemaname=current_schema() AND (tablename LIKE 'study_%' OR tablename='studyc_schema_migrations' OR tablename='users') ORDER BY tablename",
    ),
    tables = [];
  for (const { tablename: t } of names) {
    if (!/^[a-z_]+$/.test(t)) throw Error("Unexpected table");
    const [r] = await db.query(
      `SELECT count(*)::integer AS rows,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY md5(row_to_json(t)::text)),'')) AS digest FROM ${t} t`,
    );
    tables.push({ table: t, ...r });
  }
  const runtimes = await db.query(
    "SELECT id,user_id,epoch,runtime_key,status FROM study_letta_runtimes ORDER BY runtime_key",
  );
  const epochs = await db.query(
      "SELECT user_id,epoch,state FROM study_memory_epochs ORDER BY user_id",
    ),
    schema = await db.query(
      "SELECT version,name,checksum,schema_fingerprint FROM studyc_schema_migrations ORDER BY version",
    );
  const costs = await db.query(
    `SELECT provider,model,currency,purpose,status,count(*)::integer AS calls,coalesce(sum(total_tokens),0)::bigint AS reported_tokens,coalesce(sum(accounted_cny_micros),0)::bigint AS accounted_cny_micros FROM study_ai_calls GROUP BY provider,model,currency,purpose,status ORDER BY provider,purpose,status`,
  );
  await writeFile(
    output,
    JSON.stringify(
      {
        kind: "studyc-offline-db-receipt-v1",
        createdAt: new Date().toISOString(),
        dataRoot: root,
        externalRuns: 0,
        activeAttempts: 0,
        schema,
        tables,
        epochs,
        runtimes,
        costs,
        cnyAmountsAre:
          "frozen-price estimates; unknown keeps reserved amount; OpenRouter credits are separate",
      },
      null,
      2,
    ) + "\n",
    { mode: 0o600, flag: "wx" },
  );
  console.log(
    JSON.stringify({
      state: "quiescent",
      tables: tables.length,
      schemaVersion: schema.length,
    }),
  );
} finally {
  await db.close();
}
