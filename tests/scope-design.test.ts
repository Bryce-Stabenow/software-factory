import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { Store } from '../apps/factory-service/src/persistence/store.js';
import { FactoryService } from '../apps/factory-service/src/service.js';
import { digest } from '../apps/factory-service/src/workflows/engine.js';
import { executionPlanSchema, scopeAssessmentSchema, scopeReady, designResultSchema, type Command, type DesignResult, type ScopeAssessment, type Snapshot, type Task } from '../packages/contracts/src/index.js';
import type { PlannerAdapter, PlannerInput } from '../apps/factory-service/src/agents/codex.js';
import { removeScopeDesignSchema } from './helpers/migrations.js';
import { setup, finalCommand } from './helpers/build.js';

import { planningContract } from '../apps/factory-service/src/agents/stage-instructions.js';
import { assessment, proposal } from './scope-design-fixtures.js';

const returned = (): DesignResult => ({ outcome: 'return_to_planning', summary: 'Need a product decision', findings: ['Clarify whether the greeting policy is public.'], options: [], comparison: '', recommendedOptionId: null });
function harness(t: { after: (fn: () => unknown) => void }, options: { complexity?: number; risk?: number; assess?: (input: PlannerInput, call: number) => Promise<ScopeAssessment>; design?: (input: PlannerInput, call: number) => Promise<DesignResult> } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'kulumin-scoping-')), repo = join(dir, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
  writeFileSync(join(repo, 'greeting.cjs'), 'exports.greet = name => `Hello, ${name}!`;\n');
  const store = new Store(join(dir, 'factory.db'));
  let scopeCalls = 0, designCalls = 0;
  const inputs: { stage: string; input: PlannerInput }[] = [];
  const planner: PlannerAdapter = {
    async health() { return { available: true, authenticated: true, message: 'Fixture' }; },
    async plan() { return proposal(assessment()).options[0].plan; },
    async assess(input) { inputs.push({ stage: 'plan', input }); return options.assess ? options.assess(input, ++scopeCalls) : (scopeCalls++, assessment(options.complexity, options.risk)); },
    async design(input) { inputs.push({ stage: 'design', input }); return options.design ? options.design(input, ++designCalls) : (designCalls++, proposal(assessment(options.complexity, options.risk))); },
  };
  const service = new FactoryService(store, { planner, dataDir: dir, workspaceRoot: join(dir, 'worktrees') });
  // A single worker proves that handoffs do not retain the previous stage's slot.
  service.pool.setLimit(1);
  t.after(async () => { await service.planning.close(); await service.builds.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const dispatch = (command: Command) => service.dispatch(command);
  const call = <T>(command: Command): T => { const result = dispatch(command); assert.ok(result.ok, JSON.stringify(result)); return result.data as T; };
  const project = call<{ id: string }>({ type: 'project.add', path: repo, name: 'Scoping fixture' });
  const request = call<{ id: string }>({ type: 'request.create', projectId: project.id, title: 'Formal greeting', body: 'Preserve default greeting.', kind: 'feature', priority: 'normal', acceptanceCriteria: ['Default greeting stays unchanged'] });
  const task = call<Task>({ type: 'task.createFromRequest', requestId: request.id });
  const snapshot = () => call<Snapshot>({ type: 'snapshot' });
  const current = () => snapshot().tasks.find(item => item.id === task.id)!;
  const start = async (provider: 'codex' | 'fake' = 'codex') => { call({ type: 'task.assign', taskId: task.id, expectedVersion: current().version, provider, planningModel: 'scope-model', designModel: 'design-model' }); await service.planning.idle(); return current(); };
  const reviewCommand = (action: 'approve' | 'request_changes' | 'reject' = 'approve', optionId?: string): Command => { const design = snapshot().designs.find(item => item.id === current().current_design_revision_id)!; return { type: 'task.reviewDesign', taskId: task.id, expectedVersion: current().version, revisionId: design.id, digest: design.sha256_digest, action, optionId, feedback: action === 'approve' ? '' : 'Please revise the architecture' }; };
  return { dir, store, service, project, request, task, call, dispatch, snapshot, current, start, reviewCommand, inputs, get scopeCalls() { return scopeCalls; }, get designCalls() { return designCalls; } };
}

for (const complexity of [0, 1, 2]) for (const risk of [0, 1, 2]) test(`scope/design pipeline: complexity ${complexity}, risk ${risk}`, async t => {
  const h = harness(t, { complexity, risk });
  assert.equal((await h.start()).status, 'PLAN_REVIEW');
  const snapshot = h.snapshot(), scope = JSON.parse(snapshot.scopes[0].body_json), design = JSON.parse(snapshot.designs[0].body_json);
  assert.equal(scope.complexity.value, complexity); assert.equal(scope.risk.value, risk);
  assert.equal(design.options.length, complexity === 2 ? 2 : 1);
  assert.equal(snapshot.plans.length, 0); assert.equal(snapshot.workspaces.length, 0);
  assert.deepEqual(h.inputs.map(item => [item.stage, item.input.model]), [['plan', 'scope-model'], ['design', 'design-model']]);
  assert.equal(h.inputs[0].input.stageContract, planningContract('scope'));
  assert.equal(h.inputs[1].input.stageContract, planningContract('design', complexity, risk));
  assert.ok(h.inputs[1].input.prompt.startsWith(planningContract('design', complexity, risk)));
  assert.match(h.inputs[0].input.prompt, /Do NOT design architecture/);
  assert.match(h.inputs[1].input.prompt, new RegExp(`risk ${risk}`));
  const scopeRun = snapshot.runs.find(item => item.stage === 'plan')!, designRun = snapshot.runs.find(item => item.stage === 'design')!;
  assert.notEqual(scopeRun.id, designRun.id); assert.equal(designRun.status, 'succeeded');
  const scopeCompleted = snapshot.events.find(item => item.type === 'run.completed')!, designQueued = snapshot.events.find(item => item.type === 'run.queued' && JSON.parse(item.payload_json).stage === 'design')!;
  assert.ok(scopeCompleted.sequence < designQueued.sequence);
  if (complexity === 2) {
    const result = h.dispatch(h.reviewCommand()); assert.equal(result.ok, false);
    assert.equal(h.snapshot().approvals.length, 0);
  }
  const task = h.call<Task>(h.reviewCommand('approve', complexity === 2 ? 'option-1' : undefined));
  assert.equal(task.status, 'QUEUED_FOR_BUILD');
  const selected = executionPlanSchema.parse(JSON.parse(h.snapshot().plans[0].body_json));
  assert.equal(selected.provenance.optionId, complexity === 2 ? 'option-1' : 'option-0');
  assert.equal(selected.scope.risk!.value, risk); assert.equal(selected.scope.complexity!.value, complexity);
  assert.equal(selected.provenance.scopeDigest, snapshot.scopes[0].sha256_digest);
  assert.equal(selected.provenance.designDigest, snapshot.designs[0].sha256_digest);
  h.service.workflow.assertApproved(task);
});

test('questions, provisional scores and blockers cannot advance; stale answers are rejected', async t => {
  const h = harness(t, { async assess(_input, call) { return call === 1 ? { ...assessment(), questions: ['Public or private?'], complexity: null, risk: null } : assessment(); } });
  assert.equal((await h.start()).status, 'PLANNING_BLOCKED'); assert.equal(h.designCalls, 0);
  const scope = h.snapshot().scopes[0], question = h.snapshot().questions[0];
  const answer: Command = { type: 'task.answerQuestions', taskId: h.task.id, expectedVersion: h.current().version, scopeRevisionId: scope.id, answers: [{ questionId: question.id, answer: 'Private' }] };
  assert.equal(h.dispatch({ ...answer, scopeRevisionId: h.task.id }).ok, false);
  assert.equal(h.dispatch({ ...answer, scopeRevisionId: undefined }).ok, false);
  h.call(answer); await h.service.planning.idle();
  assert.equal(h.current().status, 'PLAN_REVIEW'); assert.equal(h.snapshot().scopes.length, 2);
  assert.match(h.inputs.at(-2)!.input.prompt, /Private/);
  assert.equal(h.dispatch(answer).ok, false);
  assert.equal(scopeReady({ ...assessment(), blockers: ['Need repository access'] }), false);
  assert.equal(scopeReady({ ...assessment(), risk: null }), false);
});

test('scope blocker without a question is recoverable with planner direction', async t => {
  const h = harness(t, { async assess(_input, call) { return { ...assessment(), blockers: call === 1 ? ['Need supported runtime decision'] : [] }; } });
  await h.start(); assert.equal(h.current().status, 'PLANNING_BLOCKED');
  h.call({ type: 'task.reviseScope', taskId: h.task.id, expectedVersion: h.current().version, feedback: 'Target the existing runtime' }); await h.service.planning.idle();
  assert.equal(h.current().status, 'PLAN_REVIEW'); assert.match(h.inputs.at(-2)!.input.prompt, /Target the existing runtime/);
});

test('two automatic designer returns pause; direction resets the counter and retains findings', async t => {
  const h = harness(t, { async design(_input, call) { return call <= 2 ? returned() : proposal(assessment()); } });
  await h.start(); assert.equal(h.current().status, 'BLOCKED'); assert.equal(h.current().design_return_count, 2);
  assert.equal(h.scopeCalls, 2); assert.equal(h.designCalls, 2);
  assert.equal(h.snapshot().designs.length, 2);
  assert.equal(h.dispatch({ type: 'task.retry', taskId: h.task.id, expectedVersion: h.current().version, stage: 'design' }).ok, false);
  h.call({ type: 'task.reviseScope', taskId: h.task.id, expectedVersion: h.current().version, feedback: 'The policy remains private.' });
  await h.service.planning.idle(); assert.equal(h.current().status, 'PLAN_REVIEW'); assert.equal(h.current().design_return_count, 0);
  assert.match(h.inputs.at(-2)!.input.prompt, /The policy remains private/);
});

test('design feedback preserves scope; scope feedback invalidates designs and approval', async t => {
  const h = harness(t); await h.start(); const scopeId = h.current().current_scope_revision_id, old = h.reviewCommand();
  h.call(h.reviewCommand('request_changes')); await h.service.planning.idle();
  assert.equal(h.scopeCalls, 1); assert.equal(h.designCalls, 2); assert.equal(h.current().current_scope_revision_id, scopeId);
  assert.equal(h.dispatch({ ...old, expectedVersion: h.current().version }).ok, false);
  h.call(h.reviewCommand()); assert.ok(h.current().approved_plan_revision_id);
  h.call({ type: 'task.reviseScope', taskId: h.task.id, expectedVersion: h.current().version, feedback: 'Reassess the risk of existing callers' });
  assert.equal(h.current().approved_plan_revision_id, null); assert.equal(h.current().selected_option_id, null);
  await h.service.planning.idle(); assert.equal(h.scopeCalls, 2); assert.notEqual(h.current().current_scope_revision_id, scopeId);
});

test('selection validates digest, option and version and rolls back every approval write on failure', async t => {
  const h = harness(t, { complexity: 2 }); await h.start(); const command = h.reviewCommand('approve', 'option-1');
  assert.equal(h.dispatch({ ...command, digest: '0'.repeat(64) } as Command).ok, false);
  assert.equal(h.dispatch({ ...command, optionId: 'missing' } as Command).ok, false);
  h.store.db.exec("CREATE TRIGGER fail_approval_event BEFORE INSERT ON events WHEN NEW.type='design.selected' BEGIN SELECT RAISE(ABORT,'simulated storage failure'); END");
  assert.equal(h.dispatch(command).ok, false); assert.equal(h.snapshot().plans.length, 0); assert.equal(h.snapshot().approvals.length, 0); assert.equal(h.current().selected_option_id, null);
  h.store.db.exec('DROP TRIGGER fail_approval_event'); h.call(command);
  assert.equal(h.dispatch(command).ok, false); assert.equal(h.snapshot().approvals.length, 1);
  assert.throws(() => h.store.db.prepare('UPDATE scope_revisions SET body_json=?').run('{}'), /immutable/);
  assert.throws(() => h.store.db.prepare('DELETE FROM design_revisions').run(), /immutable/);
});

test('invalid option counts, duplicate architecture, questions and lost criteria fail closed', async t => {
  for (const mode of ['count', 'duplicate', 'questions', 'criteria']) {
    const h = harness(t, { complexity: 2, async design() { const result = proposal(assessment(2)); if (mode === 'count') result.options.pop(); if (mode === 'duplicate') result.options[1].architecture = result.options[0].architecture; if (mode === 'questions') result.options[0].plan.questions = ['Choose a public API?']; if (mode === 'criteria') result.options[0].plan.acceptanceCriteria = []; return result; } });
    await h.start(); assert.equal(h.current().status, 'FAILED', mode); assert.equal(h.snapshot().designs.length, 0); assert.equal(h.snapshot().plans.length, 0);
  }
});

test('design failures retry only the design stage and preserve the assessment', async t => {
  const h = harness(t, { async design(_input, call) { if (call === 1) throw new Error('provider disconnected'); return proposal(assessment()); } });
  await h.start(); assert.equal(h.current().status, 'FAILED');
  assert.equal(h.dispatch({ type: 'task.retry', taskId: h.task.id, expectedVersion: h.current().version, stage: 'plan' }).ok, false);
  h.call({ type: 'task.retry', taskId: h.task.id, expectedVersion: h.current().version, stage: 'design', designModel: 'replacement-designer' }); await h.service.planning.idle();
  assert.equal(h.scopeCalls, 1); assert.equal(h.designCalls, 2); assert.equal(h.current().status, 'PLAN_REVIEW'); assert.equal(h.inputs.at(-1)!.input.model, 'replacement-designer');
});

test('simulation follows both stages and cannot authorize real execution', async t => {
  const h = harness(t); await h.start('fake');
  assert.equal(h.snapshot().scopes.length, 1); assert.equal(h.snapshot().designs.length, 1);
  h.call(h.reviewCommand());
  const result = h.dispatch({ type: 'task.run', taskId: h.task.id, expectedVersion: h.current().version });
  assert.equal(result.ok, false); assert.equal(h.snapshot().workspaces.length, 0);
});

test('scope/design schemas reject direct score overrides and malformed returns', () => {
  assert.equal(scopeAssessmentSchema.safeParse({ ...assessment(), implementationSteps: ['Do work'] }).success, false);
  assert.equal(scopeAssessmentSchema.safeParse({ ...assessment(), risk: { value: 3, rationale: 'x', evidence: ['x'] } }).success, false);
  assert.equal(designResultSchema.safeParse({ ...returned(), outcome: 'unknown' }).success, false);
});

test('v10 migration preserves legacy artifacts, approvals and captured workflow across restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kulumin-v10-')), file = join(dir, 'factory.db'), repo = join(dir, 'repo');
  t.after(() => rmSync(dir, { recursive: true, force: true })); execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
  let store = new Store(file), service = new FactoryService(store, { dataDir: dir });
  const call = <T>(command: Command): T => { const result = service.dispatch(command); assert.ok(result.ok, JSON.stringify(result)); return result.data as T; };
  const project = call<{ id: string }>({ type: 'project.add', path: repo, name: 'Legacy' });
  const request = call<{ id: string }>({ type: 'request.create', projectId: project.id, title: 'Legacy request', body: 'Old request', kind: 'feature', priority: 'normal', acceptanceCriteria: ['Old criteria'] });
  const task = call<Task>({ type: 'task.createFromRequest', requestId: request.id }); store.db.prepare('UPDATE tasks SET workflow_version=1 WHERE id=?').run(task.id);
  const pending = call<Task>({ type: 'task.assign', taskId: task.id, expectedVersion: task.version, provider: 'fake' }); const plan = store.snapshot().plans[0];
  call({ type: 'task.reviewPlan', taskId: task.id, expectedVersion: pending.version, revisionId: plan.id, digest: plan.sha256_digest, action: 'approve' });
  const makeLegacy = (title: string) => {
    const request = call<{ id: string }>({ type: 'request.create', projectId: project.id, title, body: title, kind: 'feature', priority: 'normal', acceptanceCriteria: ['Legacy criterion'] });
    const value = call<Task>({ type: 'task.createFromRequest', requestId: request.id }); store.db.prepare('UPDATE tasks SET workflow_version=1 WHERE id=?').run(value.id); return value;
  };
  const pendingTask = makeLegacy('Pending legacy proposal');
  call({ type: 'task.assign', taskId: pendingTask.id, expectedVersion: pendingTask.version, provider: 'fake' });
  const interruptedTask = makeLegacy('Interrupted legacy planner');
  service.workflow.transition(interruptedTask.id, interruptedTask.version, 'PLANNING', 'fixture.interrupted');
  store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at) VALUES (?,?,'plan','codex','queued',1,?)").run(interruptedTask.id, interruptedTask.id, new Date().toISOString());
  const before = store.snapshot(); store.close();
  const legacy = new Database(file); legacy.pragma('foreign_keys=OFF');
  for (const field of ['scope_revision_id']) legacy.exec(`ALTER TABLE questions DROP COLUMN ${field}`);
  for (const field of ['workflow_version', 'current_scope_revision_id', 'current_design_revision_id', 'design_return_count', 'selected_option_id']) legacy.exec(`ALTER TABLE tasks DROP COLUMN ${field}`);
  legacy.exec('DROP TABLE design_revisions; DROP TABLE scope_revisions; ALTER TABLE agent_runs DROP COLUMN token_usage_json; DELETE FROM schema_migrations WHERE version>=11');
  const settings = JSON.parse((legacy.prepare('SELECT config_json FROM projects').get() as { config_json: string }).config_json); delete settings.designModel; settings.planningModel = 'legacy-planner';
  legacy.prepare('UPDATE projects SET config_json=?').run(JSON.stringify(settings)); legacy.close();
  store = new Store(file); service = new FactoryService(store, { dataDir: dir }); service.recover();
  try {
    const after = store.snapshot(); assert.ok(after.tasks.every(item => item.workflow_version === 1));
    assert.equal(after.tasks.find(item => item.id === task.id)!.status, 'QUEUED_FOR_BUILD');
    assert.equal(after.tasks.find(item => item.id === pendingTask.id)!.status, 'PLAN_REVIEW');
    assert.equal(after.tasks.find(item => item.id === interruptedTask.id)!.status, 'FAILED');
    assert.equal(after.runs.find(item => item.id === interruptedTask.id)!.status, 'interrupted');
    assert.deepEqual(after.plans, before.plans); assert.deepEqual(after.approvals, before.approvals);
    assert.equal(JSON.parse(after.projects[0].config_json).designModel, 'legacy-planner'); service.workflow.assertApproved(after.tasks.find(item => item.id === task.id)!);
    const next = call<{ id: string }>({ type: 'request.duplicate', requestId: request.id, expectedVersion: 1 });
    assert.equal(call<Task>({ type: 'task.createFromRequest', requestId: next.id }).workflow_version, 2);
  } finally { store.close(); }
});

