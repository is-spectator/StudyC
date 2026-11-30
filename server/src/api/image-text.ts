import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import type { Db } from "../db/db.js";
import type { SharedRateLimiter } from "../runtime/rate-limit.js";
import { requireVisibleSet } from "../services/set-visibility.js";
import { StudyInputError } from "../services/study-data.js";
import {
  IMAGE_MAX_BYTES,
  inspectImage,
  validateImageText,
  type ImageRecognizer,
} from "../services/image-text.js";

export function registerImageTextRoutes(
  app: Hono<{ Variables: { userId: string } }>,
  db: Db,
  limits: SharedRateLimiter,
  recognize: ImageRecognizer,
) {
  const path = "/v1/study/sets/:setId/image-text";
  app.post(
    path,
    bodyLimit({
      maxSize: IMAGE_MAX_BYTES + 65536,
      onError: (c) =>
        c.json(
          {
            error: {
              code: "payload_too_large",
              message: "图片不能超过 8 MiB。",
            },
          },
          413,
        ),
    }),
    async (c) => {
      const user = c.get("userId"),
        set = z.uuid().parse(c.req.param("setId")).toLowerCase();
      await db.tx((q) => requireVisibleSet(q, user, set), user);
      if (
        !/^multipart\/form-data(?:;|$)/i.test(
          c.req.header("content-type") ?? "",
        )
      )
        throw new StudyInputError("请用文件上传方式提交一张 JPG 或 PNG 图片。");
      const form = await c.req.formData();
      if (
        [...form.keys()].some((key) => key !== "file") ||
        form.getAll("file").length !== 1
      )
        throw new StudyInputError("每次请上传一张 JPG 或 PNG 图片。");
      const file = form.get("file");
      if (!(file instanceof File))
        throw new StudyInputError("请选择一张 JPG 或 PNG 图片。");
      const bytes = new Uint8Array(await file.arrayBuffer());
      inspectImage(bytes);
      await limits.consume("write", user, 20);
      const result = validateImageText(
        await recognize(bytes, c.req.raw.signal),
      );
      await db.tx((q) => requireVisibleSet(q, user, set), user);
      return c.json(result);
    },
  );
}
