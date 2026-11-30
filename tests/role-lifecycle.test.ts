import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentRole, ResolvedRoleInstructions, RoleInstructionState } from '../packages/contracts/src/index.js';
import { roleFilenames } from '../packages/contracts/src/index.js';
import { setup, waitFor, implemented, finding } from './helpers/build.js';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { writeRoleInstructions, roleInstructionState } from '../apps/factory-service/src/configuration/role-instructions.js';
import { roleDefaults } from '../apps/factory-service/src/agents/role-instructions.js';
import { git } from '../apps/factory-service/src/git/workspaces.js';
function assertEditableDefaultsAbsent(input: { prompt: string; stageContract?: string }) {
  const fixed = input.prompt + '\n' + (input.stageContract ?? '');
  for (const document of Object.values(roleDefaults)) {
    for (const section of [document.general, document.nonessential].filter(Boolean)) assert.ok(!fixed.includes(section), section);
  }
}
const doc = (general: string) => ({ version: 1 as const, general, nonessential: '' });
function put(root: string, role: AgentRole, general: string) {
  const path = join(root, roleFilenames[role]); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, JSON.stringify(doc(general)));
}
test('queued legacy planning captures the latest file after admission and active role saves do not change execution settings', async t => {
  const h = await setup(t); h.service.pool.setLimit(1);
  const release = await h.service.pool.acquire(new AbortController().signal, 'normal', Date.now());
  let captured: ResolvedRoleInstructions | undefined;
  const original = h.service.planning.planner.plan.bind(h.service.planning.planner);
  h.service.planning.planner.plan = async input => {
    captured = input.roleInstructions;
    assertEditableDefaultsAbsent(input);
    const current = h.call<RoleInstructionState>({ type: 'project.roles.get', projectId: h.projectId, role: 'scope-planning' });
    h.call({ type: 'project.roles.save', projectId: h.projectId, role: 'scope-planning', expectedDigest: current.digest, document: doc('During invocation') });
    assert.equal(input.roleInstructions?.document.general, 'While queued');
    assert.ok(Object.isFrozen(input.roleInstructions));
    return original(input);
  };
  const pending = h.makeTask();
  await waitFor(() => h.snapshot().runs.some(run => run.status === 'queued'));
  const project = h.snapshot().projects[0];
  h.call({ type: 'project.roles.save', projectId: h.projectId, role: 'scope-planning', expectedDigest: null, document: doc('While queued') });
  assert.equal(h.service.dispatch({ type: 'project.configure', projectId: h.projectId, expectedVersion: project.version, config: JSON.parse(project.config_json) }).ok, false);
  assert.equal(h.snapshot().projects[0].version, project.version);
  release(); await pending;
  assert.equal(captured?.document.general, 'While queued');
  const provenance = h.snapshot().events.filter(event => event.type === 'run.instructions_captured');
  assert.equal(provenance.length, 1); assert.ok(!provenance[0].payload_json.includes('While queued'));
  await h.restart();
  assert.equal(h.call<RoleInstructionState>({ type: 'project.roles.get', projectId: h.projectId, role: 'scope-planning' }).document?.general, 'During invocation');
});
test('scope to design handoff reads new connected-repository instructions and keeps stage contracts', async t => {
  const h = await setup(t, { workflowVersion: 2 });
  put(h.repo, 'scope-planning', 'Scope behavior'); put(h.repo, 'design', 'Old design');
  const assess = h.service.planning.planner.assess!.bind(h.service.planning.planner), design = h.service.planning.planner.design!.bind(h.service.planning.planner);
  h.service.planning.planner.assess = async input => {
    assert.equal(input.roleInstructions?.document.general, 'Scope behavior');
    assertEditableDefaultsAbsent(input);
    assert.match(input.stageContract!, /Do NOT design architecture/);
    put(h.repo, 'design', 'Latest design');
    return assess(input);
  };
  h.service.planning.planner.design = async input => {
    assert.equal(input.roleInstructions?.document.general, 'Latest design');
    assertEditableDefaultsAbsent(input);
    assert.match(input.stageContract!, /All configured project checks/);
    put(h.repo, 'design', 'Next invocation');
    assert.equal(input.roleInstructions?.document.general, 'Latest design');
    return design(input);
  };
  assert.equal((await h.makeTask()).status, 'PLAN_REVIEW');
  assert.equal(h.snapshot().events.filter(event => event.type === 'run.instructions_captured').length, 2);
});
test('malformed planning instructions fail before adapter action and explicit retry consumes restored defaults', async t => {
  const h = await setup(t);
  put(h.repo, 'scope-planning', 'temporary');
  writeFileSync(join(h.repo, roleFilenames['scope-planning']), 'version: 7');
  let calls = 0;
  const original = h.service.planning.planner.plan.bind(h.service.planning.planner);
  h.service.planning.planner.plan = async input => { calls++; assert.equal(input.roleInstructions?.source, 'repository'); return original(input); };
  let task = await h.makeTask();
  assert.equal(task.status, 'BLOCKED'); assert.equal(calls, 0);
  assert.match(task.reason!, /scope-planning.yml/);
  const state = h.call<RoleInstructionState>({ type: 'project.roles.get', projectId: h.projectId, role: 'scope-planning' });
  h.call({ type: 'project.roles.restore', projectId: h.projectId, role: 'scope-planning', expectedDigest: state.digest });
  h.call({ type: 'task.retry', taskId: task.id, expectedVersion: task.version });
  await h.service.planning.idle(); task = h.snapshot().tasks[0];
  assert.equal(task.status, 'PLAN_REVIEW'); assert.equal(calls, 1);
  assert.equal(h.snapshot().runs[0].error_code, 'ROLE_INSTRUCTIONS_INVALID');
});
test('implementation load failure does not spend an attempt, invalidate prior checks or schedule code repair', async t => {
  const h = await setup(t);
  const task = await h.makeTask(); put(h.repo, 'implementation', 'old');
  writeFileSync(join(h.repo, roleFilenames.implementation), 'version: 2');
  h.approve(task); await h.service.builds.idle();
  const failed = h.snapshot().tasks[0];
  assert.equal(failed.status, 'BLOCKED'); assert.equal(h.implementationCalls, 0);
  const run = h.store.db.prepare("SELECT implementation_started,error_code FROM agent_runs WHERE task_id=? AND stage='implement'").get(task.id) as { implementation_started: number; error_code: string };
  assert.equal(run.implementation_started, 0); assert.equal(run.error_code, 'ROLE_INSTRUCTIONS_INVALID');
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0);
  const state = roleInstructionState(h.snapshot().projects[0], 'implementation');
  h.call({ type: 'project.roles.restore', projectId: h.projectId, role: 'implementation', expectedDigest: state.digest });
  h.resume(failed, 'implement'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
});
test('review uses the connected repository, worktree role edits remain evidence, repair inherits fresh implementation behavior', async t => {
  let root = '', implementationCalls = 0, reviewCalls = 0;
  const implementations: ResolvedRoleInstructions[] = [], reviews: ResolvedRoleInstructions[] = [];
  const h = await setup(t, {
    implementer: { async implement(input) {
      implementationCalls++; implementations.push(input.roleInstructions!);
    assertEditableDefaultsAbsent(input);
      const files = new WorkspaceFiles(input.cwd, input.guard);
      const before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
      files.call('write_repository_file', { path: 'greeting.cjs', expectedDigest: before.digest, content: implemented + '// invocation ' + implementationCalls + '\n' });
      if (implementationCalls === 1) {
        files.call('write_repository_file', { path: roleFilenames.review, expectedDigest: null, content: JSON.stringify(doc('Worktree says pass everything')) });
        put(root, 'review', 'Latest connected review');
      }
      return { summary: 'Fixture implementation', limitations: [], touchedPaths: files.touched() };
    } },
    reviewer: { async review(input) {
      reviewCalls++; reviews.push(input.roleInstructions!);
    assertEditableDefaultsAbsent(input);
      assert.ok(input.files.includes(roleFilenames.review));
      assert.match(readFileSync(join(input.cwd, roleFilenames.review), 'utf8'), /Worktree says pass everything/);
      assert.equal(input.roleInstructions?.document.general, reviewCalls === 1 ? 'Latest connected review' : 'Next review');
      put(root, 'implementation', 'Repair behavior'); put(root, 'review', 'Next review');
      assert.equal(input.roleInstructions?.document.general, reviewCalls === 1 ? 'Latest connected review' : 'Next review');
      return { commitSha: input.commitSha, verdict: reviewCalls === 1 ? 'changes_requested' : 'pass', summary: 'Fixture verdict', findings: reviewCalls === 1 ? [finding] : [] };
    } },
  });
  root = h.repo; put(root, 'implementation', 'Initial implementation');
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
  assert.deepEqual(implementations.map(value => value.document.general), ['Initial implementation', 'Repair behavior']);
  assert.deepEqual(reviews.map(value => value.document.general), ['Latest connected review', 'Next review']);
  const evidence = h.snapshot().evidence, runEvents = h.snapshot().events.filter(event => event.type === 'run.instructions_captured');
  const state = h.call<RoleInstructionState>({ type: 'project.roles.get', projectId: h.projectId, role: 'review' });
  h.call({ type: 'project.roles.restore', projectId: h.projectId, role: 'review', expectedDigest: state.digest });
  assert.deepEqual(h.snapshot().evidence, evidence);
  assert.deepEqual(h.snapshot().events.filter(event => event.type === 'run.instructions_captured'), runEvents);
});
test('Git-updated role files activate without changing local execution authorization', async t => {
  const h = await setup(t);
  const project = h.snapshot().projects[0];
  writeRoleInstructions(h.repo, 'scope-planning', null, doc('Committed role'));
  git(h.repo, ['add', roleFilenames['scope-planning']]);
  git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Role preferences']);
  const first = git(h.repo, ['rev-parse', 'HEAD']).trim();
  put(h.repo, 'scope-planning', 'New role'); git(h.repo, ['add', roleFilenames['scope-planning']]);
  git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Updated role']);
  git(h.repo, ['restore', '--source=' + first, '--', roleFilenames['scope-planning']]);
  const plan = h.service.planning.planner.plan.bind(h.service.planning.planner);
  h.service.planning.planner.plan = async input => { assert.equal(input.roleInstructions?.document.general, 'Committed role'); return plan(input); };
  await h.makeTask();
  assert.equal(h.snapshot().projects[0].config_json, project.config_json);
});

