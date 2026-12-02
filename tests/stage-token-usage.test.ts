import { test } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { join } from 'node:path';
import { Store } from '../apps/factory-service/src/persistence/store.js';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { normalizeTokenUsage } from '../packages/contracts/src/token-usage.js';
import { runTokenUsage, stageTokenUsage } from '../apps/desktop/src/stage-token-usage.js';
import { setup, implemented, finding } from './helpers/build.js';
import type { AgentRun } from '../packages/contracts/src/index.js';

const usage = (totalTokens: number) => ({ totalTokens, inputTokens: totalTokens * .7, cachedInputTokens: totalTokens * .5, outputTokens: totalTokens * .3, reasoningOutputTokens: totalTokens * .1 });
test('usage normalization rejects invalid counters and preserves unknown usage', () => {
  for (const invalid of [null, {}, { ...usage(100), inputTokens: -1 }, { ...usage(100), cachedInputTokens: '50' }, { ...usage(100), outputTokens: Infinity }, { ...usage(100), totalTokens: Number.MAX_SAFE_INTEGER + 1 }]) assert.equal(normalizeTokenUsage(invalid), null);
  assert.equal(normalizeTokenUsage(usage(100))?.cacheWriteInputTokens, null);
  assert.equal(runTokenUsage({ token_usage_json: '{bad' } as AgentRun), null);
  const rows = stageTokenUsage([
    { stage: 'implement', token_usage_json: JSON.stringify(usage(100)) },
    { stage: 'implement', token_usage_json: null }, { stage: 'validate' },
  ] as AgentRun[]);
  assert.equal(rows.length, 1); assert.equal(rows[0].reported, 1); assert.equal(rows[0].runs, 2); assert.equal(rows[0].usage.totalTokens, 100);
});

test('usage survives blocked attempts, repair and independent review without double counting', async t => {
  let builds = 0, reviews = 0;
  const h = await setup(t, {
    implementer: { async implement(input) {
      builds++;
      const files = new WorkspaceFiles(input.cwd, input.guard), before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
      files.call('write_repository_file', { path: 'greeting.cjs', expectedDigest: before.digest, content: implemented + `// attempt ${builds}\n` });
      input.onEvent({ type: 'token_usage', usage: normalizeTokenUsage(usage(100))! });
      input.onEvent({ type: 'token_usage', usage: normalizeTokenUsage(usage(200))! });
      input.onEvent({ type: 'token_usage', usage: normalizeTokenUsage(usage(200))! });
      input.onEvent({ type: 'token_usage', usage: normalizeTokenUsage(usage(100))! });
      return { summary: 'Fixture implementation', limitations: [], touchedPaths: files.touched(), blocked: builds === 1 };
    } },
    reviewer: { async review(input) {
      reviews++; input.onEvent({ type: 'token_usage', usage: normalizeTokenUsage(usage(300))! });
      return { commitSha: input.commitSha, verdict: reviews === 1 ? 'changes_requested' : 'pass', summary: 'Fixture review', findings: reviews === 1 ? [finding] : [] };
    } },
  });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
  assert.equal(runTokenUsage(h.snapshot().runs.find(run => run.stage === 'implement')!)?.totalTokens, 200);
  h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
  const stages = stageTokenUsage(h.snapshot().runs);
  assert.equal(stages.find(row => row.stage === 'implement')?.usage.totalTokens, 400);
  assert.equal(stages.find(row => row.stage === 'repair')?.usage.totalTokens, 200);
  assert.equal(stages.find(row => row.stage === 'review')?.usage.totalTokens, 600);
  const before = h.snapshot().runs.map(run => run.token_usage_json);
  await h.restart(); assert.deepEqual(h.snapshot().runs.map(run => run.token_usage_json), before);
});

test('schema 12 migrates historical runs without inventing token counts', async t => {
  const h = await setup(t); await h.makeTask();
  const path = join(h.directory, 'legacy.db'); await h.store.db.backup(path);
  const legacy = new Database(path);
  legacy.exec('ALTER TABLE agent_runs DROP COLUMN token_usage_json; DELETE FROM schema_migrations WHERE version=12'); legacy.close();
  const migrated = new Store(path);
  try {
    assert.equal(migrated.snapshot().runs[0].token_usage_json, null);
    assert.equal(migrated.db.pragma('foreign_key_check').length, 0);
  } finally { migrated.close(); }
});
