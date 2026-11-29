import type { AgentRun, DomainEvent, ReviewResult, Task, ValidationRun } from './index.js';

export const failureLabels = {
  role_instructions: 'Role instructions need attention',
  code_defect: 'Code or test failure', environment: 'Environment or setup', timeout: 'Time limit exceeded',
  provider: 'Agent provider failure', policy: 'Permission or configuration', evidence: 'Stale or incomplete evidence',
  review_blocked: 'Review could not establish correctness', repair_limit: 'Repair attempts exhausted',
  implementation_blocked: 'Builder needs help',
  provider_configuration: 'Agent integration configuration',
  verification_setup: 'Additional verification required', human_verification: 'Manual verification required',
  interrupted: 'Work interrupted', unknown: 'Unclassified failure',
} as const;
export type FailureCategory = keyof typeof failureLabels;
export interface FailureClassification { category: FailureCategory; label: string; recovery: string }
const recovery: Record<FailureCategory, string> = {
  role_instructions: 'Edit or restore the affected role in Project settings. For unsafe or unreadable paths, repair the filesystem and reload. Then explicitly retry the affected stage; preserved code does not need automatic repair.',
  code_defect: 'Inspect the failed check or finding, then resume implementation.',
  environment: 'Fix worktree dependencies, toolchain, or sandbox compatibility, then revalidate.',
  timeout: 'Inspect progress and the command time limit before retrying validation.',
  provider: 'Check the agent connection and authentication, then retry the interrupted stage.',
  policy: 'Review project configuration and permissions before retrying.',
  evidence: 'Inspect the current worktree, then capture fresh checks and review evidence.',
  review_blocked: 'Inspect the review findings and missing evidence before retrying review.',
  implementation_blocked: 'Resolve the stated limitation before retrying. Use Revalidate & review when implementation is complete; resume implementation only for code changes or newly available capabilities.',
  verification_setup: 'Request the missing verification operation or configure the required checks. After capturing that evidence, use Revalidate & review. Repeating unchanged implementation does not supply missing checks.',
  human_verification: 'Perform and record the listed manual checks on the packaged task app, then use Revalidate & review on the existing commit. Resume implementation only if those checks reveal a code defect.',
  provider_configuration: 'Correct the agent integration schema, then resume the interrupted stage. Authentication and connection checks cannot fix this error.',
  repair_limit: 'Inspect the remaining defects. Accept with an override or start a revised task.',
  interrupted: 'Wait for the worker to stop, inspect preserved work, then resume.',
  unknown: 'Inspect the captured logs and preserved worktree before choosing recovery.',
};
export function classifyFailure(code: string | null | undefined, message = '', log = ''): FailureClassification {
  const detail = `${message}\n${log}`;
  let category: FailureCategory = 'unknown';
  if (code === 'ROLE_INSTRUCTIONS_INVALID') category = 'role_instructions';
  else if (['CANCELLED', 'SERVICE_RESTART', 'INTERRUPTED'].includes(code ?? '') || /interrupted|service stopped|work stopped/i.test(message)) category = 'interrupted';
  else if (code === 'STALE_EVIDENCE' || code === 'STALE_PLAN_REVISION' || /evidence no longer matches|worktree changed after|review snapshot changed/i.test(message)) category = 'evidence';
  else if (code === 'REPAIR_LIMIT' || /three-repair limit|repair.*exhausted/i.test(message)) category = 'repair_limit';
  else if (code === 'REVIEW_BLOCKED' || /independent review is blocked|No actionable code defect/i.test(message)) category = 'review_blocked';
  else if (code === 'IMPLEMENTATION_BLOCKED') {
    if (/(?:cannot|unavailable|missing|not configured|still require)[^.]*\b(?:npm ci|Rust|Cargo|Tauri|verification tools)\b/i.test(message)) category = 'verification_setup';
    else if (/packaged[^.]*macOS|manual (?:verification|checks)|interactive[^.]*(?:notification|permission)/i.test(message)) category = 'human_verification';
    else category = 'implementation_blocked';
  }
  else if (code === 'PROVIDER_SCHEMA_ERROR') category = 'provider_configuration';
  else if (code === 'VALIDATION_SETUP_REQUIRED' || /command not found|Cannot find package ['"]|Cannot find module ['"][^\n]*node_modules\/|(?:sh|bash|zsh|env):[^\n]*(?:not found|No such file)|Error: listen (?:EPERM|EACCES)|worktree initialization failed/i.test(detail)) category = 'environment';
  else if (code?.includes('TIMEOUT') || /exceeded.*timeout|timed out|time limit/i.test(message)) category = 'timeout';
  else if (code?.startsWith('PROVIDER_') || ['PROTOCOL_ERROR', 'INVALID_REVIEW', 'INVALID_OUTPUT', 'INVALID_PLAN', 'MODEL_UNAVAILABLE', 'AUTH_REQUIRED', 'USAGE_LIMIT'].includes(code ?? '')) category = 'provider';
  else if (code === 'POLICY_DENIED') category = 'policy';
  else if (['VALIDATION_FAILED', 'INVALID_IMPLEMENTATION', 'REVIEW_CHANGES_REQUESTED'].includes(code ?? '')) category = 'code_defect';
  return { category, label: failureLabels[category], recovery: recovery[category] };
}
export function taskFailure(task: Task, runs: AgentRun[], checks: ValidationRun[], events: DomainEvent[] = []): FailureClassification | null {
  if (!['BLOCKED', 'FAILED', 'CANCELLED'].includes(task.status)) return null;
  const run = runs.filter(run => run.task_id === task.id).at(-1);
  const check = checks.filter(check => check.task_id === task.id && check.status !== 'passed').at(-1);
  const event = events.filter(event => event.task_id === task.id && ['build.failed', 'build.interrupted', 'evidence.invalidated', 'build.recovery_required'].includes(event.type)).at(-1);
  const payload = event ? JSON.parse(event.payload_json) : null;
  const code = event?.type === 'evidence.invalidated' ? 'STALE_EVIDENCE' : payload?.code ?? run?.error_code;
  return classifyFailure(code, task.reason ?? run?.summary ?? '', check?.log_text ?? '');
}
export function findingClassification(finding: ReviewResult['findings'][number]): string {
  const category = { code_defect: 'Code defect', environment: 'Environment', evidence: 'Missing evidence', scope: 'Scope', other: 'Other' }[finding.category ?? 'code_defect'];
  const origin = { introduced: 'Introduced by this change', pre_existing: 'Pre-existing', unknown: 'Origin uncertain' }[finding.origin ?? 'unknown'];
  return `${category} · ${origin}`;
}
export function actionableFinding(finding: ReviewResult['findings'][number]): boolean {
  return (!finding.category || finding.category === 'code_defect') && (!finding.origin || finding.origin === 'introduced');
}
