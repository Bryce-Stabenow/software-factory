import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { CodexPlanner } from '../apps/factory-service/src/agents/codex.js';
import { Store } from '../apps/factory-service/src/persistence/store.js';
import { FactoryService } from '../apps/factory-service/src/service.js';
import type { Command, Snapshot, Task } from '../packages/contracts/src/index.js';
const fixture = resolve('tests/fixtures/codex-server.mjs');
for (const mode of ['success', 'scope-high', 'questions']) test(`scope and design use fresh read-only provider sessions with strict output: ${mode}`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kulumin-design-protocol-')), repo = join(dir, 'repo');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' }); const source = 'export const greet = (name: string) => name;\n'; writeFileSync(join(repo, 'greeting.ts'), source);
  const store = new Store(join(dir, 'factory.db')), planner = new CodexPlanner(process.execPath, [fixture, mode], 3000), service = new FactoryService(store, { planner, dataDir: dir });
  t.after(async () => { await service.planning.close(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = <T>(command: Command): T => { const result = service.dispatch(command); assert.ok(result.ok, JSON.stringify(result)); return result.data as T; };
  const snapshot = () => call<Snapshot>({ type: 'snapshot' });
  const project = call<{ id: string }>({ type: 'project.add', name: 'Fixture', path: repo });
  const request = call<{ id: string }>({ type: 'request.create', projectId: project.id, title: 'Greeting', body: 'Add an optional formal flag', kind: 'feature', priority: 'normal', acceptanceCriteria: ['Default stays unchanged'] });
  const task = call<Task>({ type: 'task.createFromRequest', requestId: request.id });
  call({ type: 'task.assign', taskId: task.id, expectedVersion: task.version, provider: 'codex' }); await service.planning.idle();
  if (mode === 'questions') {
    const state = snapshot(); assert.equal(state.tasks[0].status, 'PLANNING_BLOCKED'); assert.equal(state.designs.length, 0);
    call({ type: 'task.answerQuestions', taskId: task.id, expectedVersion: state.tasks[0].version, scopeRevisionId: state.scopes[0].id, answers: [{ questionId: state.questions[0].id, answer: 'Use the existing prefix' }] }); await service.planning.idle();
  }
  const state = snapshot(); assert.equal(state.tasks[0].status, 'PLAN_REVIEW', JSON.stringify(state.runs)); assert.equal(state.plans.length, 0);
  const design = JSON.parse(state.designs[0].body_json); assert.equal(design.options.length, mode === 'scope-high' ? 2 : 1);
  const runs = state.runs.filter(run => run.stage === 'plan' || run.stage === 'design'); assert.ok(runs.every(run => run.status === 'succeeded' && run.model === 'fixture-model'));
  const sessions = state.events.filter(event => event.type === 'run.session').map(event => JSON.parse(event.payload_json));
  assert.equal(sessions.length, mode === 'questions' ? 3 : 2); assert.equal(new Set(sessions.map(item => item.pid)).size, sessions.length);
  assert.equal(state.workspaces.length, 0); assert.equal(state.approvals.length, 0);
});
for (const role of ['assess', 'design'] as const) for (const mode of ['no-read', 'invalid', 'unsafe', 'permission', 'schema-rejected']) test(`${role} preserves read-only policy and rejects incomplete provider results: ${mode}`, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'kulumin-design-boundary-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, 'greeting.ts'), 'export const greet = name => name;\n');
  const planner = new CodexPlanner(process.execPath, [fixture, mode], mode === 'permission' ? 500 : 2000);
  await assert.rejects(planner[role]({ cwd: dir, files: ['greeting.ts'], prompt: 'Inspect the greeting', signal: new AbortController().signal, onEvent() {} }));
});