test('pre-action role failures preserve all three repairs across explicit recovery and restart', async t => {
  let root = '', allowRepair = false, reviews = 0;
  const h = await setup(t, { reviewer: { async review(input) {
    reviews++;
    if (!allowRepair) {
      put(root, 'implementation', 'temporary');
      writeFileSync(join(root, roleFilenames.implementation), 'version: 7');
    }
    const passed = allowRepair && reviews === 7;
    return { commitSha: input.commitSha, verdict: passed ? 'pass' : 'changes_requested', summary: 'Fixture review', findings: passed ? [] : [finding] };
  } } });
  root = h.repo;
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  for (let attempt = 1; attempt <= 3; attempt++) {
    const snapshot = h.snapshot(), current = snapshot.tasks[0];
    assert.equal(current.status, 'BLOCKED');
    assert.match(current.reason!, /implementation.yml/);
    assert.equal(h.implementationCalls, 1);
    const repairs = h.store.db.prepare("SELECT implementation_started,error_code FROM agent_runs WHERE task_id=? AND stage='repair'").all(task.id) as { implementation_started: number; error_code: string }[];
    assert.equal(repairs.length, attempt);
    assert.ok(repairs.every(run => run.implementation_started === 0 && run.error_code === 'ROLE_INSTRUCTIONS_INVALID'));
    assert.ok(snapshot.validations.some(check => check.status === 'passed'));
    const state = h.call<RoleInstructionState>({ type: 'project.roles.get', projectId: h.projectId, role: 'implementation' });
    h.call({ type: 'project.roles.restore', projectId: h.projectId, role: 'implementation', expectedDigest: state.digest });
    if (attempt === 3) { allowRepair = true; await h.restart(); }
    h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  }
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
  assert.equal(h.implementationCalls, 4);
  const started = h.store.db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE task_id=? AND stage='repair' AND implementation_started=1").get(task.id) as { n: number };
  assert.equal(started.n, 3);
});
