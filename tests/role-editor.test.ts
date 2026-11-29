import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { RoleEditor } from '../apps/desktop/src/role-editor.js';
import type { Command, RoleInstructionState } from '../packages/contracts/src/index.js';
const project = { id: randomUUID(), name: 'First repository', repo_path: '/first' };
function state(overrides: Partial<RoleInstructionState> = {}): RoleInstructionState {
  return { projectId: project.id, repositoryName: project.name, repositoryPath: project.repo_path, role: 'scope-planning', relativePath: '.kulumin/roles/scope-planning.yml',
    document: { version: 1, general: 'General', nonessential: 'Optional' }, defaults: { version: 1, general: 'Default', nonessential: '' },
    digest: null, source: 'defaults', error: null, canRestore: true, ...overrides };
}
test('general editing requires explicit confirmation, while nonessential saves preserve protected text', async () => {
  const commands: Command[] = [];
  const editor = new RoleEditor(project, async <T>(command: Command) => {
    commands.push(command); return state(command.type === 'project.roles.save' ? { document: command.document, digest: 'a'.repeat(64), source: 'repository' } : {}) as T;
  });
  await editor.load();
  assert.equal(editor.generalEditable, false);
  // Cancelling the dialog makes no state change or service call.
  assert.equal(editor.general, 'General'); assert.equal(commands.length, 1);
  editor.nonessential = 'Immediately editable';
  editor.general = 'Unconfirmed mutation';
  await editor.save();
  const saved = commands.at(-1);
  assert.equal(saved?.type, 'project.roles.save');
  if (saved?.type !== 'project.roles.save') assert.fail();
  assert.equal(saved.document.general, 'General'); assert.equal(saved.document.nonessential, 'Immediately editable');
  editor.confirmGeneralEdit(); editor.general = 'Confirmed';
  await editor.save(); assert.equal(editor.general, 'Confirmed'); assert.equal(editor.generalEditable, false);
  assert.match(editor.notice, /next invocation/);
});
test('failed saves retain both draft sections and stale digest until an explicit reload', async () => {
  const editor = new RoleEditor(project, async <T>(command: Command) => {
    if (command.type === 'project.roles.save') throw new Error('CONFLICT: externally edited');
    return state() as T;
  });
  await editor.load(); editor.confirmGeneralEdit(); editor.general = 'Draft general'; editor.nonessential = 'Draft extra';
  await editor.save();
  assert.equal(editor.general, 'Draft general'); assert.equal(editor.nonessential, 'Draft extra');
  assert.equal(editor.state?.digest, null); assert.match(editor.error, /CONFLICT/); assert.equal(editor.dirty, true);
  await editor.load();
  assert.equal(editor.general, 'General'); assert.equal(editor.generalEditable, false); assert.equal(editor.dirty, false);
});
test('readable malformed roles can restore; unsafe paths cannot send a restore command', async () => {
  const commands: Command[] = [];
  let result = state({ document: null, source: 'error', error: 'Malformed YAML', digest: 'b'.repeat(64) });
  const editor = new RoleEditor(project, async <T>(command: Command) => { commands.push(command); return result as T; });
  await editor.load(); await editor.save(true);
  assert.deepEqual(commands.at(-1), { type: 'project.roles.restore', projectId: project.id, role: 'scope-planning', expectedDigest: 'b'.repeat(64) });
  result = state({ document: null, source: 'error', error: 'Symlink', canRestore: false });
  await editor.load(); const count = commands.length; await editor.save(true);
  assert.equal(commands.length, count);
});
test('slow loads and saves cannot populate a different repository or role', async () => {
  let complete!: (value: RoleInstructionState) => void;
  let slow = true;
  const editor = new RoleEditor(project, async <T>() => {
    if (slow) { slow = false; return await new Promise<RoleInstructionState>(resolve => { complete = resolve; }) as T; }
    return state({ repositoryName: 'Second repository', projectId: other.id, role: 'review', document: { version: 1, general: 'Second', nonessential: '' } }) as T;
  });
  const other = { id: randomUUID(), name: 'Second repository', repo_path: '/second' };
  const oldLoad = editor.load(); await editor.select(other, 'review');
  complete(state()); await oldLoad;
  assert.equal(editor.state?.projectId, other.id); assert.equal(editor.role, 'review'); assert.equal(editor.general, 'Second');
  editor.confirmGeneralEdit(); editor.general = 'Old draft'; slow = true;
  const oldSave = editor.save();
  await editor.select(project, 'design');
  complete(state({ document: { version: 1, general: 'Stale response', nonessential: '' } })); await oldSave;
  assert.notEqual(editor.general, 'Stale response'); assert.equal(editor.generalEditable, false);
});
test('a load failure keeps the current draft and unmount invalidates outstanding responses', async () => {
  let rejectLoad = false, complete!: (value: RoleInstructionState) => void, deferred = false;
  const editor = new RoleEditor(project, async <T>() => {
    if (rejectLoad) throw new Error('Disconnected');
    if (deferred) return await new Promise<RoleInstructionState>(resolve => { complete = resolve; }) as T;
    return state() as T;
  });
  await editor.load(); editor.nonessential = 'Keep draft'; rejectLoad = true; await editor.load();
  assert.equal(editor.nonessential, 'Keep draft'); assert.match(editor.error, /Disconnected/);
  rejectLoad = false; deferred = true;
  const pending = editor.load(); editor.dispose(); complete(state({ document: { version: 1, general: 'Late', nonessential: '' } })); await pending;
  assert.notEqual(editor.general, 'Late');
});
