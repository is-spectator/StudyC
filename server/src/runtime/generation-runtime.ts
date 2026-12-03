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
/** Chat uses the explicit Letta identity under the server switch. Other kinds
 * retain the primary direct adapter until their own integration PR. */
export async function createGenerationRuntime(
  db: Db,
  primary: GenerationProvider | null,
  policy: GenerationPolicy,
  ledger: GenerationCallLedger,
  env: NodeJS.ProcessEnv = process.env,
  options: { excerptSources?: boolean; startGateway?: boolean } = {},
) {
  const manager = runtimeManagerFromEnv(env),
    embedded = enabled(env.STUDYC_LETTA_GATEWAY_EMBEDDED);
  if (manager && (!primary || primary.config.provider !== "bailian"))
    throw Error("Letta requires an explicitly configured Bailian adapter");
  if (embedded && !manager)
    throw Error("Embedded Letta gateway requires Letta enabled");
  const store = new GenerationStore(db, policy, primary?.config ?? null, {
    excerptSources: options.excerptSources,
    ...(manager ? { chatProviderConfig: lettaProviderConfig() } : {}),
  });
  const direct = primary ? meterDirectProvider(primary, ledger) : null;
  const provider = manager
    ? createGenerationProviderRegistry(direct!, [
        createLettaGenerationProvider({ db, store, manager }),
        createLettaGenerationProvider({
          db,
          store,
          manager,
          config: lettaProviderConfig("letta-scoped-passages-v1"),
        }),
      ])
    : direct;
  const gateway =
    embedded && options.startGateway !== false
      ? await startConfiguredLettaGateway(db, ledger, env)
      : undefined;
  return {
    store,
    provider,
    async close() {
      await gateway?.close();
    },
  };
}
