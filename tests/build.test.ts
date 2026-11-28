import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { git, WorkspaceManager } from '../apps/factory-service/src/git/workspaces.js';
import { digest } from '../apps/factory-service/src/workflows/engine.js';
import type { ValidationAdapter } from '../apps/factory-service/src/checks/validation.js';
import type { Task, WorkspaceDetails } from '../packages/contracts/src/index.js';
import { setup, original, implemented, check, waitFor } from './helpers/build.js';

test('approved plan builds in its own worktree, commits, and validates the exact HEAD', async t => {
  const h = await setup(t); const task = await h.makeTask();
  assert.equal(h.snapshot().workspaces.length, 0); h.approve(task); await h.service.builds.idle();
  const snapshot = h.snapshot(), workspace = snapshot.workspaces[0];
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? '');
  assert.equal(readFileSync(join(h.repo, 'greeting.cjs'), 'utf8'), original);
  assert.equal(readFileSync(join(h.repo, 'keep-dirty.txt'), 'utf8'), 'Never overwrite my main checkout.\n');
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), h.mainHead);
  assert.notEqual(workspace.head_sha, workspace.base_sha);
  assert.equal(snapshot.validations[0].commit_sha, workspace.head_sha); assert.equal(snapshot.validations[0].status, 'passed');
  assert.match(snapshot.validations[0].log_text, /greeting tests passed/);
  assert.equal(snapshot.approvals.filter(approval => approval.gate === 'final').length, 0);
});
test('implementation before approval is denied without creating a branch or worktree', async t => {
  const h = await setup(t); const task = await h.makeTask();
  const denied = h.service.dispatch({ type: 'task.run', taskId: task.id, expectedVersion: task.version });
  assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.error.code, 'APPROVAL_REQUIRED');
  assert.equal(h.snapshot().workspaces.length, 0); assert.equal(git(h.repo, ['branch', '--list', 'factory/*']).trim(), '');
});
test('missing configured validation is visible and can recover without rerunning implementation', async t => {
  const h = await setup(t, { commands: [] }); h.approve(await h.makeTask()); await h.service.builds.idle();
  let snapshot = h.snapshot(); assert.equal(snapshot.tasks[0].status, 'BLOCKED'); assert.match(snapshot.tasks[0].reason!, /NOT RUN/);
  const head = snapshot.workspaces[0].head_sha;
  h.configure([check]); h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  snapshot = h.snapshot(); assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW'); assert.equal(snapshot.workspaces[0].head_sha, head); assert.equal(h.implementationCalls, 1);
});
test('failing checks preserve the commit and never mark the task reviewed or accepted', async t => {
  const h = await setup(t, { commands: [{ name: 'Fail', argv: [process.execPath, '-e', "console.error('expected failure');process.exit(7)"], timeoutMs: 2000 }] });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  const snapshot = h.snapshot(); assert.equal(snapshot.tasks[0].status, 'BLOCKED'); assert.equal(snapshot.validations[0].exit_code, 7); assert.equal(snapshot.validations[0].status, 'failed'); assert.ok(snapshot.workspaces[0].head_sha);
});
test('cancellation preserves partial edits and prevents a late completion from publishing', async t => {
  const h = await setup(t, { hang: true }); h.approve(await h.makeTask());
  await waitFor(() => h.snapshot().events.some(event => event.type === 'run.progress' && JSON.parse(event.payload_json).message?.includes('Fixture wrote')));
  const task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Stop partial implementation' }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'CANCELLED'); assert.match(readFileSync(join(workspace.path, 'greeting.cjs'), 'utf8'), /preserved partial/);
  assert.equal(git(workspace.path, ['rev-parse', 'HEAD']).trim(), workspace.base_sha); assert.equal(h.snapshot().validations.length, 0);
});
test('two simultaneous implementation tasks use different worktrees and branches', async t => {
  const h = await setup(t, { enabled: false }); const first = await h.makeTask('First greeting'), second = await h.makeTask('Second greeting'); h.approve(first); h.approve(second); h.configure([check], true);
  for (const task of h.snapshot().tasks) h.call({ type: 'task.run', taskId: task.id, expectedVersion: task.version });
  await h.service.builds.idle(); const snapshot = h.snapshot();
  assert.ok(snapshot.tasks.every(task => task.status === 'FINAL_REVIEW'), JSON.stringify(snapshot.tasks));
  assert.notEqual(snapshot.workspaces[0].path, snapshot.workspaces[1].path); assert.notEqual(snapshot.workspaces[0].branch, snapshot.workspaces[1].branch);
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), h.mainHead);
});
test('validation source changes invalidate earlier passing evidence', async t => {
  const validator: ValidationAdapter = { async run(input) { if (input.command.name === 'Mutate') writeFileSync(join(input.cwd, 'greeting.cjs'), '// validation changed source\n'); return { exitCode: 0, log: 'done' }; } };
  const h = await setup(t, { validator, commands: [check, { ...check, name: 'Mutate' }] }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.ok(h.snapshot().validations.every(check => check.status === 'stale'));
});
test('recovery refuses a stale worktree inspection', async t => {
  const h = await setup(t, { commands: [] }); h.approve(await h.makeTask()); await h.service.builds.idle();
  const task = h.snapshot().tasks[0], details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
  writeFileSync(join(details.path, 'greeting.cjs'), '// human edit after inspection\n');
  const denied = h.service.dispatch({ type: 'task.resume', taskId: task.id, expectedVersion: task.version, stage: 'implement', expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest });
  assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.error.code, 'STALE_EVIDENCE');
});
test('startup reconciles interrupted implementation and preserves its worktree for explicit resume', async t => {
  const h = await setup(t, { enabled: false }); const task = await h.makeTask(); const queued = h.approve(task); h.configure([check], true);
  const building = h.service.workflow.transition(task.id, queued.version, 'BUILDING', 'test.started');
  const workspace = await h.service.builds.workspaces.ensure(building);
  writeFileSync(join(workspace.path, 'greeting.cjs'), '// partial edit survived restart\n');
  h.store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at,recovery_stage,approved_plan_id) VALUES (?,?,'implement','codex','running',1,?,'implement',?)").run(randomUUID(), task.id, new Date().toISOString(), building.approved_plan_revision_id);
  await h.restart(); let snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'BLOCKED'); assert.ok(snapshot.runs.some(run => run.status === 'interrupted')); assert.match(readFileSync(join(workspace.path, 'greeting.cjs'), 'utf8'), /survived restart/);
  h.resume(snapshot.tasks[0], 'implement'); await h.service.builds.idle(); snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? ''); assert.equal(snapshot.workspaces[0].path, workspace.path);
});
test('external commits after validation invalidate the current evidence', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const workspace = h.snapshot().workspaces[0]; writeFileSync(join(workspace.path, 'greeting.cjs'), implemented + '// subsequent human edit\n');
  git(workspace.path, ['add', '--', 'greeting.cjs']); git(workspace.path, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '--no-gpg-sign', '-m', 'Human followup']);
  h.call({ type: 'workspace.inspect', taskId: workspace.task_id });
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().validations[0].status, 'stale');
});
test('validation logs redact credentials before persistence', async t => {
  const h = await setup(t, { validator: { async run(input) { input.onOutput('DB_PASSWORD=topsecret\n'); return { exitCode: 0, log: 'DB_PASSWORD=topsecret\n' }; } } }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.match(h.snapshot().validations[0].log_text, /REDACTED/); assert.doesNotMatch(JSON.stringify(h.snapshot()), /topsecret/);
});
test('the global worker cap covers planning and builds, and stop-all cancels the queue', async t => {
  const h = await setup(t, { hang: true }); h.approve(await h.makeTask('First worker')); h.approve(await h.makeTask('Second worker'));
  await waitFor(() => h.snapshot().events.filter(event => event.type === 'run.progress' && JSON.parse(event.payload_json).message?.includes('Fixture wrote')).length === 2);
  const request = h.call<{ id: string }>({ type: 'request.create', projectId: h.projectId, title: 'Queued planning', body: 'Plan another greeting.', kind: 'feature', priority: 'normal', acceptanceCriteria: [] });
  const task = h.call<Task>({ type: 'task.createFromRequest', requestId: request.id });
  h.call({ type: 'task.assign', taskId: task.id, expectedVersion: task.version, provider: 'codex' });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(h.snapshot().runs.filter(run => ['starting','running'].includes(run.status)).length, 2);
  assert.equal(h.snapshot().runs.find(run => run.task_id === task.id)?.status, 'queued');
  assert.equal(h.call<{ stopped: number }>({ type: 'agents.stopAll', reason: 'Emergency test stop' }).stopped, 3);
  await Promise.all([h.service.planning.idle(), h.service.builds.idle()]);
  assert.ok(h.snapshot().tasks.every(task => task.status === 'CANCELLED'));
});
test('cancelling validation preserves the implementation commit and marks its running check cancelled', async t => {
  const validator: ValidationAdapter = { async run(input) { input.onOutput('check is running\n'); return new Promise((_resolve, reject) => input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); } };
  const h = await setup(t, { validator }); h.approve(await h.makeTask());
  await waitFor(() => h.snapshot().validations[0]?.status === 'running');
  const task = h.snapshot().tasks[0], head = h.snapshot().workspaces[0].head_sha;
  h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Stop check' }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'CANCELLED'); assert.equal(h.snapshot().validations[0].status, 'cancelled'); assert.equal(h.snapshot().workspaces[0].head_sha, head);
});
test('interrupted validation recovers against the same commit without repeating implementation', async t => {
  const h = await setup(t, { enabled: false }); const task = await h.makeTask(), queued = h.approve(task); h.configure([check], true);
  const building = h.service.workflow.transition(task.id, queued.version, 'BUILDING', 'test.started'), workspace = await h.service.builds.workspaces.ensure(building);
  const tools = new WorkspaceFiles(workspace.path, () => {}), before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
  tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented, expectedDigest: before.digest });
  const head = await h.service.builds.workspaces.commit(building, workspace, tools.touched());
  h.service.workflow.transition(task.id, building.version, 'VALIDATING', 'test.validation');
  const runId = randomUUID();
  h.store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at,recovery_stage,approved_plan_id) VALUES (?,?,'implement','codex','running',1,?,'validate',?)").run(runId, task.id, new Date().toISOString(), building.approved_plan_revision_id);
  h.store.db.prepare("INSERT INTO validation_runs(id,task_id,commit_sha,name,argv_json,log_path,started_at,status,run_id,config_digest) VALUES (?,?,?,?,?,?,?,'running',?,?)").run(randomUUID(), task.id, head, check.name, JSON.stringify(check.argv), join(h.directory, 'interrupted.log'), new Date().toISOString(), runId, digest([check]));
  await h.restart(); assert.equal(h.snapshot().validations[0].status, 'interrupted');
  h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW'); assert.equal(h.implementationCalls, 0); assert.equal(h.snapshot().workspaces[0].head_sha, head);
});
test('a simulated approved plan cannot start a real implementation even on an enabled project', async t => {
  const h = await setup(t);
  const request = h.call<{ id: string }>({ type: 'request.create', projectId: h.projectId, title: 'Simulation', body: 'Simulated request', kind: 'feature', priority: 'normal', acceptanceCriteria: [] });
  const created = h.call<Task>({ type: 'task.createFromRequest', requestId: request.id });
  const proposed = h.call<Task>({ type: 'task.assign', taskId: created.id, expectedVersion: created.version, provider: 'fake' });
  const approved = h.approve(proposed);
  const denied = h.service.dispatch({ type: 'task.run', taskId: created.id, expectedVersion: approved.version });
  assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.error.code, 'POLICY_DENIED');
  assert.equal(h.snapshot().workspaces.length, 0);
});
test('untrusted execution and mid-run project configuration changes are rejected', async t => {
  const h = await setup(t, { hang: true });
  const project = h.snapshot().projects[0];
  const denied = h.service.dispatch({ type: 'project.configure', projectId: project.id, expectedVersion: project.version, config: { executionEnabled: true, trustedRepository: false, validationCommands: [check] } });
  assert.equal(denied.ok, false); if (!denied.ok) assert.equal(denied.error.code, 'POLICY_DENIED');
  h.approve(await h.makeTask()); await waitFor(() => h.snapshot().tasks[0].status === 'BUILDING');
  const concurrent = h.service.dispatch({ type: 'project.configure', projectId: project.id, expectedVersion: project.version, config: { executionEnabled: false, trustedRepository: true, validationCommands: [] } });
  assert.equal(concurrent.ok, false); if (!concurrent.ok) assert.equal(concurrent.error.code, 'CONFLICT');
  h.call({ type: 'agents.stopAll', reason: 'Finish test' }); await h.service.builds.idle();
});
test('changing required checks invalidates existing code-review evidence', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
  h.configure([{ ...check, name: 'Changed required test' }]);
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().validations[0].status, 'stale');
});
test('an invalid managed root is rejected before creating anything in the main checkout', async t => {
  const h = await setup(t, { enabled: false }); const queued = h.approve(await h.makeTask());
  const building = h.service.workflow.transition(queued.id, queued.version, 'BUILDING', 'test.started');
  const nested = join(h.repo, 'nested-workspaces'), manager = new WorkspaceManager(h.store, nested);
  await assert.rejects(manager.ensure(building), /outside the registered checkout/); assert.equal(existsSync(nested), false);
});
test('an existing task branch is preserved rather than overwritten on collision', async t => {
  const h = await setup(t, { enabled: false }); const task = await h.makeTask(), queued = h.approve(task); h.configure([check], true);
  const branch = `factory/${task.id}-formal-greeting`; git(h.repo, ['branch', branch, 'main']);
  h.call({ type: 'task.run', taskId: task.id, expectedVersion: queued.version }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(git(h.repo, ['rev-parse', branch]).trim(), h.mainHead);
  assert.equal(existsSync(h.snapshot().workspaces[0].path), false);
});
test('validation timeout is visible and cannot become passing evidence', async t => {
  const h = await setup(t, { commands: [{ name: 'Timeout', argv: [process.execPath, '-e', 'setTimeout(()=>{},10000)'], timeoutMs: 100 }] });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().validations[0].status, 'timed_out'); assert.match(h.snapshot().tasks[0].reason!, /three-repair limit/);
});
test('a missing completed worktree becomes recovery-required without deleting its branch', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const workspace = h.snapshot().workspaces[0]; rmSync(workspace.path, { recursive: true, force: true });
  await h.restart();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().workspaces[0].cleanup_status, 'recovery_required'); assert.equal(h.snapshot().validations[0].status, 'stale');
  assert.equal(git(h.repo, ['rev-parse', workspace.branch]).trim(), workspace.head_sha);
});
