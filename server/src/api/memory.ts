import type { Hono } from "hono";
import type { StudyEnv } from "./auth.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import type { MemoryController } from "../letta/memory.js";
import { GenerationError } from "../generation/types.js";
import { readJson } from "./study.js";
export function registerMemoryRoutes(
  app: Hono<StudyEnv>,
  memory: MemoryController | undefined,
  limits: SharedRateLimiter,
) {
  const base = "/v1/study/learning-memory";
  app.use(base + "*", async (c, next) => {
    if (Object.keys(c.req.query()).length)
      throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    if (
      (c.req.path === base && c.req.method !== "GET") ||
      (c.req.path !== base && c.req.method !== "POST")
    )
      return c.json(
        { error: { code: "method_not_allowed", message: "请求方法不支持。" } },
        405,
      );
    await next();
  });
  const required = () => {
    if (!memory)
      throw new GenerationError("service_unavailable", "学习记忆尚未启用。");
    return memory;
  };
  app.get(base, async (c) =>
    c.json({
      memory: memory
        ? await memory.status(c.get("userId"))
        : { enabled: false },
    }),
  );
  app.post(base + "/candidates/:id", async (c) => {
    await limits.consume("write", c.get("userId"), 60);
    return c.json(
      await required().decide(
        c.get("userId"),
        c.req.param("id")!,
        await readJson(c, 1024),
      ),
    );
  });
  app.post(base + "/reset", async (c) => {
    await limits.consume("write", c.get("userId"), 12);
    const result = await required().reset(
      c.get("userId"),
      await readJson(c, 1024),
    );
    return c.json({ memory: result }, result.state === "ready" ? 200 : 202);
  });
}
