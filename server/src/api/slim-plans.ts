import type { Hono, Context } from "hono";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { GenerationStore } from "../generation/store.js";
import { GenerationError } from "../generation/types.js";
import type { StudyEnv } from "./auth.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { SlimPlanService } from "../services/slim-plans.js";
import { readJson } from "./study.js";
export function registerSlimPlanRoutes(
  app: Hono<StudyEnv>,
  db: Db,
  store: GenerationStore | undefined,
  limits: SharedRateLimiter,
  options: { personalization?: boolean } = {},
) {
  const service = store ? new SlimPlanService(db, store, options) : null,
    root = "/v1/study/sets/:setId/slim-plans",
    uuid = z.uuid();
  const api = () => {
    if (!service)
      throw new GenerationError(
        "service_unavailable",
        "计划生成服务暂时不可用。",
      );
    return service;
  };
  const ids = (c: Context<StudyEnv>) => {
    if (Object.keys(c.req.query()).length)
      throw new GenerationError("invalid_input", "这个请求不接受查询参数。");
    return [c.get("userId"), uuid.parse(c.req.param("setId"))] as const;
  };
  app.get(root + "/defaults", async (c) =>
    c.json(await api().defaults(...ids(c))),
  );
  app.get(root, async (c) => c.json(await api().list(...ids(c))));
  app.post(root, async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    const result = await api().create(...ids(c), await readJson(c, 16384));
    return c.json(result, result.replayed ? 200 : 202);
  });
  app.get(root + "/:jobId", async (c) =>
    c.json({
      build: await api().get(...ids(c), uuid.parse(c.req.param("jobId"))),
    }),
  );
  app.post(root + "/:jobId/save", async (c) => {
    await limits.consume("write", c.get("userId"), 120);
    z.object({})
      .strict()
      .parse(await readJson(c, 256));
    return c.json(
      await api().save(...ids(c), uuid.parse(c.req.param("jobId"))),
    );
  });
}
