// Real sandboxed package-manager execution with simulated builder/user decisions.
// Uses local fixture dependencies: no inference or registry downloads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ScopeAssessment, Command, Snapshot, Task } from '../packages/contracts/src/index.js';
import { Store } from '../apps/factory-service/src/persistence/store.js';
import { FactoryService } from '../apps/factory-service/src/service.js';
import { git } from '../apps/factory-service/src/git/workspaces.js';
import { WorkspaceFiles } from '../apps/factory-service/src/git/workspace-files.js';

const scope: ScopeAssessment = { problem: 'Prepare local npm and Cargo fixtures', desiredBehavior: 'Locked offline verification passes', acceptanceCriteria: ['Locked offline checks pass'], inScope: ['Local dependencies'], outOfScope: [], assumptions: [], affectedAreas: ['package.json', 'native/Cargo.toml'], existingBehavior: [], questions: [], blockers: [], issues: [], complexity: { value: 0, rationale: 'Local fixture', evidence: ['package.json', 'native/Cargo.toml'] }, risk: { value: 0, rationale: 'Disposable fixtures', evidence: ['Local dependency fixtures'] } };
const directory = realpathSync(mkdtempSync(join(tmpdir(), 'kulumin-dependencies-smoke-'))), repo = join(directory, 'repository');
const store = new Store(join(directory, 'factory.db'));
const service = new FactoryService(store, {
  dataDir: directory, workspaceRoot: join(directory, 'worktrees'),
  planner: {
    async health() { return { available: true, authenticated: true, message: 'Fixture' }; },
    async assess() { return scope; },
    async design() { return { outcome: 'design', summary: 'Prepare local fixtures', options: [{ id: 'fixtures', title: 'Local fixtures', architecture: 'Use local package dependencies', interfaces: [], compatibility: 'Preserve fixture behavior', effort: 'Small', migration: 'None', maintenance: 'Local only', tradeoffs: ['No registry downloads'], plan: { summary: 'Prepare local dependencies', assumptions: [], questions: [], steps: ['Prepare declared dependencies'], affectedAreas: scope.affectedAreas, acceptanceCriteria: scope.acceptanceCriteria, testStrategy: ['Locked offline npm and Cargo checks'], risks: [] } }], comparison: '', recommendedOptionId: 'fixtures', findings: [] }; },
    async plan() { return { summary: 'Use local dependency fixtures', assumptions: [], questions: [], steps: ['Prepare declared dependencies'], affectedAreas: ['package.json', 'native/Cargo.toml'], acceptanceCriteria: ['Offline verification passes'], testStrategy: ['Locked offline npm and Cargo checks'], risks: [] }; },
  },
  implementer: { async implement(input) {
    const files = new WorkspaceFiles(input.cwd, input.guard);
    const before = JSON.parse(files.call('read_repository_file', { path: 'package.json' }));
    files.call('write_repository_file', { path: 'package.json', expectedDigest: before.digest, content: JSON.stringify({ name: 'kulumin-dependency-smoke', version: '1.0.0', private: true, dependencies: { 'kulumin-fixture-dependency': 'file:./fixture-dependency' }, scripts: { install: `node -e "require('fs').writeFileSync('install-script-ran','unexpected')"` } }) });
    for (const operation of ['install', 'verify'] as const) for (const manager of ['npm', 'cargo'] as const) {
      const result = await input.requestDependencies!({ manager, operation, directory: manager === 'npm' ? '.' : 'native', reason: 'Prepare only the local fixture dependency.', runScripts: false });
      assert.equal(result.approved, true); assert.equal(result.exitCode, 0, result.log);
      assert.equal(result.feedback, 'Approved local fixture only.');
      if (operation === 'verify') { assert.match(result.commitSha!, /^[a-f0-9]{40}$/); assert.ok(result.validationId); }
    }
    assert.equal(existsSync(join(input.cwd, 'install-script-ran')), false);
    assert.equal((await input.runVerification!()).passed, true);
    return { summary: 'Both local dependency sets prepared and verified offline', limitations: [], touchedPaths: files.touched() };
  } },
  reviewer: { async review(input) { return { commitSha: input.commitSha, verdict: 'pass', summary: 'Fixture review', findings: [] }; } },
});
const call = <T>(command: Command) => { const result = service.dispatch(command); assert.ok(result.ok, JSON.stringify(result)); return result.data as T; };
const snapshot = () => call<Snapshot>({ type: 'snapshot' });
try {
  mkdirSync(repo); mkdirSync(join(repo, 'fixture-dependency')); mkdirSync(join(repo, 'native'));
  writeFileSync(join(repo, '.gitignore'), 'node_modules/\ntarget/\n');
  writeFileSync(join(repo, 'package.json'), '{"name":"kulumin-dependency-smoke","version":"1.0.0","private":true}');
  writeFileSync(join(repo, 'fixture-dependency/package.json'), '{"name":"kulumin-fixture-dependency","version":"1.0.0","main":"index.cjs"}');
  writeFileSync(join(repo, 'fixture-dependency/index.cjs'), 'module.exports = 42;\n');
  writeFileSync(join(repo, 'native/Cargo.toml'), '[package]\nname = "kulumin-dependency-smoke"\nversion = "0.1.0"\nedition = "2021"\n[lib]\npath = "lib.rs"\n');
  writeFileSync(join(repo, 'native/lib.rs'), 'pub fn answer() -> u8 { 42 }\n');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'pipe' });
  git(repo, ['add', '.']); git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Fixture']);
  const project = call<{ id: string; version: number }>({ type: 'project.add', path: repo, name: 'Dependency fixture' });
  call({ type: 'project.configure', projectId: project.id, expectedVersion: snapshot().projects[0].version, config: { executionEnabled: true, trustedRepository: true, validationCommands: [
    { name: 'Locked npm install', argv: ['npm', 'ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], timeoutMs: 30000 },
    { name: 'Use installed dependency', argv: ['node', '-e', "if(require('kulumin-fixture-dependency')!==42)process.exit(1)"], timeoutMs: 10000 },
    { name: 'Locked offline Cargo', argv: ['cargo', 'metadata', '--locked', '--offline', '--format-version', '1', '--manifest-path', 'native/Cargo.toml'], timeoutMs: 30000 },
  ] } });
  const request = call<{ id: string }>({ type: 'request.create', projectId: project.id, title: 'Local fixture dependencies', body: 'Prepare local npm and Rust dependencies.', kind: 'chore', priority: 'normal', acceptanceCriteria: ['Locked offline checks pass'] });
  let task = call<Task>({ type: 'task.createFromRequest', requestId: request.id });
  call({ type: 'task.assign', taskId: task.id, expectedVersion: task.version, provider: 'codex' });
  await service.planning.idle();
  task = snapshot().tasks[0]; const plan = snapshot().designs[0];
  call({ type: 'task.reviewDesign', taskId: task.id, expectedVersion: task.version, revisionId: plan.id, digest: plan.sha256_digest, optionId: JSON.parse(plan.body_json).options[0].id, action: 'approve' });
  for (let attempt = 0; attempt < 600; attempt++) {
    const state = snapshot();
    for (const pending of state.dependencyRequests.filter(row => row.status === 'pending')) {
      assert.equal(state.runs.at(-1)?.status, 'waiting_permission');
      call({ type: 'dependency.decide', requestId: pending.id, digest: pending.sha256_digest, action: 'approve', feedback: 'Approved local fixture only.' });
    }
    if (['FINAL_REVIEW', 'BLOCKED'].includes(state.tasks[0].status)) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  // Stop rather than leave a simulated builder waiting if the smoke deadline expires.
  if (!['FINAL_REVIEW', 'BLOCKED'].includes(snapshot().tasks[0].status)) service.builds.stop(task.id);
  await service.builds.idle();
  const state = snapshot();
  assert.equal(state.tasks[0].status, 'FINAL_REVIEW', state.tasks[0].reason ?? '');
  assert.equal(state.dependencyRequests.length, 4);
  const evidence = JSON.parse(state.evidence.at(-1)!.body_json);
  assert.equal(evidence.approvedChecks.length, 2); assert.ok(evidence.approvedChecks.every((check: { status: string }) => check.status === 'passed'));
  assert.ok(state.dependencyRequests.every(row => row.status === 'succeeded'));
  assert.equal(git(state.workspaces[0].path, ['status', '--porcelain']).trim(), '');
  console.log('Real app-server: approved npm and Cargo preparation plus clean npm ci and locked offline cargo check resumed the builder; exact-commit supplemental evidence reached final review; npm install scripts stayed disabled. No inference or registry downloads.');
} finally {
  await service.planning.close(); await service.builds.close(); store.close();
  rmSync(directory, { recursive: true, force: true });
}
