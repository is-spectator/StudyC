import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { StudyEnv } from "./auth.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { GenerationError } from "../generation/types.js";
import { readJson } from "./study.js";
import { CourseClassroomService } from "../services/course-classrooms.js";
import { ReviewedMarketClassroomService, isReviewedClassroom } from "../services/reviewed-market-classrooms.js";
import { NativeOpenMaicClassrooms } from "../services/native-openmaic-classrooms.js";
import { PracticeProposalError } from "../market-courses/practice.js";

export function registerCourseMarketRoutes(app: Hono<StudyEnv>, db: Db, limits: SharedRateLimiter) {
  const legacy = new CourseClassroomService(db), reviewed = new ReviewedMarketClassroomService(db);
  const native = new NativeOpenMaicClassrooms(reviewed);
  const market = "/v1/study/course-market", sessions = "/v1/study/classroom-sessions", uuid = z.uuid();
  const guard: MiddlewareHandler<StudyEnv> = async (c, next) => {
    if (/^\/v1\/study\/classroom-sessions\/[0-9a-f-]{36}\/ai-turns(?:\/[0-9a-f-]{36}(?:\/(?:apply|cancel|retry))?)?$/i.test(c.req.path)) { await next(); return; }
    const collection = c.req.path === sessions, action = /\/(?:actions|native-exposure|native-practice)$/.test(c.req.path);
    const methods = collection ? ["GET", "POST"] : action ? ["POST"] : ["GET"];
    if (!methods.includes(c.req.method)) return c.json({ error: { code: "method_not_allowed", message: "请求方法不支持。" } }, 405);
    const params = new URL(c.req.url).searchParams;
    // Old clients still receive only their supported runtime. MKT-005 will combine the lists.
    const reviewedList = collection && c.req.method === "GET" && [...params].length === 1 && params.get("runtime") === "reviewed_market";
    if ([...params].length && !reviewedList) throw new GenerationError("invalid_input", "这个请求的查询参数不支持。");
    await next();
  };
  app.use(market, guard); app.use(market + "/*", guard); app.use(sessions, guard); app.use(sessions + "/*", guard);
  const runtime = async (user: string, id: string) => await isReviewedClassroom(db, user, id) ? reviewed : legacy;
  app.get(market, async c => c.json(await legacy.market(c.get("userId"))));
  app.get(market + "/:courseId", async c => c.json(await legacy.course(c.get("userId"), z.string().parse(c.req.param("courseId")))));
  app.get(sessions, async c => c.json(await (c.req.query("runtime") === "reviewed_market" ? reviewed : legacy).list(c.get("userId"))));
  app.post(sessions, async c => {
    await limits.consume("write", c.get("userId"), 120);
    const input = await readJson(c, 2048);
    const service = input && typeof input === "object" && "source" in input ? reviewed : legacy;
    const result = await service.start(c.get("userId"), input);
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get(sessions + "/:sessionId", async c => {
    const id = uuid.parse(c.req.param("sessionId")), user = c.get("userId");
    return c.json({ session: await (await runtime(user, id)).get(user, id) });
  });
  app.get(sessions + "/:sessionId/native-player/launch", async c => {
    c.header("Cache-Control", "private, no-store");
    return c.json(await native.launch(c.get("userId"), uuid.parse(c.req.param("sessionId"))));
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
