import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { git } from '../apps/factory-service/src/git/workspaces.js';
import type { WorkspaceDetails } from '../packages/contracts/src/index.js';
import { FixtureValidator, setup, implemented, check, waitFor, finalCommand, configureYaml } from './helpers/build.js';

for (const result of ['passed', 'failed', 'not_run', 'stale'] as const) test(`human verification ${result} is recorded without rerunning implementation and enforced at acceptance`, async t => {
  let reviewPrompt = '';
  const h = await setup(t, { commands: [], reviewer: { async review(input) { reviewPrompt = input.prompt; return { commitSha: input.commitSha, verdict: 'pass', summary: 'Fixture review', findings: [] }; } } });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  let task = h.snapshot().tasks[0];
  const details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
  const report = { type: 'task.recordVerification' as const, taskId: task.id, expectedVersion: task.version, expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest, name: 'Packaged native exercise', result: result === 'stale' ? 'passed' as const : result, notes: 'Disposable fixture: checked permission states and unfocused delivery.' };
  assert.equal(h.service.dispatch({ ...report, expectedHead: '0'.repeat(40) }).ok, false);
  assert.equal(h.snapshot().manualVerifications.length, 0);
  h.call(report);
  assert.equal(h.snapshot().manualVerifications[0].actor, 'local-human');
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED', 'Recording must not accept or restart the task');
  task = h.snapshot().tasks[0];
  if (result === 'stale') {
    writeFileSync(join(details.path, 'greeting.cjs'), implemented + '// changed after the human exercise\n');
    await h.service.builds.workspaces.commit(task, h.snapshot().workspaces[0], ['greeting.cjs']);
  }
  h.configure([check]);
  h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  const state = h.snapshot();
  assert.equal(h.implementationCalls, 1, 'Manual verification recovery must not rerun the builder');
  assert.match(reviewPrompt, /local-human observations/); assert.match(reviewPrompt, /checked permission states/);
  if (result === 'passed') {
    assert.equal(state.tasks[0].status, 'FINAL_REVIEW', state.tasks[0].reason ?? '');
    const evidence = JSON.parse(state.evidence.at(-1)!.body_json);
    assert.equal(evidence.manualChecks[0].status, 'passed');
    assert.equal(evidence.manualChecks[0].commit_sha, details.currentHead);
    assert.equal(evidence.manualChecks[0].actor, 'local-human');
  } else {
    assert.equal(state.tasks[0].status, 'BLOCKED'); assert.equal(state.evidence.length, 0);
    assert.match(state.tasks[0].reason ?? '', /Human-reported verification failed, was not run, or is stale/);
  }
});

test('native npm setup failures return to the builder so it can request approved lifecycle scripts', async t => {
  let checks = 0;
  const h = await setup(t, {
    implementer: { async implement(input) {
      const files = new WorkspaceFiles(input.cwd, input.guard);
      files.call('write_repository_file', { path: 'package.json', content: '{"name":"fixture","version":"1.0.0"}', expectedDigest: null });
      const missing = await input.runVerification!();
      assert.equal(missing.passed, false); assert.match(missing.message ?? '', /npm ci/);
      const repaired = await input.requestDependencies!({ manager: 'npm', operation: 'verify', directory: '.', reason: 'Native addon install scripts are required.', runScripts: true });
      assert.equal(repaired.status, 'succeeded');
      assert.equal((await input.runVerification!()).passed, true);
      return { summary: 'Native setup resolved through approval', limitations: [], touchedPaths: files.touched() };
    } },
    validator: { async run(input) {
      if (input.command.name.startsWith('Approved')) {
        assert.equal(input.networkAccess, true); assert.ok(input.command.argv.includes('--ignore-scripts=false'));
        return { exitCode: 0, log: 'Native addon installed' };
      }
      return ++checks === 1 ? { exitCode: 1, log: 'Error: Could not locate the bindings file.' } : { exitCode: 0, log: 'Tests pass' };
    } },
  });
  h.approve(await h.makeTask());
  await waitFor(() => h.snapshot().dependencyRequests.some(request => request.status === 'pending'));
  const request = h.snapshot().dependencyRequests[0];
  assert.equal(JSON.parse(request.body_json).runScripts, true);
  h.call({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'approve' });
  await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0);
});

