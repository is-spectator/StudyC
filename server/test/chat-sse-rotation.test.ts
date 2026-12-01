import { it, expect } from "vitest";
import { randomBytes } from "node:crypto";
import { lettaFixture } from "./letta-fixture.js";
import { createApp } from "../src/api/app.js";
import { NOT_SENT_USAGE } from "../src/generation/types.js";
/** Opt-in wall-clock acceptance; no model response is simulated or charged. */
it.runIf(process.env.STUDYC_VERIFY_SSE_65 === "1")(
  "rotates the actual protected SSE after 65 seconds, sends keepalives, and reconnects without another question or fee",
  async () => {
    const f = await lettaFixture(),
      app = createApp(f.db, {
        releaseId: "sse-rotation-acceptance",
        rateLimitSecret: randomBytes(48),
        generationStore: f.store,
        sessionFetch: async () =>
          Response.json({ userId: f.user, csrfToken: "c".repeat(43) }),
      });
    const turn = (
      await f.db.query<{ id: string }>(
        "SELECT id FROM study_chat_turns WHERE job_id=$1",
        [f.claim.jobId],
      )
    )[0]!.id;
    const path = `/v1/study/sets/${f.set}/chat/threads/${f.thread}/messages/${turn}/events`,
      headers = {
        cookie: "__Host-planplan-session=" + f.user,
        "X-PlanPlan-Expected-User": f.user,
      };
    let heartbeats = 0;
    const timer = setInterval(() => {
      void f.store
        .renewLettaLease(f.claim)
        .then((ok) => {
          if (ok) heartbeats++;
        })
        .catch(() => {});
    }, 5000);
    try {
      const began = Date.now(),
        response = await app.request(path, { headers }),
        wire = await response.text(),
        elapsed = Date.now() - began;
      expect(elapsed).toBeGreaterThanOrEqual(65000);
      expect(elapsed).toBeLessThan(75000);
      expect(wire).toContain("event: heartbeat");
      expect(wire).toContain("event: reconnect");
      expect(wire).not.toContain("event: done");
      expect(heartbeats).toBeGreaterThanOrEqual(12);
      expect((await f.store.get(f.user, f.set, f.claim.jobId)).status).toBe(
        "running",
      );
      await f.execution.stopped(f.submission, true, "letta_reconciled_stopped");
      await f.store.settle(f.claim, {
        status: "failed",
        result: null,
        errorCode: "invalid_output",
        usage: { ...NOT_SENT_USAGE },
      });
      const second = await app.request(path, { headers });
      expect(await second.text()).toContain("event: done");
      expect(
        await f.db.query("SELECT id FROM study_generation_jobs"),
      ).toHaveLength(1);
      expect(
        await f.db.query("SELECT id FROM study_generation_attempts"),
      ).toHaveLength(1);
      expect(await f.db.query("SELECT id FROM study_ai_calls")).toHaveLength(0);
      console.log(
        JSON.stringify({
          sse65Passed: true,
          elapsedMs: elapsed,
          requests: 2,
          jobs: 1,
          attempts: 1,
          modelCalls: 0,
        }),
      );
    } finally {
      clearInterval(timer);
      await f.db.close();
    }
  },
  80000,
);
