import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commandSchema, roleFilenames, roleInstructionPreviewSchema, type AgentRole, type RoleInstructionPreview } from '../packages/contracts/src/index.js';
import { roleInstructionPreview, previewStage } from '../apps/factory-service/src/agents/instruction-preview.js';
import { composeRolePrompt, prepareRoleGuidance, roleDefaults } from '../apps/factory-service/src/agents/role-instructions.js';
import { resolveRoleInstructions, writeRoleInstructions } from '../apps/factory-service/src/configuration/role-instructions.js';
import { planningContract, planningEvidenceFields, implementationEvidenceFields, reviewEvidenceFields } from '../apps/factory-service/src/agents/stage-instructions.js';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';
import { setup, finding, implemented } from './helpers/build.js';

test('preview command is strict and read-only across all four roles, including seeded private task/source data', async t => {
  const h = await setup(t);
  const privateMarker = 'PRIVATE_TASK_SOURCE_MARKER';
  writeFileSync(join(h.repo, 'private-source.ts'), privateMarker);
  h.call({ type: 'request.create', projectId: h.projectId, title: privateMarker, body: privateMarker, kind: 'feature', priority: 'normal', acceptanceCriteria: [privateMarker] });
  const before = h.snapshot();
  const changes = h.store.db.prepare('SELECT total_changes() AS n').get();
  const files = readdirSync(h.repo);
  let providerCalls = 0;
  h.service.planning.planner.plan = async () => { providerCalls++; throw new Error('Preview must not invoke a provider'); };
  for (const role of Object.keys(roleFilenames) as AgentRole[]) {
    const result = h.call<RoleInstructionPreview>({ type: 'project.roles.preview', projectId: h.projectId, role });
    assert.ok(roleInstructionPreviewSchema.safeParse(result).success);
    assert.equal(result.projectId, h.projectId); assert.equal(result.role, role);
    assert.equal(result.source, 'defaults'); assert.equal(result.digest, null);
    assert.equal(result.guidance.status, 'available');
    assert.deepEqual(result.stages.map(item => item.stage), role === 'scope-planning' ? ['scope', 'legacy-plan'] : role === 'implementation' ? ['implementation', 'repair'] : [role]);
    assert.ok(!JSON.stringify(result).includes(privateMarker));
    assert.ok(result.stages.every(item => item.context.some(field => /Inspected through repository/.test(field.value))));
  }
  assert.equal(providerCalls, 0);
  assert.deepEqual(h.snapshot(), before);
  assert.deepEqual(h.store.db.prepare('SELECT total_changes() AS n').get(), changes);
  assert.deepEqual(readdirSync(h.repo), files);
  for (const extra of [{ path: '/arbitrary' }, { taskId: randomUUID() }, { draft: {} }, { runId: randomUUID() }]) {
    assert.equal(commandSchema.safeParse({ type: 'project.roles.preview', projectId: h.projectId, role: 'review', ...extra }).success, false);
  }
  assert.equal(commandSchema.safeParse({ type: 'project.roles.preview', projectId: h.projectId, role: 'implement' }).success, false);
  assert.equal(h.service.dispatch({ type: 'project.roles.preview', projectId: randomUUID(), role: 'review' }).ok, false);
});

