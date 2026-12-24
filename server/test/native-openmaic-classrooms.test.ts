import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import { NativeOpenMaicClassrooms, nativeAvailable, nativeOrigin } from "../src/services/native-openmaic-classrooms.js";
import { createApp } from "../src/api/app.js";
const source = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" };
let db: Db, lessons: ReviewedMarketClassroomService, native: NativeOpenMaicClassrooms, user: string, other: string;
beforeAll(async () => { db = await openTestDb(); lessons = new ReviewedMarketClassroomService(db); native = new NativeOpenMaicClassrooms(lessons); }, 30000);
beforeEach(async () => {
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "http://127.0.0.1:3311");
  const rows = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
  user = rows[0]!.id; other = rows[1]!.id;
});
afterAll(async () => { vi.unstubAllEnvs(); await db.close(); });
const begin = async () => (await lessons.start(user, { clientRequestId: randomUUID(), source })).session;

it("serves the actual OpenMAIC stage and adapted reviewed HTML only to its StudyC owner", async () => {
  const s = await begin(), player = await native.player(user, s.id);
  expect(player.stage.id).toBe(`studyc-${s.id}`);
  expect(player.scenes[0].id).toBe(`studyc-${s.id}-scene-0`);
  expect(player.scenes[0].content.type).toBe("interactive");
  expect(player.scenes[0].actions[0]).toMatchObject({ type: "speech", id: "action_GkbNK0jj" });
  expect(player.scenes[0].content.html).toContain("studyc.openmaic.lesson.v1");
  expect(player.scenes[0].content.html).toContain("function renderPractice");
  expect(player.scenes[0].content.html).not.toContain("function gradeTask(t)");
  expect(player.scenes[0].content.html).not.toContain("const HINTS =");
  expect(player.session).toEqual(s);
  await expect(native.player(other, s.id)).rejects.toMatchObject({ code: "not_found" });
  await expect(native.launch(other, s.id)).rejects.toMatchObject({ code: "not_found" });
  expect(player.url).toBe(`http://127.0.0.1:3311/studyc/classroom/${s.id}`);
  expect(JSON.stringify(await native.launch(user, s.id))).not.toContain("<html");
});

it("rejects unsafe runtime URLs and refuses to silently open the author trial", () => {
  for (const origin of ["", "https://user:password@example.com", "http://remote.example.com", "https://example.com/path", "https://example.com/?token=private"]) {
    vi.stubEnv("STUDYC_NATIVE_ORIGIN", origin); expect(() => nativeOrigin()).toThrow();
  }
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "https://classroom.clyna.ai"); expect(nativeOrigin()).toBe("https://classroom.clyna.ai");
});

it("provides native AI only the authenticated current step", async () => {
  let s = await begin();
  s = (await lessons.act(user, s.id, { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action: "next" })).session;
  const context = await native.context(user, s.id), serialized = JSON.stringify(context.aiContext);
  expect(context.aiContext.stepId).toBe("fraction-garden:check");
  for (const forbidden of ['"transfer"', '"practice"', '"hints"', "parentDescription", "<html", "gradeTask"]) expect(serialized).not.toContain(forbidden);
  await expect(native.context(other, s.id)).rejects.toMatchObject({ code: "not_found" });
});

