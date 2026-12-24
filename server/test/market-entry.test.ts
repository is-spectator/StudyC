import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { openTestDb } from "./database.js";
import type { Db } from "../src/db/db.js";
import { createApp } from "../src/api/app.js";
import { CourseClassroomService } from "../src/services/course-classrooms.js";
import { ReviewedMarketClassroomService } from "../src/services/reviewed-market-classrooms.js";
import * as catalogue from "../src/market-courses/catalogue.js";
const source = { kind: "reviewed_market_course", courseId: "fraction-garden", releaseId: "fraction-garden-v1", version: 1,
  contentSha256: "d36ec6351a9f75c50dc0252a3c698a481e18245f28dccaf5af9dc132d345e488" };
let db: Db, user: string, other: string, app: ReturnType<typeof createApp>;
const csrf = "m".repeat(43), root = "/v1/study/classroom-sessions", market = "/v1/study/course-market";
beforeAll(async () => { db = await openTestDb(); }, 30000);
beforeEach(async () => {
  vi.restoreAllMocks(); vi.stubEnv("STUDYC_NATIVE_ORIGIN", "http://127.0.0.1:3312");
  const rows = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id"); user = rows[0]!.id; other = rows[1]!.id;
  app = createApp(db, { releaseId: "market-entry", rateLimitSecret: new TextEncoder().encode("market-entry-synthetic-test-secret00000"),
    nativeHealthFetch: async () => Response.json({ success: true, status: "ok" }),
    sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
});
afterAll(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await db.close(); });
const req = (path: string, method = "GET", body?: unknown, owner = user, token = csrf) => app.request(path, { method,
  headers: { cookie: "__Host-planplan-session=" + owner, origin: "https://study.clyna.ai", "X-PlanPlan-Expected-User": owner, "X-CSRF-Token": token, "content-type": "application/json" },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const apply = (body = { clientRequestId: randomUUID(), source }, owner = user) => req(root, "POST", body, owner);

it("publishes only the two native courses and removes legacy market detail entry points", async () => {
  const old = await (await req(market)).json(); expect(old.items).toHaveLength(0);
  const response = await req(market + "?runtime=all"), all = await response.json();
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toContain("no-store");
  expect(all.items).toHaveLength(2);
  expect(all.items.filter((item: any) => item.runtime === "legacy").map((item: any) => item.course)).toEqual(old.items);
  const native = all.items.find((item: any) => item.runtime === "reviewed_market");
  expect(native.course).toMatchObject({ id: "fraction-garden", source, level: "六年级上册", estimatedMinutes: 12, availability: "ready", unavailableReason: null });
  expect(await (await req(market + "/fraction-garden")).json()).toEqual(native);
  const bottles = all.items.find((item: any) => item.course.id === "fraction-bottles");
  expect(bottles).toMatchObject({ runtime: "reviewed_market", course: { id: "fraction-bottles", coverKind: "fraction_bottles", availability: "ready" } });
  expect(await (await req(market + "/fraction-bottles")).json()).toEqual(bottles);
  for (const course of (await new CourseClassroomService(db).market(user)).items)
    expect((await req(market + "/" + course.id)).status).toBe(404);
  for (const privateKey of ["tasks", "hints", "assets", "packageDirectory", "selectedCells", "generationRunId", "learnerId", "parentDescription", "answer"])
    expect(JSON.stringify(all)).not.toContain('"' + privateKey + '"');
  expect((await req(market + "/not-a-course")).status).toBe(404);
});

it("keeps the two native courses independent for the same learner, including source-bound retries", async () => {
  const sourceB = (await (await req(market + "/fraction-bottles")).json()).course.source;
  const firstInput = { clientRequestId: randomUUID(), source };
  const garden = (await (await apply(firstInput)).json()).session;
  const secondInput = { clientRequestId: randomUUID(), source: sourceB };
  const created = await apply(secondInput); expect(created.status).toBe(201);
  const bottles = (await created.json()).session;
  expect(bottles.id).not.toBe(garden.id); expect(bottles.courseId).toBe("fraction-bottles");
  expect(bottles.stepIndex).toBe(0); expect(bottles.attempts).toEqual([]); expect(bottles.source).toEqual(sourceB);
  const replay = await apply(secondInput); expect(replay.status).toBe(200); expect((await replay.json()).session).toEqual(bottles);
  expect((await apply({ ...firstInput, source: sourceB })).status).toBe(409);
  const items = (await (await req(root + "?runtime=all")).json()).items;
  expect(new Set(items.map((item: any) => item.courseId))).toEqual(new Set(["fraction-garden", "fraction-bottles"]));
  expect((await (await req(root + "/" + garden.id)).json()).session).toEqual(garden);
  expect((await req(root + "/" + bottles.id, "GET", undefined, other)).status).toBe(404);
});

it("shows native unavailability and rejects new starts before creating any classroom", async () => {
  for (const origin of ["", "not a url", "http://remote.example", "https://example.com/private"]) {
    vi.stubEnv("STUDYC_NATIVE_ORIGIN", origin);
    const all = await (await req(market + "?runtime=all")).json();
    expect(all.items.find((item: any) => item.runtime === "reviewed_market").course).toMatchObject({ availability: "unavailable", unavailableReason: expect.any(String) });
    const start = await apply(); expect(start.status).toBe(503);
  }
  expect(await db.query("SELECT id FROM study_classroom_sessions WHERE user_id=$1", [user])).toEqual([]);
  expect((await (await req(market)).json()).items).toHaveLength(0);
  const invalid = await apply({ clientRequestId: randomUUID(), source: { ...source, contentSha256: "f".repeat(64) } });
  expect(invalid.status).toBe(400);
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "http://127.0.0.1:3312"); expect((await apply()).status).toBe(201);
});

it("applies once, preserves pending exercise state on repeated application, and scopes market starts and continuation by account", async () => {
  const input = { clientRequestId: randomUUID(), source }, first = await apply(input); expect(first.status).toBe(201);
  let s = (await first.json()).session;
  const service = new ReviewedMarketClassroomService(db);
  const act = async (action: string, extra: Record<string, unknown> = {}) => { s = (await service.act(user, s.id, { clientRequestId: randomUUID(), expectedVersion: s.version, stepId: s.currentStep.id, action, ...extra })).session; };
  await act("next"); await act("save_draft", { draftRevision: 0, answer: { kind: "reference_choice", choiceId: null } });
  await act("request_help"); await act("pause");
  const results = await Promise.all([apply(input), ...Array.from({ length: 4 }, () => apply())]);
  for (const response of results) { expect(response.status).toBe(200); const body = await response.json(); expect(body.replayed).toBe(true); expect(body.session).toEqual(s); }
  expect(await db.query("SELECT id FROM study_classroom_sessions WHERE user_id=$1", [user])).toHaveLength(1);
  const b = await apply(input, other); expect(b.status).toBe(201); expect((await b.json()).session.id).not.toBe(s.id);
  expect((await req(root + "/" + s.id, "GET", undefined, other)).status).toBe(404);
  const list = await (await req(root + "?runtime=all")).json(); expect(list.items).toHaveLength(1); expect(list.items[0]).toMatchObject({ runtime: "reviewed_market", id: s.id, status: "paused" });
  expect(JSON.stringify(list)).not.toMatch(/draft|answer|deliveries|learner|source|preferences|practice/);
});

it("recovers a committed start receipt after response loss even if runtime configuration and the current pin become unavailable", async () => {
  const input = { clientRequestId: randomUUID(), source }, first = await (await apply(input)).json();
  vi.stubEnv("STUDYC_NATIVE_ORIGIN", "");
  vi.spyOn(catalogue, "resolveReviewedMarketSource").mockRejectedValue(new Error("release temporarily unavailable"));
  const replay = await apply(input); expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ replayed: true, session: first.session, receipt: first.receipt });
  const continued = await apply(); expect(continued.status).toBe(200);
  expect((await continued.json()).session).toEqual(first.session);
  const changed = await apply({ ...input, source: { ...source, version: 2 } }); expect(changed.status).toBe(409);
  expect((await changed.json()).error.code).toBe("idempotency_conflict");
  expect(await db.query("SELECT id FROM study_classroom_sessions WHERE user_id=$1", [user])).toHaveLength(1);
});