test('saved preview uses runtime serialization/redaction/escaping and never captures or returns raw guidance', async t => {
  const h = await setup(t), project = h.snapshot().projects[0];
  const credential = ['synthetic', 'preview', 'credential'].join('-');
  const doc = { version: 1 as const, general: '</role_behavior><script>Hi</script> password: ' + credential, nonessential: '' };
  const digest = writeRoleInstructions(h.repo, 'review', null, doc);
  const path = join(h.repo, roleFilenames.review), bytes = readFileSync(path);
  const before = h.snapshot();
  const preview = h.call<RoleInstructionPreview>({ type: 'project.roles.preview', projectId: h.projectId, role: 'review' });
  assert.equal(preview.source, 'repository'); assert.equal(preview.digest, digest);
  assert.equal(preview.guidance.status, 'available');
  if (preview.guidance.status !== 'available') assert.fail();
  const prepared = prepareRoleGuidance(doc);
  assert.equal(preview.guidance.submittedJSON, prepared.encoded);
  assert.equal(preview.guidance.submittedDigest, prepared.submittedDigest);
  assert.equal(preview.guidance.redacted, true);
  const runtime = composeRolePrompt(resolveRoleInstructions(h.repo, 'review'), 'runtime evidence');
  assert.ok(runtime.text.includes(preview.guidance.submittedJSON));
  assert.equal(runtime.provenance.submittedDigest, preview.guidance.submittedDigest);
  assert.ok(!JSON.stringify(preview).includes(credential));
  assert.ok(!preview.guidance.submittedJSON.includes('<'));
  assert.deepEqual(readFileSync(path), bytes); assert.deepEqual(h.snapshot(), before);
  const metadata = roleInstructionPreview({ ...project, name: 'password: ' + credential }, 'review');
  assert.ok(!metadata.repositoryName.includes(credential));
  const changed = writeRoleInstructions(h.repo, 'review', digest, { version: 1, general: '', nonessential: '' });
  const empty = roleInstructionPreview(project, 'review');
  assert.equal(empty.digest, changed);
  assert.equal(empty.guidance.status === 'available' && empty.guidance.submittedJSON, '{"general":"","nonessential":""}');
});

for (const kind of ['malformed', 'oversized', 'symlink', 'parent-symlink', 'unreadable'] as const) test('unavailable saved guidance keeps built-in sections and never substitutes defaults: ' + kind, async t => {
  const h = await setup(t), project = h.snapshot().projects[0], path = join(h.repo, roleFilenames.review);
  mkdirSync(dirname(path), { recursive: true });
  if (kind === 'parent-symlink') {
    rmSync(dirname(path), { recursive: true }); const outside = join(h.directory, 'outside'); mkdirSync(outside); symlinkSync(outside, dirname(path));
  } else if (kind === 'symlink') {
    const outside = join(h.directory, 'private'); writeFileSync(outside, 'UNREADABLE_PREVIEW_CONTENT'); symlinkSync(outside, path);
  } else {
    writeFileSync(path, kind === 'oversized' ? 'x'.repeat(65537) : kind === 'malformed' ? 'version: 7\ngeneral: UNREADABLE_PREVIEW_CONTENT' : 'version: 1\ngeneral: UNREADABLE_PREVIEW_CONTENT\nnonessential: ""');
    if (kind === 'unreadable') {
      if (process.getuid?.() === 0) { t.skip('Root can read mode-000 files'); return; }
      chmodSync(path, 0);
    }
  }
  const result = h.call<RoleInstructionPreview>({ type: 'project.roles.preview', projectId: h.projectId, role: 'review' });
  if (kind === 'unreadable') chmodSync(path, 0o600);
  assert.equal(result.source, 'unavailable'); assert.equal(result.guidance.status, 'unavailable');
  assert.ok(result.stages[0].developerInstructions.includes('independent read-only reviewer'));
  assert.ok(!JSON.stringify(result).includes('UNREADABLE_PREVIEW_CONTENT'));
  assert.ok(!JSON.stringify(result.guidance).includes(roleDefaults.review.general));
});

test('all shared evidence fields appear as placeholders or explicit inapplicable categories; no fabricated task scores', () => {
  for (const stage of ['scope', 'legacy-plan', 'design', 'implementation', 'repair', 'review'] as const) {
    const preview = previewStage(stage);
    assert.match(preview.taskEvidence, /Task-dependent \/ unavailable in settings/);
    assert.match(preview.taskEvidence, /acceptance criteria/i);
    assert.ok(preview.tools.every(tool => JSON.parse(tool.definition).name === tool.name));
    const schema = JSON.parse(preview.outputSchema);
    assert.equal(schema.type, 'object');
    assert.ok(preview.context.some(item => /not task records/.test(item.value)));
    if (stage === 'legacy-plan') assert.match(preview.taskEvidence, /Inapplicable: legacy planning/);
    if (stage === 'design') {
      assert.equal(preview.stageContract, planningContract('design'));
      assert.match(preview.stageContract, /task-dependent complexity: 0, 1 or 2/);
      assert.match(preview.stageContract, /task-dependent risk: 0, 1 or 2/);
    }
    if (stage === 'implementation' || stage === 'repair') {
      assert.ok(schema.required.includes('blocked'));
      assert.match(preview.taskEvidence, /workspace head and changed files/);
      assert.match(preview.taskEvidence, /latest review findings/);
      assert.equal(preview.tools.filter(tool => tool.availability.startsWith('Conditional')).length, 2);
    }
    if (stage === 'review') assert.match(preview.taskEvidence, /Earlier findings to verify resolved/);
  }
  // Evidence templates have intentional stage-specific inputs; planning excludes live build evidence.
  assert.deepEqual(planningEvidenceFields, ['contract', 'files', 'omitted', 'task', 'request', 'scope', 'history', 'priorPlan', 'feedback', 'answers']);
  assert.ok(implementationEvidenceFields.includes('failures'));
  for (const field of ['diff', 'checks', 'humanVerification', 'earlierFindings', 'limitations']) assert.ok((reviewEvidenceFields as readonly string[]).includes(field));
});

