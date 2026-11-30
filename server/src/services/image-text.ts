import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DomainError } from "./errors.js";
import { StudyError, StudyInputError } from "./study-data.js";

export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const IMAGE_MAX_PIXELS = 24_000_000;
const TEXT_MAX_BYTES = 1024 * 1024;
export type ImageText = { text: string; confidence: number };
export type ImageRecognizer = (
  bytes: Uint8Array,
  signal?: AbortSignal,
) => Promise<ImageText>;
export class ImageRecognitionError extends Error {
  readonly code = "image_recognition_unavailable";
}

/** Inspect actual container dimensions before allowing the decoder to allocate pixels. */
export function inspectImage(bytes: Uint8Array): {
  width: number;
  height: number;
  mime: string;
} {
  if (bytes.length > IMAGE_MAX_BYTES)
    throw new StudyError("payload_too_large", "图片不能超过 8 MiB。");
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0,
    height = 0,
    mime = "";
  if (
    b.length >= 33 &&
    b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    b.readUInt32BE(8) === 13 &&
    b.toString("ascii", 12, 16) === "IHDR"
  ) {
    width = b.readUInt32BE(16);
    height = b.readUInt32BE(20);
    mime = "image/png";
  } else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let offset = 2;
    while (offset + 3 < b.length) {
      if (b[offset++] !== 0xff) break;
      while (b[offset] === 0xff) offset++;
      const marker = b[offset++];
      if (
        marker === undefined ||
        marker === 0xda ||
        marker === 0xd9 ||
        offset + 2 > b.length
      )
        break;
      const size = b.readUInt16BE(offset);
      if (size < 2 || offset + size > b.length) break;
      if (
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker) &&
        size >= 8
      ) {
        height = b.readUInt16BE(offset + 3);
        width = b.readUInt16BE(offset + 5);
        mime = "image/jpeg";
        break;
      }
      offset += size;
    }
  }
  if (!width || !height)
    throw new StudyInputError(
      "图片内容不是有效的 JPG 或 PNG，请重新导出后上传。",
    );
  if (width > 12_000 || height > 12_000 || width * height > IMAGE_MAX_PIXELS)
    throw new StudyError(
      "payload_too_large",
      "图片分辨率过大，请缩小到 2400 万像素以内，最长边不超过 12000 像素。",
    );
  return { width, height, mime };
}

export function validateImageText(value: unknown): ImageText {
  const data = value as Partial<ImageText> | null;
  if (
    !data ||
    typeof data.text !== "string" ||
    !Number.isFinite(data.confidence) ||
    data.confidence! < 0 ||
    data.confidence! > 100
  )
    throw new ImageRecognitionError("图片识别暂时不可用，请稍后再试。");
  const text = data.text
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, "")
    .trim();
  if (!/[\p{L}\p{N}]/u.test(text))
    throw new StudyInputError(
      "没有识别到可学习的文字，请上传清晰的文字图片，或改用粘贴文字。",
    );
  if (Buffer.byteLength(text, "utf8") > TEXT_MAX_BYTES)
    throw new StudyError(
      "payload_too_large",
      "图片里的文字过多，请分成几张图片上传。",
    );
  return { text, confidence: Math.round(data.confidence!) };
}

/** Dedicated process makes timeout/cancellation terminate OCR and its WASM worker. */
export function createImageRecognizer(
  options: { timeoutMs?: number } = {},
): ImageRecognizer {
  let active = false;
  return async (bytes, signal) => {
    inspectImage(bytes);
    if (signal?.aborted) throw new ImageRecognitionError("图片识别已取消。");
    if (active)
      throw new DomainError("rate_limited", "正在识别另一张图片，请稍后重试。");
    active = true;
    let modelDirectory: string | undefined;
    try {
      modelDirectory = await mkdtemp(join(tmpdir(), "studyc-ocr-models-"));
      return await new Promise<ImageText>((resolve, reject) => {
        const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
        const child = spawn(
          process.execPath,
          [
            ...(ext === ".ts" ? ["--import", import.meta.resolve("tsx")] : []),
            fileURLToPath(
              new URL(`./image-text-process${ext}`, import.meta.url),
            ),
            modelDirectory!,
          ],
          { stdio: ["pipe", "pipe", "ignore"] },
        );
        let settled = false,
          total = 0;
        let failure: ImageRecognitionError | null = null;
        const chunks: Buffer[] = [];
        const fail = (message: string) => {
          if (settled || failure) return;
          failure = new ImageRecognitionError(message);
          clean();
          child.kill("SIGKILL");
        };
        const abort = () => fail("图片识别已取消。");
        const timer = setTimeout(
          () => fail("图片识别超时，请换一张更清晰或更小的图片后重试。"),
          options.timeoutMs ?? 45_000,
        );
        const clean = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
        };
        signal?.addEventListener("abort", abort, { once: true });
        child.on("error", () => {
          clean();
          fail("图片识别服务暂时不可用，请稍后重试。");
        });
        child.stdin.on("error", () => {
          /* Process close reports failure. */
        });
        child.stdout.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > TEXT_MAX_BYTES * 2)
            fail("图片里的文字过多，请分成几张图片上传。");
          else chunks.push(chunk);
        });
        child.on("close", (code) => {
          clean();
          if (settled) return;
          settled = true;
          if (failure) {
            reject(failure);
            return;
          }
          if (code === 2) {
            reject(
              new ImageRecognitionError("图片识别服务暂时不可用，请稍后重试。"),
            );
            return;
          }
          if (code !== 0) {
            reject(
              new StudyInputError(
                "图片无法读取，请换一张清晰的 JPG 或 PNG 图片。",
              ),
            );
            return;
          }
          try {
            resolve(
              validateImageText(
                JSON.parse(Buffer.concat(chunks).toString("utf8")),
              ),
            );
          } catch (error) {
            reject(
              error instanceof SyntaxError
                ? new ImageRecognitionError("图片识别结果无法读取，请重试。")
                : error,
            );
          }
        });
        if (signal?.aborted) abort();
        else child.stdin.end(bytes);
      });
    } finally {
      try {
        if (modelDirectory)
          await rm(modelDirectory, { recursive: true, force: true });
      } finally {
        active = false;
      }
    }
  };
}

export const recognizeImage = createImageRecognizer();
