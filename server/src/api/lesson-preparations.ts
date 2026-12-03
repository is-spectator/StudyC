import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import type { StudyEnv } from "./auth.js";
import { GenerationError } from "../generation/types.js";
import { LessonPreparationService } from "../services/lesson-preparations.js";
import { readJson } from "./study.js";

/** A reviewed diagnostic is available before a formal course is published. */
export function registerLessonPreparationRoutes(app: Hono<StudyEnv>, db: Db, limits: SharedRateLimiter) {
  const service = new LessonPreparationService(db), uuid = z.uuid();
  const root = "/v1/study/sets/:setId/lesson-preparations";
  const guard: MiddlewareHandler<StudyEnv> = async (c, next) => {
    const tail = c.req.path.split("/lesson-preparations")[1] ?? "";
    const methods = tail === "" ? ["GET", "POST"] : /\/(?:diagnostic|build)$/.test(tail) ? ["POST"] : ["GET"];
    if (!methods.includes(c.req.method)) return c.json({ error: { code: "method_not_allowed", message: "请求方法不支持。" } }, 405);
    if (Object.keys(c.req.query()).length) throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    await next();
  };
  app.use(root, guard); app.use(root + "/*", guard);
  const scope = (c: Context<StudyEnv>) => [c.get("userId"), uuid.parse(c.req.param("setId"))] as const;
  app.get(root, async (c) => c.json(await service.list(...scope(c))));
  app.post(root, async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    const result = await service.create(...scope(c), await readJson(c, 1024));
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get(root + "/:preparationId", async (c) => c.json({ preparation: await service.get(...scope(c), uuid.parse(c.req.param("preparationId"))) }));
  app.post(root + "/:preparationId/diagnostic", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    return c.json(await service.startDiagnostic(...scope(c), uuid.parse(c.req.param("preparationId")), await readJson(c, 1024)));
  });
  app.post(root + "/:preparationId/build", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    return c.json(await service.build(...scope(c), uuid.parse(c.req.param("preparationId")), await readJson(c, 1024)));
  });
}