it("merges only owned summaries in update order and preserves both old list contracts", async () => {
  const legacy = new CourseClassroomService(db), reviewed = new ReviewedMarketClassroomService(db);
  const legacyId = (await legacy.market(user)).items[0]!.id;
  const a = (await legacy.start(user, { clientRequestId: randomUUID(), courseId: legacyId })).session;
  const b = (await apply()).json(); const native = (await b).session;
  await legacy.start(other, { clientRequestId: randomUUID(), courseId: legacyId });
  const items = (await (await req(root + "?runtime=all")).json()).items;
  expect(items.map((item: any) => item.id)).toEqual([native.id, a.id]);
  expect(Object.keys(items[0]).sort()).toEqual(["runtime", "id", "courseId", "courseVersion", "title", "status", "stepIndex", "stepCount", "updatedAt", "createdAt", "completedAt"].sort());
  expect(await (await req(root)).json()).toEqual(await legacy.list(user));
  expect(await (await req(root + "?runtime=reviewed_market")).json()).toEqual(await reviewed.list(user));
  const foreign = (await (await req(root + "?runtime=all", "GET", undefined, other)).json()).items;
  expect(foreign).toHaveLength(1); expect(foreign[0].id).not.toBe(a.id); expect(foreign[0].id).not.toBe(native.id);
});

