import { sameProviderConfig, validateProviderConfig } from './provider.js';
import { NOT_SENT_USAGE, type GenerationProvider, type GenerationProviderConfig } from './types.js';

/** New jobs use primary.config. Saved jobs can only select an exact, explicitly
 * configured adapter; credentials remain in each provider's closure. */
export function createGenerationProviderRegistry(primary: GenerationProvider, historical: GenerationProvider[] = []): GenerationProvider {
  const providers = [primary, ...historical];
  for (const provider of providers) validateProviderConfig(provider.config);
  const resolve = (config: GenerationProviderConfig) => providers.find(provider => sameProviderConfig(provider.config, config));
  return Object.freeze({
    config: primary.config,
    async reconcile(){let count=0;for(const provider of providers)count+=await provider.reconcile?.()??0;return count},
    supports(config: GenerationProviderConfig) { return !!resolve(config); },
    async generate(claim, signal, progress) {
      const provider = resolve(claim.providerConfig);
      return provider ? provider.generate(claim, signal, progress)
        : { status: 'failed', result: null, errorCode: 'config_changed', usage: { ...NOT_SENT_USAGE } };
    },
  } satisfies GenerationProvider);
}
