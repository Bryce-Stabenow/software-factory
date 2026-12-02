import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CodexError } from '../apps/factory-service/src/agents/rpc.js';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { git } from '../apps/factory-service/src/git/workspaces.js';
import type { ReviewAdapter } from '../apps/factory-service/src/agents/codex.js';
import type { ValidationAdapter } from '../apps/factory-service/src/checks/validation.js';
import type { Command, WorkspaceDetails } from '../packages/contracts/src/index.js';
import { setup, implemented, check, finalCommand, finding, configureYaml } from './helpers/build.js';

test('delivery merges only the accepted commit, protects dirty and stale checkouts, and survives restart', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  let task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  const merge = (defaultHead = h.mainHead) => h.service.dispatch({ type: 'delivery.merge', taskId: task.id, expectedVersion: task.version, expectedHead: workspace.head_sha!, expectedDefaultHead: defaultHead });
  assert.equal(merge().ok, false); // Human acceptance is mandatory.
  h.call(finalCommand(h)); task = h.snapshot().tasks[0];
  const dirty = merge(); assert.equal(dirty.ok, false); if (!dirty.ok) assert.match(dirty.error.message, /Commit or stash/);
  assert.equal(readFileSync(join(h.repo, 'keep-dirty.txt'), 'utf8'), 'Never overwrite my main checkout.\n');
  rmSync(join(h.repo, 'keep-dirty.txt'));
  const stale = merge('0'.repeat(40)); assert.equal(stale.ok, false); if (!stale.ok) assert.equal(stale.error.code, 'STALE_EVIDENCE');
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), h.mainHead);
  assert.equal(merge().ok, true);
  assert.equal(h.snapshot().tasks[0].status, 'MERGED');
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), workspace.head_sha);
  assert.equal(readFileSync(join(h.repo, 'greeting.cjs'), 'utf8'), implemented);
  assert.equal(existsSync(workspace.path), false);
  assert.equal(h.snapshot().workspaces[0].cleanup_status, 'removed');
  assert.ok(h.snapshot().events.some(event => event.type === 'delivery.mergeRecorded'));
  await h.restart(); assert.equal(h.snapshot().tasks[0].status, 'MERGED');
  assert.equal(h.snapshot().workspaces[0].cleanup_status, 'removed');
});

