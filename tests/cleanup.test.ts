import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setup, finalCommand } from './helpers/build.js';
import { git } from '../apps/factory-service/src/git/workspaces.js';

for (const status of ['CANCELLED', 'REJECTED', 'MERGED']) test(`startup cleans existing ${status} task files while retaining decisions and other tasks`, async t => {
  const h = await setup(t);
  h.approve(await h.makeTask()); await h.service.builds.idle();
  const task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  const other = await h.makeTask('Unfinished work');
  for (const kind of ['artifacts', 'planning', 'dependency-cache']) {
    for (const id of [task.id, other.id]) {
      mkdirSync(join(h.directory, kind, id), { recursive: true });
      writeFileSync(join(h.directory, kind, id, 'owned-file'), 'task output');
    }
  }
  const approvals = h.snapshot().approvals.length;
  h.store.db.prepare('UPDATE tasks SET status=? WHERE id=?').run(status, task.id);
  await h.restart();
  assert.equal(existsSync(workspace.path), false);
  assert.doesNotMatch(git(h.repo, ['worktree', 'list', '--porcelain']), new RegExp(task.id));
  assert.equal(h.snapshot().workspaces[0].cleanup_status, 'removed');
  for (const kind of ['artifacts', 'planning', 'dependency-cache']) {
    assert.equal(existsSync(join(h.directory, kind, task.id)), false);
    assert.equal(readFileSync(join(h.directory, kind, other.id, 'owned-file'), 'utf8'), 'task output');
  }
  assert.ok(h.snapshot().validations.every(check => check.log_text === ''));
  assert.equal(h.snapshot().approvals.length, approvals);
  assert.equal(h.snapshot().evidence.length, 0);
  assert.equal(h.snapshot().events.some(event => event.task_id === task.id && event.type === 'run.progress'), false);
  assert.equal((h.store.db.prepare('SELECT COUNT(*) AS n FROM validation_runs WHERE task_id=? AND log_path != ?').get(task.id, '') as { n: number }).n, 0);
  h.service.cleanup.sweep();
  assert.equal(h.snapshot().events.filter(event => event.type === 'task.cleaned' && event.task_id === task.id).length, 1);
  assert.equal(readFileSync(join(h.repo, 'keep-dirty.txt'), 'utf8'), 'Never overwrite my main checkout.\n');
});

test('accepted task files remain until merged', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
  assert.equal(existsSync(h.snapshot().workspaces[0].path), true);
  assert.ok(h.snapshot().validations[0].log_text.length > 0);
  assert.throws(() => h.store.db.prepare('DELETE FROM evidence_bundles').run(), /immutable/);
  assert.throws(() => h.store.db.prepare("DELETE FROM events WHERE type='run.progress'").run(), /append-only/);
});

test('cleanup waits for active workers and retries replaced parent directories safely', async t => {
  const h = await setup(t); const task = await h.makeTask();
  const outside = join(h.directory, 'unmanaged'); mkdirSync(outside);
  const output = join(outside, task.id); mkdirSync(output); writeFileSync(join(output, 'keep'), 'unmanaged');
  symlinkSync(outside, join(h.directory, 'artifacts'));
  h.store.db.prepare("UPDATE tasks SET status='CANCELLED' WHERE id=?").run(task.id);
  h.store.db.prepare("UPDATE agent_runs SET status='stopping' WHERE task_id=?").run(task.id);
  h.service.cleanup.sweep();
  assert.equal(h.snapshot().events.filter(event => event.type === 'task.cleanup_failed').length, 0);
  h.store.db.prepare("UPDATE agent_runs SET status='cancelled' WHERE task_id=?").run(task.id);
  h.service.cleanup.sweep();
  assert.equal(readFileSync(join(output, 'keep'), 'utf8'), 'unmanaged');
  assert.ok(h.snapshot().events.some(event => event.type === 'task.cleanup_failed'));
  assert.equal(h.snapshot().events.some(event => event.type === 'task.cleaned'), false);
});

test('cleanup removes a finished workspace whose Git registration was already lost', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  const metadata = git(workspace.path, ['rev-parse', '--absolute-git-dir']).trim();
  rmSync(metadata, { recursive: true });
  assert.equal(existsSync(workspace.path), true);
  h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Discard finished task files' });
  assert.equal(existsSync(workspace.path), false);
  assert.equal(h.snapshot().workspaces[0].cleanup_status, 'removed');
});
