/** Genuine recovery verification against freshly copied DB + native volumes.
 * No user generation or supplier transport is allowed in this process. */
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { LettaAgentClient } from "@letta-ai/letta-agent-sdk/client";
import WebSocket from "ws";
import { openDb } from "../src/db/db.js";
import { GenerationStore } from "../src/generation/store.js";
import { DEFAULT_GENERATION_POLICY } from "../src/generation/types.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import { GenerationCallLedger } from "../src/generation/call-ledger.js";
import {
  LettaInferenceGateway,
  startLettaInferenceGateway,
} from "../src/letta/inference-gateway.js";
import { RuntimeManagerClient } from "../src/letta/runtime-manager-client.js";
import { MemoryController } from "../src/letta/memory.js";
import { FileResetJournal } from "../src/letta/reset-journal.js";
import {
  LearningProfileService,
  EMPTY_PROFILE,
} from "../src/services/learning-profile.js";
import { LettaExecutionStore } from "../src/letta/execution-store.js";
import type { RuntimeMapping } from "../src/letta/mappings.js";
// These operational services are deliberately separate JavaScript processes in production.
// @ts-expect-error native manager has no TypeScript declarations
import { RuntimeManager } from "../../services/letta-runtime-manager/manager.mjs";
// @ts-expect-error native manager has no TypeScript declarations
import { createManagerServer } from "../../services/letta-runtime-manager/main.mjs";
const { values } = parseArgs({
  options: {
    restore: { type: "string" },
    backup: { type: "string" },
    output: { type: "string" },
  },
  strict: true,
});
for (const p of [values.restore, values.backup, values.output])
  if (!p || !isAbsolute(p) || resolve(p) !== p)
    throw Error("Absolute private recovery paths required");
const root = values.restore!,
  bundle = values.backup!,
  receipt = JSON.parse(
    await readFile(resolve(root, "restore-receipt.json"), "utf8"),
  ),
  baseline = JSON.parse(
    await readFile(resolve(bundle, "database-receipt.json"), "utf8"),
  ),
  manifest = JSON.parse(
    await readFile(resolve(bundle, "manifest.json"), "utf8"),
  );
assert.match(receipt.namespace, /^restore-[a-f0-9]{8,16}$/);
assert.notEqual(resolve(root, "data"), manifest.sourceDataRoot);
const started = Date.now(),
  checks: string[] = [],
  db = await openDb("pglite://" + resolve(root, "data/database"));
const manager = new RuntimeManager({
    stateRoot: receipt.stateRoot,
    image: manifest.image,
    uid: manifest.uid,
    gid: manifest.gid,
    inferencePort: 25981,
    namespace: receipt.namespace,
    maxRunning: 1,
  }),
  key = randomBytes(32);
let managerServer: any,
  gateway: Awaited<ReturnType<typeof startLettaInferenceGateway>> | undefined,
  memory: MemoryController | undefined,
  supplierRequests = 0;
