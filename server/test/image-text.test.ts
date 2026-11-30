import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/api/app.js";
import type { Db } from "../src/db/db.js";
import { createStudySet } from "../src/services/study-data.js";
import {
  createImageRecognizer,
  inspectImage,
  validateImageText,
  IMAGE_MAX_BYTES,
} from "../src/services/image-text.js";
import { openTestDb } from "./database.js";

const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=",
  "base64",
);
const origin = "https://study.clyna.ai",
  csrf = "i".repeat(43);
function form(bytes: Uint8Array = png) {
  const data = new FormData();
  data.set(
    "file",
    new File([Buffer.from(bytes)], "笔记.png", { type: "image/png" }),
  );
  return data;
}

describe("image content and resource bounds", () => {
  it("checks container bytes and dimensions, rather than filename or MIME claims", () => {
    expect(inspectImage(png)).toEqual({
      width: 1,
      height: 1,
      mime: "image/png",
    });
    const jpeg = Buffer.from([
      255, 216, 255, 192, 0, 17, 8, 0, 40, 0, 80, 3, 1, 17, 0, 2, 17, 0, 3, 17,
      0, 255, 217,
    ]);
    expect(inspectImage(jpeg)).toEqual({
      width: 80,
      height: 40,
      mime: "image/jpeg",
    });
    for (const bad of [
      Buffer.from('<svg onload="alert(1)"/>'),
      Buffer.from("not a PNG"),
      png.subarray(0, 12),
      Buffer.from([255, 216, 255, 192, 0, 1]),
    ]) {
      expect(() => inspectImage(bad)).toThrow(/不是有效/);
    }
    const huge = Buffer.from(png);
    huge.writeUInt32BE(12_000, 16);
    huge.writeUInt32BE(12_000, 20);
    expect(() => inspectImage(huge)).toThrow(/分辨率/);
    expect(() => inspectImage(new Uint8Array(IMAGE_MAX_BYTES + 1))).toThrow(
      /8 MiB/,
    );
  });
  it("does not invent text for blank images and bounds the extracted result", () => {
    expect(
      validateImageText({
        text: " \u0000水 循 环\nWater cycle ",
        confidence: 82.8,
      }),
    ).toEqual({ text: "水循环\nWater cycle", confidence: 83 });
    expect(() => validateImageText({ text: " \n -- ", confidence: 0 })).toThrow(
      /没有识别/,
    );
    expect(() =>
      validateImageText({ text: "水".repeat(400_000), confidence: 100 }),
    ).toThrow(/文字过多/);
    for (const confidence of [NaN, -1, 101, "90"])
      expect(() => validateImageText({ text: "内容", confidence })).toThrow(
        /暂时不可用/,
      );
  });
  it("bounds concurrent processes and kills a timed out OCR child", async () => {
    const recognize = createImageRecognizer({ timeoutMs: 35 });
    const first = recognize(png);
    await expect(recognize(png)).rejects.toMatchObject({
      code: "rate_limited",
    });
    await expect(first).rejects.toThrow(/超时/);
    await expect(recognize(png)).rejects.toThrow(/超时/);
  });
  it("supports cancellation without starting a worker for an already cancelled request", async () => {
    const recognize = createImageRecognizer();
    const before = new AbortController();
    before.abort();
    await expect(recognize(png, before.signal)).rejects.toThrow(/已取消/);
    const during = new AbortController();
    const result = recognize(png, during.signal);
    during.abort();
    await expect(result).rejects.toThrow(/已取消/);
  });
  it("does not inherit a parent eval program into the OCR child", async () => {
    const original = [...process.execArgv];
    process.execArgv.push(
      "-e",
      'process.stdout.write(JSON.stringify({text:"inherited eval must never run",confidence:99}))',
    );
    try {
      await expect(
        createImageRecognizer({ timeoutMs: 3000 })(png),
      ).rejects.toThrow(/没有识别|图片无法读取|识别超时/);
    } finally {
      process.execArgv.splice(0, process.execArgv.length, ...original);
    }
  });
});

