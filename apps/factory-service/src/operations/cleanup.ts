import { existsSync, lstatSync, realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { Task } from '../../../../packages/contracts/src/index.js';
import type { Store } from '../persistence/store.js';
import { git, type WorkspaceManager } from '../git/workspaces.js';

// Only remove service-owned task directories, after their processes have exited.
export class TaskCleanup {
  constructor(private store: Store, private workspaces: WorkspaceManager, private dataDir: string, private busy: (id: string) => boolean) {}
  sweep() {
    if (this.store.db.inTransaction) return;
    for (const task of this.store.db.prepare("SELECT * FROM tasks WHERE status IN ('CANCELLED','REJECTED','MERGED') AND NOT EXISTS (SELECT 1 FROM events WHERE events.task_id=tasks.id AND type='task.cleaned')").all() as Task[]) {
      if (this.busy(task.id)) continue;
      const runs = this.store.db.prepare('SELECT status,process_pid FROM agent_runs WHERE task_id=?').all(task.id) as { status: string; process_pid: number | null }[];
      if (runs.some(run => ['queued','starting','running','waiting_permission','stopping'].includes(run.status))) continue;
      if (runs.some(run => {
        if (!run.process_pid || !['interrupted', 'stopping'].includes(run.status)) return false;
        try { process.kill(run.process_pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
      })) continue;
      try { this.clean(task); }
      catch {
        // The final decision stays committed. Retry partial cleanup on the next
        // command/startup; expose failures without leaking process output.
        if (!this.store.db.prepare("SELECT 1 FROM events WHERE task_id=? AND type='task.cleanup_failed'").get(task.id))
          this.store.event('task.cleanup_failed', task.project_id, task.id, { message: 'Task file cleanup failed; it will be retried automatically.' });
      }
    }
  }
  private remove(root: string, path: string) {
    if (!existsSync(root)) return;
    const canonicalRoot = realpathSync(root), target = resolve(path), rel = relative(canonicalRoot, target);
    if (!rel || rel === '..' || rel.startsWith('..' + sep) || resolve(canonicalRoot, rel) !== target) throw new Error('Unsafe cleanup path');
    // Reject replaced intermediate directories; rm never follows a final symlink.
    let parent = resolve(target, '..');
    while (parent !== canonicalRoot) {
      if (existsSync(parent) && (lstatSync(parent).isSymbolicLink() || realpathSync(parent) !== parent)) throw new Error('Unsafe cleanup parent');
      parent = resolve(parent, '..');
    }
    rmSync(target, { recursive: true, force: true });
  }
  private clean(task: Task) {
    const workspace = this.workspaces.get(task.id);
    if (workspace && workspace.cleanup_status !== 'removed') {
      const expected = join(existsSync(this.workspaces.root) ? realpathSync(this.workspaces.root) : resolve(this.workspaces.root), task.project_id, task.id);
      if (workspace.path !== expected) throw new Error('Unexpected worktree path');
      const project = this.store.db.prepare('SELECT repo_path FROM projects WHERE id=?').get(task.project_id) as { repo_path: string };
      const fromProject = relative(realpathSync(project.repo_path), workspace.path);
      if (!(fromProject === '..' || fromProject.startsWith('..' + sep) || isAbsolute(fromProject))) throw new Error('Cleanup cannot remove the registered checkout');
      const registered = git(project.repo_path, ['worktree', 'list', '--porcelain']).split('\n').includes(`worktree ${workspace.path}`);
      if (registered) {
        if (existsSync(workspace.path)) this.workspaces.verify(task, workspace);
        // Force intentionally discards final-task edits and ignored build output.
        git(project.repo_path, ['worktree', 'remove', '--force', workspace.path], undefined, 120000);
      }
      // An earlier interrupted removal may leave a directory after Git has
      // unregistered it. It is still a service-owned final-task directory.
      this.remove(this.workspaces.root, workspace.path);
    }
    for (const kind of ['artifacts', 'planning', 'dependency-cache']) this.remove(this.dataDir, join(existsSync(this.dataDir) ? realpathSync(this.dataDir) : resolve(this.dataDir), kind, task.id));
    this.store.transaction(() => {
      this.store.db.prepare("UPDATE workspaces SET cleanup_status='removed' WHERE task_id=?").run(task.id);
      this.store.db.prepare("UPDATE validation_runs SET log_text='',log_path='' WHERE task_id=?").run(task.id);
      this.store.db.prepare("UPDATE initialization_runs SET log_text='',results_json='[]' WHERE task_id=?").run(task.id);
      this.store.db.prepare("UPDATE dependency_requests SET log_text='' WHERE task_id=?").run(task.id);
      this.store.db.prepare('UPDATE agent_runs SET snapshot_path=NULL WHERE task_id=?').run(task.id);
      // Final evidence embeds copies of captured logs. Decisions and accepted
      // commit IDs live separately and remain available after file cleanup.
      this.store.db.prepare('DELETE FROM evidence_bundles WHERE task_id=?').run(task.id);
      this.store.db.prepare("DELETE FROM events WHERE task_id=? AND type IN ('run.progress','run.stderr','run.output')").run(task.id);
      if (!this.store.db.prepare("SELECT 1 FROM events WHERE task_id=? AND type='task.cleaned'").get(task.id))
        this.store.event('task.cleaned', task.project_id, task.id, { message: 'Final task worktree, logs, snapshots and dependency caches deleted.' });
    });
  }
}