test('delivery merges diverged branches and rejects conflicts without changing either checkout', async t => {
  for (const conflict of [false, true]) {
    const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
    rmSync(join(h.repo, 'keep-dirty.txt'));
    writeFileSync(join(h.repo, conflict ? 'greeting.cjs' : 'other.txt'), conflict ? 'exports.greet = () => "conflicting greeting";\n' : 'Independent main change\n');
    git(h.repo, ['add', '--all']); git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Concurrent default-branch change']);
    const before = git(h.repo, ['rev-parse', 'HEAD']).trim(), task = h.snapshot().tasks[0];
    const result = h.service.dispatch({ type: 'delivery.merge', taskId: task.id, expectedVersion: task.version, expectedHead: task.accepted_commit_sha!, expectedDefaultHead: before });
    assert.equal(result.ok, !conflict, JSON.stringify(result));
    if (conflict) {
      assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), before);
      assert.equal(git(h.repo, ['status', '--porcelain']).trim(), '');
      assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
      assert.equal(git(h.snapshot().workspaces[0].path, ['status', '--porcelain']).trim(), '');
    } else {
      assert.equal(h.snapshot().tasks[0].status, 'MERGED');
      assert.equal(git(h.repo, ['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(' ').length, 3);
      assert.equal(readFileSync(join(h.repo, 'other.txt'), 'utf8'), 'Independent main change\n');
      assert.equal(readFileSync(join(h.repo, 'greeting.cjs'), 'utf8'), implemented);
    }
  }
});

test('delivery pushes pinned task and merged default commits and preserves newer remote history', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
  const remote = join(h.directory, 'remote.git'); execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' });
  git(h.repo, ['remote', 'add', 'origin', remote]);
  let task = h.snapshot().tasks[0]; const workspace = h.snapshot().workspaces[0];
  const push = (target: 'task' | 'default', expectedHead = task.accepted_commit_sha!, remoteName = 'origin') => h.service.handle({ type: 'delivery.push', taskId: task.id, expectedVersion: task.version, target, remote: remoteName, expectedHead });
  assert.equal((await push('default')).ok, false);
  assert.equal((await push('task', '0'.repeat(40))).ok, false);
  assert.equal((await push('task', task.accepted_commit_sha!, '--all')).ok, false);
  assert.equal((await push('task')).ok, true);
  assert.equal(git(remote, ['rev-parse', `refs/heads/${workspace.branch}`]).trim(), task.accepted_commit_sha);
  rmSync(join(h.repo, 'keep-dirty.txt'));
  h.call({ type: 'delivery.merge', taskId: task.id, expectedVersion: task.version, expectedHead: task.accepted_commit_sha!, expectedDefaultHead: h.mainHead });
  task = h.snapshot().tasks[0]; assert.equal((await push('default')).ok, true);
  assert.equal(git(remote, ['rev-parse', 'refs/heads/main']).trim(), task.accepted_commit_sha);
  const ahead = git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit-tree', `${task.accepted_commit_sha}^{tree}`, '-p', task.accepted_commit_sha!, '-m', 'Newer remote commit']).trim();
  git(h.repo, ['push', 'origin', `${ahead}:refs/heads/main`]);
  const rejected = await push('default'); assert.equal(rejected.ok, false);
  assert.equal(git(remote, ['rev-parse', 'refs/heads/main']).trim(), ahead);
  assert.equal(h.snapshot().tasks[0].status, 'MERGED');
  assert.equal(h.snapshot().events.filter(event => event.type === 'delivery.pushed').length, 2);
});

test('delivery refuses worktree edits after acceptance', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
  const task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  writeFileSync(join(workspace.path, 'greeting.cjs'), '// Changed after acceptance\n');
  const result = h.service.dispatch({ type: 'delivery.merge', taskId: task.id, expectedVersion: task.version, expectedHead: task.accepted_commit_sha!, expectedDefaultHead: h.mainHead });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'STALE_EVIDENCE');
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), h.mainHead);
});

test('workspace inspection captures substantial changes completely and flags oversized evidence', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  writeFileSync(join(workspace.path, 'evidence.txt'), 'Reviewable source line\n'.repeat(9000) + 'END OF COMPLETE EVIDENCE\n');
  git(workspace.path, ['add', 'evidence.txt']);
  git(workspace.path, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Substantial review evidence']);
  const complete = h.service.builds.workspaces.inspect(task);
  assert.ok(complete.diff.length > 150000);
  assert.equal(complete.truncated, false);
  assert.match(complete.diff, /END OF COMPLETE EVIDENCE/);
  writeFileSync(join(workspace.path, 'evidence.txt'), 'Oversized source line\n'.repeat(30000) + 'END OF OVERSIZED EVIDENCE\n');
  const oversized = h.service.builds.workspaces.inspect(task);
  assert.equal(oversized.truncated, true);
  assert.doesNotMatch(oversized.diff, /END OF OVERSIZED EVIDENCE/);
});

