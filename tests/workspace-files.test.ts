import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { createPlanningSnapshot, SnapshotReader } from '../apps/factory-service/src/agents/snapshot.js';
import { statSync } from 'node:fs';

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

test('search and line reads are bounded and redacted in worktrees and read-only snapshots', t => {
  const directory = mkdtempSync(join(tmpdir(), 'factory-search-')), repo = join(directory, 'repo');
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
  const value = ['synthetic', 'credential'].join('-');
  writeFileSync(join(repo, 'example.ts'), `const one = 'Needle';\npassword: ${value}\nconst two = 'needle';\n`);
  writeFileSync(join(repo, '.env'), 'Needle hidden');
  writeFileSync(join(repo, '.gitignore'), 'ignored.txt\n');
  writeFileSync(join(repo, 'ignored.txt'), 'Needle ignored');
  writeFileSync(join(directory, 'outside.txt'), 'Needle outside');
  symlinkSync(join(directory, 'outside.txt'), join(repo, 'link.txt'));
  writeFileSync(join(repo, 'binary.txt'), Buffer.from('Needle\0binary'));
  const snapshot = createPlanningSnapshot(repo, join(directory, 'snapshot'));
  const readers = [new WorkspaceFiles(repo, () => {}), new SnapshotReader(snapshot.path, snapshot.files)];
  for (const reader of readers) {
    const result = JSON.parse(reader.call('search_repository', { query: 'needle', pathPrefix: '', caseSensitive: false, maxResults: 1 }));
    assert.equal(result.matches.length, 1); assert.equal(result.matches[0].path, 'example.ts'); assert.equal(result.matches[0].line, 1); assert.equal(result.truncated, true);
    const lines = JSON.parse(reader.call('read_repository_lines', { path: 'example.ts', startLine: 2, endLine: 2 }));
    assert.equal(lines.content, '2: password: [REDACTED]'); assert.doesNotMatch(JSON.stringify(lines), new RegExp(value));
    assert.equal(JSON.parse(reader.call('search_repository', { query: value, pathPrefix: '', caseSensitive: true, maxResults: 100 })).matches.length, 0);
    assert.throws(() => reader.call('search_repository', { query: 'x', pathPrefix: '../', caseSensitive: true, maxResults: 10 }));
    assert.throws(() => reader.call('read_repository_lines', { path: 'example.ts', startLine: 1, endLine: 201 }));
    assert.throws(() => reader.call('read_repository_lines', { path: '.env', startLine: 1, endLine: 1 }));
  }
  assert.throws(() => readers[1].call('patch_repository_file', {}), /Only snapshot/);
  const exact = JSON.parse(readers[0].call('search_repository', { query: 'Needle', pathPrefix: 'example.ts', caseSensitive: true, maxResults: 10 }));
  assert.equal(exact.matches.length, 1);
  writeFileSync(join(repo, 'long.txt'), 'needle'.repeat(100000));
  const bounded = JSON.parse(readers[0].call('search_repository', { query: 'needle', pathPrefix: 'long.txt', caseSensitive: true, maxResults: 10 }));
  assert.ok(bounded.matches[0].text.length <= 400);
});

test('patches preserve unread and redacted bytes, require fresh reads, and apply all edits atomically', t => {
  const directory = mkdtempSync(join(tmpdir(), 'factory-patch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main', directory], { stdio: 'ignore' });
  const file = join(directory, 'example.ts'), secret = ['synthetic', 'fixture'].join('-');
  const source = `password: ${secret}\r\nfirst\r\nrepeat repeat\r\nlast\r\n`;
  writeFileSync(file, source, { mode: 0o755 });
  let guards = 0;
  const tools = new WorkspaceFiles(directory, () => { guards++; });
  const read = () => JSON.parse(tools.call('read_repository_lines', { path: 'example.ts', startLine: 2, endLine: 2 }));
  let before = read();
  const patch = (edits: { oldText: string; newText: string }[], digest = before.digest) => tools.call('patch_repository_file', { path: 'example.ts', expectedDigest: digest, edits });
  assert.throws(() => patch([{ oldText: 'first', newText: 'changed' }, { oldText: 'missing', newText: 'oops' }]), /exactly once/);
  assert.equal(readFileSync(file, 'utf8'), source);
  assert.throws(() => patch([{ oldText: 'repeat', newText: 'oops' }]), /exactly once/);
  patch([{ oldText: 'first', newText: 'updated' }]);
  assert.equal(readFileSync(file, 'utf8'), source.replace('first', 'updated'));
  assert.equal(statSync(file).mode & 0o777, 0o755);
  assert.deepEqual(tools.touched(), ['example.ts']);
  assert.throws(() => patch([{ oldText: 'last', newText: 'done' }]), /digest changed/);
  before = read(); writeFileSync(file, source + 'external');
  assert.throws(() => patch([{ oldText: 'last', newText: 'done' }]), /digest changed/);
  assert.equal(readFileSync(file, 'utf8'), source + 'external');
  assert.throws(() => tools.call('patch_repository_file', { path: '../escape', expectedDigest: before.digest, edits: [{ oldText: 'x', newText: 'y' }] }), /scope/);
  assert.ok(guards > 5);
});
