import { randomUUID } from 'node:crypto';
import { designResultSchema, executionPlanSchema, scopeAssessmentSchema, scopeReady, type ScopeAssessment, type ScopeRevision, type DesignRevision, type Task } from '../../../../packages/contracts/src/index.js';
import type { Store } from '../persistence/store.js';
import { digest, fail, type Workflow } from './engine.js';

/** Version-two preimplementation workflow. All callers dispatch the next run in the same transaction. */
export class ScopeDesign {
  constructor(private store: Store, private workflow: Workflow) {}
  scope(task: Task): { revision: ScopeRevision; body: ScopeAssessment } {
    const revision = this.store.db.prepare('SELECT * FROM scope_revisions WHERE id=? AND task_id=?').get(task.current_scope_revision_id ?? '', task.id) as ScopeRevision | undefined;
    if (!revision || digest(JSON.parse(revision.body_json)) !== revision.sha256_digest) fail('STALE_PLAN_REVISION', 'The current scope assessment is missing or changed.');
    return { revision, body: scopeAssessmentSchema.parse(JSON.parse(revision.body_json)) };
  }
  private editable(task: Task) {
    if (task.workflow_version !== 2) fail('INVALID_TRANSITION', 'This task uses the legacy planning workflow.');
    if (this.store.db.prepare("SELECT 1 FROM agent_runs WHERE task_id=? AND stage IN ('implement','validate','repair','review') LIMIT 1").get(task.id)) fail('INVALID_TRANSITION', 'Implementation has started. Material scope changes require a revised request and new task.');
  }
  assess(id: string, version: number, input: unknown, runId: string) {
    const body = scopeAssessmentSchema.parse(input);
    return this.store.transaction(() => {
      const task = this.workflow.getTask(id, version); this.editable(task);
      if (task.status !== 'PLANNING') fail('INVALID_TRANSITION', 'Only planning can produce a scope assessment.');
      const revisionId = randomUUID(), now = new Date().toISOString();
      const { n } = this.store.db.prepare('SELECT COALESCE(MAX(revision_number),0)+1 AS n FROM scope_revisions WHERE task_id=?').get(id) as { n: number };
      this.store.db.prepare('INSERT INTO scope_revisions VALUES (?,?,?,?,?,?,?)').run(revisionId, id, n, JSON.stringify(body), digest(body), runId, now);
      this.store.db.prepare("UPDATE questions SET status='superseded' WHERE task_id=? AND status='open'").run(id);
      this.store.db.prepare('UPDATE tasks SET current_scope_revision_id=?,current_design_revision_id=NULL,current_plan_revision_id=NULL,approved_plan_revision_id=NULL,selected_option_id=NULL WHERE id=?').run(revisionId, id);
      for (const prompt of body.questions) this.store.db.prepare("INSERT INTO questions(id,task_id,scope_revision_id,prompt,status,created_at) VALUES (?,?,?,?,'open',?)").run(randomUUID(), id, revisionId, prompt, now);
      return this.workflow.transition(id, version, scopeReady(body) ? 'DESIGNING' : 'PLANNING_BLOCKED', scopeReady(body) ? 'scope.ready' : 'scope.blocked', scopeReady(body) ? undefined : [...body.blockers, ...(!body.complexity || !body.risk ? ['Final complexity and risk scores are required.'] : [])].join('\n') || 'Answer the current scope questions.', scopeReady(body) ? undefined : 'Answer scope questions or provide direction to revise scope.');
    });
  }
  design(id: string, version: number, input: unknown, runId: string) {
    const body = designResultSchema.parse(input);
    return this.store.transaction(() => {
      const task = this.workflow.getTask(id, version); this.editable(task);
      if (task.status !== 'DESIGNING') fail('INVALID_TRANSITION', 'Only designing can produce a design proposal.');
      const scope = this.scope(task);
      if (!scopeReady(scope.body)) fail('INVALID_INPUT', 'Design requires a ready scope with both final scores.');
      if (body.outcome === 'return_to_planning') {
        if (!body.findings.length || body.options.length || body.recommendedOptionId !== null) fail('INVALID_INPUT', 'A designer return requires findings and no implementation options.');
      } else {
        const expected = scope.body.complexity!.value === 2 ? 2 : 1;
        if (body.options.length !== expected || new Set(body.options.map(option => option.id)).size !== expected) fail('INVALID_INPUT', `This complexity requires exactly ${expected} distinct design option(s).`);
        if (body.findings.length || !body.recommendedOptionId || !body.options.some(option => option.id === body.recommendedOptionId) || expected === 2 && !body.comparison.trim()) fail('INVALID_INPUT', 'A completed design requires a valid recommendation, comparison for alternatives, and no unresolved findings.');
        for (const option of body.options) {
          if (option.plan.questions.length) fail('INVALID_INPUT', 'Unresolved design questions must return to planning.');
          if (!scope.body.acceptanceCriteria.every(criterion => option.plan.acceptanceCriteria.includes(criterion))) fail('INVALID_INPUT', 'Every option must retain every scoped acceptance criterion.');
        }
        if (expected === 2 && (body.options[0].architecture.trim() === body.options[1].architecture.trim() || digest(body.options[0].plan) === digest(body.options[1].plan))) fail('INVALID_INPUT', 'Alternatives must describe different architectures and implementation plans.');
      }
      const revisionId = randomUUID();
      const { n } = this.store.db.prepare('SELECT COALESCE(MAX(revision_number),0)+1 AS n FROM design_revisions WHERE task_id=?').get(id) as { n: number };
      this.store.db.prepare('INSERT INTO design_revisions VALUES (?,?,?,?,?,?,?,?,?)').run(revisionId, id, n, scope.revision.id, scope.revision.sha256_digest, JSON.stringify(body), digest(body), runId, new Date().toISOString());
      this.store.db.prepare('UPDATE tasks SET current_design_revision_id=?,current_plan_revision_id=NULL,approved_plan_revision_id=NULL,selected_option_id=NULL WHERE id=?').run(revisionId, id);
      if (body.outcome === 'return_to_planning') {
        const count = (task.design_return_count ?? 0) + 1;
        this.store.db.prepare('UPDATE tasks SET design_return_count=? WHERE id=?').run(count, id);
        this.store.event('design.returned', task.project_id, id, { revisionId, scopeRevisionId: scope.revision.id, findings: body.findings, count });
        return this.workflow.transition(id, version, count >= 2 ? 'BLOCKED' : 'PLANNING', count >= 2 ? 'design.direction_required' : 'design.reassessment_requested', count >= 2 ? 'Design returned to planning twice without human input. Review the findings in Design history.' : undefined, count >= 2 ? 'Provide direction using Revise scope or scores.' : undefined);
      }
      return this.workflow.transition(id, version, 'PLAN_REVIEW', 'design.proposed');
    });
  }
  reviseScope(id: string, version: number, feedback: string) {
    return this.store.transaction(() => {
      const task = this.workflow.getTask(id, version); this.editable(task);
      if (!['PLAN_REVIEW', 'PLANNING_BLOCKED', 'BLOCKED', 'FAILED', 'QUEUED_FOR_BUILD'].includes(task.status) || !feedback.trim()) fail('INVALID_TRANSITION', 'Provide direction while preimplementation work is stopped.');
      this.noWorker(task);
      this.store.event('scope.feedback', task.project_id, id, { message: feedback });
      this.store.db.prepare("UPDATE questions SET status='superseded' WHERE task_id=? AND status='open'").run(id);
      this.store.db.prepare('UPDATE tasks SET current_design_revision_id=NULL,current_plan_revision_id=NULL,approved_plan_revision_id=NULL,selected_option_id=NULL,design_return_count=0 WHERE id=?').run(id);
      return this.workflow.transition(id, version, 'PLANNING', 'scope.revision_requested');
    });
  }
  noWorker(task: Task) {
    if (this.store.db.prepare("SELECT 1 FROM agent_runs WHERE task_id=? AND status IN ('queued','starting','running','waiting_permission','stopping')").get(task.id)) fail('CONFLICT', 'Wait for the current worker to stop.');
    const interrupted = this.store.db.prepare("SELECT process_pid FROM agent_runs WHERE task_id=? AND status='interrupted' AND process_pid IS NOT NULL").all(task.id) as { process_pid: number }[];
    for (const run of interrupted) {
      try { process.kill(run.process_pid, 0); fail('CONFLICT', 'A previous provider process may still be alive. Inspect and stop it before revising scope or design.'); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
    }
  }
  review(id: string, version: number, revisionId: string, expectedDigest: string, optionId: string | undefined, action: 'approve' | 'request_changes' | 'reject', feedback: string) {
    return this.store.transaction(() => {
      const task = this.workflow.getTask(id, version); this.editable(task); this.noWorker(task);
      if (task.status !== 'PLAN_REVIEW') fail('INVALID_TRANSITION', 'This task is not awaiting design review.');
      const revision = this.store.db.prepare('SELECT * FROM design_revisions WHERE id=? AND task_id=?').get(revisionId, id) as DesignRevision | undefined;
      const scope = this.scope(task);
      if (!revision || revisionId !== task.current_design_revision_id || revision.scope_revision_id !== scope.revision.id || revision.scope_digest !== scope.revision.sha256_digest || expectedDigest !== revision.sha256_digest || digest(JSON.parse(revision.body_json)) !== expectedDigest) fail('STALE_PLAN_REVISION', 'Only the unchanged current design and scope can be approved.');
      const design = designResultSchema.parse(JSON.parse(revision.body_json));
      if (design.outcome !== 'design' || !scopeReady(scope.body)) fail('INVALID_INPUT', 'This design is not ready for approval.');
      if (action !== 'approve' && !feedback.trim()) fail('INVALID_INPUT', 'Explain the requested design changes or rejection.');
      if (action === 'approve') {
        const chosen = design.options.find(option => option.id === (optionId ?? (design.options.length === 1 ? design.options[0].id : undefined)));
        if (!chosen) fail('INVALID_INPUT', 'Explicitly select one of the current design alternatives.');
        const plan = executionPlanSchema.parse({ ...chosen.plan, scope: scope.body, architecture: chosen.architecture, interfaces: chosen.interfaces, compatibility: chosen.compatibility, migration: chosen.migration, maintenance: chosen.maintenance, tradeoffs: chosen.tradeoffs,
          provenance: { scopeRevisionId: scope.revision.id, scopeDigest: scope.revision.sha256_digest, designRevisionId: revision.id, designDigest: revision.sha256_digest, optionId: chosen.id } });
        const planId = randomUUID(), planDigest = digest(plan), now = new Date().toISOString();
        const { n } = this.store.db.prepare('SELECT COALESCE(MAX(revision_number),0)+1 AS n FROM plan_revisions WHERE task_id=?').get(id) as { n: number };
        this.store.db.prepare('INSERT INTO plan_revisions VALUES (?,?,?,?,?,?,?,?)').run(planId, id, n, JSON.stringify(plan), `# ${chosen.title}\n\n${chosen.architecture}\n\n${plan.steps.map((step, i) => `${i + 1}. ${step}`).join('\n')}`, planDigest, revision.created_by_run_id, now);
        this.store.db.prepare('UPDATE tasks SET current_plan_revision_id=?,approved_plan_revision_id=?,selected_option_id=? WHERE id=?').run(planId, planId, chosen.id, id);
        this.store.db.prepare("INSERT INTO approvals(id,task_id,gate,action,artifact_id,artifact_digest,feedback,actor,decided_at) VALUES (?,?,'plan','approve',?,?,?,'local-human',?)").run(randomUUID(), id, planId, planDigest, feedback, now);
        this.store.event('design.selected', task.project_id, id, { revisionId, digest: expectedDigest, optionId: chosen.id, planId, planDigest });
      } else {
        this.store.db.prepare("INSERT INTO approvals(id,task_id,gate,action,artifact_id,artifact_digest,feedback,actor,decided_at) VALUES (?,?,'design',?,?,?,?, 'local-human',?)").run(randomUUID(), id, action, revisionId, expectedDigest, feedback, new Date().toISOString());
        this.store.db.prepare('UPDATE tasks SET design_return_count=0,selected_option_id=NULL,approved_plan_revision_id=NULL WHERE id=?').run(id);
      }
      return this.workflow.transition(id, version, action === 'approve' ? 'QUEUED_FOR_BUILD' : action === 'request_changes' ? 'DESIGNING' : 'REJECTED', `design.${action}`, action === 'reject' ? feedback : undefined, action === 'reject' ? 'Create a revised request to try again.' : undefined);
    });
  }
}
