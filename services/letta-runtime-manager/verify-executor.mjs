/** Synthetic end-to-end executor acceptance using the real pinned SDK, Docker,
 * private authenticated manager, model gateway and Bailian. No production data. */
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, open, writeFile, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { resolve, join } from "node:path";
import { RuntimeManager } from "./manager.mjs";
import { createManagerServer } from "./main.mjs";
import { RuntimeManagerClient } from "../../server/dist/letta/runtime-manager-client.js";
import { openDb } from "../../server/dist/db/db.js";
import {
  migrate,
  checkMigrations,
  SHARED_ACTIVE_USER_BODY,
} from "../../server/dist/db/migrations.js";
import { GenerationStore } from "../../server/dist/generation/store.js";
import { DEFAULT_GENERATION_POLICY } from "../../server/dist/generation/types.js";
import { lettaProviderConfig } from "../../server/dist/letta/config.js";
import { LettaMappings } from "../../server/dist/letta/mappings.js";
import { createLettaGenerationProvider } from "../../server/dist/letta/executor.js";
import {
  LettaInferenceGateway,
  startLettaInferenceGateway,
} from "../../server/dist/letta/inference-gateway.js";
import { GenerationCallLedger } from "../../server/dist/generation/call-ledger.js";
import { ChatService } from "../../server/dist/services/chat.js";
import { LearningProfileService } from "../../server/dist/services/learning-profile.js";
import {
  createStudySet,
  createTextMaterial,
} from "../../server/dist/services/study-data.js";
assert.equal(process.version, "v24.22.1");
process.umask(0o077);
const image = process.argv[2];
assert(/^sha256:[a-f0-9]{64}$/.test(image ?? ""));
assert.equal(process.argv[3], "--bailian-secrets");
const privateFile = await open(
  process.argv[4],
  constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
);
let apiKey;
try {
  const stat = await privateFile.stat();
  assert(stat.isFile() && stat.size < 16384 && (stat.mode & 0o077) === 0);
  const json = JSON.parse(await privateFile.readFile("utf8"));
  assert.deepEqual(Object.keys(json), ["DASHSCOPE_API_KEY"]);
  apiKey = json.DASHSCOPE_API_KEY;
} finally {
  await privateFile.close();
}
const flags = process.argv.slice(5),
  cancel = flags.includes("--cancel"),
  fault = flags.find((x) => x.startsWith("--fault="))?.slice(8),
  recover = flags.find((x) => x.startsWith("--recover-root="))?.slice(15);
assert(
  flags.every(
    (x) =>
      x === "--cancel" ||
      x.startsWith("--fault=") ||
      x.startsWith("--recover-root="),
  ),
);
if (fault)
  assert(
    [
      "before_send",
      "after_send",
      "after_accept",
      "terminal_persisted",
      "business_committed",
    ].includes(fault),
  );
const root = recover
  ? resolve(recover)
  : resolve(".local", "letta-executor-qa-" + randomUUID());
assert(root.startsWith(resolve(".local") + "/letta-executor-qa-"));
if (recover)
  assert.equal(
    JSON.parse(await readFile(join(root, "acceptance-state.json"), "utf8"))
      .kind,
    "studyc-executor-synthetic-acceptance-v1",
  );
