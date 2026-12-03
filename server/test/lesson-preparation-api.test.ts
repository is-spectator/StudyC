import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "../src/db/db.js";
import { createApp } from "../src/api/app.js";
import { EMPTY_LEARNER_FIELDS, LearnerService } from "../src/services/learner.js";
import { createStudySet } from "../src/services/study-data.js";
import { openTestDb } from "./database.js";

const csrf = "p".repeat(43), origin = "https://study.clyna.ai";
const settings = { adultAvailability: "present", sessionMinutes: 10, diagnosticMode: "take", presentationPreference: "try_first", expressionPreference: "point" };
describe("parent preparation HTTP boundary before formal publication", () => {
  let db: Db, app: ReturnType<typeof createApp>, user: string, other: string, set: string;
  beforeEach(async () => {
    db = await openTestDb();
    const users = await db.query<{ id: string }>("INSERT INTO users(id) VALUES(DEFAULT),(DEFAULT) RETURNING id");
    user = users[0]!.id; other = users[1]!.id;
    set = (await createStudySet(db, user, { clientRequestId: randomUUID(), title: "备课 HTTP 验收" })).studySet.id;
    await new LearnerService(db).edit(user, { expectedVersion: 0, fields: { ...EMPTY_LEARNER_FIELDS, readingSupport: "self_read" } });
    app = createApp(db, { releaseId: "preparation-test", rateLimitSecret: new TextEncoder().encode("preparation-synthetic-rate-limit-00000"),
      sessionFetch: async (_url, init) => Response.json({ userId: new Headers(init?.headers).get("cookie")?.split("=")[1], csrfToken: csrf }) });
  }, 30000);
  afterEach(async () => db.close());
  const root = () => `/v1/study/sets/${set}/lesson-preparations`;
  const req = (path: string, method = "GET", body?: unknown, who = user, extra: Record<string, string> = {}) => app.request(path, {
    method, headers: { cookie: "__Host-planplan-session=" + who, origin, "X-PlanPlan-Expected-User": who, "X-CSRF-Token": csrf, "content-type": "application/json", ...extra },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const createBody = (skip = false) => ({ clientRequestId: randomUUID(), expectedLearnerVersion: 1, settings: { ...settings, diagnosticMode: skip ? "skip" : "take" } });
  async function prep(skip = false) {
    const response = await req(root(), "POST", createBody(skip));
    expect(response.status).toBe(201);
    return (await response.json()).preparation;
  }
  const operation = (expectedVersion: number) => ({ clientRequestId: randomUUID(), expectedVersion });

  it("allows the reviewed diagnostic before any formal course is confirmed and keeps its internal draft private", async () => {
    const preparation = await prep();
    expect(await (await req(`/v1/study/sets/${set}/courses`)).json()).toEqual({ items: [] });
    const response = await req(root() + "/" + preparation.id + "/diagnostic", "POST", operation(preparation.version));
    expect(response.status).toBe(200);
    const result = await response.json(), lesson = result.session;
    expect(lesson).toMatchObject({ purpose: "diagnostic", preparationId: preparation.id, stepCount: 2, currentStep: { questionId: "D01" } });
    expect(JSON.stringify(lesson)).not.toMatch(/teacherCases|parentScript|parentReason|selectedSteps|skippedSteps|expectedTotal|allowedHelp/);
    const course = `/v1/study/sets/${set}/courses/${lesson.courseId}`;
    expect((await req(course)).status).toBe(404);
    expect((await req(course + "/confirm", "POST", { clientRequestId: randomUUID(), expectedVersion: 1 })).status).toBe(404);
    expect((await req(course + "/sessions", "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).status).toBe(404);
    expect((await req(course + "/versions/1/steps/I01")).status).toBe(404);
    expect(await (await req(`/v1/study/sets/${set}/courses`)).json()).toEqual({ items: [] });
    const help = await req(`/v1/study/sets/${set}/lesson-sessions/${lesson.id}/teaching-turns`);
    expect(help.status).toBe(200); expect((await help.json()).enabled).toBe(false);
    expect(await db.query("SELECT id FROM study_generation_jobs")).toHaveLength(0);
  });

  it("retains one create result across lost-response replay and refuses altered meaning under that key", async () => {
    const input = createBody(true);
    const pair = await Promise.all([req(root(), "POST", input), req(root(), "POST", input)]);
    expect(pair.map(r => r.status).sort()).toEqual([200, 201]);
    const a = await pair[0]!.json(), b = await pair[1]!.json();
    expect(a.preparation).toEqual(b.preparation);
    expect((await req(root(), "POST", { ...input, settings: { ...input.settings, adultAvailability: "none" } })).status).toBe(409);
    expect((await (await req(root())).json()).items).toHaveLength(1);
    const built = await req(root() + "/" + a.preparation.id + "/build", "POST", operation(a.preparation.version));
    expect(built.status).toBe(200);
    const course = (await built.json()).course;
    expect(course.status).toBe("draft"); expect(course.preview.adaptivePlan.baseline.status).toBe("skipped");
    expect((await req(`/v1/study/sets/${set}/courses/${course.id}/sessions`, "POST", { clientRequestId: randomUUID(), expectedCourseVersion: 1 })).status).toBe(409);
    expect((await new LearnerService(db).get(user)).skills.every(s => s.status === "unobserved")).toBe(true);
  });

  it("enforces ownership, methods, query rejection, CSRF and request size on every preparation surface", async () => {
    const preparation = await prep(true), path = root() + "/" + preparation.id;
    for (const [url, method, body] of [[root(), "POST", createBody()], [path, "GET", undefined], [path + "/diagnostic", "POST", operation(1)], [path + "/build", "POST", operation(1)]] as const) {
      expect((await req(url, method, body, other)).status).toBe(404);
      expect((await req(url, "DELETE", undefined)).status).toBe(405);
      expect((await req(url + "?learnerId=" + randomUUID(), method, body)).status).toBe(400);
    }
    expect((await req(root(), "POST", createBody(), user, { "X-CSRF-Token": "" })).status).toBe(403);
    expect((await req(path + "/build", "POST", operation(1), user, { "X-CSRF-Token": "" })).status).toBe(403);
    expect((await req(root(), "POST", { ...createBody(), learnerId: randomUUID() })).status).toBe(400);
    expect((await req(path + "/build", "POST", { ...operation(1), text: "x".repeat(1100) })).status).toBe(413);
    expect((await req(path + "/build", "POST", { ...operation(1), expectedVersion: 0 })).status).toBe(400);
    expect((await req(path)).headers.get("cache-control")).toBe("private, no-store");
  });
});