test('review excludes inherited default-branch changes after integrating main into a task', async t => {
  const prompts: string[] = [];
  const h = await setup(t, { reviewer: { async review(input) { prompts.push(input.prompt); return { commitSha: input.commitSha, verdict: 'pass', summary: 'Task contribution reviewed.', findings: [] }; } } });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  const workspace = h.snapshot().workspaces[0];
  writeFileSync(join(h.repo, 'inherited-large.txt'), 'Inherited main change\n'.repeat(15000));
  writeFileSync(join(h.repo, 'inherited-image.png'), Buffer.from([0, 1, 2, 3]));
  git(h.repo, ['add', '--', 'inherited-large.txt', 'inherited-image.png']);
  git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Independent main updates']);
  const integratedBase = git(h.repo, ['rev-parse', 'HEAD']).trim();
  git(workspace.path, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'merge', '--no-edit', '--no-gpg-sign', 'main']);
  const details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: workspace.task_id });
  assert.equal(details.base_sha, h.mainHead); // Creation provenance is preserved.
  assert.equal(details.reviewBaseSha, integratedBase);
  assert.equal(details.truncated, false); assert.equal(details.dirty, false);
  assert.deepEqual(details.changedFiles, ['greeting.cjs']);
  assert.doesNotMatch(details.diff, /Inherited main change/);
  h.resume(h.snapshot().tasks[0], 'validate', details); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
  assert.match(prompts.at(-1)!, new RegExp(`Base: ${integratedBase}`));
  assert.doesNotMatch(prompts.at(-1)!, /inherited-image\.png|inherited-large\.txt/);
  assert.equal(JSON.parse(h.snapshot().evidence.at(-1)!.body_json).baseSha, integratedBase);
  h.call(finalCommand(h));
  // Main moving forward without being merged into this task does not change its review base.
  writeFileSync(join(h.repo, 'later-main.txt'), 'Another independent change\n');
  git(h.repo, ['add', '--', 'later-main.txt']);
  git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Later main change']);
  h.call({ type: 'workspace.inspect', taskId: workspace.task_id });
  assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
});

test('a review-base change during independent review cannot authorize acceptance', async t => {
  let repo = '';
  const h = await setup(t, { reviewer: { async review(input) {
    git(repo, ['merge', '--ff-only', input.commitSha]);
    return { commitSha: input.commitSha, verdict: 'pass', summary: 'Must be rejected after baseline changed.', findings: [] };
  } } }); repo = h.repo;
  h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
  assert.match(h.snapshot().tasks[0].reason!, /changed during review/);
  assert.equal(h.snapshot().evidence.length, 0);
});

test('defaults-only settings retain exact YAML and final review evidence', async t => {
  const h = await setup(t); await configureYaml(h);
  h.approve(await h.makeTask()); await h.service.builds.idle();
  const before = h.snapshot();
  assert.equal(before.tasks[0].status, 'FINAL_REVIEW');
  const project = before.projects[0];
  const state = h.call<import('../packages/contracts/src/index.js').RepositoryConfigurationState>({ type: 'project.configuration.get', projectId: project.id });
  const yaml = readFileSync(join(h.repo, '.kulumin.yml'), 'utf8');
  h.call({ type: 'project.configuration.save', projectId: project.id, expectedVersion: project.version, expectedDigest: state.digest, configuration: state.configuration!, local: { ...state.local, provider: 'fake', planningModel: 'new-plan', implementationModel: 'new-build', reviewModel: 'new-review' } });
  const after = h.snapshot();
  assert.equal(readFileSync(join(h.repo, '.kulumin.yml'), 'utf8'), yaml);
  assert.deepEqual(after.validations, before.validations);
  assert.deepEqual(after.evidence, before.evidence);
  assert.equal(after.tasks[0].status, 'FINAL_REVIEW');
  assert.equal(after.tasks[0].provider_policy_json, before.tasks[0].provider_policy_json);
});

test('application attempt limit governs existing tasks and can be raised for an explicit retry', async t => {
  const h = await setup(t, { implementer: { async implement() { throw new Error('Fixture implementation failed'); } } });
  h.call({ type: 'settings.update', settings: { workerLimit: 2, maxImplementationAttempts: 1 } });
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
  assert.throws(() => h.resume(h.snapshot().tasks[0], 'implement'), /attempt limit/);
  h.call({ type: 'settings.update', settings: { workerLimit: 2, maxImplementationAttempts: 3 } });
  h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle();
  assert.equal((h.store.db.prepare("SELECT COUNT(*) AS n FROM agent_runs WHERE stage='implement' AND implementation_started=1").get() as { n: number }).n, 2);
});