for (const risk of [0, 1, 2]) test(`selected design reaches implementation and exact acceptance with unchanged required checks at risk ${risk}`, async t => {
  let reviewPrompt = '';
  const h = await setup(t, { workflowVersion: 2, scope: assessment(2, risk), reviewer: { async review(input) { reviewPrompt = input.prompt; return { commitSha: input.commitSha, verdict: 'pass', summary: 'Reviewed selected design', findings: [] }; } } }); const task = await h.makeTask();
  assert.equal(task.status, 'PLAN_REVIEW'); h.approve(task); await h.service.builds.idle();
  const snapshot = h.snapshot(); assert.equal(snapshot.tasks[0].status, 'FINAL_REVIEW');
  const plan = executionPlanSchema.parse(JSON.parse(snapshot.plans[0].body_json));
  assert.equal(plan.provenance.designRevisionId, snapshot.designs[0].id);
  assert.equal(plan.provenance.optionId, 'option-1'); assert.equal(plan.scope.risk!.value, risk);
  const capturedPlan = JSON.parse(snapshot.evidence.at(-1)!.body_json).executionPlan;
  assert.deepEqual(capturedPlan, plan); assert.doesNotMatch(JSON.stringify(capturedPlan), /Greeting approach 0/);
  assert.match(reviewPrompt, /Greeting approach 1/); assert.doesNotMatch(reviewPrompt, /Greeting approach 0/);
  assert.equal(snapshot.validations.length, 1); assert.equal(snapshot.validations[0].name, 'Tests');
  assert.ok(snapshot.validations.every(item => item.status === 'passed')); assert.equal(snapshot.reviews.at(-1)!.verdict, 'pass');
  h.call(finalCommand(h)); assert.equal(h.snapshot().tasks[0].status, 'ACCEPTED');
});

