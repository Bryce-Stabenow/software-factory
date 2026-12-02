import type { AgentRun, TokenUsage } from '../../../packages/contracts/src/index';
import { normalizeTokenUsage } from '../../../packages/contracts/src/token-usage';

export function runTokenUsage(run: AgentRun): TokenUsage | null {
  try { return run.token_usage_json ? normalizeTokenUsage(JSON.parse(run.token_usage_json)) : null; }
  catch { return null; }
}
export function stageTokenUsage(runs: AgentRun[]) {
  const stages = new Map<string, { stage: string; runs: number; reported: number; usage: TokenUsage }>();
  for (const run of runs.filter(run => !['validate', 'initialize'].includes(run.stage))) {
    let row = stages.get(run.stage);
    if (!row) {
      row = { stage: run.stage, runs: 0, reported: 0, usage: { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: null, outputTokens: 0, reasoningOutputTokens: 0 } };
      stages.set(run.stage, row);
    }
    row.runs++;
    const usage = runTokenUsage(run);
    if (!usage) continue;
    row.reported++;
    for (const field of ['totalTokens', 'inputTokens', 'cachedInputTokens', 'outputTokens', 'reasoningOutputTokens'] as const) row.usage[field] += usage[field];
    if (usage.cacheWriteInputTokens !== null) row.usage.cacheWriteInputTokens = (row.usage.cacheWriteInputTokens ?? 0) + usage.cacheWriteInputTokens;
  }
  return [...stages.values()];
}