for (const manager of ['npm', 'cargo'] as const) for (const outcome of ['passed', 'failed', 'later edit'] as const) test(`approved ${manager} verification captures commit evidence and enforces ${outcome}`, async t => {
  let verificationCalls = 0;
  const h = await setup(t, {
    implementer: { async implement(input) {
      const files = new WorkspaceFiles(input.cwd, input.guard);
      const manifest = manager === 'npm' ? 'package.json' : 'native/Cargo.toml';
      files.call('write_repository_file', { path: manifest, content: manager === 'npm' ? '{"name":"fixture","version":"1.0.0"}' : '[package]\nname="fixture"\nversion="1.0.0"\n', expectedDigest: null });
      const result = await input.requestDependencies!({ manager, operation: 'verify', directory: manager === 'npm' ? '.' : 'native', reason: 'Capture the missing clean or native check.', runScripts: false });
      assert.equal(result.approved, true); assert.equal(result.status, outcome === 'failed' ? 'failed' : 'succeeded');
      assert.match(result.commitSha!, /^[a-f0-9]{40}$/); assert.ok(result.validationId);
      if (outcome === 'later edit') {
        const before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
        files.call('write_repository_file', { path: 'greeting.cjs', content: implemented, expectedDigest: before.digest });
      }
      assert.equal((await input.runVerification!()).passed, true);
      return { summary: 'Verification fixtures', limitations: [], touchedPaths: files.touched() };
    } },
    validator: { async run(input) {
      if (input.command.name.startsWith('Approved')) {
        verificationCalls++;
        assert.equal(input.networkAccess, manager === 'npm');
        assert.deepEqual(input.command.argv, manager === 'npm' ? ['npm', 'ci', '--include=dev', '--no-audit', '--no-fund', '--ignore-scripts'] : ['cargo', 'check', '--locked', '--offline']);
        if (manager === 'cargo') { assert.ok(input.cwd.endsWith('/native')); assert.equal(input.workspaceRoot, input.cwd.slice(0, -7)); }
        return { exitCode: outcome === 'failed' ? 7 : 0, log: outcome === 'failed' ? 'Native check failed' : 'Approved check passed' };
      }
      return { exitCode: 0, log: 'Configured checks passed' };
    } },
  });
  h.approve(await h.makeTask());
  await waitFor(() => h.snapshot().dependencyRequests.some(row => row.status === 'pending'));
  const request = h.snapshot().dependencyRequests[0];
  assert.equal(verificationCalls, 0);
  h.call({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'approve' });
  await h.service.builds.idle();
  const state = h.snapshot(), check = state.validations.find(check => check.name.startsWith('Approved'))!;
  assert.equal(verificationCalls, 1);
  if (outcome === 'passed') {
    assert.equal(state.tasks[0].status, 'FINAL_REVIEW', state.tasks[0].reason ?? '');
    assert.equal(check.status, 'passed'); assert.equal(check.commit_sha, state.workspaces[0].head_sha);
    const body = JSON.parse(state.evidence.at(-1)!.body_json);
    assert.equal(body.approvedChecks.length, 1); assert.equal(body.approvedChecks[0].approval.id, request.id);
    h.store.db.prepare("UPDATE dependency_requests SET status='interrupted' WHERE id=?").run(request.id);
    assert.throws(() => h.service.builds.evidence.verify(state.tasks[0]), /supplemental verification failed or is stale/);
    h.store.db.prepare("UPDATE dependency_requests SET status='succeeded' WHERE id=?").run(request.id);
    // The input approved by the user must still match the captured command.
    h.store.db.prepare('UPDATE dependency_requests SET body_json=? WHERE id=?').run(JSON.stringify({ ...JSON.parse(request.body_json), argv: ['unexpected'] }), request.id);
    assert.throws(() => h.service.builds.evidence.verify(state.tasks[0]), /provenance/);
  } else {
    assert.equal(state.tasks[0].status, 'BLOCKED'); assert.equal(state.evidence.length, 0);
    assert.equal(check.status, outcome === 'failed' ? 'failed' : 'stale');
    assert.match(state.tasks[0].reason ?? '', /supplemental verification failed or is stale/);
  }
});

