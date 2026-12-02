import type { TokenUsage } from './index.js';

// Only provider-reported cumulative totals are accepted. Missing telemetry is
// unknown, never an inferred zero; cached and reasoning tokens are subtotals.
export function normalizeTokenUsage(value: unknown): TokenUsage | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  const { totalTokens, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens } = source;
  if (!count(totalTokens) || !count(inputTokens) || !count(cachedInputTokens) || !count(outputTokens) || !count(reasoningOutputTokens)) return null;
  if (source.cacheWriteInputTokens != null && !count(source.cacheWriteInputTokens)) return null;
  return { totalTokens, inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, cacheWriteInputTokens: source.cacheWriteInputTokens == null ? null : source.cacheWriteInputTokens as number };
}
