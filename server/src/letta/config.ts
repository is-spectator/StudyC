import {
  BAILIAN_BASE_URL,
  DEFAULT_BAILIAN_MODEL,
  validateProviderConfig,
} from "../generation/provider.js";
import type { LettaGenerationProviderConfig } from "../generation/types.js";
/** Explicit new routing identity. Historical direct requests are never rewritten. */
export function lettaProviderConfig(
  protocolVersion: LettaGenerationProviderConfig["protocolVersion"] = "letta-scoped-passages-v2",
): LettaGenerationProviderConfig {
  const config: LettaGenerationProviderConfig = {
    schemaVersion: 3,
    execution: "letta",
    protocolVersion,
    provider: "bailian",
    baseUrl: BAILIAN_BASE_URL,
    region: "cn-beijing",
    enableThinking: false,
    model: DEFAULT_BAILIAN_MODEL,
    outputMode: "strict",
    providerOnly: [],
    maxOutputTokens: 4096,
    timeoutMs: 90000,
    sdkVersion: "0.8.90",
    appVersion: "0.34.77",
    maxModelCalls: 6,
    maxToolCalls: 4,
    modelTimeoutMs: 45000,
    toolTimeoutMs: 5000,
    cancelTimeoutMs: 10000,
  };
  validateProviderConfig(config);
  return config;
}
