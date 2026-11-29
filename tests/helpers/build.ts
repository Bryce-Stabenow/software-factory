import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../../apps/factory-service/src/persistence/store.js';
import { FactoryService } from '../../apps/factory-service/src/service.js';
import { assessment, proposal } from '../scope-design-fixtures.js';
import { WorkspaceFiles } from '../../apps/factory-service/src/git/workspace-files.js';
import { git } from '../../apps/factory-service/src/git/workspaces.js';
import type { ReviewAdapter, ImplementationAdapter, PlannerAdapter } from '../../apps/factory-service/src/agents/codex.js';
import type { ValidationAdapter, ValidationInput } from '../../apps/factory-service/src/checks/validation.js';
import type { ScopeAssessment, Command, ExecutionConfig, Snapshot, Task, WorkspaceDetails } from '../../packages/contracts/src/index.js';

// Each test owns its service, database, repository, and worktrees.
export const original = 'exports.greet = (name) => `Hello, ${name}!`;\n';
export const implemented = 'exports.greet = (name, formal = false) => formal ? `Good day, ${name}.` : `Hello, ${name}!`;\n';
export const check = { name: 'Tests', argv: [process.execPath, '-e', "const {greet}=require('./greeting.cjs'); if(greet('Ada')!=='Hello, Ada!' || greet('Ada',true)!=='Good day, Ada.') process.exit(2); console.log('greeting tests passed');"], timeoutMs: 2000 };
// Test-only execution of a fixed disposable fixture. Production uses CodexValidationRunner.
export class FixtureValidator implements ValidationAdapter {
  async run(input: ValidationInput) {
    return new Promise<{ exitCode: number; log: string }>((resolve, reject) => {
      const child = execFile(input.command.argv[0], input.command.argv.slice(1), { cwd: input.cwd, env: { PATH: process.env.PATH, HOME: input.temporaryDirectory }, timeout: input.command.timeoutMs }, (error, stdout, stderr) => {
        input.signal.removeEventListener('abort', abort);
        if (input.signal.aborted) { reject(new Error('cancelled')); return; }
        const log = stdout + stderr; input.onOutput(log);
        resolve({ exitCode: error ? typeof error.code === 'number' ? error.code : 124 : 0, log });
      });
      const abort = () => child.kill('SIGKILL');
      input.signal.addEventListener('abort', abort, { once: true }); if (input.signal.aborted) abort();
    });
  }
}
export async function setup(t: { after: (fn: () => unknown) => void }, options: { workflowVersion?: 1 | 2; scope?: ScopeAssessment; hang?: boolean; implementer?: ImplementationAdapter; reviewer?: ReviewAdapter; validator?: ValidationAdapter; commands?: ExecutionConfig['validationCommands']; enabled?: boolean; models?: { planningModel: string; implementationModel: string; reviewModel: string } } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'factory-build-')), repo = join(directory, 'repository');
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
  writeFileSync(join(repo, 'greeting.cjs'), original);
  git(repo, ['add', '--', 'greeting.cjs']);
  git(repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '--no-gpg-sign', '-m', 'Initial fixture']);
  const mainHead = git(repo, ['rev-parse', 'HEAD']).trim();
  writeFileSync(join(repo, 'keep-dirty.txt'), 'Never overwrite my main checkout.\n');
  let implementationCalls = 0;
  const planner: PlannerAdapter = { async assess() { return options.scope ?? assessment(); }, async design() { return proposal(options.scope ?? assessment()); }, async health() { return { available: true, authenticated: true, message: 'Fixture' }; }, async plan(input) { if (options.models) assert.equal(input.model, options.models.planningModel); return { summary: 'Add optional formal greeting', assumptions: [], questions: [], steps: ['Update greeting.cjs', 'Validate backward compatibility'], affectedAreas: ['greeting.cjs'], acceptanceCriteria: ['Default greeting stays unchanged'], testStrategy: ['Run greeting tests'], risks: [] }; } };
  const implementer: ImplementationAdapter = { async implement(input) {
    implementationCalls++;
    const tools = new WorkspaceFiles(input.cwd, input.guard);
    const before = JSON.parse(tools.call('read_repository_file', { path: 'greeting.cjs' }));
    tools.call('write_repository_file', { path: 'greeting.cjs', content: options.hang ? '// preserved partial implementation\n' : implemented + (implementationCalls > 1 ? `// repair attempt ${implementationCalls - 1}\n` : ''), expectedDigest: before.digest });
    input.onEvent({ type: 'progress', message: 'Fixture wrote greeting.cjs in its task worktree.' });
    if (options.hang) await new Promise<void>((_resolve, reject) => { if (input.signal.aborted) reject(new Error('cancelled')); else input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true }); });
    return { summary: 'Added the optional formal greeting', limitations: [], touchedPaths: tools.touched() };
  } };
  let store = new Store(join(directory, 'factory.db'));
  const reviewer: ReviewAdapter = options.reviewer ?? { async review(input) { return { commitSha: input.commitSha, verdict: 'pass', summary: 'Fixture independent review passed', findings: [] }; } };
  const serviceOptions = { planner, implementer: options.implementer ?? implementer, reviewer, validator: options.validator ?? new FixtureValidator(), dataDir: directory, workspaceRoot: join(directory, 'worktrees') };
  let service = new FactoryService(store, serviceOptions);
  t.after(async () => { await Promise.all([service.planning.close(), service.builds.close()]); store.close(); rmSync(directory, { recursive: true, force: true }); });
  const call = <T>(payload: Command): T => { const result = service.dispatch(payload); assert.ok(result.ok, JSON.stringify(result)); return result.data as T; };
  const snapshot = () => call<Snapshot>({ type: 'snapshot' });
  const { id: projectId } = call<{ id: string }>({ type: 'project.add', name: 'Build fixture', path: repo });
  const configure = (commands = options.commands ?? [check], enabled = options.enabled ?? true) => {
    const project = snapshot().projects[0];
    call({ type: 'project.configure', projectId, expectedVersion: project.version, config: { executionEnabled: enabled, trustedRepository: true, validationCommands: commands } });
  };
  configure();
  const makeTask = async (title = 'Formal greeting') => {
    const { id: requestId } = call<{ id: string }>({ type: 'request.create', projectId, title, body: 'Implement an optional formal greeting without changing the default.', kind: 'feature', priority: 'normal', acceptanceCriteria: ['The original call still works'] });
    const task = call<Task>({ type: 'task.createFromRequest', requestId });
    // Existing build regressions exercise legacy captured plans; v2 has dedicated end-to-end coverage.
    if (options.workflowVersion !== 2) store.db.prepare('UPDATE tasks SET workflow_version=1 WHERE id=?').run(task.id);
    call({ type: 'task.assign', taskId: task.id, expectedVersion: task.version, provider: 'codex', ...options.models });
    await service.planning.idle(); return snapshot().tasks.find(item => item.id === task.id)!;
  };
  const approve = (task: Task) => { if (task.workflow_version === 2) { const design = snapshot().designs.find(item => item.id === task.current_design_revision_id)!; return call<Task>({ type: 'task.reviewDesign', taskId: task.id, expectedVersion: task.version, revisionId: design.id, digest: design.sha256_digest, optionId: JSON.parse(design.body_json).options.at(-1).id, action: 'approve' }); } const plan = snapshot().plans.find(plan => plan.task_id === task.id)!; return call<Task>({ type: 'task.reviewPlan', taskId: task.id, expectedVersion: task.version, revisionId: plan.id, digest: plan.sha256_digest, action: 'approve' }); };
  const resume = (task: Task, stage: 'implement' | 'validate', details?: WorkspaceDetails) => {
    details ??= call<WorkspaceDetails>({ type: 'workspace.inspect', taskId: task.id });
    return call<Task>({ type: 'task.resume', taskId: task.id, expectedVersion: task.version, stage, expectedHead: details.currentHead, expectedWorkspaceDigest: details.workspaceDigest });
  };
  return { directory, repo, mainHead, projectId, call, snapshot, makeTask, approve, resume, configure, get service() { return service; }, get store() { return store; }, get implementationCalls() { return implementationCalls; },
    async restart() { await Promise.all([service.planning.close(), service.builds.close()]); store.close(); store = new Store(join(directory, 'factory.db')); service = new FactoryService(store, serviceOptions); service.recover(); },
  };
}
export const waitFor = async (predicate: () => boolean) => { for (let attempt = 0; !predicate() && attempt < 200; attempt++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(predicate(), 'Expected worker state was not reached'); };

export function finalCommand(h: Awaited<ReturnType<typeof setup>>, action: 'accept' | 'request_changes' | 'reject' = 'accept', feedback = ''): Command {
  const snapshot = h.snapshot(), bundle = snapshot.evidence.at(-1)!;
  return { type: 'task.reviewFinal', taskId: snapshot.tasks[0].id, expectedVersion: snapshot.tasks[0].version, bundleId: bundle.id, digest: bundle.sha256_digest, expectedHead: bundle.commit_sha, action, feedback };
}
export const passedReview: ReviewAdapter = { async review(input) { return { commitSha: input.commitSha, verdict: 'pass', summary: 'Reviewed source, tests and approved scope.', findings: [] }; } };
export const finding = { severity: 'high' as const, file: 'greeting.cjs', line: 1, title: 'Formal branch needs a correction', rationale: 'The formal greeting differs from the approved scope.', suggestedFix: 'Fix the formal branch while preserving the default.' };

export async function configureYaml(h: Awaited<ReturnType<typeof setup>>, options: { network?: boolean; allowNetwork?: boolean; commit?: boolean; commands?: { name: string; run: string[]; timeout_seconds: number }[] } = {}) {
  const project = h.snapshot().projects[0];
  h.call({ type: 'project.configuration.save', projectId: project.id, expectedVersion: project.version, expectedDigest: null,
    configuration: { version: 1, worktree_init: { network: options.network ?? false, commands: options.commands ?? [{ name: 'Prepare dependencies', run: [process.execPath, '-e', "require('fs').mkdirSync('node_modules',{recursive:true});require('fs').writeFileSync('node_modules/ready','ready')"], timeout_seconds: 2 }] }, verification: { commands: [{ name: check.name, run: check.argv, timeout_seconds: 2 }] } },
    local: { provider: 'codex', planningModel: null, implementationModel: null, reviewModel: null, executionEnabled: true, trustedRepository: true, initializationNetworkAllowed: options.allowNetwork ?? false } });
  // Dependency output must stay ignored in each worktree.
  writeFileSync(join(h.repo, '.gitignore'), 'node_modules/\n');
  if (options.commit !== false) { git(h.repo, ['add', '.kulumin.yml', '.gitignore']); git(h.repo, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@localhost', 'commit', '-m', 'Shared setup']); }
}