for (const manager of ['npm', 'cargo'] as const) test(`dependency approval pauses the builder, prepares ${manager} dependencies, then verifies generated lockfiles`, async t => {
  let installs = 0, resumed = false;
  const manifest = manager === 'npm' ? 'package.json' : 'Cargo.toml';
  const lock = manager === 'npm' ? 'package-lock.json' : 'Cargo.lock';
  const h = await setup(t, {
    implementer: { async implement(input) {
      const files = new WorkspaceFiles(input.cwd, input.guard);
      files.call('write_repository_file', { path: manifest, expectedDigest: null, content: manager === 'npm' ? '{"dependencies":{"example-package":"1.0.0"}}' : '[dependencies]\nexample = "1"\n' });
      const result = await input.requestDependencies!({ manager, operation: 'install', directory: '.', reason: 'Resolve the new declared dependency and regenerate its lockfile.', runScripts: false });
      assert.equal(result.approved, true); assert.equal(result.status, 'succeeded'); assert.equal(result.feedback, 'Use the declared dependency.');
      assert.match(result.log!, /prepared/); resumed = true;
      assert.ok(existsSync(join(input.cwd, lock)));
      assert.equal((await input.runVerification!()).passed, true);
      return { summary: 'Dependencies prepared and verified', limitations: [], touchedPaths: files.touched() };
    } },
    validator: { async run(input) {
      if (input.command.name === 'Approved dependency preparation') {
        installs++; assert.equal(input.networkAccess, true); assert.ok(input.cacheDirectory?.endsWith(h.snapshot().tasks[0].id));
        assert.deepEqual(input.command.argv, manager === 'npm' ? ['npm', 'install', '--include=dev', '--no-audit', '--no-fund', '--ignore-scripts'] : ['cargo', 'fetch']);
        writeFileSync(join(input.cwd, lock), 'prepared dependency metadata\n');
        return { exitCode: 0, log: 'prepared\nTOKEN=private-package-token\n' };
      }
      assert.equal(input.networkAccess, undefined); assert.ok(input.cacheDirectory);
      return { exitCode: 0, log: 'checks passed' };
    } },
  });
  h.approve(await h.makeTask());
  await waitFor(() => h.snapshot().dependencyRequests.some(request => request.status === 'pending'));
  assert.equal(installs, 0); assert.equal(resumed, false);
  const request = h.snapshot().dependencyRequests[0], body = JSON.parse(request.body_json);
  assert.equal(h.snapshot().runs.at(-1)?.status, 'waiting_permission');
  assert.ok(body.manifests.some((item: { path: string }) => item.path === manifest));
  const bad = h.service.dispatch({ type: 'dependency.decide', requestId: request.id, digest: '0'.repeat(64), action: 'approve' });
  assert.equal(bad.ok, false); assert.equal(installs, 0);
  h.call({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'approve', feedback: 'Use the declared dependency.' });
  await h.service.builds.idle();
  const snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? '');
  assert.equal(installs, 1); assert.equal(resumed, true); assert.equal(snapshot.dependencyRequests[0].status, 'succeeded');
  assert.doesNotMatch(JSON.stringify(snapshot.dependencyRequests), /private-package-token/);
  assert.match(git(snapshot.workspaces[0].path, ['show', 'HEAD:' + lock]), /prepared/);
  assert.equal(h.service.dispatch({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'approve' }).ok, false);
});

for (const directory of ['../outside', '/private/tmp', 'linked']) test(`dependency requests reject worktree path escapes: ${directory}`, async t => {
  let commands = 0;
  const h = await setup(t, {
    implementer: { async implement(input) {
      const files = new WorkspaceFiles(input.cwd, input.guard);
      files.call('write_repository_file', { path: 'package.json', content: '{}', expectedDigest: null });
      if (directory === 'linked') symlinkSync(input.cwd, join(input.cwd, 'linked'));
      await input.requestDependencies!({ manager: 'npm', operation: 'install', directory, reason: 'Invalid path fixture', runScripts: false });
      assert.fail('An escaping dependency request must be rejected');
    } },
    validator: { async run() { commands++; return { exitCode: 0, log: '' }; } },
  });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(commands, 0); assert.equal(h.snapshot().dependencyRequests.length, 0);
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
});

