import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import type { StudyEnv } from "./auth.js";
import { readJson } from "./study.js";
import { GenerationError } from "../generation/types.js";
import { LessonSessionService } from "../services/lesson-sessions.js";
export function registerLessonSessionRoutes(app: Hono<StudyEnv>, db: Db, limits: SharedRateLimiter) {
  const service = new LessonSessionService(db), uuid = z.uuid();
  const start = "/v1/study/sets/:setId/courses/:courseId/sessions";
  const root = "/v1/study/sets/:setId/lesson-sessions/:sessionId";
  const guard: MiddlewareHandler<StudyEnv> = async (c, next) => {
    // The nested teaching API owns its own exact method/body contract.
    if (/^\/v1\/study\/sets\/[^/]+\/lesson-sessions\/[^/]+\/teaching-turns(?:\/[0-9a-f-]{36}(?:\/(?:cancel|retry|apply))?)?$/i.test(c.req.path)) {
      await next(); return;
    }
    const writes = c.req.path.endsWith("/sessions") || c.req.path.endsWith("/actions");
    if (c.req.method !== (writes ? "POST" : "GET")) return c.json({ error: { code: "method_not_allowed", message: "请求方法不支持。" } }, 405);
    if (Object.keys(c.req.query()).length) throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    await next();
  };
  app.use(start, guard); app.use(root, guard); app.use(root + "/*", guard);
  const ids = (c: Context<StudyEnv>) => [c.get("userId"), uuid.parse(c.req.param("setId")), uuid.parse(c.req.param("sessionId"))] as const;
  app.post(start, async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    const result = await service.start(c.get("userId"), uuid.parse(c.req.param("setId")), uuid.parse(c.req.param("courseId")), await readJson(c, 1024));
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get(root, async (c) => c.json({ session: await service.get(...ids(c)) }));
  app.post(root + "/actions", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    return c.json(await service.act(...ids(c), await readJson(c, 65536)));
  });
  app.get(root + "/actions/:clientRequestId", async (c) => c.json(await service.operation(...ids(c), uuid.parse(c.req.param("clientRequestId")))));
  app.get(root + "/record", async (c) => c.json({ record: await service.record(...ids(c)) }));
}
