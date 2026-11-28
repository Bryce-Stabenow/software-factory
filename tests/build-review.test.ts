import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { git } from '../apps/factory-service/src/git/workspaces.js';
import type { ReviewAdapter, ImplementationAdapter } from '../apps/factory-service/src/agents/codex.js';
import type { ValidationAdapter } from '../apps/factory-service/src/checks/validation.js';
import { setup, implemented, check, waitFor, finalCommand, passedReview, finding } from './helpers/build.js';

test('final acceptance records the exact commit and immutable evidence, survives restart, and never merges', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const before = h.snapshot();
  assert.equal(before.tasks[0].status, 'FINAL_REVIEW'); assert.equal(before.reviews.length, 1);
  assert.notEqual(before.reviews[0].run_id, before.runs.find(run => run.stage === 'implement')!.id);
  const bundle = before.evidence[0], body = JSON.parse(bundle.body_json);
  assert.equal(body.checks[0].commitSha, bundle.commit_sha); assert.equal(body.review.id, before.reviews[0].id);
  assert.throws(() => h.store.db.prepare("UPDATE evidence_bundles SET body_json='{}'").run(), /immutable/);
  assert.throws(() => h.service.workflow.transition(before.tasks[0].id, before.tasks[0].version, 'ACCEPTED', 'bypass'), /durable human acceptance/);
  const command = finalCommand(h);
  for (const replacement of [{ bundleId: randomUUID() }, { digest: '0'.repeat(64) }, { expectedHead: '0'.repeat(40) }, { expectedVersion: 1 }]) {
    const denied = h.service.dispatch({ ...command, ...replacement }); assert.equal(denied.ok, false);
  }
  assert.equal(h.snapshot().approvals.filter(approval => approval.gate === 'final').length, 0); assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
  h.call(finalCommand(h));
  const accepted = h.snapshot(); assert.equal(accepted.tasks[0].status, 'ACCEPTED'); assert.equal(accepted.tasks[0].accepted_commit_sha, bundle.commit_sha);
  const decision = h.store.db.prepare("SELECT * FROM approvals WHERE gate='final'").get() as { artifact_id: string; artifact_digest: string; commit_sha: string };
  assert.equal(decision.artifact_id, bundle.id); assert.equal(decision.artifact_digest, bundle.sha256_digest); assert.equal(decision.commit_sha, bundle.commit_sha);
  await h.restart(); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
  assert.equal(git(h.repo, ['rev-parse', 'HEAD']).trim(), h.mainHead);
  assert.throws(() => h.service.workflow.transition(h.snapshot().tasks[0].id, h.snapshot().tasks[0].version, 'MERGED', 'bypass'), /separately authorized/);
});
test('dirty edits revoke final evidence before acceptance', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const command = finalCommand(h), workspace = h.snapshot().workspaces[0];
  writeFileSync(join(workspace.path, 'greeting.cjs'), implemented + '// changed after review\n');
  const denied = h.service.dispatch(command); assert.equal(denied.ok, false);
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().reviews[0].status, 'stale');
  assert.equal(h.snapshot().approvals.filter(approval => approval.gate === 'final').length, 0);
});
test('changing an accepted commit revokes acceptance but retains the human decision history', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
  const workspace = h.snapshot().workspaces[0];
  writeFileSync(join(workspace.path, 'greeting.cjs'), implemented + '// human followup\n');
  git(workspace.path, ['add', '--all']); git(workspace.path, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Followup']);
  await h.restart();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().tasks[0].accepted_commit_sha, null);
  assert.equal(h.snapshot().approvals.filter(approval => approval.gate === 'final' && approval.action === 'accept').length, 1);
});
test('evidence verification detects altered checks and captured logs', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  h.store.db.prepare("UPDATE validation_runs SET log_text='replaced evidence' WHERE status='passed'").run();
  assert.equal(h.service.dispatch(finalCommand(h)).ok, false); assert.equal(h.snapshot().tasks[0].status, 'BLOCKED');
});
for (const kind of ['no writes', 'identical write', 'reverted write'] as const) {
  test(`empty implementation blocks before validation and review: ${kind}`, async t => {
    const implementer: ImplementationAdapter = { async implement(input) {
      const tools = new WorkspaceFiles(input.cwd, input.guard);
      const before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
      if (kind === 'reverted write') tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented, expectedDigest: before.digest });
      if (kind !== 'no writes') {
        const current = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
        tools.call('write_repository_file', { path: 'greeting.cjs', content: before.content, expectedDigest: current.digest });
      }
      return { summary: 'No implementation could be applied', limitations: ['Provider reported a write restriction'], touchedPaths: tools.touched() };
    } };
    const h = await setup(t, { implementer }); h.approve(await h.makeTask()); await h.service.builds.idle();
    const snapshot = h.snapshot(), run = snapshot.runs.find(run => run.stage === 'implement')!;
    assert.equal(snapshot.tasks[0].status, 'BLOCKED'); assert.match(snapshot.tasks[0].reason!, /produced no code changes/);
    assert.equal(run.status, 'failed'); assert.equal(run.error_code, 'INVALID_IMPLEMENTATION'); assert.match(run.summary!, /write restriction/);
    assert.equal(snapshot.workspaces[0].head_sha, snapshot.workspaces[0].base_sha);
    assert.equal(snapshot.validations.length, 0); assert.equal(snapshot.reviews.length, 0); assert.equal(snapshot.evidence.length, 0);
    assert.equal(snapshot.runs.filter(run => run.stage === 'repair').length, 0);
    assert.ok(!snapshot.events.some(event => event.type === 'implementation.completed'));
  });
}
for (const verified of [false, true, 'reverted commits'] as const) test(`an empty repair stops before another review even with passing verification: ${verified}`, async t => {
  let calls = 0;
  const implementer: ImplementationAdapter = { async implement(input) {
    const tools = new WorkspaceFiles(input.cwd, input.guard);
    if (++calls === 1) {
      const before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
      tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented, expectedDigest: before.digest });
    }
    if (calls === 2 && verified === 'reverted commits') {
      const before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
      tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented + '// temporary repair\n', expectedDigest: before.digest });
      assert.equal((await input.runVerification!()).passed, true);
      const current = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
      tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented, expectedDigest: current.digest });
    }
    if (verified) assert.equal((await input.runVerification!()).passed, true);
    return { summary: calls === 1 ? 'Implemented' : 'Unable to repair', limitations: [], touchedPaths: tools.touched() };
  } };
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'changes_requested', summary: 'Still defective', findings: [finding] }; } };
  const h = await setup(t, { implementer, reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  const snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'BLOCKED'); assert.match(snapshot.tasks[0].reason!, /Repair produced no code changes/);
  assert.equal(snapshot.validations.length, verified === 'reverted commits' ? 3 : verified ? 2 : 1); assert.equal(snapshot.reviews.length, 1); assert.equal(snapshot.evidence.length, 0);
  const repairs = snapshot.runs.filter(run => run.stage === 'repair');
  assert.equal(repairs.length, 1); assert.equal(repairs[0].status, 'failed'); assert.equal(repairs[0].error_code, 'INVALID_IMPLEMENTATION');
});
test('review changes trigger repair, a new commit, fresh checks, and fresh independent review', async t => {
  let reviews = 0, writes = 0;
  const reviewer: ReviewAdapter = { async review(input) {
    assert.equal(input.model, 'review-model');
    reviews++; if (reviews === 1) return { commitSha: input.commitSha, verdict: 'changes_requested', summary: 'Please correct the formal branch.', findings: [finding] };
    return passedReview.review(input);
  } };
  const implementer: ImplementationAdapter = { async implement(input) {
    assert.equal(input.model, 'implementation-model');
    writes++; const tools = new WorkspaceFiles(input.cwd, input.guard), before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
    if (writes > 1) assert.match(input.prompt, /Formal branch needs a correction/);
    tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented + (writes > 1 ? '// independently requested repair\n' : ''), expectedDigest: before.digest });
    return { summary: writes > 1 ? 'Corrected the review finding' : 'Implemented greeting', limitations: [], touchedPaths: tools.touched() };
  } };
  const h = await setup(t, { reviewer, implementer, models: { planningModel: 'planning-model', implementationModel: 'implementation-model', reviewModel: 'review-model' } }); h.approve(await h.makeTask()); await h.service.builds.idle();
  const snapshot = h.snapshot(); assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? '');
  assert.equal(reviews, 2); assert.equal(writes, 2); assert.equal(snapshot.runs.filter(run => run.stage === 'repair').length, 1);
  assert.notEqual(snapshot.reviews[0].commit_sha, snapshot.reviews[1].commit_sha); assert.equal(snapshot.reviews[0].status, 'stale');
  assert.equal(snapshot.validations.length, 2); assert.equal(snapshot.validations[1].commit_sha, snapshot.reviews[1].commit_sha);
  assert.equal(JSON.parse(snapshot.evidence[0].body_json).reviewHistory.length, 2);
});
test('failed validation triggers bounded repair and fresh successful checks before review', async t => {
  let checks = 0;
  const validator: ValidationAdapter = { async run() { checks++; return { exitCode: checks === 1 ? 2 : 0, log: checks === 1 ? 'Expected formal greeting; actual differed' : 'Assertions passed' }; } };
  const h = await setup(t, { validator }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW'); assert.equal(checks, 2); assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 1);
  assert.equal(h.snapshot().validations[0].status, 'failed'); assert.equal(h.snapshot().validations[1].status, 'passed');
});
test('persistent review defects exhaust exactly three repairs and remain blocked after restart', async t => {
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'changes_requested', summary: 'Still defective.', findings: [finding] }; } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.match(h.snapshot().tasks[0].reason!, /three-repair limit/);
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 3); assert.equal(h.snapshot().reviews.length, 4); assert.equal(h.snapshot().evidence.length, 0);
  await h.restart(); h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 3);
});
test('failed empty runs do not exhaust the budget for actual code repairs after explicit recovery', async t => {
  let reviews = 0;
  const reviewer: ReviewAdapter = { async review(input) {
    if (++reviews === 1) return { commitSha: input.commitSha, verdict: 'changes_requested', summary: 'Needs correction', findings: [finding] };
    return passedReview.review(input);
  } };
  const h = await setup(t, { reviewer }), task = await h.makeTask();
  const plan = h.snapshot().plans.find(plan => plan.task_id === task.id)!;
  for (let index = 0; index < 3; index++) h.store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at,approved_plan_id,error_code) VALUES (?,?,'repair','codex','failed',?, ?,?,'INVALID_IMPLEMENTATION')").run(randomUUID(), task.id, index + 1, new Date().toISOString(), plan.id);
  h.approve(task); await h.service.builds.idle();
  const snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW', snapshot.tasks[0].reason ?? '');
  assert.equal(snapshot.runs.filter(run => run.stage === 'repair' && run.status === 'succeeded').length, 1);
  assert.equal(snapshot.runs.filter(run => run.stage === 'repair' && run.error_code === 'INVALID_IMPLEMENTATION').length, 3);
});
test('blocked reviews and contradictory critical pass verdicts cannot reach final review', async t => {
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'pass', summary: 'Contradictory verdict', findings: [{ ...finding, severity: 'critical' }] }; } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.ok(h.snapshot().reviews.every(review => review.verdict === 'changes_requested')); assert.equal(h.snapshot().evidence.length, 0);
});
test('an explicitly blocked review preserves findings without attempting a repair', async t => {
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'blocked', summary: 'Cannot establish a required acceptance criterion.', findings: [] }; } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().runs.filter(run => run.stage === 'repair').length, 0); assert.equal(h.snapshot().reviews[0].verdict, 'blocked');
});
test('a reviewer cannot return a verdict for a different commit', async t => {
  const reviewer: ReviewAdapter = { async review() { return { commitSha: '0'.repeat(40), verdict: 'pass', summary: 'Wrong commit', findings: [] }; } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().reviews.length, 0); assert.equal(h.snapshot().evidence.length, 0);
});
test('source mutation during review invalidates validation and prevents publication', async t => {
  let h: Awaited<ReturnType<typeof setup>>;
  const reviewer: ReviewAdapter = { async review(input) {
    writeFileSync(join(h.snapshot().workspaces[0].path, 'greeting.cjs'), implemented + '// changed mid-review\n');
    return passedReview.review(input);
  } };
  h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().validations[0].status, 'stale'); assert.equal(h.snapshot().reviews.length, 0);
});
test('cancelling independent review stops publication and permanently cleans task files', async t => {
  let reviewing = false, hang = true;
  const reviewer: ReviewAdapter = { async review(input) {
    reviewing = true;
    if (hang) await new Promise<void>((_resolve, reject) => input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }));
    return passedReview.review(input);
  } };
  const h = await setup(t, { reviewer }); h.approve(await h.makeTask()); await waitFor(() => reviewing);
  const task = h.snapshot().tasks[0]; h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Stop review' }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'CANCELLED'); assert.equal(h.snapshot().evidence.length, 0); assert.equal(h.snapshot().reviews.length, 0);
  assert.equal(existsSync(h.snapshot().workspaces[0].path), false);
  assert.equal(h.service.dispatch({ type: 'task.resume', taskId: task.id, expectedVersion: h.snapshot().tasks[0].version, stage: 'validate', expectedHead: '0'.repeat(40), expectedWorkspaceDigest: '0'.repeat(64) }).ok, false);
});
test('human changes require feedback, remain in scope, and create a fresh evidence bundle before acceptance', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  const before = h.snapshot(), originalCommand = finalCommand(h);
  assert.equal(h.service.dispatch(finalCommand(h, 'request_changes')).ok, false);
  h.call(finalCommand(h, 'request_changes', 'Check the formal branch again within the approved scope.')); await h.service.builds.idle();
  const after = h.snapshot(); assert.equal(after.tasks[0].status, 'FINAL_REVIEW', after.tasks[0].reason ?? ''); assert.equal(after.evidence.length, 2); assert.equal(after.reviews.length, 2);
  assert.notEqual(before.evidence[0].id, after.evidence[1].id); assert.equal(h.service.dispatch(originalCommand).ok, false);
  assert.equal(after.approvals.filter(approval => approval.gate === 'final' && approval.action === 'request_changes').length, 1);
  h.call(finalCommand(h)); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
});
test('final rejection requires a reason and deletes the reviewed worktree', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  assert.equal(h.service.dispatch(finalCommand(h, 'reject')).ok, false);
  h.call(finalCommand(h, 'reject', 'This change is no longer needed.'));
  assert.equal(h.snapshot().tasks[0].status, 'REJECTED'); assert.equal(existsSync(h.snapshot().workspaces[0].path), false); assert.equal(h.snapshot().tasks[0].accepted_commit_sha, null);
});
test('restart interrupts a reviewer without assuming pass or automatically resuming', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  h.store.db.prepare("UPDATE tasks SET status='CODE_REVIEW' WHERE id=?").run(h.snapshot().tasks[0].id);
  h.store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at,recovery_stage,approved_plan_id) VALUES (?,?,'review','codex','running',2,?,'review',?)").run(randomUUID(), h.snapshot().tasks[0].id, new Date().toISOString(), h.snapshot().tasks[0].approved_plan_revision_id);
  await h.restart(); assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().runs.at(-1)?.status, 'interrupted');
  h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle(); assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
});