for (const decision of ['deny', 'stale', 'cancel', 'restart'] as const) test(`dependency request ${decision} cannot execute packages or replay permission`, async t => {
  let commands = 0, feedback = '';
  const h = await setup(t, {
    implementer: { async implement(input) {
      const files = new WorkspaceFiles(input.cwd, input.guard);
      files.call('write_repository_file', { path: 'package.json', content: '{"dependencies":{"example-package":"1.0.0"}}', expectedDigest: null });
      const result = await input.requestDependencies!({ manager: 'npm', operation: 'resolve', directory: '.', reason: 'Resolve dependencies.', runScripts: false });
      assert.equal(result.approved, false); feedback = result.feedback;
      return { summary: 'Installation was not authorized', blocked: true, limitations: [feedback], touchedPaths: files.touched() };
    } },
    validator: { async run() { commands++; return { exitCode: 0, log: 'fixture checks' }; } },
  });
  h.approve(await h.makeTask());
  await waitFor(() => h.snapshot().dependencyRequests.some(request => request.status === 'pending'));
  const request = h.snapshot().dependencyRequests[0], task = h.snapshot().tasks[0];
  if (decision === 'deny') h.call({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'deny', feedback: 'Use the existing library.' });
  else if (decision === 'stale') {
    writeFileSync(join(h.snapshot().workspaces[0].path, 'package.json'), '{"dependencies":{"changed":"2"}}');
    const result = h.service.dispatch({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'approve' });
    assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'STALE_EVIDENCE');
  } else if (decision === 'cancel') h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Cancel pending installation' });
  else await h.restart();
  await h.service.builds.idle();
  const row = h.snapshot().dependencyRequests[0];
  assert.notEqual(row.status, 'pending'); assert.notEqual(row.status, 'approved'); assert.notEqual(row.status, 'succeeded');
  if (decision === 'deny') assert.equal(feedback, 'Use the existing library.');
  assert.equal(h.snapshot().events.filter(event => event.type === 'dependency.completed').length, 0);
  assert.equal(commands, 0); assert.equal(h.snapshot().reviews.length, 0);
  assert.equal(h.service.dispatch({ type: 'dependency.decide', requestId: request.id, digest: request.sha256_digest, action: 'approve' }).ok, false);
});