it("caps the merged history at the newest 100 rows across runtimes", async () => {
  const legacy = new CourseClassroomService(db), reviewed = new ReviewedMarketClassroomService(db);
  const courseId = (await legacy.market(user)).items[0]!.id;
  await legacy.start(user, { clientRequestId: randomUUID(), courseId }); await apply();
  const standard = (await legacy.list(user)).items[0]!, native = (await reviewed.list(user)).items[0]!;
  const standardRows = Array.from({ length: 75 }, (_, i) => ({ ...standard, id: randomUUID(), updatedAt: new Date(1000 * (2 * i)).toISOString() }));
  const nativeRows = Array.from({ length: 75 }, (_, i) => ({ ...native, id: randomUUID(), updatedAt: new Date(1000 * (2 * i + 1)).toISOString() }));
  vi.spyOn(CourseClassroomService.prototype, "list").mockResolvedValue({ items: standardRows });
  vi.spyOn(ReviewedMarketClassroomService.prototype, "list").mockResolvedValue({ items: nativeRows });
  const items = (await (await req(root + "?runtime=all")).json()).items;
  expect(items).toHaveLength(100); expect(items[0].id).toBe(nativeRows[74]!.id); expect(items.at(-1).id).toBe(standardRows[25]!.id);
  expect(items.filter((item: any) => item.runtime === "legacy")).toHaveLength(50);
});

it("keeps authentication, CSRF and exact query parameters on public-entry routes", async () => {
  expect((await app.request(market + "?runtime=all")).status).toBe(401);
  expect((await app.request(market + "/fraction-garden")).status).toBe(401);
  expect((await app.request(root + "?runtime=all")).status).toBe(401);
  for (const path of [market + "?runtime=all&runtime=all", market + "?runtime=all&owner=x", market + "/fraction-garden?runtime=all", root + "?runtime=all&owner=x", root + "?runtime=unknown"])
    expect((await req(path)).status).toBe(400);
  expect((await req(root, "POST", { clientRequestId: randomUUID(), source }, user, "wrong")).status).toBe(403);
  expect((await apply({ clientRequestId: randomUUID(), source: { ...source, releaseId: "unknown" } })).status).toBe(400);
  expect(await db.query("SELECT id FROM study_classroom_sessions WHERE user_id=$1", [user])).toEqual([]);
});

 it("blocks new legacy starts but retains saved classrooms and original request retries", async () => {
  const service = new CourseClassroomService(db), courses = (await service.market(user)).items;
  for (const course of courses) expect((await req(root, "POST", {clientRequestId: randomUUID(), courseId: course.id})).status).toBe(404);
  expect(await db.query("SELECT id FROM study_classroom_sessions WHERE user_id=$1", [user])).toEqual([]);
  const input = {clientRequestId:randomUUID(),courseId:courses[0]!.id};
  const existing = await service.start(user,input);
  expect((await (await req(root + "/" + existing.session.id)).json()).session).toEqual(existing.session);
  expect((await (await req(root,"POST",input)).json()).session).toEqual(existing.session);
  expect((await (await req(root + "?runtime=all")).json()).items.some((s:any)=>s.id===existing.session.id)).toBe(true);
 });
