import pg from "pg";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { openDb } from "../src/db/db.js";
import { migrate } from "../src/db/migrations.js";
import { sharedIdentity } from "../test/database.js";
import {
  createStudySet,
  createTextMaterial,
} from "../src/services/study-data.js";
const execute = promisify(execFile),
  source = new URL(process.env.TEST_DATABASE_URL ?? "");
assert(/_test$/.test(source.pathname));
assert(source.hostname === "127.0.0.1");
const ca = process.env.PG_CA_FILE!;
assert(ca?.startsWith("/"));
const ssl = { ca: readFileSync(ca, "utf8"), rejectUnauthorized: true as const };
const name =
    "studyc_index_acceptance_" + randomUUID().replaceAll("-", "") + "_test",
  admin = new pg.Client({ connectionString: source.toString(), ssl });
await admin.connect();
await admin.query(`CREATE DATABASE "${name}"`);
const target = new URL(source);
target.pathname = "/" + name;
target.password = "unused-local-trust-fixture";
const dir = await mkdtemp(join(tmpdir(), "studyc-index-cli-"));
const dbOptions = { ssl, migrations: "none" as const };
let db: Awaited<ReturnType<typeof openDb>> | undefined;
try {
  db = await openDb(target.toString(), dbOptions);
  await sharedIdentity(db);
  await migrate(db);
  const user = (
      await db.query<{ id: string }>(
        "INSERT INTO users(id) VALUES(DEFAULT) RETURNING id",
      )
    )[0]!.id,
    set = (
      await createStudySet(db, user, {
        clientRequestId: randomUUID(),
        title: "CLI acceptance",
      })
    ).studySet.id;
  await createTextMaterial(db, user, set, {
    clientRequestId: randomUUID(),
    title: "原文",
    body: "蒸发由太阳辐射驱动。🧑🏽‍🔬城市路面会改变雨水下渗和径流。",
  });
  await db.close();
  db = undefined;
  const secrets = join(dir, "server.json"),
    files = join(dir, "files");
  await mkdir(files, { mode: 0o700 });
  await writeFile(
    secrets,
    JSON.stringify({
      DATABASE_URL: target.toString(),
      RATE_LIMIT_SECRET: randomBytes(48).toString("base64url"),
    }),
    { mode: 0o600 },
  );
  const env = {
    ...process.env,
    STUDYC_SECRETS_FILE: secrets,
    PG_CA_FILE: ca,
    STUDYC_FILE_ROOT: files,
    RELEASE_ID: "sl012-cli-acceptance",
    STUDYC_AI_ENABLED: "true",
    STUDYC_AI_SECRETS_FILE: "/deliberately-missing-model-key",
    STUDYC_LETTA_ENABLED: "true",
    STUDYC_LETTA_MANAGER_SECRETS_FILE: "/deliberately-missing-manager-key",
  };
  const run = async () => {
    const r = await execute(
      process.execPath,
      [resolve("server/dist/main.js"), "index-materials"],
      { env, timeout: 30000, maxBuffer: 16384 },
    );
    return r.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((x) => x.event === "material_indexes_built");
  };
  const first = await run(),
    second = await run();
  assert.deepEqual(first, {
    event: "material_indexes_built",
    indexed: 1,
    failed: 0,
    pending: 0,
  });
  assert.deepEqual(second, {
    event: "material_indexes_built",
    indexed: 0,
    failed: 0,
    pending: 0,
  });
  db = await openDb(target.toString(), dbOptions);
  assert.equal(
    (
      await db.query<{ status: string }>(
        "SELECT status FROM study_material_indexes",
      )
    )[0]!.status,
    "ready",
  );
  assert.equal((await db.query("SELECT id FROM study_ai_calls")).length, 0);
  const report = {
    passed: true,
    postgresqlCli: true,
    first,
    second,
    modelCalls: 0,
    missingModelAndManagerSecretsNotRead: true,
  };
  await writeFile(
    resolve("docs/slim/evidence/sl-012-cli.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} finally {
  await db?.close();
  await admin.query(`DROP DATABASE "${name}"`);
  await admin.end();
  await rm(dir, { recursive: true, force: true });
}
