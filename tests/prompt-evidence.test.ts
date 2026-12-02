import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { formatCheckEvidence, currentCheckEvidence, verificationPromptResult } from '../apps/factory-service/src/checks/prompt-evidence.js';
import { resolveExecutionConfiguration } from '../apps/factory-service/src/configuration/repository.js';
import { setup } from './helpers/build.js';

const check = (name: string, status: string, log = 'noisy output') => ({ name, status, log, exitCode: status === 'passed' ? 0 : 1, reason: null });
test('prompt evidence keeps only current failures and summarizes passing checks once', () => {
  assert.equal(formatCheckEvidence([check('Tests', 'passed'), check('Build', 'passed')]), 'All checks passed: Tests, Build');
  const evidence = formatCheckEvidence([check('Tests', 'failed', 'obsolete'), check('Tests', 'passed', 'passing noise'), check('Build', 'failed', 'actual failure'), check('Old', 'stale', 'stale noise')]);
  assert.match(evidence, /actual failure/); assert.doesNotMatch(evidence, /obsolete|passing noise|stale noise/);
  assert.doesNotMatch(formatCheckEvidence([check('Tests', 'failed', 'obsolete'), check('Tests', 'stale')]), /obsolete|All checks passed/);
  assert.doesNotMatch(formatCheckEvidence([check('Tests', 'passed')], ['Tests', 'Build']), /All checks passed/);
  assert.deepEqual(verificationPromptResult({ passed: true, checks: [check('Tests', 'passed'), check('Build', 'passed')] }), { passed: true, message: 'All checks passed: Tests, Build' });
  const failure = verificationPromptResult({ passed: false, checks: [check('Tests', 'passed'), check('Build', 'timed_out', 'start\n' + 'x'.repeat(20000) + '\nend')] });
  assert.equal('checks' in failure && failure.checks.length, 1);
  assert.match(JSON.stringify(failure), /start|end/); assert.ok(JSON.stringify(failure).length < 17000);
});

test('stored prompt evidence rejects old commits, plans, configurations, arguments and superseded failures', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const snapshot = h.snapshot(), task = snapshot.tasks[0], workspace = snapshot.workspaces[0];
  const config = resolveExecutionConfiguration(snapshot.projects[0], workspace.path);
  const row = h.store.db.prepare('SELECT * FROM validation_runs LIMIT 1').get() as Record<string, unknown>;
  h.store.db.prepare("UPDATE validation_runs SET status='failed',log_text='current failure' WHERE id=?").run(row.id);
  const evidence = () => formatCheckEvidence(currentCheckEvidence(h.store, task, workspace.head_sha!, config), ['Tests']);
  assert.match(evidence(), /current failure/);
  const insert = (changes: Record<string, unknown>) => {
    const value = { ...row, id: randomUUID(), status: 'failed', log_text: 'wrong context', ...changes };
    const keys = Object.keys(value);
    h.store.db.prepare(`INSERT INTO validation_runs (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(value));
  };
  insert({ commit_sha: '0'.repeat(40) }); insert({ config_digest: 'different' }); insert({ argv_json: '["other"]' });
  insert({ run_id: snapshot.runs.find(run => run.stage === 'plan')!.id });
  assert.match(evidence(), /current failure/); assert.doesNotMatch(evidence(), /wrong context/);
  insert({ status: 'passed', exit_code: 0, log_text: 'passing noise' });
  assert.equal(evidence(), 'All checks passed: Tests');
  insert({ status: 'stale', log_text: 'stale failure' });
  assert.doesNotMatch(evidence(), /All checks passed|current failure|stale failure/);
});
