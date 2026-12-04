import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { teachingFixture } from "./letta-teaching-fixture.js";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { NOT_SENT_USAGE } from "../src/generation/types.js";
import { LearnerService, EMPTY_LEARNER_FIELDS } from "../src/services/learner.js";
import { LessonSessionService } from "../src/services/lesson-sessions.js";
import { EMPTY_LESSON_DRAFT } from "../src/teaching/lesson-session-contracts.js";
import { MemoryController } from "../src/letta/memory.js";
import type { ResetRecord } from "../src/letta/reset-journal.js";

const csrf = "t".repeat(43), origin = "https://study.clyna.ai";
type Fixture = Awaited<ReturnType<typeof teachingFixture>>;
const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
async function setup() { const f = await teachingFixture({ activate: false }); closers.push(() => f.db.close()); return f; }
function http(f: Fixture) {
  const app = createApp(f.db, { releaseId: "teaching-http-test", generationStore: f.store,
    rateLimitSecret: new TextEncoder().encode("synthetic-teaching-http-rate-limit-00000"),
    sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }),
  });
  const root = `/v1/study/sets/${f.set}/lesson-sessions/${f.lesson.id}/teaching-turns`;
  const request = (path: string, method = "GET", body?: unknown, who = f.user, extra: Record<string, string> = {}) => app.request(path, {
    method, headers: { cookie: "__Host-planplan-session=" + who, origin, "X-PlanPlan-Expected-User": who,
      "X-CSRF-Token": csrf, "content-type": "application/json", ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { app, root, request };
}
async function succeed(f: Fixture, pause = false) {
  await f.db.query("UPDATE study_letta_runtimes SET status='ready' WHERE id=$1", [f.runtime.id]);
  await f.teaching.bindAgent(f.user, f.binding.id, "teaching-apply-test");
  const conversation = await f.teaching.ensureConversation(f.claim);
  await f.teaching.bindConversation(f.user, conversation.id, "teaching-apply-conversation");
  const submission = (await f.teaching.intent(f.claim, conversation.id)).submission;
  await f.execution.catalog(f.runtime, f.token);
  await f.execution.activate(f.claim, submission);
  await f.execution.beforeSend(f.claim, submission.id);
  const result = { schemaVersion: 1 as const,
    action: pause ? { type: "offer_pause" as const } : { type: "show_approved_help" as const, helpId: f.claim.snapshot.teaching!.allowedHelp[0]!.id },
    parentReason: "给家长看的暂定理由，不是学生讲解，也没有修改学情。",
  };
  const outcome = { status: "succeeded" as const, result, errorCode: null, usage: { ...NOT_SENT_USAGE } };
  await f.execution.terminal(f.claim, submission.id, outcome);
  await f.store.settle(f.claim, outcome);
  expect((await f.store.getLessonTurn(f.user, f.set, f.lesson.id, f.turn.id)).turn.status).toBe("succeeded");
}
const input = (expectedSessionVersion = 1) => ({ clientRequestId: randomUUID(), expectedSessionVersion });

describe("classroom teaching request, guarded delivery and parent-only reasons", () => {
  it("routes nested classroom writes correctly and hides frozen learner/answer data from safe turn APIs", async () => {
    const f = await setup(), { root, request } = http(f);
    const list = await request(root); expect(list.status).toBe(200);
    const body = await list.json(); expect(body.enabled).toBe(true); expect(body.items).toHaveLength(1);
    expect(JSON.stringify(body)).not.toMatch(/context_snapshot|snapshotSha256|learnerCard|parentDescription|parentReason|allowedHelp|parentScript/);
    const [job] = await f.db.query<{ client_request_id: string }>("SELECT client_request_id FROM study_generation_jobs WHERE id=$1", [f.turn.jobId]);
    const replay = await request(root, "POST", { clientRequestId: job!.client_request_id, expectedSessionVersion: 1 });
    expect(replay.status).toBe(200); expect((await replay.json()).replayed).toBe(true);
    for (const path of [root, root + "/" + f.turn.id, root + "/" + f.turn.id + "/apply"]) expect((await request(path, "DELETE")).status).toBe(405);
    expect((await request(root + "?learnerId=" + randomUUID())).status).toBe(400);
    expect((await request(root, "POST", { ...input(), userId: f.user })).status).toBe(400);
    expect((await request(root, "POST", { ...input(), large: "x".repeat(1100) })).status).toBe(413);
    expect((await request(root, "POST", input(), f.user, { "X-CSRF-Token": "" })).status).toBe(403);
  });

  it("requires a committed result without discarding a queued or running request", async () => {
    const f = await setup(), { root, request } = http(f), path = root + "/" + f.turn.id + "/apply", body = input();
    expect((await request(path, "POST", body)).status).toBe(409);
    expect((await f.store.getLessonTurn(f.user, f.set, f.lesson.id, f.turn.id)).turn.disposition).toBe("active");
    expect((await f.lessons.get(f.user, f.set, f.lesson.id)).delivery).toBeNull();
    expect(await f.db.query("SELECT id FROM study_lesson_deliveries")).toHaveLength(0);
  });

  it.each(["math_hint", "answer"] as const)("keeps an adult %s report distinct from a system delivery when requesting later help", async (adultHelp) => {
    const f = await setup();
    let session = (await f.lessons.act(f.user, f.set, f.lesson.id, { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "pause", draft: { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp } })).session;
    session = (await f.lessons.act(f.user, f.set, session.id, { clientRequestId: randomUUID(), expectedVersion: session.version, stepId: "D01", action: "resume" })).session;
    const { root, request } = http(f), response = await request(root, "POST", input(session.version));
    expect(response.status).toBe(201);
    const { turn } = await response.json();
    const [frozen] = await f.db.query<{ context_snapshot: { evidence: { helpEvents: { kind: string; adultHelp: string; level: string | null; helpId: string | null }[] } } }>("SELECT context_snapshot FROM study_lesson_agent_turns WHERE id=$1", [turn.id]);
    expect(frozen!.context_snapshot.evidence.helpEvents.find(event => event.kind === "adult_help_reported")).toMatchObject({ adultHelp, level: null, helpId: null });
    const [stored] = await f.db.query<{ exposure_level: string }>("SELECT exposure_level FROM study_lesson_events WHERE session_id=$1 AND kind='adult_help_reported'", [session.id]);
    expect(stored!.exposure_level).toBe(adultHelp === "answer" ? "E" : "P");
    expect((await f.lessons.get(f.user, f.set, session.id)).delivery).toBeNull();
  });

  it("applies one successful approved help atomically under duplicate POSTs and exposes no model prose to the student", async () => {
    const f = await setup(); await succeed(f); const { root, request } = http(f), path = root + "/" + f.turn.id + "/apply", body = input();
    const responses = await Promise.all([request(path, "POST", body), request(path, "POST", body)]);
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    const a = await responses[0]!.json(), b = await responses[1]!.json();
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    expect(a).toMatchObject({ status: "applied", session: { version: 2, status: "active", stepIndex: 0, delivery: { kind: "hint", level: "P", status: "issued" } }, turn: { disposition: "delivered", deliveredSessionVersion: 2 } });
    expect(a.session.delivery.text).toBe(f.claim.snapshot.teaching!.allowedHelp[0]!.text);
    expect(JSON.stringify(a)).not.toContain("给家长看的暂定理由");
    expect(await f.db.query("SELECT id FROM study_lesson_deliveries")).toHaveLength(1);
    expect(await f.db.query("SELECT client_request_id FROM study_lesson_commands WHERE action='request_help'")).toHaveLength(1);
    let session = a.session;
    session = (await f.lessons.act(f.user, f.set, session.id, { clientRequestId: randomUUID(), expectedVersion: session.version, stepId: "D01", action: "ack_help", deliveryId: session.delivery.deliveryId })).session;
    session = (await f.lessons.act(f.user, f.set, session.id, { clientRequestId: randomUUID(), expectedVersion: session.version, stepId: "D01", action: "submit", answer: { ...structuredClone(EMPTY_LESSON_DRAFT), adultHelp: "none", total: 3 } })).session;
    expect(session.attempts[0]!.helpSnapshot.independence).toBe("P");
    const record = await f.lessons.record(f.user, f.set, session.id);
    expect(record.events.find(e => e.kind === "teaching_agent_decision")!.data.parentReason).toContain("给家长看的暂定理由");
    expect(record.events.find(e => e.kind === "help_issued")!.data.source).toBe("teaching_agent");
    expect((await new LearnerService(f.db).get(f.user)).skills.every(s => s.status === "unobserved")).toBe(true);
  });

  it("offers a break without pausing, advancing, or recording mathematical help", async () => {
    const f = await setup(); await succeed(f, true); const { root, request } = http(f);
    const response = await request(root + "/" + f.turn.id + "/apply", "POST", input()); expect(response.status).toBe(200);
    const body = await response.json(); expect(body.session).toMatchObject({ status: "active", stepIndex: 0, delivery: null });
    expect(body.turn.disposition).toBe("delivered"); expect(body.turn.deliveryId).toBeNull();
    expect(await f.db.query("SELECT id FROM study_lesson_events WHERE exposure_level IN('P','E')")).toHaveLength(0);
  });

  it.each(["session", "learner"] as const)("discards stale %s proposals even when callers supply the current session version", async change => {
    const f = await setup(); await succeed(f); const { root, request } = http(f); let version = 1;
    if (change === "session") version = (await f.lessons.act(f.user, f.set, f.lesson.id, { clientRequestId: randomUUID(), expectedVersion: 1, stepId: "D01", action: "pause", draft: null })).session.version;
    else await new LearnerService(f.db).edit(f.user, { expectedVersion: 1, fields: { ...EMPTY_LEARNER_FIELDS, sessionMinutes: 5 } });
    const response = await request(root + "/" + f.turn.id + "/apply", "POST", input(version)); expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "stale", turn: { disposition: "discarded" }, session: { delivery: null } });
    expect(await f.db.query("SELECT id FROM study_lesson_deliveries")).toHaveLength(0);
  });

  it("rejects foreign account/lesson turns and refuses altered payload under the same operation key", async () => {
    const f = await setup(); await succeed(f); const { root, request } = http(f), body = input(), path = root + "/" + f.turn.id;
    const other = (await f.db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT) RETURNING id"))[0]!.id;
    for (const [tail, method, data] of [["", "GET", undefined], ["/apply", "POST", body], ["/cancel", "POST", {}], ["/retry", "POST", { clientRequestId: randomUUID() }]] as const) expect((await request(path + tail, method, data, other)).status).toBe(404);
    expect((await request(path + "/apply", "POST", body)).status).toBe(200);
    expect((await request(path + "/apply", "POST", { ...body, expectedSessionVersion: 2 })).status).toBe(409);
  });

  it("rolls back the reviewed delivery, decision, CAS and receipt if projection intent cannot be committed", async () => {
    const f = await setup(); await succeed(f);
    const failing: Db = { query: f.db.query.bind(f.db), exec: f.db.exec.bind(f.db), close: f.db.close.bind(f.db),
      tx: (fn, key) => f.db.tx(q => fn({ ...q, query: async <T>(sql: string, values?: unknown[]): Promise<T[]> => {
        if (sql.startsWith("INSERT INTO study_lesson_outbox")) throw Error("synthetic teaching outbox failure"); return q.query<T>(sql, values);
      } }), key),
    };
    const body = input();
    await expect(new LessonSessionService(failing).acceptAgentTurn(f.user, f.set, f.lesson.id, f.turn.id, body)).rejects.toThrow("synthetic teaching outbox failure");
    expect(await f.db.query("SELECT id FROM study_lesson_deliveries")).toHaveLength(0);
    expect((await f.lessons.get(f.user, f.set, f.lesson.id)).version).toBe(1);
    expect((await f.store.getLessonTurn(f.user, f.set, f.lesson.id, f.turn.id)).turn.disposition).toBe("active");
    expect(await f.db.query("SELECT client_request_id FROM study_lesson_commands WHERE client_request_id=$1", [body.clientRequestId])).toHaveLength(0);
    await expect(f.lessons.acceptAgentTurn(f.user, f.set, f.lesson.id, f.turn.id, body)).resolves.toMatchObject({ status: "applied" });
  });

  it.each([false, true])("revokes old teaching context on reset while retaining delivered history: %s", async delivered => {
    const f = await setup(); await succeed(f);
    const operation = input();
    if (delivered) await f.lessons.acceptAgentTurn(f.user, f.set, f.lesson.id, f.turn.id, operation);
    const records: ResetRecord[] = [], journal = { append: async (record: ResetRecord) => { records.push(record); }, read: async () => records };
    const manager = { prepare: async () => { throw Error("offline test manager"); }, ensure: async () => { throw Error("offline test manager"); }, stop: async () => ({ status: "stopped" as const, runtimeId: f.runtime.id }),
      retire: async () => ({ status: "retired" as const, runtimeId: f.runtime.id }), project: async () => { throw Error("offline test manager"); } };
    const memory = new MemoryController(f.db, f.store, manager, journal); closers.push(() => memory.close());
    await memory.reset(f.user, { requestId: randomUUID(), expectedEpoch: 1 });
    expect((await f.db.query<{ status: string }>("SELECT status FROM study_teaching_agent_bindings WHERE id=$1", [f.binding.id]))[0]!.status).toBe("retired");
    const result = await f.lessons.acceptAgentTurn(f.user, f.set, f.lesson.id, f.turn.id, operation); expect(result.status).toBe("stale");
    expect(await f.db.query("SELECT id FROM study_lesson_deliveries")).toHaveLength(delivered ? 1 : 0);
    expect((await f.store.getLessonTurn(f.user, f.set, f.lesson.id, f.turn.id)).turn.disposition).toBe(delivered ? "delivered" : "discarded");
  });
});
