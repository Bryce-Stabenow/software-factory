import type { Store } from '../persistence/store.js';
import type { Task } from '../../../../packages/contracts/src/index.js';
import { verificationDigest, type ResolvedExecutionConfig } from '../configuration/repository.js';
import type { VerificationResult } from '../agents/codex.js';

type Check = { name: string; status: string; exitCode: number | null; log: string; reason?: string | null };
const failed = (check: Check) => ['failed', 'timed_out'].includes(check.status);
function failureExcerpt(log: string) {
  return log.length <= 16000 ? log : log.slice(0, 4000) + '\n[log excerpt; full output retained in Changes & checks]\n' + log.slice(-12000);
}
export function formatCheckEvidence(checks: Check[], requiredNames: string[] = checks.map(check => check.name)) {
  const latest = new Map<string, Check>();
  for (const check of checks) latest.set(check.name, check);
  const current = [...latest.values()].filter(check => check.status !== 'stale');
  const failures = current.filter(failed).map(check => ({ ...check, log: failureExcerpt(check.log) }));
  if (failures.length) return JSON.stringify(failures);
  const expected = requiredNames.length ? requiredNames : current.map(check => check.name);
  if (expected.length && expected.every(name => latest.get(name)?.status === 'passed')) {
    return `All checks passed: ${current.filter(check => check.status === 'passed').map(check => check.name).join(', ')}`;
  }
  return 'No current failing check evidence. Required checks have not all passed.';
}
export function currentCheckEvidence(store: Store, task: Task, head: string, config: ResolvedExecutionConfig) {
  // Choose the newest result per name before discarding stale results, so an
  // older failure cannot reappear after a rerun superseded it. Bind evidence to
  // the current commit, approved plan, arguments and verification configuration.
  const rows = store.db.prepare(`SELECT v.name,v.status,v.exit_code AS exitCode,v.log_text AS log,v.reason,v.argv_json
    FROM validation_runs v JOIN agent_runs r ON r.id=v.run_id
    WHERE v.task_id=? AND v.commit_sha=? AND v.config_digest=? AND r.approved_plan_id=? ORDER BY v.rowid`).all(task.id, head, verificationDigest(config), task.approved_plan_revision_id) as (Check & { argv_json: string })[];
  return rows.filter(row => config.validationCommands.some(command => command.name === row.name && JSON.stringify(command.argv) === row.argv_json));
}
export function verificationPromptResult(result: VerificationResult) {
  if (result.passed) return { passed: true, message: formatCheckEvidence(result.checks) };
  return { passed: false, checks: result.checks.filter(failed).map(check => ({ ...check, log: failureExcerpt(check.log) })), message: result.message };
}
