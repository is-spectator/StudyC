import type { Context, Hono, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import type { StudyEnv } from "./auth.js";
import { GenerationError } from "../generation/types.js";
import { CourseService } from "../services/courses.js";
import { readJson } from "./study.js";

export function registerCourseRoutes(app: Hono<StudyEnv>, db: Db, limits: SharedRateLimiter) {
  const service = new CourseService(db), root = "/v1/study/sets/:setId/courses", uuid = z.uuid();
  const guard: MiddlewareHandler<StudyEnv> = async (c, next) => {
    const collection = /^\/v1\/study\/sets\/[^/]+\/courses$/.test(c.req.path);
    const confirm = /^\/v1\/study\/sets\/[^/]+\/courses\/[^/]+\/confirm$/.test(c.req.path);
    const lessonStart = /^\/v1\/study\/sets\/[^/]+\/courses\/[^/]+\/sessions$/.test(c.req.path);
    if (!(collection ? ["GET", "POST"] : confirm || lessonStart ? ["POST"] : ["GET"]).includes(c.req.method)) {
      return c.json({ error: { code: "method_not_allowed", message: "请求方法不支持。" } }, 405);
    }
    if (Object.keys(c.req.query()).length) throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    await next();
  };
  app.use(root, guard);
  app.use(root + "/*", guard);
  const ids = (c: Context<StudyEnv>) => [c.get("userId"), uuid.parse(c.req.param("setId"))] as const;
  app.get(root, async (c) => c.json(await service.list(...ids(c))));
  app.post(root, async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    const result = await service.create(...ids(c), await readJson(c, 16384));
    return c.json(result, result.replayed ? 200 : 201);
  });
  app.get(root + "/:courseId", async (c) => c.json({ course: await service.get(...ids(c), uuid.parse(c.req.param("courseId"))) }));
  app.post(root + "/:courseId/confirm", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    return c.json(await service.confirm(...ids(c), uuid.parse(c.req.param("courseId")), await readJson(c, 1024)));
  });
  app.get(root + "/:courseId/versions/:version/steps/:stepId", async (c) => {
    const version = z.string().regex(/^[1-9]\d{0,9}$/).transform(Number).pipe(z.number().int().max(2147483647)).parse(c.req.param("version"));
    return c.json({ step: await service.step(...ids(c), uuid.parse(c.req.param("courseId")), version, z.string().parse(c.req.param("stepId"))) });
  });
}
