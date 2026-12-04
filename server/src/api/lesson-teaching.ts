import type { Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { StudyEnv } from "./auth.js";
import { readJson } from "./study.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { GenerationStore } from "../generation/store.js";
import { DEFAULT_GENERATION_POLICY, GenerationError } from "../generation/types.js";
import { LessonSessionService } from "../services/lesson-sessions.js";

/** Teaching history and requests belong to a classroom, never a forged chat. */
export function registerLessonTeachingRoutes(app: Hono<StudyEnv>, db: Db,
  limits: SharedRateLimiter, configured?: GenerationStore) {
  const store = configured ?? new GenerationStore(db, DEFAULT_GENERATION_POLICY, null);
  const lessons = new LessonSessionService(db), uuid = z.uuid();
  const root = "/v1/study/sets/:setId/lesson-sessions/:sessionId/teaching-turns";
  const guard: MiddlewareHandler<StudyEnv> = async (c, next) => {
    const tail = c.req.path.split("/teaching-turns")[1] ?? "";
    const methods = tail === "" ? ["GET", "POST"] : /\/(?:cancel|retry|apply)$/.test(tail) ? ["POST"] : ["GET"];
    if (!methods.includes(c.req.method)) return c.json({ error: { code: "method_not_allowed", message: "请求方法不支持。" } }, 405);
    if (Object.keys(c.req.query()).length) throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    await next();
  };
  app.use(root, guard); app.use(root + "/*", guard);
  const scope = (c: Parameters<MiddlewareHandler<StudyEnv>>[0]) => [c.get("userId"), uuid.parse(c.req.param("setId")), uuid.parse(c.req.param("sessionId"))] as const;
  app.get(root, async (c) => {
    const ids = scope(c), session = await lessons.get(...ids);
    return c.json({ enabled: store.usesLettaTeaching() && session.purpose !== "diagnostic", ...await store.listLessonTurns(...ids) });
  });
  app.post(root, async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    const result = await store.enqueueLessonTurn(...scope(c), await readJson(c, 1024));
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get(root + "/:turnId", async (c) => c.json(await store.getLessonTurn(...scope(c), uuid.parse(c.req.param("turnId")))));
  app.post(root + "/:turnId/cancel", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    z.object({}).strict().parse(await readJson(c, 1024));
    return c.json(await store.cancelLessonTurn(...scope(c), uuid.parse(c.req.param("turnId"))));
  });
  app.post(root + "/:turnId/retry", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    return c.json(await store.retryLessonTurn(...scope(c), uuid.parse(c.req.param("turnId")), await readJson(c, 1024)));
  });
  app.post(root + "/:turnId/apply", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    const ids = scope(c), turnId = uuid.parse(c.req.param("turnId"));
    const result = await lessons.acceptAgentTurn(...ids, turnId, await readJson(c, 1024));
    return c.json({ ...result, ...await store.getLessonTurn(...ids, turnId) });
  });
}
