import type { Hono } from "hono";
import type { Db } from "../db/db.js";
import type { StudyEnv } from "./auth.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { LearningProfileService } from "../services/learning-profile.js";
import { GenerationError } from "../generation/types.js";
import { readJson } from "./study.js";
export function registerLearningProfileRoutes(
  app: Hono<StudyEnv>,
  db: Db,
  limits: SharedRateLimiter,
) {
  const service = new LearningProfileService(db),
    path = "/v1/study/learning-profile";
  app.use(path, async (c, next) => {
    if (!["GET", "PATCH"].includes(c.req.method))
      return c.json(
        { error: { code: "method_not_allowed", message: "请求方法不支持。" } },
        405,
      );
    if (Object.keys(c.req.query()).length)
      throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    await next();
  });
  app.get(path, async (c) =>
    c.json({ profile: await service.get(c.get("userId")) }),
  );
  app.patch(path, async (c) => {
    await limits.consume("write", c.get("userId"), 60);
    return c.json({
      profile: await service.edit(c.get("userId"), await readJson(c, 8192)),
    });
  });
}