test('implementation verifies, fixes failures and reruns in one session before independent review', async t => {
  let checks = 0, sessions = 0, reviews = 0;
  const h = await setup(t, {
    validator: { async run() { checks++; return { exitCode: checks === 1 ? 1 : 0, log: checks === 1 ? 'formal greeting assertion failed' : 'greeting tests passed' }; } },
    implementer: { async implement(input) {
      sessions++;
      const files = new WorkspaceFiles(input.cwd, input.guard);
      let before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
      files.call('write_repository_file', { path: 'greeting.cjs', expectedDigest: before.digest, content: implemented });
      const failed = await input.runVerification!();
      assert.equal(failed.passed, false); assert.match(failed.checks[0].log, /formal greeting assertion failed/);
      before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
      files.call('write_repository_file', { path: 'greeting.cjs', expectedDigest: before.digest, content: implemented + '// fixed after feedback\n' });
      assert.equal((await input.runVerification!()).passed, true);
      return { summary: 'Implemented and verified in one session', limitations: [], touchedPaths: files.touched() };
    } },
    reviewer: { async review(input) {
      reviews++; assert.equal(checks, 2); assert.match(input.prompt, /All checks passed: Tests/); assert.doesNotMatch(input.prompt, /greeting tests passed/);
      return { commitSha: input.commitSha, verdict: 'pass', summary: 'Independent review passed', findings: [] };
    } },
  });
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  const snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? '');
  assert.equal(sessions, 1); assert.equal(checks, 2); assert.equal(reviews, 1);
  assert.equal(snapshot.runs.filter(run => run.stage === 'validate').length, 0);
  assert.equal(snapshot.runs.filter(run => run.stage === 'repair').length, 0);
  assert.equal(snapshot.validations.filter(check => check.status === 'passed' && check.commit_sha === snapshot.workspaces[0].head_sha).length, 1);
});

test('resumed implementation receives prior findings, checks and summaries and can verify existing changes', async t => {
  let sessions = 0, reviews = 0;
  const h = await setup(t, {
    implementer: { async implement(input) {
      sessions++;
      if (sessions === 2) throw new Error('repair interrupted');
      if (sessions === 3) {
        assert.match(input.prompt, /Previously missed formal branch/);
        assert.match(input.prompt, /Original scoped implementation/);
        const context = JSON.parse(input.prompt.split('Defects and human feedback: ')[1]);
        assert.match(context.checks, /No current failing check evidence/); assert.doesNotMatch(context.checks, /greeting tests passed|All checks passed/);
        assert.match(input.prompt, /"workspace":/);
        assert.equal((await input.runVerification!()).passed, true);
        return { summary: 'Resumed and verified preserved implementation', limitations: [], touchedPaths: [] };
      }
      const files = new WorkspaceFiles(input.cwd, input.guard);
      const before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
      files.call('write_repository_file', { path: 'greeting.cjs', expectedDigest: before.digest, content: implemented });
      return { summary: 'Original scoped implementation', limitations: [], touchedPaths: files.touched() };
    } },
    reviewer: { async review(input) {
      reviews++;
      return { commitSha: input.commitSha, verdict: reviews === 1 ? 'changes_requested' : 'pass', summary: reviews === 1 ? 'Previously missed formal branch' : 'Resolved', findings: reviews === 1 ? [{ severity: 'medium', file: 'greeting.cjs', line: 1, title: 'Previously missed formal branch', rationale: 'Inspect preserved work', suggestedFix: 'Verify the formal branch' }] : [] };
    } },
  });
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
  h.resume(h.snapshot().tasks[0], 'implement'); await h.service.builds.idle();
  assert.equal(sessions, 3); assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
});

test('edits after agent verification cannot reach review with stale checks', async t => {
  let reviews = 0;
  const h = await setup(t, {
    implementer: { async implement(input) {
      writeFileSync(join(input.cwd, 'greeting.cjs'), implemented);
      assert.equal((await input.runVerification!()).passed, true);
      writeFileSync(join(input.cwd, 'greeting.cjs'), implemented + '// unverified edit\n');
      return { summary: 'Edited after verification', limitations: [], touchedPaths: ['greeting.cjs'] };
    } },
    reviewer: { async review(input) { reviews++; return { commitSha: input.commitSha, verdict: 'pass', summary: 'Unexpected review', findings: [] }; } },
  });
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(reviews, 0);
  assert.match(h.snapshot().tasks[0].reason ?? '', /final version/);
});