test('completed Milestone 3 tasks can continue through independent review without implementation', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  h.store.db.prepare("UPDATE tasks SET status='CODE_REVIEW' WHERE id=?").run(h.snapshot().tasks[0].id);
  const task = h.snapshot().tasks[0]; h.call({ type: 'task.startReview', taskId: task.id, expectedVersion: task.version }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? ''); assert.equal(h.implementationCalls, 1); assert.equal(h.snapshot().reviews.length, 2);
});
test('orphaned repair stages reconcile to an explicit recovery gate', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle();
  h.store.db.prepare("UPDATE tasks SET status='REPAIRING' WHERE id=?").run(h.snapshot().tasks[0].id);
  await h.restart(); assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.match(h.snapshot().tasks[0].reason!, /between pipeline stages/);
});
test('project check changes revoke acceptance and require new validation and review', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
  h.configure([{ ...check, name: 'Updated checks' }]);
  assert.equal(h.snapshot().tasks[0].status, 'BLOCKED'); assert.equal(h.snapshot().tasks[0].accepted_commit_sha, null); assert.equal(h.snapshot().reviews[0].status, 'stale');
  h.resume(h.snapshot().tasks[0], 'validate'); await h.service.builds.idle(); assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW');
});
test('cancelling a repair deletes edits and prevents fresh evidence publication', async t => {
  let writes = 0, repairing = false;
  const implementer: ImplementationAdapter = { async implement(input) {
    writes++; const tools = new WorkspaceFiles(input.cwd, input.guard), before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
    tools.call('write_repository_file', { path: 'greeting.cjs', content: implemented + (writes > 1 ? '// preserved partial repair\n' : ''), expectedDigest: before.digest });
    if (writes > 1) { repairing = true; await new Promise<void>((_resolve, reject) => input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })); }
    return { summary: 'Fixture write', limitations: [], touchedPaths: tools.touched() };
  } };
  const reviewer: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'changes_requested', summary: 'Repair needed', findings: [finding] }; } };
  const h = await setup(t, { implementer, reviewer }); h.approve(await h.makeTask()); await waitFor(() => repairing);
  const task = h.snapshot().tasks[0], workspace = h.snapshot().workspaces[0];
  h.call({ type: 'task.cancel', taskId: task.id, expectedVersion: task.version, reason: 'Stop the partial repair' }); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'CANCELLED'); assert.equal(existsSync(workspace.path), false); assert.equal(h.snapshot().evidence.length, 0);
});

test('missing validation tools block for setup without consuming repair attempts and recover through validation', async t => {
  let calls = 0;
  const h = await setup(t, { validator: { async run() { return ++calls === 1 ? { exitCode: 127, log: 'sh: tsx: command not found\n' } : { exitCode: 0, log: 'Test suite passed after dependency setup' }; } } });
  h.approve(await h.makeTask()); await h.service.builds.idle();
  let snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'BLOCKED');
  assert.match(snapshot.tasks[0].reason ?? '', /npm ci/);
  assert.equal(snapshot.runs.filter(run => run.stage === 'repair').length, 0);
  assert.equal(snapshot.validations[0].status, 'failed');
  assert.match(snapshot.validations[0].reason ?? '', /setup failure/);
  assert.equal(h.implementationCalls, 1);
  h.resume(snapshot.tasks[0], 'validate'); await h.service.builds.idle();
  snapshot = h.snapshot();
  assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW');
  assert.equal(snapshot.runs.filter(run => run.stage === 'repair').length, 0);
  assert.equal(h.implementationCalls, 1);
});

// Repository-backed execution fixtures use the same planner/implementation/review gates.