try {
  for (const x of baseline.tables) {
    assert.match(x.table, /^[a-z_]+$/);
    const [actual] = await db.query<{ rows: number; digest: string }>(
      `SELECT count(*)::integer AS rows,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY md5(row_to_json(t)::text)),'')) AS digest FROM ${x.table} t`,
    );
    assert.equal(actual!.rows, x.rows, x.table + " rows");
    assert.equal(actual!.digest, x.digest, x.table + " digest");
  }
  checks.push(
    "every_backed_up_studyc_table_row_count_and_hash_matches_fresh_database",
  );
  const a = "a1111111-1111-4111-8111-111111111111",
    b = "b2222222-2222-4222-8222-222222222222",
    profiles = new LearningProfileService(db);
  assert.equal((await profiles.get(b)).fields.dailyMinutes, 15);
  assert.equal((await profiles.get(a)).fields.dailyMinutes, 30);
  const [before] = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM study_ai_calls",
  );
  await manager.initialise();
  managerServer = await createManagerServer(manager, key, { port: 25982 });
  const client = new RuntimeManagerClient("http://127.0.0.1:25982", key),
    ledger = new GenerationCallLedger(db),
    execution = new LettaExecutionStore(db),
    store = new GenerationStore(
      db,
      DEFAULT_GENERATION_POLICY,
      generationProviderConfig({ STUDYC_AI_PROVIDER: "bailian" }),
    );
  gateway = await startLettaInferenceGateway(
    new LettaInferenceGateway(
      db,
      ledger,
      "recovery-catalog-only-not-a-provider-secret",
      async () => {
        supplierRequests++;
        throw Error("Supplier calls forbidden during recovery");
      },
    ),
    { port: 25981 },
  );
  // Restore an existing agent and conversation using the real native SDK before
  // changing epochs. This proves the backup contained executable full state.
  const [runtimeA] = await db.query<RuntimeMapping>(
      "SELECT * FROM study_letta_runtimes WHERE user_id=$1 AND epoch=1",
      [a],
    ),
    prepared = await client.prepare(runtimeA!);
  await execution.catalog(runtimeA!, prepared.inferenceToken);
  const connection = await client.ensure(runtimeA!),
    sdk = new LettaAgentClient({
      backend: "remote",
      url: connection.url,
      authToken: connection.authToken,
      WebSocket: WebSocket as any,
      requestTimeoutMs: 15000,
    });
  let nativeConversations = 0;
  try {
    assert.equal(
      (await sdk.agents.retrieve(runtimeA!.external_agent_id!)).id,
      runtimeA!.external_agent_id,
    );
    const known = await db.query<{ external_conversation_id: string }>(
      "SELECT external_conversation_id FROM study_letta_conversations WHERE runtime_id=$1 AND external_conversation_id IS NOT NULL ORDER BY created_at LIMIT 3",
      [runtimeA!.id],
    );
    assert(known.length > 0);
    for (const c of known) {
      assert.equal(
        (await sdk.conversations.retrieve(c.external_conversation_id)).id,
        c.external_conversation_id,
      );
      nativeConversations++;
    }
  } finally {
    await sdk.close();
    await client.stop(runtimeA!);
  }
  checks.push(
    "real_sdk_restores_existing_native_agent_and_original_conversation_ids",
  );
  memory = new MemoryController(
    db,
    store,
    client,
    new FileResetJournal(resolve(root, "reset-journal")),
  );
  await memory.replayJournal();
  for (let i = 0; i < 12; i++) {
    await memory.tick();
    if (
      (await memory.status(b)).state === "ready" &&
      (await memory.status(b)).epoch === 3
    )
      break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const state = await memory.status(b);
  assert.equal(state.epoch, 3);
  assert.equal(state.state, "ready");
  assert.deepEqual((await profiles.get(b)).fields, EMPTY_PROFILE);
  assert.equal((await profiles.get(a)).fields.dailyMinutes, 30);
  const old = (
    await db.query<RuntimeMapping>(
      "SELECT * FROM study_letta_runtimes WHERE user_id=$1 AND epoch=2",
      [b],
    )
  )[0]!;
  assert.equal(old.status, "retired");
  await assert.rejects(() => client.ensure(old), /runtime_retired/);
  const [clean] = await db.query<RuntimeMapping>(
    "SELECT * FROM study_letta_runtimes WHERE user_id=$1 AND epoch=3",
    [b],
  );
  assert(
    clean && clean.external_agent_id && clean.runtime_key !== old.runtime_key,
  );
  assert.equal(
    (
      await db.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM study_letta_conversations WHERE user_id=$1 AND epoch<3 AND active=true",
        [b],
      )
    )[0]!.n,
    0,
  );
  checks.push(
    "latest_external_reset_journal_revokes_backup_epoch_and_old_runtime_cannot_restart",
    "B_15_minute_preference_not_resurrected_A_30_minutes_unchanged",
  );
  for (const name of [
    "study_materials",
    "study_material_versions",
    "study_source_files",
    "study_plan_tasks",
    "study_slim_plans",
    "study_ai_calls",
    "study_ai_call_budget",
  ]) {
    const saved = baseline.tables.find((x: any) => x.table === name);
    const [actual] = await db.query<{ rows: number; digest: string }>(
      `SELECT count(*)::integer AS rows,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY md5(row_to_json(t)::text)),'')) AS digest FROM ${name} t`,
    );
    assert.deepEqual(
      actual,
      { rows: saved.rows, digest: saved.digest },
      name + " preserved after replay",
    );
  }
  const [after] = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM study_ai_calls",
  );
  assert.equal(after!.n, before!.n);
  assert.equal(supplierRequests, 0);
  checks.push(
    "materials_pdf_metadata_progress_and_known_unknown_fees_preserved_no_model_replay",
  );
  const report = {
    passed: true,
    scope: "local_PGlite_complete_native_state_isolated_namespace",
    schemaVersion: baseline.schema.length,
    tableHashesMatched: baseline.tables.length,
    restoredVolumes: manifest.volumes.length,
    nativeConversationsRetrieved: nativeConversations,
    backupSeconds: manifest.durationSeconds,
    restoreCopySeconds: receipt.durationSeconds,
    recoveryVerificationSeconds: (Date.now() - started) / 1000,
    rtoSeconds: receipt.durationSeconds + (Date.now() - started) / 1000,
    rpoSecondsAtRestore: receipt.rpoSecondsAtRestore,
    targetRpoSeconds: 86400,
    targetRtoSeconds: 3600,
    backupBMinutes: 15,
    afterBMinutes: null,
    backupEpoch: 2,
    recoveredEpoch: 3,
    newModelCalls: 0,
    supplierRequests,
    checks,
  };
  assert(report.rtoSeconds < 3600);
  assert(report.rpoSecondsAtRestore < 86400);
  await writeFile(values.output!, JSON.stringify(report, null, 2) + "\n", {
    mode: 0o600,
  });
  console.log(JSON.stringify(report));
} finally {
  await memory?.close();
  await manager.close();
  if (managerServer)
    await new Promise<void>((r) => managerServer.close(() => r()));
  await gateway?.close();
  await db.close();
}
