import { resolveExecutionConfiguration, verificationDigest } from '../configuration/repository.js';
import { randomUUID } from 'node:crypto';
import { executionPlanSchema } from '../../../../packages/contracts/src/index.js';
import type { EvidenceBundle, Review, Task, Project, InitializationRun } from '../../../../packages/contracts/src/index.js';
import type { Store } from '../persistence/store.js';
import type { WorkspaceManager } from '../git/workspaces.js';
import { digest, fail, FactoryError } from '../workflows/engine.js';
import { classifyFailure } from '../../../../packages/contracts/src/failures.js';

export function manualVerificationEvidence(store: Store, task: Task, head: string) {
  const latest = new Map<string, ReturnType<Store['manualVerifications']>[number] & { status: string }>();
  for (const report of store.manualVerifications(task.id)) {
    if (report.plan_id === task.approved_plan_revision_id && report.actor === 'local-human') latest.set(report.name, { ...report, status: report.commit_sha === head ? report.result : 'stale' });
  }
  return [...latest.values()];
}

export function approvedVerificationEvidence(store: Store, taskId: string, head: string) {
  const rows = store.db.prepare(`SELECT v.id,v.name,v.commit_sha,v.status,v.exit_code,v.log_text,v.argv_json,d.id AS approval_id,d.status AS approval_status,d.body_json,d.sha256_digest
    FROM validation_runs v JOIN events e ON e.task_id=v.task_id AND e.type='validation.command_started' AND json_extract(e.payload_json,'$.validationId')=v.id
    JOIN dependency_requests d ON d.id=json_extract(e.payload_json,'$.approvalId') AND d.task_id=v.task_id AND d.run_id=v.run_id
    JOIN agent_runs r ON r.id=v.run_id JOIN tasks t ON t.id=v.task_id AND r.approved_plan_id=t.approved_plan_revision_id
    WHERE v.task_id=? AND d.decided_at IS NOT NULL AND json_extract(d.body_json,'$.operation')='verify'
    ORDER BY v.rowid`).all(taskId) as { id: string; name: string; commit_sha: string; status: string; exit_code: number | null; log_text: string; argv_json: string; approval_id: string; approval_status: string; body_json: string; sha256_digest: string }[];
  const latest = new Map<string, { id: string; name: string; commitSha: string; status: string; exitCode: number | null; log: string; argv: string[]; approval: { id: string; digest: string; reason: string; directory: string; manager: string; networkAccess: boolean } }>();
  for (const row of rows) {
    const body = JSON.parse(row.body_json);
    if (digest(body) !== row.sha256_digest || JSON.stringify(body.argv) !== row.argv_json || body.networkAccess !== (body.manager === 'npm')) fail('STALE_EVIDENCE', 'Approved verification provenance changed. Request a fresh check.');
    latest.set(`${body.manager}:${body.directory}`, { id: row.id, name: row.name, commitSha: row.commit_sha, status: row.commit_sha !== head || row.status === 'passed' && row.approval_status !== 'succeeded' ? 'stale' : row.status, exitCode: row.exit_code, log: row.log_text, argv: body.argv, approval: { id: row.approval_id, digest: row.sha256_digest, reason: body.reason, directory: body.directory, manager: body.manager, networkAccess: body.networkAccess } });
  }
  return [...latest.values()];
}