else {
  await mkdir(root, { mode: 0o700 });
  await writeFile(
    join(root, "acceptance-state.json"),
    JSON.stringify({
      kind: "studyc-executor-synthetic-acceptance-v1",
      fault: fault ?? null,
    }),
    { mode: 0o600 },
  );
}
const db = await openDb("pglite://" + join(root, "db"), { migrations: "none" });
const manager = new RuntimeManager({
  stateRoot: join(root, "manager"),
  image,
  uid: process.getuid(),
  gid: process.getgid(),
  inferencePort: 18981,
  maxRunning: 2,
});
const report = {
  schemaVersion: 1,
  root,
  image,
  passed: false,
  tests: [],
  stages: [],
};
let gateway, server;
try {
  if (!recover) {
    await db.exec(`CREATE TABLE users(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),deleted_at timestamptz,created_at timestamptz NOT NULL DEFAULT now());
    CREATE TABLE request_rate_limits(key_hash text PRIMARY KEY CHECK(key_hash ~ '^[a-f0-9]{64}$'),hits timestamptz[] NOT NULL,expires_at timestamptz NOT NULL);
    CREATE INDEX request_rate_limits_expiry ON request_rate_limits(expires_at);
    CREATE FUNCTION planplan_active_user_write() RETURNS trigger AS $$${SHARED_ACTIVE_USER_BODY}$$ LANGUAGE plpgsql;`);
    await migrate(db);
  } else {
    await checkMigrations(db);
    await db.exec(
      "UPDATE study_letta_gateway_grants SET status='revoked',updated_at=now()",
    );
  }
  await manager.initialise();
  const key = randomBytes(32);
  server = await createManagerServer(manager, key, { port: 0 });
  const client = new RuntimeManagerClient(
      "http://127.0.0.1:" + server.address().port,
      key,
    ),
    ledger = new GenerationCallLedger(db);
  gateway = await startLettaInferenceGateway(
    new LettaInferenceGateway(db, ledger, apiKey),
    { port: 18981 },
  );
  const config = lettaProviderConfig(),
    store = new GenerationStore(db, DEFAULT_GENERATION_POLICY, config),
    mapping = new LettaMappings(db),
    chat = new ChatService(db, store);
  let activeController;
  const provider = createLettaGenerationProvider({
    db,
    store,
    manager: client,
    onStage: async (stage) => {
      report.stages.push(stage);
      console.log(JSON.stringify({ stage }));
      if (cancel && stage === "after_send") {
        const deadline = Date.now() + 15000;
        let sending = false;
        while (Date.now() < deadline) {
          if (
            (
              await db.query(
                "SELECT id FROM study_ai_calls WHERE status='sending'",
              )
            ).length
          ) {
            sending = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        assert(sending, "model transport did not start");
        const [job] = await db.query(
          "SELECT id,user_id,study_set_id FROM study_generation_jobs",
        );
        await store.cancel(job.user_id, job.study_set_id, job.id);
        report.cancelRequestedAt = Date.now();
        activeController.abort();
      }
      if (fault === stage) await pause();
      if (fault === "after_accept" && stage === "after_send") {
        const deadline = Date.now() + 15000;
        let accepted = false;
        while (Date.now() < deadline) {
          const rows = await db.query(
            "SELECT id FROM study_letta_submissions WHERE status IN ('accepted','running')",
          );
          if (rows.length) {
            accepted = true;
            break;
          }
          await new Promise((r) => setTimeout(r, 20));
        }
        assert(accepted, "positive receipt was not observed");
        await pause();
      }
    },
    onPrivateDiagnostic: (error) => {
      report.privateDiagnostics ??= [];
      report.privateDiagnostics.push({
        name: error?.name,
        code: error?.code,
        message: String(error?.message ?? "")
          .replaceAll(apiKey, "[redacted]")
          .slice(0, 2000),
      });
    },
  });
  async function pause() {
    console.log(JSON.stringify({ fault_ready: fault, root }));
    await new Promise(() => {});
  }
  if (recover) {
    const marker = JSON.parse(
      await readFile(join(root, "acceptance-state.json"), "utf8"),
    );
    report.fault = marker.fault;
    const beforeCalls = await db.query(
      "SELECT id,status,accounted_tokens FROM study_ai_calls ORDER BY created_at",
    );
    const [jobBefore] = await db.query(
      "SELECT j.status,a.lease_expires_at FROM study_generation_jobs j JOIN study_generation_attempts a ON a.id=j.current_attempt_id",
    );
    const wait =
      jobBefore.status === "running"
        ? Math.max(
            0,
            new Date(jobBefore.lease_expires_at).getTime() - Date.now() + 25,
          )
        : 0;
    assert(wait < 17000, "unexpected lease duration");
    await new Promise((r) => setTimeout(r, wait));
    report.reconciled = await provider.reconcile();
    await store.recoverExpired();
    const afterCalls = await db.query(
      "SELECT id,status,accounted_tokens FROM study_ai_calls ORDER BY created_at",
    );
    assert.deepEqual(
      afterCalls.map((c) => c.id),
      beforeCalls.map((c) => c.id),
    );
    const [job] = await db.query(
        "SELECT status,result FROM study_generation_jobs",
      ),
      [submission] = await db.query(
        "SELECT status,checkpoint FROM study_letta_submissions",
      );
    if (marker.fault === "business_committed") {
      assert.equal(job.status, "succeeded");
      assert.equal(submission.status, "succeeded");
      assert(job.result);
    } else if (marker.fault === "terminal_persisted") {
      assert.equal(job.status, "interrupted");
      assert.equal(submission.status, "succeeded");
      assert(submission.checkpoint.outcome?.result);
      assert.equal(job.result, null);
    } else {
      assert.equal(job.status, "interrupted");
      assert.equal(submission.status, "stopped");
      assert.equal(job.result, null);
      assert(
        afterCalls.every(
          (c) =>
            c.status === "reported" ||
            c.status === "unknown" ||
            c.status === "not_sent",
        ),
      );
    }
    assert(
      afterCalls
        .filter((c) => c.status === "unknown")
        .every((c) => Number(c.accounted_tokens) > 0),
    );
    report.recovery = {
      jobStatus: job.status,
      submissionStatus: submission.status,
      checkpoint: submission.checkpoint.phase,
      reconciliation: submission.checkpoint.reconciliation ?? null,
      otidFound: submission.checkpoint.otidFound ?? null,
      terminalCandidateRetained: !!submission.checkpoint.outcome,
      modelCallsBefore: beforeCalls.length,
      modelCallsAfter: afterCalls.length,
      usageStates: afterCalls.map((c) => c.status),
    };
    report.tests.push(
      "real_process_sigkill_recovery_no_blind_resend",
      "no_uncommitted_business_result",
      "unknown_usage_retains_budget",
    );
    report.passed = true;
  } else {
    const user = (
      await db.query("INSERT INTO users(id) VALUES(DEFAULT) RETURNING id")
    )[0].id;
    const set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "执行器真实验收",
      })
    ).studySet.id;
    const body =
      "城市中的不透水路面会减少雨水下渗，并使暴雨期间的地表径流增加。";
    const material = (
      await createTextMaterial(db, user, set, {
        clientRequestId: randomUUID(),
        title: "水循环原文",
        body,
      })
    ).material;
    await new LearningProfileService(db).edit(user, {
      expectedVersion: 0,
      fields: {
        goal: "理解城市径流",
        dailyMinutes: 30,
        language: "zh-CN",
        explanationStyle: "examples_first",
      },
    });
    const thread = (
      await chat.create(user, set, { clientRequestId: randomUUID() })
    ).thread.id;
    async function round(question) {
      const request = {
        clientRequestId: randomUUID(),
        question,
        language: "zh-CN",
        sources: [{ materialId: material.id, version: 1 }],
      };
      const created = await chat.send(user, set, thread, request);
      await mapping.freezeJob(user, set, created.job.id, thread);
      const claim = await store.claim();
      assert(claim);
      activeController = new AbortController();
      const outcome = await provider.generate(claim, activeController.signal);
      report.lastOutcome = {
        status: outcome.status,
        errorCode: outcome.errorCode,
        usage: outcome.usage,
      };
      if (cancel) {
        assert.equal(outcome.status, "cancelled");
        await store.settle(claim, outcome);
        const saved = await store.get(user, set, claim.jobId);
        assert.equal(saved.status, "cancelled");
        assert.equal(saved.result, null);
        const [s] = await db.query(
          "SELECT status,runtime_id FROM study_letta_submissions",
        );
        assert.equal(s.status, "stopped");
        const runtime = await mapping.ensureRuntime(user);
        assert.equal(await manager.inspect(manager.name(runtime)), null);
        const deadline = Date.now() + 2000;
        let calls = [];
        do {
          calls = await db.query(
            "SELECT status,accounted_tokens FROM study_ai_calls",
          );
          if (calls.every((c) => !["sending", "reserved"].includes(c.status)))
            break;
          await new Promise((r) => setTimeout(r, 20));
        } while (Date.now() < deadline);
        assert(
          calls.length > 0 &&
            calls.every((c) => ["unknown", "reported"].includes(c.status)),
        );
        assert(
          calls
            .filter((c) => c.status === "unknown")
            .every((c) => Number(c.accounted_tokens) > 0),
        );
        const elapsedMs = Date.now() - report.cancelRequestedAt;
        assert(elapsedMs <= 10000);
        report.cancellation = {
          elapsedMs,
          actualRuntimeStopped: true,
          submissionStatus: s.status,
          jobStatus: saved.status,
          usageStates: calls.map((c) => c.status),
          resultSaved: false,
        };
        return { jobId: claim.jobId, usage: outcome.usage };
      }
      assert.equal(outcome.status, "succeeded", outcome.errorCode);
      assert(outcome.result?.answer);
      assert.equal(outcome.result.insufficientEvidence, false);
      for (const c of outcome.result.citations) {
        assert.equal(body.slice(c.start, c.end), c.quote);
        assert.equal(c.materialId, material.id);
      }
      await store.settle(claim, outcome);
      const saved = await store.get(user, set, claim.jobId);
      assert.equal(saved.status, "succeeded");
      if (fault === "business_committed") await pause();
      const replay = await chat.send(user, set, thread, request);
      assert(replay.replayed);
      assert.equal(replay.job.id, claim.jobId);
      const calls = await db.query(
        "SELECT status,input_tokens,output_tokens,total_tokens FROM study_ai_calls WHERE attempt_id=$1",
        [claim.attemptId],
      );
      assert(calls.length > 0 && calls.length <= 6);
      assert(calls.every((c) => c.status === "reported"));
      assert.equal(
        outcome.usage.totalTokens,
        calls.reduce((n, c) => n + Number(c.total_tokens), 0),
      );
      return {
        jobId: claim.jobId,
        calls: calls.length,
        usage: outcome.usage,
        citations: outcome.result.citations,
      };
    }
    report.first = await round(
      "请根据资料解释，不透水路面对雨水下渗和暴雨径流有什么影响？",
    );
    if (cancel) {
      report.tests.push(
        "real_sdk_explicit_cancellation_confirms_container_stop_within_10s",
        "cancelled_job_has_no_result",
        "in_flight_unknown_usage_retains_reservation",
      );
      report.passed = true;
    } else {
      report.tests.push(
        "actual_sdk_gateway_queue_business_commit_original_citations",
      );
      const before = await mapping.ensureRuntime(user),
        contexts = await db.query(
          "SELECT external_conversation_id FROM study_letta_conversations WHERE user_id=$1",
          [user],
        );
      await client.stop(before);
      report.second = await round(
        "再简要解释一次：城市不透水路面为什么会增加暴雨径流？",
      );
      const after = await mapping.ensureRuntime(user);
      assert.equal(after.external_agent_id, before.external_agent_id);
      assert.deepEqual(
        await db.query(
          "SELECT external_conversation_id FROM study_letta_conversations WHERE user_id=$1",
          [user],
        ),
        contexts,
      );
      report.tests.push(
        "stopped_runtime_restart_reuses_canonical_agent_and_conversation",
        "idempotent_chat_request_no_additional_model_call",
        "every_model_step_has_reported_ledger_usage",
      );
      report.calls = await db.query(
        "SELECT status,purpose,input_tokens,output_tokens,total_tokens,estimated_cny_micros FROM study_ai_calls ORDER BY created_at",
      );
      report.toolEvents = await db.query(
        "SELECT kind,checkpoint FROM study_letta_events WHERE kind IN ('tool','progress') ORDER BY created_at",
      );
      report.passed = true;
    }
  }
} catch (error) {
  report.error = {
    code: /^[a-z_]{1,80}$/.test(error.message ?? "")
      ? error.message
      : "acceptance_assertion_failed",
    message: String(error.message ?? "")
      .replaceAll(apiKey, "[redacted]")
      .slice(0, 1000),
  };
  process.exitCode = 1;
} finally {
  await gateway?.close().catch(() => {});
  if (server) await new Promise((done) => server.close(done));
  await manager.close().catch(() => {});
  await db.close();
  await writeFile(join(root, "report.json"), JSON.stringify(report, null, 2));
  await writeFile(
    resolve(".local/letta-spike/executor-acceptance.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(
    JSON.stringify({
      passed: report.passed,
      tests: report.tests,
      error: report.error,
      root,
    }),
  );
}
