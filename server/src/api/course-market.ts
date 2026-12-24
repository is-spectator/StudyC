import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { StudyEnv } from "./auth.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { GenerationError } from "../generation/types.js";
import { readJson } from "./study.js";
import { CourseClassroomService } from "../services/course-classrooms.js";
import { ReviewedMarketClassroomService, isReviewedClassroom } from "../services/reviewed-market-classrooms.js";
import { NativeOpenMaicClassrooms, nativeAvailable } from "../services/native-openmaic-classrooms.js";
import { PracticeProposalError } from "../market-courses/practice.js";
import { publishedReviewedMarketCourses } from "../market-courses/catalogue.js";
import { requireActiveUser } from "../services/identity.js";

export function registerCourseMarketRoutes(app: Hono<StudyEnv>, db: Db, limits: SharedRateLimiter, healthFetch?: typeof fetch) {
  const legacy = new CourseClassroomService(db), reviewed = new ReviewedMarketClassroomService(db);
  const native = new NativeOpenMaicClassrooms(reviewed);
  const market = "/v1/study/course-market", sessions = "/v1/study/classroom-sessions", uuid = z.uuid();
  const guard: MiddlewareHandler<StudyEnv> = async (c, next) => {
    if (/^\/v1\/study\/classroom-sessions\/[0-9a-f-]{36}\/ai-turns(?:\/[0-9a-f-]{36}(?:\/(?:apply|cancel|retry))?)?$/i.test(c.req.path)) { await next(); return; }
    const collection = c.req.path === sessions, action = /\/(?:actions|native-exposure|native-practice)$/.test(c.req.path);
    const methods = collection ? ["GET", "POST"] : action ? ["POST"] : ["GET"];
    if (!methods.includes(c.req.method)) return c.json({ error: { code: "method_not_allowed", message: "请求方法不支持。" } }, 405);
    const params = new URL(c.req.url).searchParams;
    // Aggregation is opt-in: old clients still receive their exact supported DTO.
    const reviewedList = collection && c.req.method === "GET" && [...params].length === 1 && params.get("runtime") === "reviewed_market";
    const allList = (collection || c.req.path === market) && c.req.method === "GET" && [...params].length === 1 && params.get("runtime") === "all";
    if ([...params].length && !reviewedList && !allList) throw new GenerationError("invalid_input", "这个请求的查询参数不支持。");
    await next();
  };
  app.use(market, guard); app.use(market + "/*", guard); app.use(sessions, guard); app.use(sessions + "/*", guard);
  const runtime = async (user: string, id: string) => await isReviewedClassroom(db, user, id) ? reviewed : legacy;
  const nativeReady = () => nativeAvailable(healthFetch);
  app.get(market, async c => {
    await db.tx(q => requireActiveUser(q, c.get("userId")));
    if (c.req.query("runtime") !== "all") return c.json({ items: [] });
    c.header("Cache-Control", "private, no-store");
    const courses = await publishedReviewedMarketCourses(await nativeReady());
    return c.json({ items: courses.map(course => ({ runtime: "reviewed_market" as const, course })) });
  });
  app.get(market + "/:courseId", async c => {
    const id = z.string().parse(c.req.param("courseId")), user = c.get("userId");
    await db.tx(q => requireActiveUser(q, user));
    const course = (await publishedReviewedMarketCourses(await nativeReady())).find(item => item.id === id);
    if (!course) throw new GenerationError("not_found", "这门课程已下架或不存在，请从市场重新选择。");
    c.header("Cache-Control", "private, no-store");
    return c.json({ runtime: "reviewed_market" as const, course });
  });
  app.get(sessions, async c => {
    const user = c.get("userId");
    if (c.req.query("runtime") !== "all") return c.json(await (c.req.query("runtime") === "reviewed_market" ? reviewed : legacy).list(user));
    const [standard, nativeSessions] = await Promise.all([legacy.list(user), reviewed.list(user)]);
    const project = (runtime: "legacy" | "reviewed_market", s: typeof standard.items[number] | typeof nativeSessions.items[number]) => ({
      runtime, id: s.id, courseId: s.courseId, courseVersion: s.courseVersion, title: s.title, status: s.status,
      stepIndex: s.stepIndex, stepCount: s.stepCount, updatedAt: s.updatedAt, createdAt: s.createdAt, completedAt: s.completedAt,
    });
    const items = [...standard.items.map(s => project("legacy", s)), ...nativeSessions.items.map(s => project("reviewed_market", s))]
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id.localeCompare(a.id)).slice(0, 100);
    c.header("Cache-Control", "private, no-store");
    return c.json({ items });
  });
  app.post(sessions, async c => {
    await limits.consume("write", c.get("userId"), 120);
    const input = await readJson(c, 2048);
    const service = input && typeof input === "object" && "source" in input ? reviewed : legacy;
    // Probe before taking the classroom transaction lock. Only new sessions
    // are gated, so a committed start can still be recovered during an outage.
    const available = service === reviewed && await nativeReady();
    const result = service === reviewed ? await reviewed.start(c.get("userId"), input, { beforeCreate: () => {
      if (!available) throw new GenerationError("service_unavailable", "原生课堂服务暂时不可用，请稍后再试。");
    } }) : await legacy.start(c.get("userId"), input, { beforeCreate: () => {
      throw new GenerationError("not_found", "这门课程已下架，请从市场选择其他课程。");
    } });
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get(sessions + "/:sessionId", async c => {
    const id = uuid.parse(c.req.param("sessionId")), user = c.get("userId");
    return c.json({ session: await (await runtime(user, id)).get(user, id) });
  });
  app.get(sessions + "/:sessionId/native-player/launch", async c => {
    c.header("Cache-Control", "private, no-store");
    const launch = await native.launch(c.get("userId"), uuid.parse(c.req.param("sessionId")));
    if (!await nativeReady()) throw new GenerationError("service_unavailable", "暂时无法连接课堂，已保存的进度会保留，请重试。");
    return c.json(launch);
  });
  app.get(sessions + "/:sessionId/native-player", async c => {
    c.header("Cache-Control", "private, no-store");
    return c.json(await native.player(c.get("userId"), uuid.parse(c.req.param("sessionId"))));
  });
  app.get(sessions + "/:sessionId/native-context", async c => {
    c.header("Cache-Control", "private, no-store");
    return c.json(await native.context(c.get("userId"), uuid.parse(c.req.param("sessionId"))));
  });
  app.post(sessions + "/:sessionId/native-exposure", async c => {
    await limits.consume("chat", c.get("userId"), 30);
    // Reporting extra help can only reduce independence, never award correctness or mastery.
    return c.json(await reviewed.issueExternalExplanation(c.get("userId"), uuid.parse(c.req.param("sessionId")), await readJson(c, 16384)));
  });
  app.post(sessions + "/:sessionId/native-practice", async c => {
    await limits.consume("write", c.get("userId"), 120);
    c.header("Cache-Control", "private, no-store");
    try {
      return c.json(await reviewed.selectPractice(c.get("userId"), uuid.parse(c.req.param("sessionId")), await readJson(c, 8192)));
    } catch (error) {
      if (error instanceof PracticeProposalError) return c.json({ error: { code: error.code, message: error.message, issues: error.issues } }, 400);
      throw error;
    }
  });
  app.post(sessions + "/:sessionId/actions", async c => {
    const id = uuid.parse(c.req.param("sessionId")), user = c.get("userId");
    await limits.consume("write", user, 180);
    return c.json(await (await runtime(user, id)).act(user, id, await readJson(c, 16384)));
  });
  app.get(sessions + "/:sessionId/actions/:clientRequestId", async c => {
    const id = uuid.parse(c.req.param("sessionId")), user = c.get("userId");
    return c.json(await (await runtime(user, id)).operation(user, id, uuid.parse(c.req.param("clientRequestId"))));
  });
}