for (const stage of ['plan', 'design'] as const) test(`cancellation stops ${stage} and never dispatches later work`, async t => {
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const hang = async (input: PlannerInput): Promise<never> => { started(); return new Promise((_, reject) => { const abort = () => reject(input.signal.reason); if (input.signal.aborted) abort(); else input.signal.addEventListener('abort', abort, { once: true }); }); };
  const h = harness(t, stage === 'plan' ? { assess: hang } : { design: hang });
  h.call({ type: 'task.assign', taskId: h.task.id, expectedVersion: h.current().version, provider: 'codex' }); await ready;
  h.call({ type: 'task.cancel', taskId: h.task.id, expectedVersion: h.current().version, reason: 'Cancelled fixture' }); await h.service.planning.idle();
  assert.equal(h.current().status, 'CANCELLED'); assert.equal(h.snapshot().plans.length, 0);
  assert.ok(h.snapshot().runs.some(run => run.stage === stage && run.status === 'cancelled'));
  if (stage === 'plan') assert.equal(h.designCalls, 0);
});

for (const stage of ['plan', 'design'] as const) test(`restart interrupts pending ${stage} without automatic dispatch`, async t => {
  const h = harness(t); if (stage === 'design') await h.start();
  let task = h.current();
  task = h.service.workflow.transition(task.id, task.version, stage === 'design' ? 'DESIGNING' : 'PLANNING', 'fixture.pending');
  h.store.db.prepare("INSERT INTO agent_runs(id,task_id,stage,provider,status,attempt,started_at) VALUES (?,?,?,'codex','queued',1,?)").run(h.task.id, task.id, stage, new Date().toISOString());
  h.service.recover(); assert.equal(h.current().status, 'FAILED'); assert.equal(h.snapshot().runs.at(-1)!.status, 'interrupted');
  const count = h.snapshot().runs.length; h.service.recover(); assert.equal(h.snapshot().runs.length, count);
  h.call({ type: 'task.retry', taskId: task.id, expectedVersion: h.current().version, stage }); await h.service.planning.idle();
  assert.equal(h.current().status, 'PLAN_REVIEW');
});

