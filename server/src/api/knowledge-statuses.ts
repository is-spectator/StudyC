import type { Hono } from "hono";
import type { Db } from "../db/db.js";
import type { StudyEnv } from "./auth.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { KnowledgeStatusesService } from "../services/knowledge-statuses.js";
import { GenerationError } from "../generation/types.js";

export function registerKnowledgeStatusRoutes(app: Hono<StudyEnv>, db: Db, _limits: SharedRateLimiter) {
  const service = new KnowledgeStatusesService(db);
  const path = "/v1/study/knowledge-statuses";
  app.use(path, async (c, next) => {
    if (c.req.method !== "GET") {
      c.header("Allow", "GET");
      return c.json({ error: { code: "method_not_allowed", message: "学习状态由学习证据确定，不能手动修改。" } }, 405);
    }
    if (Object.keys(c.req.query()).length) throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    await next();
  });
  app.get(path, async c => c.json(await service.list(c.get("userId"))));
}
