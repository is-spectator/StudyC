import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import { NativeOpenMaicClassrooms, nativeOrigin } from "../src/services/native-openmaic-classrooms.js";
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