test('a failed atomic handoff leaves no successful assessment or orphaned design run', async t => {
  const h = harness(t);
  h.store.db.exec("CREATE TRIGGER fail_design_queue BEFORE INSERT ON agent_runs WHEN NEW.stage='design' BEGIN SELECT RAISE(ABORT,'queue storage failure'); END");
  await h.start(); assert.equal(h.current().status, 'FAILED'); assert.equal(h.snapshot().scopes.length, 0);
  assert.equal(h.snapshot().runs.filter(run => run.stage === 'design').length, 0); assert.equal(h.snapshot().runs[0].status, 'failed');
});


test('shutdown discards in-memory jobs whose enqueue transaction was rolled back', async t => {
  const h = harness(t), enqueue = h.service.planning.enqueue.bind(h.service.planning);
  h.service.planning.enqueue = id => { enqueue(id); throw new Error('Failure after enqueue'); };
  assert.equal(h.dispatch({ type: 'task.assign', taskId: h.task.id, expectedVersion: h.current().version, provider: 'codex' }).ok, false);
  assert.equal(h.current().status, 'INBOX'); assert.equal(h.snapshot().runs.length, 0);
  await h.service.planning.close(); assert.equal(h.current().status, 'INBOX'); assert.equal(h.service.planning.hasJob(h.task.id), false);
});