// Reconstruct the complete gate input from authoritative Git and persisted evidence.
// IDs alone never authorize acceptance: contents, configuration, and HEAD must match.
export class EvidenceManager {
  constructor(private store: Store, private workspaces: WorkspaceManager) {}
  private selectedContext(task: Task, body: string) {
    return task.workflow_version === 2 ? { executionPlan: executionPlanSchema.parse(JSON.parse(body)) } : {};
  }
  body(task: Task) {
    const details = this.workspaces.inspect(task);
    if (details.dirty || details.currentHead !== details.head_sha || details.truncated) fail('STALE_EVIDENCE', 'Final evidence requires the clean recorded HEAD and a complete captured diff.');
    const plan = this.store.plan(task.approved_plan_revision_id ?? '');
    if (!plan || task.current_plan_revision_id !== plan.id || digest(JSON.parse(plan.body_json)) !== plan.sha256_digest) fail('STALE_EVIDENCE', 'The approved plan changed.');
    const project = this.store.db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id) as Project;
    const config = resolveExecutionConfiguration(project, details.path), commands = config.validationCommands;
    if (!commands.length) fail('STALE_EVIDENCE', 'Required checks are NOT RUN.');
    const configDigest = verificationDigest(config);
    let initialization: InitializationRun | undefined;
    if (config.repositoryDigest) {
      initialization = this.store.db.prepare('SELECT * FROM initialization_runs WHERE workspace_id=? ORDER BY rowid DESC LIMIT 1').get(details.id) as InitializationRun | undefined;
      if (!initialization || initialization.status !== 'succeeded' || initialization.config_digest !== config.initializationDigest) fail('STALE_EVIDENCE', 'Successful worktree initialization is required for this configuration.');
    }
    const checks = commands.map((command: { name: string; argv: string[] }) => {
      const check = this.store.db.prepare('SELECT * FROM validation_runs WHERE task_id=? AND commit_sha=? AND name=? ORDER BY rowid DESC LIMIT 1').get(task.id, details.currentHead, command.name) as Record<string, unknown> | undefined;
      if (!check || check.status !== 'passed' || check.exit_code !== 0 || check.config_digest !== configDigest || check.argv_json !== JSON.stringify(command.argv)) fail('STALE_EVIDENCE', 'Required checks failed, are missing, or are stale for the current commit.');
      return { id: check.id, name: check.name, commitSha: check.commit_sha, configDigest: check.config_digest, exitCode: check.exit_code, log: check.log_text };
    });
    const review = this.store.db.prepare('SELECT * FROM reviews WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(task.id) as Review | undefined;
    if (!review || review.status !== 'current' || review.commit_sha !== details.currentHead || review.verdict !== 'pass' || JSON.parse(review.findings_json).some((finding: { severity: string }) => ['critical', 'high'].includes(finding.severity))) fail('STALE_EVIDENCE', 'An independent passing review of the exact current commit is required.');
    const reviewRun = this.store.db.prepare('SELECT * FROM agent_runs WHERE id=?').get(review.run_id) as { stage: string; provider: string; status: string; approved_plan_id: string; approved_plan_digest: string } | undefined;
    if (!reviewRun || reviewRun.stage !== 'review' || reviewRun.provider !== 'codex' || reviewRun.status !== 'succeeded' || reviewRun.approved_plan_id !== plan.id || reviewRun.approved_plan_digest !== plan.sha256_digest) fail('STALE_EVIDENCE', 'Independent review provenance does not match this approved plan.');
    const implementations = this.store.db.prepare("SELECT id,stage,summary FROM agent_runs WHERE task_id=? AND stage IN ('implement','repair') AND approved_plan_id=? AND status='succeeded' ORDER BY rowid").all(task.id, plan.id);
    const reviewHistory = this.store.db.prepare('SELECT id,commit_sha,verdict,findings_json,summary FROM reviews WHERE task_id=? ORDER BY rowid').all(task.id);
    const decisions = this.store.db.prepare("SELECT id,action,feedback,commit_sha FROM approvals WHERE task_id=? AND gate='final' AND action='request_changes' ORDER BY rowid").all(task.id);
    const approvedChecks = approvedVerificationEvidence(this.store, task.id, details.currentHead);
    if (approvedChecks.some(check => check.status !== 'passed' || check.exitCode !== 0)) fail('STALE_EVIDENCE', 'Approved supplemental verification failed or is stale. Resolve it before normal acceptance.');
    const manualChecks = manualVerificationEvidence(this.store, task, details.currentHead);
    if (manualChecks.some(check => check.status !== 'passed')) fail('STALE_EVIDENCE', 'Human-reported verification failed, was not run, or is stale. Resolve it before normal acceptance.');
    return { ...this.selectedContext(task, plan.body_json), ...(manualChecks.length ? { manualChecks } : {}), ...(approvedChecks.length ? { approvedChecks } : {}), ...(initialization ? { repositoryDigest: config.repositoryDigest, initialization: { id: initialization.id, configDigest: initialization.config_digest, results: JSON.parse(initialization.results_json) } } : {}), taskId: task.id, planId: plan.id, planDigest: plan.sha256_digest, baseSha: details.reviewBaseSha, commitSha: details.currentHead, workspaceDigest: details.workspaceDigest, changedFiles: details.changedFiles, diff: details.diff, checks, review: { id: review.id, runId: review.run_id, verdict: review.verdict, findings: JSON.parse(review.findings_json), summary: review.summary }, reviewHistory, implementations, requestedChanges: decisions };
  }
  // Override evidence reports failed/missing checks honestly. It relaxes quality
  // gates only; the approved plan, clean commit, complete diff and digest remain bound.
  overrideBody(task: Task) {
    const details = this.workspaces.inspect(task);
    if (details.dirty || details.truncated) fail('STALE_EVIDENCE', 'Override acceptance requires a clean committed worktree and a complete captured diff. Commit preserved edits and inspect again.');
    const plan = this.store.plan(task.approved_plan_revision_id ?? '');
    if (!plan || task.current_plan_revision_id !== plan.id || digest(JSON.parse(plan.body_json)) !== plan.sha256_digest) fail('STALE_EVIDENCE', 'The approved plan changed.');
    const project = this.store.db.prepare('SELECT * FROM projects WHERE id=?').get(task.project_id) as Project;
    let config: ReturnType<typeof resolveExecutionConfiguration> | undefined, configurationError: string | null = null;
    try { config = resolveExecutionConfiguration(project, details.path); }
    catch (error) {
      if (!(error instanceof FactoryError)) throw error;
      configurationError = error.message;
    }
    const validations = this.store.db.prepare('SELECT id,name,commit_sha,config_digest,argv_json,exit_code,status,reason,log_text FROM validation_runs WHERE task_id=? AND commit_sha=? ORDER BY rowid').all(task.id, details.currentHead) as { id: string; name: string; commit_sha: string; config_digest: string; argv_json: string; exit_code: number | null; status: string; reason: string | null; log_text: string }[];
    const checks = (config?.validationCommands ?? []).map(command => {
      const check = validations.filter(check => check.name === command.name).at(-1);
      const current = check && check.config_digest === verificationDigest(config!) && check.argv_json === JSON.stringify(command.argv);
      return { id: check?.id ?? command.name, name: command.name, commitSha: details.currentHead, status: !check ? 'not_run' : current ? check.status : 'stale', exitCode: check?.exit_code ?? null, log: check?.log_text ?? '', reason: check?.reason ?? null };
    });
    const reviewHistory = this.store.db.prepare('SELECT id,commit_sha,verdict,findings_json,summary,status FROM reviews WHERE task_id=? ORDER BY rowid').all(task.id) as Review[];
    const review = reviewHistory.filter(review => review.commit_sha === details.currentHead).at(-1);
    const runs = this.store.db.prepare('SELECT id,stage,status,error_code,summary FROM agent_runs WHERE task_id=? ORDER BY rowid').all(task.id) as { id: string; stage: string; status: string; error_code: string | null; summary: string | null }[];
    const implementations = runs.filter(run => ['implement', 'repair'].includes(run.stage) && run.status === 'succeeded');
    const failures = runs.filter(run => run.error_code || ['failed', 'interrupted', 'cancelled'].includes(run.status)).map(run => ({ ...run, ...classifyFailure(run.error_code, run.summary ?? '') }));
    const blocker = this.store.db.prepare("SELECT payload_json FROM events WHERE task_id=? AND type IN ('build.failed','build.interrupted','evidence.invalidated','build.recovery_required') ORDER BY sequence DESC LIMIT 1").get(task.id) as { payload_json: string } | undefined;
    const pipelineBlocker = blocker ? JSON.parse(blocker.payload_json) : null;
    const initializations = this.store.db.prepare('SELECT id,status,reason,config_digest,results_json,log_text FROM initialization_runs WHERE task_id=? ORDER BY rowid').all(task.id);
    const approvedChecks = approvedVerificationEvidence(this.store, task.id, details.currentHead);
    const manualChecks = manualVerificationEvidence(this.store, task, details.currentHead);
    return { ...this.selectedContext(task, plan.body_json), ...(manualChecks.length ? { manualChecks } : {}), ...(approvedChecks.length ? { approvedChecks } : {}), mode: 'override' as const, taskId: task.id, planId: plan.id, planDigest: plan.sha256_digest, baseSha: details.reviewBaseSha, commitSha: details.currentHead, workspaceDigest: details.workspaceDigest, changedFiles: details.changedFiles, diff: details.diff, configurationDigest: digest(JSON.parse(project.config_json)), configurationError, checks, validations, initializations, failures, pipelineBlocker, implementations, review: review ? { id: review.id, verdict: review.verdict, status: review.status, findings: JSON.parse(review.findings_json), summary: review.summary } : null, reviewHistory };
  }
  create(task: Task, override = false) {
    const body = override ? this.overrideBody(task) : this.body(task), id = randomUUID();
    this.store.db.prepare('INSERT INTO evidence_bundles VALUES (?,?,?,?,?,?)').run(id, task.id, body.commitSha, JSON.stringify(body), digest(body), new Date().toISOString());
    return this.latest(task.id)!;
  }
  latest(taskId: string) { return this.store.db.prepare('SELECT * FROM evidence_bundles WHERE task_id=? ORDER BY rowid DESC LIMIT 1').get(taskId) as EvidenceBundle | undefined; }
  verify(task: Task, allowOverride = false): EvidenceBundle {
    const bundle = this.latest(task.id);
    if (!bundle) fail('STALE_EVIDENCE', 'No final evidence is available.');
    const body = JSON.parse(bundle.body_json), override = body.mode === 'override';
    if (override && !allowOverride && !this.store.db.prepare("SELECT id FROM approvals WHERE task_id=? AND gate='final' AND action='accept_override' AND artifact_id=? AND artifact_digest=? AND commit_sha=? AND actor='local-human'").get(task.id, bundle.id, bundle.sha256_digest, bundle.commit_sha)) fail('APPROVAL_REQUIRED', 'This evidence requires explicit human override acceptance.');
    if (digest(body) !== bundle.sha256_digest || digest(override ? this.overrideBody(task) : this.body(task)) !== bundle.sha256_digest) fail('STALE_EVIDENCE', 'The displayed evidence is stale. Refresh the worktree and capture current evidence before accepting.');
    return bundle;
  }
}
