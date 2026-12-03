import { describe, expect, it, vi } from 'vitest';
import { createGenerationProviderRegistry } from '../src/generation/registry.js';
import { generationProviderConfig } from '../src/runtime/generation-config.js';
import { NOT_SENT_USAGE, type ClaimedGeneration, type GenerationProvider } from '../src/generation/types.js';

const oldConfig = generationProviderConfig({}), nextConfig = generationProviderConfig({ STUDYC_AI_PROVIDER: 'bailian' });
const provider = (config: GenerationProvider['config']) => ({ config, generate: vi.fn<GenerationProvider['generate']>(async () => ({ status: 'failed', result: null, errorCode: 'fixture', usage: NOT_SENT_USAGE })) });
describe('saved execution routing', () => {
  it('routes historical jobs only through an explicitly loaded exact adapter', async () => {
    const next = provider(nextConfig), old = provider(oldConfig), registry = createGenerationProviderRegistry(next, [old]);
    expect(registry.config).toEqual(nextConfig);
    await registry.generate({ providerConfig: oldConfig } as ClaimedGeneration, new AbortController().signal);
    expect(old.generate).toHaveBeenCalledOnce(); expect(next.generate).not.toHaveBeenCalled();
  });
  it('never replays an unavailable old model through the current primary', async () => {
    const next = provider(nextConfig), registry = createGenerationProviderRegistry(next);
    expect(registry.supports!(oldConfig)).toBe(false);
    expect(await registry.generate({ providerConfig: oldConfig } as ClaimedGeneration, new AbortController().signal)).toMatchObject({ errorCode: 'config_changed', usage: { state: 'not_sent' } });
    expect(next.generate).not.toHaveBeenCalled();
  });
  it('treats a changed wire protocol as a different execution identity', () => {
    const next = provider(nextConfig), registry = createGenerationProviderRegistry(next);
    expect(registry.supports!({ ...nextConfig, protocolVersion: 'chat-completions-v1' } as GenerationProvider['config'])).toBe(false);
  });
});
