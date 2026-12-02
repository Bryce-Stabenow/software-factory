import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RoleEditor } from '../apps/desktop/src/role-editor.js';
import type { AgentRole, Command, RoleInstructionPreview, RoleInstructionState } from '../packages/contracts/src/index.js';
const project = { id: randomUUID(), name: 'Repository', repo_path: '/repository' };
function state(role: AgentRole = 'scope-planning', id = project.id): RoleInstructionState {
  return { projectId: id, repositoryName: 'Repository', repositoryPath: '/repository', role, relativePath: '.kulumin/roles/' + role + '.yml',
    source: 'defaults', digest: null, document: { version: 1, general: 'General', nonessential: '' }, defaults: { version: 1, general: 'General', nonessential: '' }, error: null, canRestore: true };
}
function preview(role: AgentRole = 'scope-planning', id = project.id): RoleInstructionPreview {
  return { projectId: id, role, repositoryName: 'Repository', repositoryPath: '/repository', relativePath: '.kulumin/roles/' + role + '.yml',
    source: 'defaults', digest: null, catalogVersion: 2, observedAt: new Date().toISOString(),
    guidance: { status: 'available', submittedJSON: '{"general":"General","nonessential":""}', submittedDigest: 'a'.repeat(64), redacted: false }, stages: [] };
}
function harness() {
  const pending: { command: Extract<Command, { type: 'project.roles.preview' }>; resolve: (value: RoleInstructionPreview) => void; reject: (error: Error) => void }[] = [];
  const commands: Command[] = [];
  const editor = new RoleEditor(project, async <T>(command: Command) => {
    commands.push(command);
    if (command.type === 'project.roles.preview') return await new Promise<RoleInstructionPreview>((resolve, reject) => pending.push({ command, resolve, reject })) as T;
    return state('role' in command ? command.role : undefined, 'projectId' in command ? command.projectId : undefined) as T;
  });
  return { editor, pending, commands };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

test('opening and refreshing preview excludes drafts and cannot change editor confirmation, baseline or save state', async () => {
  const h = harness(); await h.editor.load();
  h.editor.confirmGeneralEdit(); h.editor.general = 'Unsaved General'; h.editor.nonessential = 'Unsaved Nonessential';
  const baseline = h.editor.state;
  h.editor.setPreviewOpen(true);
  assert.equal(h.editor.busy, false); assert.equal(h.editor.previewBusy, true);
  assert.deepEqual(h.pending[0].command, { type: 'project.roles.preview', projectId: project.id, role: 'scope-planning' });
  h.pending.shift()!.resolve({ ...preview(), digest: 'b'.repeat(64), source: 'repository' }); await flush();
  assert.equal(h.editor.state, baseline); assert.equal(h.editor.general, 'Unsaved General');
  assert.equal(h.editor.nonessential, 'Unsaved Nonessential'); assert.equal(h.editor.generalEditable, true);
  assert.equal(h.editor.dirty, true); assert.equal(h.editor.previewChanged, true);
  assert.ok(h.commands.every(command => command.type === 'project.roles.get' || command.type === 'project.roles.preview'));
});

test('preview generations reject older refreshes and responses across rapid role/repository changes', async () => {
  const h = harness(); await h.editor.load(); h.editor.setPreviewOpen(true);
  const first = h.pending.shift()!;
  const refresh = h.editor.refreshPreview(), second = h.pending.shift()!;
  second.resolve(preview()); await refresh;
  first.resolve({ ...preview(), repositoryName: 'STALE' }); await flush();
  assert.notEqual(h.editor.preview?.repositoryName, 'STALE');
  const old = h.editor.refreshPreview(), third = h.pending.shift()!;
  await h.editor.select(project, 'design'); const design = h.pending.shift()!;
  third.resolve(preview()); await old;
  assert.equal(h.editor.preview, null);
  const other = { ...project, id: randomUUID(), repo_path: '/second' };
  await h.editor.select(other, 'review'); const review = h.pending.shift()!;
  design.resolve(preview('design')); await flush(); assert.equal(h.editor.preview, null);
  review.resolve(preview('review', other.id)); await flush();
  assert.equal(h.editor.preview?.projectId, other.id); assert.equal(h.editor.preview?.role, 'review');
});

test('close/reopen rejects late data and errors; disposal clears and prevents new requests', async () => {
  const h = harness(); await h.editor.load(); h.editor.setPreviewOpen(true);
  const old = h.pending.shift()!;
  h.editor.setPreviewOpen(false); h.editor.setPreviewOpen(true);
  const current = h.pending.shift()!;
  old.reject(new Error('PRIVATE_TRANSPORT_ERROR')); await flush();
  assert.equal(h.editor.previewError, ''); assert.equal(h.editor.previewBusy, true);
  current.resolve(preview()); await flush(); assert.ok(h.editor.preview);
  const deferred = h.editor.refreshPreview(), last = h.pending.shift()!;
  h.editor.dispose(); last.resolve(preview()); await deferred;
  assert.equal(h.editor.preview, null); assert.equal(h.editor.previewBusy, false);
  const count = h.commands.length; h.editor.setPreviewOpen(true); await h.editor.refreshPreview();
  assert.equal(h.commands.length, count);
});

for (const operation of ['save', 'restore', 'reload'] as const) test(operation + ' invalidates outstanding preview without cancelling the editor operation', async () => {
  const h = harness(); await h.editor.load(); h.editor.nonessential = 'Draft';
  h.editor.setPreviewOpen(true); const old = h.pending.shift()!;
  await (operation === 'reload' ? h.editor.load() : h.editor.save(operation === 'restore'));
  const fresh = h.pending.shift()!;
  old.resolve({ ...preview(), repositoryName: 'STALE' }); await flush();
  assert.equal(h.editor.preview, null); assert.equal(h.editor.busy, false);
  fresh.resolve(preview()); await flush(); assert.ok(h.editor.preview);
  assert.equal(h.editor.nonessential, ''); assert.equal(h.editor.generalEditable, false);
  if (operation !== 'reload') assert.match(h.editor.notice, /Saved in this repository/);
});

test('opening preview during a pending load does not cancel that load or submit until it finishes', async () => {
  let complete!: (value: RoleInstructionState) => void;
  const commands: Command[] = [];
  const editor = new RoleEditor(project, async <T>(command: Command) => {
    commands.push(command);
    if (command.type === 'project.roles.get') return await new Promise<RoleInstructionState>(resolve => { complete = resolve; }) as T;
    return preview() as T;
  });
  const loading = editor.load(); editor.setPreviewOpen(true); await editor.refreshPreview();
  assert.equal(commands.length, 1);
  complete(state()); await loading; await flush();
  assert.equal(editor.general, 'General'); assert.equal(editor.busy, false); assert.ok(editor.preview);
});

test('transport errors are sanitized and retry recovers; mismatched response identity is rejected', async () => {
  const h = harness(); await h.editor.load(); h.editor.setPreviewOpen(true);
  h.pending.shift()!.reject(new Error('password: PRIVATE_TRANSPORT_VALUE')); await flush();
  assert.match(h.editor.previewError, /Retry/); assert.ok(!h.editor.previewError.includes('PRIVATE'));
  const mismatch = h.editor.refreshPreview(); h.pending.shift()!.resolve(preview('review')); await mismatch;
  assert.equal(h.editor.preview, null); assert.match(h.editor.previewError, /could not be loaded/);
  const retry = h.editor.refreshPreview(); h.pending.shift()!.resolve(preview()); await retry;
  assert.ok(h.editor.preview); assert.equal(h.editor.previewError, '');
});