test('verification timeout returns captured results to the same agent and does not spend a repair', async t => {
  let calls = 0;
  const h = await setup(t, {
    validator: { async run(input) {
      calls++;
      if (calls === 1) { input.onOutput('Partial build output before timeout'); throw new CodexError('VALIDATION_TIMEOUT', 'Fixture timed out'); }
      return { exitCode: 0, log: 'Build passed' };
    } },
    implementer: { async implement(input) {
      writeFileSync(join(input.cwd, 'greeting.cjs'), implemented);
      const timedOut = await input.runVerification!();
      assert.equal(timedOut.passed, false); assert.equal(timedOut.checks[0].status, 'timed_out');
      assert.match(timedOut.checks[0].log, /Partial build output/);
      assert.equal((await input.runVerification!()).passed, true);
      return { summary: 'Verified after timeout', limitations: [], touchedPaths: ['greeting.cjs'] };
    } },
  });
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0);
  assert.equal(h.snapshot().validations.some(check => check.status === 'running'), false);
});

function prepareOverride(h: Awaited<ReturnType<typeof setup>>) {
  const task = h.snapshot().tasks[0];
  const details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
  return h.call({ type: 'task.prepareOverride', taskId: task.id, expectedVersion: h.snapshot().tasks[0].version, expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest });
}
function overrideCommand(h: Awaited<ReturnType<typeof setup>>, feedback = 'Accepting the known failures for local inspection.'): Command {
  return { ...finalCommand(h), action: 'accept_override', feedback } as Command;
}

test('override accepts failed checks honestly, retains evidence across restart, and supports delivery', async t => {
  const validator: ValidationAdapter = { async run() { return { exitCode: 2, log: 'AssertionError: formal greeting is wrong' }; } };
  const h = await setup(t, { validator }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
  prepareOverride(h);
  const before = h.snapshot(), bundle = before.evidence.at(-1)!, body = JSON.parse(bundle.body_json);
  assert.equal(body.mode, 'override'); assert.equal(body.checks[0].status, 'failed'); assert.equal(body.checks[0].exitCode, 2);
  assert.equal(body.review, null); assert.equal(body.pipelineBlocker.failure.category, 'repair_limit');
  assert.equal(h.service.dispatch(finalCommand(h)).ok, false, 'normal acceptance cannot accept failed evidence');
  assert.throws(() => h.service.workflow.transition(before.tasks[0].id, before.tasks[0].version, 'ACCEPTED', 'bypass'), /explicit human override/);
  assert.equal(h.service.dispatch(overrideCommand(h, '   ')).ok, false, 'an override reason is required');
  h.call(overrideCommand(h));
  const accepted = h.snapshot(); assert.equal(accepted.tasks[0].status, 'ACCEPTED'); assert.equal(accepted.tasks[0].accepted_commit_sha, bundle.commit_sha);
  assert.equal(accepted.validations.at(-1)?.status, 'failed'); assert.equal(accepted.reviews.length, 0);
  const approval = accepted.approvals.find(approval => approval.action === 'accept_override')!;
  assert.equal(approval.artifact_id, bundle.id); assert.equal(approval.artifact_digest, bundle.sha256_digest); assert.match(approval.feedback, /known failures/);
  h.call({ type: 'delivery.inspect', taskId: accepted.tasks[0].id });
  await h.restart(); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
  assert.equal(h.snapshot().evidence.at(-1)?.body_json, bundle.body_json);
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), h.mainHead);
  writeFileSync(join(h.snapshot().workspaces[0].path, 'greeting.cjs'), implemented + '// later edit\n');
  h.call({ type: 'workspace.inspect', taskId: accepted.tasks[0].id });
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().tasks[0].accepted_commit_sha, null);
  assert.equal(h.snapshot().approvals.filter(approval => approval.action === 'accept_override').length, 1);
});