describe("authenticated image OCR preview API", () => {
  let db: Db, owner: string, other: string, setId: string;
  const recognize = vi.fn(async () => ({
    text: "水循环包括蒸发、凝结和降水。",
    confidence: 91,
  }));
  let app: ReturnType<typeof createApp>;
  const headers = (id = owner) => ({
    origin,
    cookie: `__Host-planplan-session=${id}`,
    "X-PlanPlan-Expected-User": id,
    "X-CSRF-Token": csrf,
  });
  const path = () => `/v1/study/sets/${setId}/image-text`;
  beforeAll(async () => {
    db = await openTestDb();
    [owner, other] = (
      await db.query<{ id: string }>(
        "INSERT INTO users VALUES (DEFAULT),(DEFAULT) RETURNING id",
      )
    ).map((row) => row.id) as [string, string];
    setId = (
      await createStudySet(db, owner, {
        clientRequestId: randomUUID(),
        title: "图片资料",
      })
    ).studySet.id;
    const sessionFetch: typeof fetch = async (_url, init) => {
      const id = new Headers(init?.headers).get("cookie")?.split("=")[1];
      return [owner, other].includes(id ?? "")
        ? Response.json({ userId: id, csrfToken: csrf })
        : new Response("{}", { status: 401 });
    };
    app = createApp(db, {
      releaseId: "image-test",
      rateLimitSecret: new TextEncoder().encode(
        "image-test-private-rate-limit-secret-123456",
      ),
      sessionFetch,
      imageRecognizer: recognize,
    });
  });
  afterAll(async () => db.close());
  it("returns editable OCR text without persisting a material or original image", async () => {
    const response = await app.request(path(), {
      method: "POST",
      headers: headers(),
      body: form(),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      text: "水循环包括蒸发、凝结和降水。",
      confidence: 91,
    });
    expect(
      await db.query("SELECT id FROM study_materials WHERE study_set_id=$1", [
        setId,
      ]),
    ).toEqual([]);
    expect(
      await db.query(
        "SELECT id FROM study_source_files WHERE study_set_id=$1",
        [setId],
      ),
    ).toEqual([]);
  });
  it("enforces session, CSRF, origin, owner and method before OCR", async () => {
    const count = recognize.mock.calls.length;
    expect(
      (await app.request(path(), { method: "POST", body: form() })).status,
    ).toBe(401);
    expect(
      (
        await app.request(path(), {
          method: "POST",
          headers: { ...headers(), "X-CSRF-Token": "wrong" },
          body: form(),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(path(), {
          method: "POST",
          headers: { ...headers(), origin: "https://evil.test" },
          body: form(),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request(path(), {
          method: "POST",
          headers: headers(other),
          body: form(),
        })
      ).status,
    ).toBe(404);
    expect(
      (await app.request(path(), { method: "GET", headers: headers() })).status,
    ).toBe(405);
    expect(recognize.mock.calls.length).toBe(count);
  });
  it("rejects invalid, oversized, duplicate and unexpected form fields before OCR", async () => {
    const count = recognize.mock.calls.length;
    expect(
      (
        await app.request(path(), {
          method: "POST",
          headers: headers(),
          body: form(Buffer.from("not an image")),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await app.request(path(), {
          method: "POST",
          headers: headers(),
          body: form(new Uint8Array(IMAGE_MAX_BYTES + 1)),
        })
      ).status,
    ).toBe(413);
    const duplicate = form();
    duplicate.append("file", new File([png], "second.png"));
    const extra = form();
    extra.set("userId", other);
    for (const body of [duplicate, extra, new FormData()])
      expect(
        (
          await app.request(path(), {
            method: "POST",
            headers: headers(),
            body,
          })
        ).status,
      ).toBe(400);
    expect(recognize.mock.calls.length).toBe(count);
  });
  it("keeps blank OCR results as a failure instead of a successful upload", async () => {
    recognize.mockResolvedValueOnce({ text: " ", confidence: 0 });
    const response = await app.request(path(), {
      method: "POST",
      headers: headers(),
      body: form(),
    });
    expect(response.status).toBe(400);
    expect((await response.json()).error.message).toContain("没有识别");
  });
  it("does not return text after its learning space disappears during recognition", async () => {
    recognize.mockImplementationOnce(async () => {
      await db.query("DELETE FROM study_sets WHERE id=$1", [setId]);
      return { text: "不应返回的识别内容", confidence: 90 };
    });
    expect(
      (
        await app.request(path(), {
          method: "POST",
          headers: headers(),
          body: form(),
        })
      ).status,
    ).toBe(404);
  });
});
