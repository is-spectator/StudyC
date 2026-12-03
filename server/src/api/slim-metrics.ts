import type { Hono } from "hono";
import type { StudyEnv } from "./auth.js";
import type { Db } from "../db/db.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { recordSlimEvent } from "../services/slim-metrics.js";
import { readJson } from "./study.js";
export function registerSlimMetricRoutes(
  app: Hono<StudyEnv>,
  db: Db,
  limits: SharedRateLimiter,
) {
  app.post("/v1/study/learning-events", async (c) => {
    await limits.consume("telemetry", c.get("userId"), 120);
    return c.json(
      await recordSlimEvent(db, c.get("userId"), await readJson(c, 1024)),
    );
  });
}
