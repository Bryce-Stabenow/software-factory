import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';

const original = 'exports.greet = (name) => `Hello, ${name}!`;\n';

test('worktree file tools deny traversal, Git metadata, symlink escapes, and stale file digests', t => {
  const directory = mkdtempSync(join(tmpdir(), 'factory-files-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const repo = join(directory, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
  writeFileSync(join(repo, 'greeting.cjs'), original);
  const tools = new WorkspaceFiles(repo, () => {});
  assert.throws(() => tools.call('write_repository_file', { path: '../escape.txt', content: 'bad', expectedDigest: null }), /scope/);
  assert.throws(() => tools.call('write_repository_file', { path: '.git/config', content: 'bad', expectedDigest: null }), /scope/);
  symlinkSync(directory, join(repo, 'escape'));
  assert.throws(() => tools.call('write_repository_file', { path: 'escape/greeting.cjs', content: 'bad', expectedDigest: null }), /Symlink/);
  assert.throws(() => tools.call('write_repository_file', { path: 'greeting.cjs', content: 'bad', expectedDigest: '0'.repeat(64) }), /digest changed/);
  assert.equal(readFileSync(join(repo, 'greeting.cjs'), 'utf8'), original);
});
