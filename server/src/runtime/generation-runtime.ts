import {withChapterPlans} from '../generation/chapter-plans.js';
import { MemoryController } from "../letta/memory.js";
import { FileResetJournal } from "../letta/reset-journal.js";
import type { Db } from "../db/db.js";
import type {
  GenerationPolicy,
  GenerationProvider,
} from "../generation/types.js";
import { GenerationStore } from "../generation/store.js";
import {
  GenerationCallLedger,
  meterDirectProvider,
} from "../generation/call-ledger.js";
import { createGenerationProviderRegistry } from "../generation/registry.js";
import {
  credentialFromPrivateFile,
  generationProviderConfig,
} from "./generation-config.js";
import { runtimeManagerFromEnv } from "../letta/runtime-manager-client.js";
import { lettaProviderConfig } from "../letta/config.js";
import { createLettaGenerationProvider } from "../letta/executor.js";
import {
  LettaInferenceGateway,
  startLettaInferenceGateway,
} from "../letta/inference-gateway.js";
function enabled(value: string | undefined) {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw Error("Invalid Letta runtime switch");
}
export async function startConfiguredLettaGateway(
  db: Db,
  ledger: GenerationCallLedger,
  env: NodeJS.ProcessEnv = process.env,
) {
  const config = generationProviderConfig(env);
  if (
    !enabled(env.STUDYC_LETTA_ENABLED) ||
    env.STUDYC_AI_ENABLED !== "true" ||
    config.provider !== "bailian"
  )
    throw Error("Explicit Bailian Letta configuration required");
  const port = Number(env.STUDYC_LETTA_INFERENCE_PORT ?? "18981");
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error("Invalid Letta inference port");
  return startLettaInferenceGateway(
    new LettaInferenceGateway(
      db,
      ledger,
      credentialFromPrivateFile(
        env.STUDYC_AI_SECRETS_FILE,
        "DASHSCOPE_API_KEY",
      ),
    ),
    { port },
  );
}
/** QA and teaching use distinct persisted Letta protocol identities. The
 * teaching switch admits new requests; historical adapters remain available
 * for existing work and reconciliation under the shared queue and budget. */
export async function createGenerationRuntime(
  db: Db,
  primary: GenerationProvider | null,
  policy: GenerationPolicy,
  ledger: GenerationCallLedger,
  env: NodeJS.ProcessEnv = process.env,
  options: { excerptSources?: boolean; startGateway?: boolean } = {},
) {
  if(env.STUDYC_CHAT_EXECUTION!==undefined&&!['direct','letta'].includes(env.STUDYC_CHAT_EXECUTION))throw Error('Invalid chat execution switch');
  const pauseNew=enabled(env.STUDYC_NEW_GENERATIONS_PAUSED),pauseWorker=enabled(env.STUDYC_WORKER_PAUSED);
  if(pauseWorker&&!pauseNew)throw Error('Pausing the worker requires pausing new generations first');
  const manager = runtimeManagerFromEnv(env),
    embedded = enabled(env.STUDYC_LETTA_GATEWAY_EMBEDDED);
  const teachingEnabled = enabled(env.STUDYC_TEACHING_ENABLED);
  if (teachingEnabled && !manager)
    throw Error("Teaching requires an explicitly configured Letta runtime");
  if (manager && (!primary || primary.config.provider !== "bailian"))
    throw Error("Letta requires an explicitly configured Bailian adapter");
  if (embedded && !manager)
    throw Error("Embedded Letta gateway requires Letta enabled");
  const retrieval = enabled(env.STUDYC_RETRIEVAL_ENABLED);
  if (
    retrieval &&
    (!primary ||
      primary.config.provider !== "bailian" ||
      !["grounded-passages-v1", "grounded-passages-v2"].includes(
        primary.config.protocolVersion,
      ))
  )
    throw Error(
      "Retrieval requires an explicitly configured grounded Bailian adapter",
    );
  const chapterPlans=enabled(env.STUDYC_CHAPTER_PLANS_ENABLED);
  if(chapterPlans&&(!primary||primary.config.provider!=='bailian'||!['grounded-passages-v1','grounded-passages-v2'].includes(primary.config.protocolVersion)))throw Error('Chapter plans require explicit grounded Bailian configuration');
  const store = new GenerationStore(db, policy, primary?.config ?? null, {
    excerptSources: options.excerptSources,
    retrieval,chapterPlans,acceptNew:!pauseNew,claimPaused:pauseWorker,chatDisabled:env.STUDYC_LETTA_ENABLED==='false'&&env.STUDYC_CHAT_EXECUTION!=='direct',
    ...(manager
      ? {
          chatProviderConfig: lettaProviderConfig(
            retrieval ? "letta-retrieval-v3" : "letta-scoped-passages-v2",
          ),
          ...(teachingEnabled
            ? { lessonProviderConfig: lettaProviderConfig("letta-teaching-v1") }
            : {}),
        }
      : {}),
  });
  const direct = primary ? withChapterPlans(db,primary,ledger) : null;
  const provider = manager
    ? createGenerationProviderRegistry(direct!, [
        createLettaGenerationProvider({ db, store, manager }),
        createLettaGenerationProvider({
          db,
          store,
          manager,
          config: lettaProviderConfig("letta-retrieval-v3"),
        }),
        createLettaGenerationProvider({
          db,
          store,
          manager,
          config: lettaProviderConfig("letta-scoped-passages-v1"),
        }),
        createLettaGenerationProvider({
          db,
          store,
          manager,
          config: lettaProviderConfig("letta-teaching-v1"),
        }),
      ])
    : direct;
  enabled(env.STUDYC_PLAN_PERSONALIZATION);
  const memoryEnabled = enabled(env.STUDYC_MEMORY_ENABLED);
  if (env.STUDYC_PLAN_PERSONALIZATION === "true" && !memoryEnabled)
    throw Error("Personalized plans require controlled memory");
  if (memoryEnabled && !manager)
    throw Error("Controlled memory requires Letta enabled");
  const memory = memoryEnabled
    ? new MemoryController(
        db,
        store,
        manager!,
        new FileResetJournal(env.STUDYC_MEMORY_JOURNAL_DIR ?? ""),
      )
    : undefined;
  const gateway =
    embedded && options.startGateway !== false
      ? await startConfiguredLettaGateway(db, ledger, env)
      : undefined;
  if (memory && options.startGateway !== false) {
    try {
      await memory.replayJournal();
    } catch (error) {
      await gateway?.close();
      throw error;
    }
  }
  const memoryTimer =
    memory && options.startGateway !== false
      ? setInterval(() => {
          void memory.tick().catch(() => {});
        }, 3000)
      : undefined;
  memoryTimer?.unref();
  return {
    store,
    memory,
    teachingEnabled,
    planPersonalizationEnabled:
      memoryEnabled && env.STUDYC_PLAN_PERSONALIZATION !== "false",
    provider,
    async close() {
      clearInterval(memoryTimer);
      await memory?.close();
      await gateway?.close();
    },
  };
}
