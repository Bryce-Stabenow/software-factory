import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { dependencyRequestSchema, type DependencyRequest, type DependencyRequestBody, type DependencyResult, type ExecutionConfig, type Task, type Workspace } from '../../../../packages/contracts/src/index.js';
import type { Store } from '../persistence/store.js';
import { digest, fail } from '../workflows/engine.js';
import { WorkspaceFiles } from '../git/workspace-files.js';
import type { WorkspaceManager } from '../git/workspaces.js';
import { CodexError } from './rpc.js';
import type { ValidationAdapter } from '../checks/validation.js';
import { redactLog } from '../checks/validation.js';

type Context = { task: Task; workspace: Workspace; runId: string; signal: AbortSignal; guard: () => void; onProcess: (pid: number) => void; onWaiting: (waiting: boolean) => void;
  verify: (command: ExecutionConfig['validationCommands'][number], cwd: string, signal: AbortSignal, networkAccess: boolean, approvalId: string) => Promise<{ exitCode: number; log: string; commitSha: string; validationId: string }> };
type Pending = { context: Context; resolve: (approved: boolean) => void };

// This grants one generated package-manager operation, never an arbitrary shell.
export class DependencyApprovals {
  private pending = new Map<string, Pending>();
  constructor(private store: Store, private workspaces: WorkspaceManager, private runner: ValidationAdapter, private dataDir: string) {}
  cache(taskId: string) { return join(this.dataDir, 'dependency-cache', taskId); }
  private cwd(root: string, directory: string) {
    if (isAbsolute(directory) || directory.includes('\\') || directory.includes('\0') || directory.split('/').includes('..')) fail('POLICY_DENIED', 'Choose a directory inside the task worktree.');
    const path = resolve(root, directory), rel = relative(root, path);
    if (rel === '..' || rel.startsWith('..' + sep) || !existsSync(path) || realpathSync(path) !== path || !lstatSync(path).isDirectory()) fail('POLICY_DENIED', 'Dependency directories must be real directories inside the task worktree.');
    return path;
  }
  decide(requestId: string, expectedDigest: string, action: 'approve' | 'deny', feedback: string) {
    const row = this.store.db.prepare('SELECT * FROM dependency_requests WHERE id=?').get(requestId) as DependencyRequest | undefined;
    if (!row) fail('NOT_FOUND', 'Dependency request not found.');
    const pending = this.pending.get(requestId);
    if (row.status !== 'pending' || !pending) fail('CONFLICT', 'This request is no longer waiting for a decision. Ask the builder for a fresh request.');
    if (row.sha256_digest !== expectedDigest || digest(JSON.parse(row.body_json)) !== expectedDigest) fail('STALE_EVIDENCE', 'The dependency request changed. Refresh before deciding.');
    pending.context.guard();
    if (this.workspaces.fingerprint(pending.context.workspace) !== row.workspace_digest) {
      this.store.db.prepare("UPDATE dependency_requests SET status='expired',finished_at=? WHERE id=?").run(new Date().toISOString(), row.id);
      pending.resolve(false);
      fail('STALE_EVIDENCE', 'The worktree changed while approval was pending. The builder must submit a fresh dependency request.');
    }
    this.store.transaction(() => {
      this.store.db.prepare('UPDATE dependency_requests SET status=?,feedback=?,decided_at=? WHERE id=?').run(action === 'approve' ? 'approved' : 'denied', redactLog(feedback), new Date().toISOString(), row.id);
      this.store.event('dependency.decided', pending.context.task.project_id, row.task_id, { requestId: row.id, action, feedback: redactLog(feedback) });
    });
    pending.resolve(action === 'approve');
    return { requestId, status: action === 'approve' ? 'approved' : 'denied' };
  }
  async request(context: Context, input: unknown): Promise<DependencyResult> {
    context.guard();
    if ((this.store.db.prepare('SELECT COUNT(*) AS n FROM dependency_requests WHERE run_id=?').get(context.runId) as { n: number }).n >= 10) throw new CodexError('TOOL_LIMIT', 'Dependency preparation exceeded ten requests in this session.');
    const value = dependencyRequestSchema.parse(input), cwd = this.cwd(context.workspace.path, value.directory);
    const reader = new WorkspaceFiles(context.workspace.path, context.guard);
    const files = JSON.parse(reader.call('list_repository_files', {})) as string[];
    const manifest = value.manager === 'npm' ? 'package.json' : 'Cargo.toml';
    const prefix = relative(context.workspace.path, cwd);
    if (!files.includes(prefix ? prefix + '/' + manifest : manifest)) fail('INVALID_INPUT', `The selected directory has no readable ${manifest}. Edit the dependency manifest before requesting preparation.`);
    const manifests = files.filter(path => path === manifest || path.endsWith('/' + manifest)).map(path => ({ path, content: JSON.parse(reader.call('read_repository_file', { path })).content as string }));
    const verifying = value.operation === 'verify';
    const argv = value.manager === 'npm'
      ? ['npm', verifying ? 'ci' : 'install', '--include=dev', '--no-audit', '--no-fund', ...(value.operation === 'resolve' ? ['--package-lock-only'] : []), ...(value.runScripts ? ['--ignore-scripts=false'] : ['--ignore-scripts'])]
      : ['cargo', ...(verifying ? ['check', '--locked', '--offline'] : [value.operation === 'resolve' ? 'generate-lockfile' : 'fetch'])];
    const body: DependencyRequestBody = { ...value, reason: redactLog(value.reason), directory: prefix || '.', argv, networkAccess: !verifying || value.manager === 'npm', manifests };
    const id = randomUUID(), directory = join(this.dataDir, 'artifacts', context.task.id, context.runId, 'dependencies', id);
    const fingerprint = this.workspaces.fingerprint(context.workspace), head = this.workspaces.head(context.workspace);
    this.store.transaction(() => {
      this.store.db.prepare("INSERT INTO dependency_requests(id,task_id,run_id,status,body_json,sha256_digest,workspace_digest,created_at) VALUES (?,?,?,'pending',?,?,?,?)").run(id, context.task.id, context.runId, JSON.stringify(body), digest(body), fingerprint, new Date().toISOString());
      this.store.db.prepare("UPDATE agent_runs SET status='waiting_permission' WHERE id=?").run(context.runId);
      this.store.event('dependency.requested', context.task.project_id, context.task.id, { requestId: id, runId: context.runId, reason: value.reason });
    });
    try {
      context.onWaiting(true);
      const approved = await new Promise<boolean>((resolve, reject) => {
        const abort = () => reject(context.signal.reason ?? new Error('Dependency request interrupted.'));
        const finish = (approved: boolean) => { context.signal.removeEventListener('abort', abort); resolve(approved); };
        this.pending.set(id, { context, resolve: finish });
        context.signal.addEventListener('abort', abort, { once: true });
        if (context.signal.aborted) abort();
      }).finally(() => context.onWaiting(false));
      context.guard();
      this.pending.delete(id);
      this.store.db.prepare("UPDATE agent_runs SET status='running' WHERE id=? AND status='waiting_permission'").run(context.runId);
      const row = this.store.db.prepare('SELECT * FROM dependency_requests WHERE id=?').get(id) as DependencyRequest;
      if (!approved) {
        this.store.db.prepare('UPDATE dependency_requests SET finished_at=? WHERE id=?').run(new Date().toISOString(), id);
        return { status: row.status, approved: false, feedback: row.feedback || 'No installation was authorized. Submit a new request if the dependency set changes.' };
      }
      // Check again immediately before spawning: approval never follows later edits.
      if (this.workspaces.fingerprint(context.workspace) !== fingerprint) throw new CodexError('STALE_EVIDENCE', 'The approved dependency inputs changed before execution. Submit a fresh request.');
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      this.store.db.prepare("UPDATE dependency_requests SET status='running' WHERE id=?").run(id);
      if (!verifying) this.store.db.prepare("UPDATE validation_runs SET status='stale',reason='Approved dependency preparation started.' WHERE task_id=? AND status='passed'").run(context.task.id);
      this.store.db.prepare("UPDATE reviews SET status='stale' WHERE task_id=? AND status='current'").run(context.task.id);
      const result: { exitCode: number; log: string; commitSha?: string; validationId?: string } = verifying
        ? await context.verify({ name: value.manager === 'npm' ? 'Approved clean npm verification' : 'Approved locked Rust verification', argv, timeoutMs: 300000 }, cwd, context.signal, body.networkAccess, id)
        : await this.runner.run({ cwd, workspaceRoot: context.workspace.path, temporaryDirectory: join(directory, 'temporary'), cacheDirectory: this.cache(context.task.id), command: { name: 'Approved dependency preparation', argv, timeoutMs: 300000 }, networkAccess: true, processId: randomUUID(), signal: context.signal, onProcess: context.onProcess,
        onOutput: log => this.store.db.prepare('UPDATE dependency_requests SET log_text=? WHERE id=?').run(redactLog(log).slice(0, 130000), id) });
      context.guard();
      if (this.workspaces.head(context.workspace) !== (result.commitSha ?? head)) throw new CodexError('STALE_EVIDENCE', 'Dependency preparation changed Git HEAD. Inspect the worktree before recovery.');
      const status = result.exitCode === 0 ? 'succeeded' : 'failed', log = redactLog(result.log).slice(0, 130000);
      this.store.db.prepare('UPDATE dependency_requests SET status=?,exit_code=?,log_text=?,finished_at=? WHERE id=?').run(status, result.exitCode, log, new Date().toISOString(), id);
      this.store.event('dependency.completed', context.task.project_id, context.task.id, { requestId: id, status, exitCode: result.exitCode, ...(result.validationId ? { commitSha: result.commitSha, validationId: result.validationId } : {}) });
      return { status, approved: true, feedback: row.feedback, exitCode: result.exitCode, log, ...(result.validationId ? { commitSha: result.commitSha, validationId: result.validationId } : {}) };
    } catch (error) {
      this.store.db.prepare("UPDATE dependency_requests SET status=?,finished_at=? WHERE id=? AND status IN ('pending','approved','running')").run(context.signal.aborted ? 'cancelled' : 'failed', new Date().toISOString(), id);
      throw error;
    } finally {
      this.pending.delete(id);
      this.store.db.prepare("UPDATE agent_runs SET status='running' WHERE id=? AND status='waiting_permission'").run(context.runId);
    }
  }
  recover() {
    this.store.db.prepare("UPDATE dependency_requests SET status='interrupted',finished_at=? WHERE status IN ('pending','approved','running')").run(new Date().toISOString());
  }
}
