import { constants } from "node:fs";
import { open, mkdir, lstat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createHash } from "node:crypto";
import { z } from "zod";
export const resetRecord = z
  .object({
    schemaVersion: z.literal(1),
    id: z.uuid(),
    userId: z.uuid(),
    fromEpoch: z.number().int().positive(),
    toEpoch: z.number().int().positive(),
  })
  .strict()
  .refine((r) => r.toEpoch === r.fromEpoch + 1);
export type ResetRecord = z.infer<typeof resetRecord>;
export interface ResetJournal {
  append(record: ResetRecord): Promise<void>;
  read(): Promise<ResetRecord[]>;
}
/** Append+fsync precedes the business reset. Keep this journal outside DB snapshots;
 * recovery must merge the latest journal before exposing restored data. */
export class FileResetJournal implements ResetJournal {
  constructor(private directory: string) {
    if (!isAbsolute(directory))
      throw Error("Private absolute memory journal directory required");
  }
  async file() {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const s = await lstat(this.directory);
    if (!s.isDirectory() || s.isSymbolicLink() || s.mode & 0o077)
      throw Error("Private memory journal directory required");
    const f = await open(
      join(this.directory, "resets.jsonl"),
      constants.O_RDWR |
        constants.O_APPEND |
        constants.O_CREAT |
        constants.O_NOFOLLOW |
        constants.O_NONBLOCK,
      0o600,
    );
    const st = await f.stat();
    if (!st.isFile() || st.mode & 0o077 || st.size > 16 * 1024 * 1024) {
      await f.close();
      throw Error("Invalid memory reset journal");
    }
    return f;
  }
  async append(raw: ResetRecord) {
    const r = resetRecord.parse(raw),
      json = JSON.stringify(r),
      line =
        JSON.stringify({
          record: r,
          sha256: createHash("sha256").update(json).digest("hex"),
        }) + "\n",
      f = await this.file();
    try {
      const { bytesWritten } = await f.write(line);
      if (bytesWritten !== Buffer.byteLength(line))
        throw Error("Incomplete reset tombstone");
      await f.sync();
      const d = await open(this.directory, constants.O_RDONLY);
      try {
        await d.sync();
      } finally {
        await d.close();
      }
    } finally {
      await f.close();
    }
  }
  async read() {
    const f = await this.file();
    try {
      const text = await f.readFile("utf8");
      if (text && !text.endsWith("\n"))
        throw Error("Incomplete reset journal; refusing traffic");
      return text
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const x = JSON.parse(line),
            r = resetRecord.parse(x.record);
          if (
            Object.keys(x).sort().join(",") !== "record,sha256" ||
            createHash("sha256").update(JSON.stringify(r)).digest("hex") !==
              x.sha256
          )
            throw Error("Reset journal checksum mismatch");
          return r;
        });
    } finally {
      await f.close();
    }
  }
}