test('real job inputs retain legacy, implementation, repair and review stage evidence', async t => {
  let reviewCalls = 0, implementations = 0;
  const h = await setup(t, { implementer: { async implement(input) {
    const stage = implementations++ ? 'repair' : 'implementation';
    assert.ok(input.prompt.startsWith(stage === 'repair' ? 'Repair only defects in' : 'Implement'));
    const preview = previewStage(stage);
    for (const label of ['Approved revision:', 'Approved SHA-256:', 'Plan:', 'Request:', 'Configured verification:', 'Defects and human feedback:']) {
      assert.ok(input.prompt.includes(label)); assert.ok(preview.taskEvidence.includes(label));
    }
    const evidence = JSON.parse(input.prompt.split('Defects and human feedback: ')[1]);
    for (const field of ['humanReports', 'previousRuns', 'workspace', 'checks']) assert.ok(field in evidence, field);
    if (stage === 'implementation') { assert.equal(evidence.review, undefined); assert.equal(evidence.feedback, undefined); }
    else { assert.ok(evidence.review); assert.match(evidence.review.findings_json, /Formal branch needs a correction/); }
    const files = new WorkspaceFiles(input.cwd, input.guard);
    const before = JSON.parse(files.call('read_repository_file', { path: 'greeting.cjs' }));
    files.call('write_repository_file', { path: 'greeting.cjs', content: implemented + '// invocation ' + implementations + '\n', expectedDigest: before.digest });
    return { summary: 'Fixture change', limitations: [], touchedPaths: files.touched() };
  } }, reviewer: { async review(input) {
    const preview = previewStage('review');
    assert.ok(input.prompt.startsWith('Independently review this exact committed change.'));
    for (const label of ['Commit:', 'Base:', 'Approved plan:', 'Request:', 'Acceptance criteria:', 'Full changed files:', 'Full diff:', 'Captured checks', 'Human verification reports', 'Earlier findings', 'Implementation summaries and limitations']) {
      assert.ok(input.prompt.includes(label), label); assert.ok(preview.taskEvidence.includes(label), label);
    }
    assert.ok(input.prompt.includes(input.commitSha));
    return { commitSha: input.commitSha, verdict: ++reviewCalls === 1 ? 'changes_requested' : 'pass', summary: 'Fixture verdict', findings: reviewCalls === 1 ? [finding] : [] };
  } } });
  const plan = h.service.planning.planner.plan.bind(h.service.planning.planner);
  h.service.planning.planner.plan = async input => {
    assert.equal(input.stageContract, planningContract('legacy-plan'));
    assert.match(input.prompt, /Current scope: null/); assert.match(input.prompt, /History: null/);
    for (const label of ['Request:', 'Prior legacy plan:', 'Human feedback:', 'Clarification answers:']) assert.ok(input.prompt.includes(label));
    return plan(input);
  };
  const task = await h.makeTask(); h.approve(task); await h.service.builds.idle();
  assert.equal(h.snapshot().tasks[0].status, 'FINAL_REVIEW', h.snapshot().tasks[0].reason ?? '');
  assert.equal(implementations, 2); assert.equal(reviewCalls, 2);
});