test('migration retains completed legacy exact-commit acceptance and worktree recovery', async t => {
  const h = await setup(t); h.approve(await h.makeTask()); await h.service.builds.idle(); h.call(finalCommand(h));
  const before = h.snapshot(); assert.equal(before.tasks[0].workflow_version, 1); assert.equal(before.tasks[0].status, 'ACCEPTED');
  removeScopeDesignSchema(h.store.db); await h.restart();
  const after = h.snapshot(); assert.equal(after.tasks[0].workflow_version, 1); assert.equal(after.tasks[0].status, 'ACCEPTED');
  assert.equal(after.tasks[0].accepted_commit_sha, before.tasks[0].accepted_commit_sha); assert.deepEqual(after.approvals, before.approvals); assert.deepEqual(after.plans, before.plans);
});


test('scope feedback cannot bypass the surviving-provider recovery guard', async t => {
  const h = harness(t, { async design() { throw new Error('Interrupted provider'); } }); await h.start();
  const run = h.snapshot().runs.at(-1)!; h.store.db.prepare("UPDATE agent_runs SET status='interrupted',process_pid=? WHERE id=?").run(process.pid, run.id);
  const result = h.dispatch({ type: 'task.reviseScope', taskId: h.task.id, expectedVersion: h.current().version, feedback: 'Reassess after interruption' });
  assert.equal(result.ok, false); if (!result.ok) assert.equal(result.error.code, 'CONFLICT');
  assert.equal(h.snapshot().runs.length, 2); assert.equal(h.current().status, 'FAILED');
});
