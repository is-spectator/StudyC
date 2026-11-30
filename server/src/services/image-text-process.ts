/** Private OCR child: image bytes arrive via stdin; no uploaded image is written to disk. */
import { createRequire } from "node:module";
import { copyFile } from "node:fs/promises";
import { dirname, join, isAbsolute } from "node:path";
import { createWorker, PSM, type Worker } from "tesseract.js";

const require = createRequire(import.meta.url);
let worker: Worker | undefined;
let initialized = false;
try {
  const modelDirectory = process.argv[2];
  if (!modelDirectory || !isAbsolute(modelDirectory))
    throw new Error("missing_model_directory");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of process.stdin) {
    const chunk = Buffer.from(part as Uint8Array);
    size += chunk.length;
    if (size > 8 * 1024 * 1024) throw new Error("image_too_large");
    chunks.push(chunk);
  }
  await Promise.all(
    ["chi_sim", "eng"].map(async (code) => {
      const source = join(
        dirname(require.resolve(`@tesseract.js-data/${code}/package.json`)),
        "4.0.0_best_int",
        `${code}.traineddata.gz`,
      );
      await copyFile(source, join(modelDirectory, `${code}.traineddata.gz`));
    }),
  );
  worker = await createWorker(["chi_sim", "eng"], 1, {
    langPath: modelDirectory,
    cacheMethod: "none",
    gzip: true,
    logger: () => {},
    errorHandler: () => {
      process.exit(initialized ? 1 : 2);
    },
  });
  await worker.setParameters({
    tessedit_pageseg_mode: PSM.AUTO,
    user_defined_dpi: "200",
  });
  initialized = true;
  const { data } = await worker.recognize(
    Buffer.concat(chunks),
    {},
    { text: true },
  );
  process.stdout.write(
    JSON.stringify({ text: data.text, confidence: data.confidence }),
  );
} catch {
  process.exitCode = initialized ? 1 : 2;
} finally {
  await worker?.terminate();
}