test('override captures a blocked review and does not consume another repair', async t => {
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'blocked', summary: 'Cannot verify the acceptance criteria.', findings: [{ ...finding, category: 'evidence', origin: 'unknown' }] }; } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
  prepareOverride(h);
  const body = JSON.parse(h.snapshot().evidence.at(-1)!.body_json);
  assert.equal(body.review.verdict, 'blocked'); assert.equal(body.review.findings[0].category, 'evidence');
  h.call(overrideCommand(h)); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0);
});

for (const category of ['environment', 'evidence', 'scope'] as const) test(`classified ${category} findings do not trigger code repair`, async t => {
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'changes_requested', summary: 'Needs human attention.', findings: [{ ...finding, category, origin: 'pre_existing' }] }; } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.implementationCalls, 1);
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0);
  assert.match(h.snapshot().tasks[0].reason!, /No actionable code defect/);
});

test('override binds exact evidence, configuration, commit, and task version', async t => {
  const h = await setup(t, { commands: [] }); h.approve(await h.makeTask()); await h.service.builds.idle();
  prepareOverride(h);
  assert.equal(JSON.parse(h.snapshot().evidence.at(-1)!.body_json).checks.length, 0);
  const command = overrideCommand(h);
  for (const replacement of [{ bundleId: randomUUID() }, { digest: '0'.repeat(64) }, { expectedHead: '0'.repeat(40) }, { expectedVersion: 1 }]) assert.equal(h.service.dispatch({ ...command, ...replacement }).ok, false);
  h.configure([check]);
  assert.equal(h.service.dispatch(command).ok, false, 'configuration changes invalidate override evidence');
  prepareOverride(h);
  assert.equal(JSON.parse(h.snapshot().evidence.at(-1)!.body_json).checks[0].status, 'not_run');
  writeFileSync(join(h.snapshot().workspaces[0].path, 'greeting.cjs'), implemented + '// uncommitted\n');
  assert.equal(h.service.dispatch(overrideCommand(h)).ok, false, 'dirty source invalidates override evidence');
  const task = h.snapshot().tasks[0], details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
  assert.equal(h.service.dispatch({ type: 'task.prepareOverride', taskId: task.id, expectedVersion: task.version, expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest }).ok, false);
});

test('override preparation waits for active workers and rejects an outdated inspection', async t => {
  const h = await setup(t, { commands: [] }); h.approve(await h.makeTask()); await h.service.builds.idle();
  const task = h.snapshot().tasks[0], details = h.call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
  const command: Command = { type: 'task.prepareOverride', taskId: task.id, expectedVersion: task.version, expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest };
  assert.equal(h.service.dispatch({ ...command, expectedWorkspaceDigest: '0'.repeat(64) }).ok, false);
  const runId = randomUUID(); h.store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at) VALUES (?,?,'review','codex','stopping',1,?)").run(runId, task.id, new Date().toISOString());
  const result = h.service.dispatch(command); assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'CONFLICT');
  h.store.db.prepare("UPDATE agent_runs SET status='cancelled' WHERE id=?").run(runId);
  prepareOverride(h); h.call(overrideCommand(h)); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
});

test('override can accept an inspected external commit and rejects a previously captured commit', async t => {
  const h = await setup(t, { commands: [] }); h.approve(await h.makeTask()); await h.service.builds.idle();
  prepareOverride(h); const stale = overrideCommand(h), workspace = h.snapshot().workspaces[0];
  writeFileSync(join(workspace.path, 'greeting.cjs'), implemented + '// manually inspected correction\n');
  git(workspace.path, ['add', '--', 'greeting.cjs']);
  git(workspace.path, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '--no-gpg-sign', '-m', 'Manual correction']);
  assert.equal(h.service.dispatch(stale).ok, false);
  prepareOverride(h); h.call(overrideCommand(h));
  const acceptedHead = git(workspace.path, ['rev-parse', 'HEAD']).trim();
  assert.equal(h.snapshot().tasks[0].accepted_commit_sha, acceptedHead);
  assert.equal(h.snapshot().workspaces[0].head_sha, acceptedHead);
  await h.restart(); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
});