test('YAML initializes every new worktree before implementation and verifies afterward; retries reuse successful setup', async t => {
  const calls: { name: string; network: boolean }[] = [], runner = new FixtureValidator();
  const h = await setup(t, { validator: { async run(input) { calls.push({ name: input.command.name, network: input.networkAccess === true }); return runner.run(input); } } });
  await configureYaml(h, { network: true, allowNetwork: true });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  let snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? '');
  assert.deepEqual(calls, [{ name: 'Prepare dependencies', network: true }, { name: 'Tests', network: false }]);
  assert.equal(snapshot.initializations[0].status, 'succeeded');
  assert.equal(readFileSync(join(snapshot.workspaces[0].path, 'node_modules/ready'), 'utf8'), 'ready');
  assert.ok(JSON.parse(snapshot.evidence[0].body_json).initialization);
  // Stop at an explicit recovery gate and verify setup is not repeated automatically.
  h.service.builds.invalidate(snapshot.tasks[0], 'Fixture needs revalidation');
  h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  assert.equal(h.snapshot().initializations.length, 1);
  h.approve(await h.makeTask('Second worktree')); await h.service.builds.idle();
  assert.equal(h.snapshot().initializations.length, 2);
  assert.equal(calls.filter(call => call.name === 'Prepare dependencies').length, 2);
  snapshot = h.snapshot(); assert.ok(snapshot.tasks.every(task => task.status === 'FINAL_REVIEW'));
});
test('initialization failure blocks before implementation without consuming repair budget, then retries on resume', async t => {
  let fail = true;
  const runner = new FixtureValidator();
  const h = await setup(t, { validator: { async run(input) { if (input.command.name === 'Prepare dependencies' && fail) { input.onOutput('setup failed'); return { exitCode: 7, log: 'setup failed' }; } return runner.run(input); } } });
  await configureYaml(h); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.implementationCalls, 0);
  assert.equal(h.snapshot().initializations[0].status, 'failed'); assert.equal(h.snapshot().validations.length, 0);
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0);
  fail = false; h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? ''); assert.equal(h.snapshot().initializations.length, 2); assert.equal(h.implementationCalls, 1);
});
test('initialization cancellation preserves logs and worktree and resumes explicitly', async t => {
  let hang = true, started = false;
  const runner = new FixtureValidator();
  const h = await setup(t, { validator: { async run(input) {
    if (input.command.name === 'Prepare dependencies' && hang) { started = true; input.onOutput('partial initialization\nAPI_TOKEN=secret-value\n'); await new Promise<void>((_resolve, reject) => input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); }
    return runner.run(input);
  } } });
  await configureYaml(h); h.approve(await h.makeTask()); await waitFor(() => started);
  const task = h.snapshot().tasks[0]; h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Stop setup' }); await h.service.builds.idle();
  assert.equal(h.snapshot().initializations[0].status, 'cancelled'); assert.match(h.snapshot().initializations[0].log_text, /partial initialization/); assert.doesNotMatch(h.snapshot().initializations[0].log_text, /secret-value/); assert.equal(h.implementationCalls, 0);
  hang = false; h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle(); assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
});
test('initialization source edits are preserved and block implementation', async t => {
  const h = await setup(t);
  await configureYaml(h, { commands: [{ name: 'Mutate', run: [process.execPath, '-e', "require('fs').writeFileSync('greeting.cjs','// hook source edit')"], timeout_seconds: 2 }] });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.match(h.snapshot().tasks[0].reason!, /changed source/); assert.equal(h.implementationCalls, 0); assert.match(readFileSync(join(h.snapshot().workspaces[0].path, 'greeting.cjs'), 'utf8'), /hook source edit/);
});
test('missing local initialization network permission cannot create a worktree', async t => {
  const h = await setup(t); await configureYaml(h, { network: true, allowNetwork: false });
  const task = await h.makeTask(), plan = h.snapshot().plans.find(plan => plan.task_id === task.id)!;
  const result = h.service.dispatch({ type: 'task.reviewPlan', taskId: task.id, expectedVersion: task.version, revisionId: plan.id, digest: plan.sha256_digest, action: 'approve' });
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.error.message, /Allow it locally/);
  assert.equal(h.snapshot().workspaces.length, 0); assert.equal(h.implementationCalls, 0);
});
test('explicit initialize recovery reruns setup then validates without another implementation', async t => {
  const h = await setup(t); await configureYaml(h); h.approve(await h.makeTask()); await h.service.builds.idle();
  h.service.builds.invalidate(h.snapshot().tasks[0], 'Dependencies removed');
  const task = h.snapshot().tasks[0], details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
  h.call({ type: 'task.resume', taskId: task.id, expectedVersion: task.version, stage: 'initialize', expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? ''); assert.equal(h.snapshot().initializations.length, 2); assert.equal(h.implementationCalls, 1);
});
test('uncommitted YAML blocks approval dispatch before creating a worktree', async t => {
  const h = await setup(t); await configureYaml(h, { commit: false });
  const task = await h.makeTask(), plan = h.snapshot().plans.find(plan => plan.task_id === task.id)!;
  const result = h.service.dispatch({ type: 'task.reviewPlan', taskId: task.id, expectedVersion: task.version, revisionId: plan.id, digest: plan.sha256_digest, action: 'approve' });
  assert.equal(result.ok, false); if (!result.ok) assert.match(result.error.message, /Commit/);
  assert.equal(h.snapshot().workspaces.length, 0); assert.equal(h.snapshot().tasks[0].approved_plan_revision_id, null);
});
test('restart interrupts initialization and retries it without assuming success', async t => {
  const h = await setup(t); await configureYaml(h); h.approve(await h.makeTask()); await h.service.builds.idle();
  const task = h.snapshot().tasks[0], initialization = h.snapshot().initializations[0];
  h.store.db.prepare("UPDATE tasks SET status='BUILDING' WHERE id=?").run(task.id);
  h.store.db.prepare("UPDATE initialization_runs SET status='running',finished_at=NULL WHERE id=?").run(initialization.id);
  h.store.db.prepare("UPDATE agent_runs SET status='running',finished_at=NULL WHERE id=?").run(initialization.run_id);
  await h.restart();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().initializations[0].status, 'interrupted');
  h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? ''); assert.equal(h.snapshot().initializations[1].status, 'succeeded'); assert.equal(h.implementationCalls, 1);
});
test('changed worktree YAML cannot weaken verification or authorize final acceptance', async t => {
  const h = await setup(t); await configureYaml(h); h.approve(await h.makeTask()); await h.service.builds.idle();
  const workspace = h.snapshot().workspaces[0];
  writeFileSync(join(workspace.path, '.kulumin.yml'), 'version: 1\nworktree_init: {commands: []}\nverification: {commands: []}\n');
  assert.equal(h.service.dispatch(finalCommand(h)).ok, false);
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().tasks[0].accepted_commit_sha, null);
});
test('repeated setup failures do not exhaust implementation attempts', async t => {
  let ready = false;
  const runner = new FixtureValidator();
  const h = await setup(t, { validator: { async run(input) { return !ready && input.command.name === 'Prepare dependencies' ? { exitCode: 1, log: 'Dependencies unavailable' } : runner.run(input); } } });
  await configureYaml(h); h.approve(await h.makeTask()); await h.service.builds.idle();
  for (let attempt = 0; attempt < 3; attempt++) { h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle(); }
  assert.equal(h.implementationCalls, 0); assert.equal(h.snapshot().initializations.length, 4);
  ready = true; h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? ''); assert.equal(h.implementationCalls, 1);
});

