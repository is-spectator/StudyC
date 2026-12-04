import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openTestDb } from "./database.js";
import { createGenerationRuntime } from "../src/runtime/generation-runtime.js";
import { generationProviderConfig } from "../src/runtime/generation-config.js";
import {
  DEFAULT_GENERATION_POLICY,
  NOT_SENT_USAGE,
  type GenerationProvider,
} from "../src/generation/types.js";
import { GenerationCallLedger } from "../src/generation/call-ledger.js";
import { lettaProviderConfig } from "../src/letta/config.js";
const primary = (
  provider: "bailian" | "openrouter" = "bailian",
): GenerationProvider => ({
  config: generationProviderConfig({ STUDYC_AI_PROVIDER: provider }),
  generate: async () => ({
    status: "failed",
    result: null,
    errorCode: "not_invoked",
    usage: { ...NOT_SENT_USAGE },
  }),
});
describe("server-controlled Letta routing switch", () => {
  it("leaves disabled/readonly instances compatible and never accesses stale manager settings or Docker", async () => {
    const db = await openTestDb();
    try {
      for (const provider of [null, primary()]) {
        const runtime = await createGenerationRuntime(
          db,
          provider,
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          {
            STUDYC_LETTA_ENABLED: "false",
            STUDYC_LETTA_MANAGER_URL: "https://forged.test",
            STUDYC_LETTA_MANAGER_SECRETS_FILE: "/missing/secret",
          },
        );
        expect(runtime.store.usesLettaChat()).toBe(false);
        expect(!!runtime.provider).toBe(!!provider);
        await runtime.close();
      }
    } finally {
      await db.close();
    }
  });
  it("registers exact Letta chat and direct plan adapters without contacting a manager or starting a gateway during check", async () => {
    const db = await openTestDb(),
      dir = await mkdtemp(join(tmpdir(), "studyc-manager-config-")),
      file = join(dir, "key.json");
    await writeFile(
      file,
      JSON.stringify({
        MANAGER_AUTH_KEY: randomBytes(32).toString("base64url"),
      }),
      { mode: 0o600 },
    );
    const env = {
      STUDYC_LETTA_ENABLED: "true",
      STUDYC_LETTA_MANAGER_SECRETS_FILE: file,
      STUDYC_LETTA_GATEWAY_EMBEDDED: "true",
    };
    try {
      const direct = primary(),
        runtime = await createGenerationRuntime(
          db,
          direct,
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          env,
          { startGateway: false },
        );
      expect(runtime.store.usesLettaChat()).toBe(true);
      expect(runtime.provider!.config).toEqual(direct.config);
      expect(runtime.provider!.supports!(lettaProviderConfig())).toBe(true);
      expect(runtime.teachingEnabled).toBe(false);
      expect(runtime.provider!.supports!(lettaProviderConfig("letta-teaching-v1"))).toBe(true);
      expect(runtime.provider!.supports!(direct.config)).toBe(true);
      expect(
        runtime.provider!.supports!({
          ...lettaProviderConfig(),
          sdkVersion: "other",
        } as any),
      ).toBe(false);
      await runtime.close();
      await expect(
        createGenerationRuntime(
          db,
          primary("openrouter"),
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          env,
          { startGateway: false },
        ),
      ).rejects.toThrow("Bailian");
      await expect(
        createGenerationRuntime(
          db,
          null,
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          env,
          { startGateway: false },
        ),
      ).rejects.toThrow("Bailian");
    } finally {
      await db.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
  it("rejects invalid switch values and cannot start an embedded gateway while disabled", async () => {
    const db = await openTestDb();
    try {
      for (const env of [
        { STUDYC_TEACHING_ENABLED: "true" },
        { STUDYC_TEACHING_ENABLED: "true", STUDYC_LETTA_ENABLED: "false" },
      ]) {
        await expect(createGenerationRuntime(db, primary(), DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db), env)).rejects.toThrow("Teaching requires");
      }
      await expect(createGenerationRuntime(db, primary(), DEFAULT_GENERATION_POLICY,
        new GenerationCallLedger(db), { STUDYC_TEACHING_ENABLED: "yes" })).rejects.toThrow("switch");
      await expect(
        createGenerationRuntime(
          db,
          primary(),
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          { STUDYC_PLAN_PERSONALIZATION: "true" },
        ),
      ).rejects.toThrow("controlled memory");
      await expect(
        createGenerationRuntime(
          db,
          primary(),
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          { STUDYC_PLAN_PERSONALIZATION: "yes" },
        ),
      ).rejects.toThrow("switch");

      await expect(
        createGenerationRuntime(
          db,
          primary(),
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          { STUDYC_LETTA_ENABLED: "TRUE" },
        ),
      ).rejects.toThrow();
      await expect(
        createGenerationRuntime(
          db,
          primary(),
          DEFAULT_GENERATION_POLICY,
          new GenerationCallLedger(db),
          { STUDYC_LETTA_GATEWAY_EMBEDDED: "true" },
        ),
      ).rejects.toThrow("enabled");
    } finally {
      await db.close();
    }
  });
  it("admits new teaching only under the explicit switch without calling a manager or model", async () => {
    const db = await openTestDb(), dir = await mkdtemp(join(tmpdir(), "studyc-teaching-config-")),
      file = join(dir, "key.json");
    await writeFile(file, JSON.stringify({ MANAGER_AUTH_KEY: randomBytes(32).toString("base64url") }), { mode: 0o600 });
    try {
      const runtime = await createGenerationRuntime(db, primary(), DEFAULT_GENERATION_POLICY,
        new GenerationCallLedger(db), { STUDYC_LETTA_ENABLED: "true", STUDYC_TEACHING_ENABLED: "true",
          STUDYC_LETTA_MANAGER_SECRETS_FILE: file }, { startGateway: false });
      expect(runtime.teachingEnabled).toBe(true);
      expect(runtime.provider!.supports!(lettaProviderConfig("letta-teaching-v1"))).toBe(true);
      expect(runtime.provider!.supports!(lettaProviderConfig())).toBe(true);
      expect(await db.query("SELECT * FROM study_letta_runtimes")).toHaveLength(0);
      expect(await db.query("SELECT * FROM study_ai_calls")).toHaveLength(0);
      await runtime.close();
    } finally { await db.close(); await rm(dir, { recursive: true, force: true }); }
  });
});