it("keeps native playback behind ordinary session and CSRF checks, and records AI exposure conservatively", async () => {
  let s = await begin();
  const csrf = "a".repeat(43), app = createApp(db, { releaseId: "native-test", rateLimitSecret: new TextEncoder().encode("native-test-rate-limit-synthetic000000"),
    sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
  const root = `/v1/study/classroom-sessions/${s.id}`;
  const req = (path: string, method = "GET", body?: unknown, owner = user, token = csrf) => app.request(root + path, { method,
    headers: { cookie: "__Host-planplan-session=" + owner, origin: "https://study.clyna.ai", "X-PlanPlan-Expected-User": owner, "X-CSRF-Token": token, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  expect((await app.request(root + "/native-player")).status).toBe(401);
  expect((await req("/native-player", "GET", undefined, other)).status).toBe(404);
  const opening = await req("/native-player"); expect(opening.status).toBe(200); expect(opening.headers.get("cache-control")).toContain("no-store");
  const input = { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, turnId: randomUUID(), text: "原生 AI 讲解首段：先看看整块地的外框。" };
  expect((await req("/native-exposure", "POST", input, user, "wrong")).status).toBe(403);
  expect((await req("/native-exposure", "POST", input, other)).status).toBe(404);
  const issued = await req("/native-exposure", "POST", input); expect(issued.status).toBe(200);
  s = (await issued.json()).session;
  expect(s.deliveries[0]).toMatchObject({ source: "model", level: "E", status: "issued" });
  expect(s.capabilities.canNext).toBe(false);
  expect((await req("/native-context")).status).toBe(409);
  const replay = await (await req("/native-exposure", "POST", input)).json(); expect(replay.replayed).toBe(true); expect(replay.session.deliveries).toHaveLength(1);
  const ack = { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep!.id, action: "ack_help", deliveryId: s.deliveries[0]!.id };
  s = (await (await req("/actions", "POST", ack)).json()).session;
  expect(s.deliveries[0]!.status).toBe("acknowledged"); expect(s.capabilities.canNext).toBe(true); expect(s.attempts).toEqual([]);
});

it("checks the private listener without cookies and fails closed on redirects, bad payloads or an outage", async () => {
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "https://study.clyna.ai");
  vi.stubEnv("STUDYC_NATIVE_HEALTH_PORT", undefined);
  const probe = vi.fn<typeof fetch>(async () => Response.json({ success: true, status: "ok" }));
  expect(await nativeAvailable(probe)).toBe(true);
  expect(probe).toHaveBeenCalledWith("http://127.0.0.1:3312/api/health",
    { credentials: "omit", redirect: "error", signal: expect.any(AbortSignal) });
  vi.stubEnv("STUDYC_NATIVE_HEALTH_PORT", "13412");
  for (const unavailable of [
    Response.redirect("https://example.com/"),
    new Response("<html>StudyC</html>", { status: 200 }),
    new Response("{", { headers: { "content-type": "application/json" } }),
    Response.json({ success: false, status: "ok" }),
    Response.json({ success: true, status: "ok" }, { status: 503 }),
  ]) expect(await nativeAvailable(async () => unavailable)).toBe(false);
  expect(await nativeAvailable(async () => { throw new Error("timeout"); })).toBe(false);
  expect(await nativeAvailable(probe)).toBe(true);
  expect(probe.mock.lastCall?.[0]).toBe("http://127.0.0.1:13412/api/health");
  for (const port of ["", "3310", "443", "65536", "3312/path", "3312@other.example"]) {
    vi.stubEnv("STUDYC_NATIVE_HEALTH_PORT", port);
    expect(await nativeAvailable(probe)).toBe(false);
  }
  expect(probe).toHaveBeenCalledTimes(2);
  vi.stubEnv("STUDYC_NATIVE_HEALTH_PORT", undefined);
});

it("keeps launch owner-only, preserves pending receipts and drafts if the configured gateway goes offline", async () => {
  const csrf = "k".repeat(43);
  let online = true;
  const app = createApp(db, {
    releaseId: "launch-test", rateLimitSecret: new TextEncoder().encode("native-launch-rate-limit-synthetic000000"),
    nativeHealthFetch: async () => {
      if (!online) throw Error("offline");
      return Response.json({ success: true, status: "ok" });
    },
    sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }),
  });
  const sessions = "/v1/study/classroom-sessions", market = "/v1/study/course-market/fraction-bottles";
  const call = (path: string, method = "GET", body?: unknown, owner = user) => app.request(path, { method,
    headers: { cookie: "__Host-planplan-session=" + owner, origin: "https://study.clyna.ai", "X-PlanPlan-Expected-User": owner,
      "X-CSRF-Token": csrf, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const input = { clientRequestId: randomUUID(), source: (await (await call(market)).json()).course.source };
  const created = await call(sessions, "POST", input);
  expect(created.status).toBe(201);
  const { session, receipt } = await created.json();
  const root = sessions + "/" + session.id, launch = root + "/native-player/launch";
  expect((await app.request(launch)).status).toBe(401);
  expect((await app.request(launch, { headers: { cookie: "__Host-planplan-session=" + user } })).status).toBe(409);
  expect((await call(launch, "GET", undefined, other)).status).toBe(404);
  expect((await call(launch, "POST", {})).status).toBe(405);
  expect((await call(launch + "?userId=" + other)).status).toBe(400);
  const ok = await call(launch);
  expect(ok.headers.get("cache-control")).toContain("no-store");
  const descriptor = await ok.json();
  expect(descriptor).toEqual({ runtime: "openmaic-native.v1", sessionId: session.id,
    url: "http://127.0.0.1:3311/studyc/classroom/" + session.id, nonce: expect.stringMatching(/^[0-9a-f]{64}$/) });
  const step = (await (await call(root + "/actions", "POST", { action: "next", clientRequestId: randomUUID(),
    expectedVersion: session.version, stepId: session.currentStep.id })).json()).session;
  const draft = { kind: "reference_choice", choiceId: "base" };
  const saved = (await (await call(root + "/actions", "POST", { action: "save_draft", clientRequestId: randomUUID(),
    expectedVersion: step.version, stepId: step.currentStep.id, draftRevision: step.draft.revision, answer: draft })).json()).session;
  expect(saved.draft.answer).toEqual(draft);
  online = false;
  expect((await call(launch)).status).toBe(503);
  expect((await call(launch, "GET", undefined, other)).status).toBe(404);
  expect((await (await call(market)).json()).course.availability).toBe("unavailable");
  expect((await call(sessions, "POST", { clientRequestId: randomUUID(), source }, other)).status).toBe(503);
  expect(await db.query("SELECT id FROM study_classroom_sessions WHERE user_id=$1", [other])).toEqual([]);
  expect(await (await call(sessions, "POST", input)).json()).toMatchObject({ receipt, replayed: true, session: saved });
  online = true;
  expect(await (await call(launch)).json()).toEqual(descriptor);
  expect((await (await call(root)).json()).session).toEqual(saved);
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "invalid");
  expect((await call(launch)).status).toBe(503);
});
