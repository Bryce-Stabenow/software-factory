import { z } from 'zod';

export const statuses = ['INBOX', 'PLANNING', 'PLANNING_BLOCKED', 'DESIGNING', 'PLAN_REVIEW', 'QUEUED_FOR_BUILD', 'BUILDING', 'VALIDATING', 'CODE_REVIEW', 'REPAIRING', 'FINAL_REVIEW', 'ACCEPTED', 'MERGED', 'BLOCKED', 'FAILED', 'REJECTED', 'CANCELLED'] as const;
export type TaskStatus = typeof statuses[number];
export const planSchema = z.object({
  summary: z.string().min(1), assumptions: z.array(z.string()), questions: z.array(z.string()),
  steps: z.array(z.string()).min(1), affectedAreas: z.array(z.string()),
  acceptanceCriteria: z.array(z.string()), testStrategy: z.array(z.string()).min(1), risks: z.array(z.string()),
});
export type Plan = z.infer<typeof planSchema>;
const assessmentScoreSchema = z.object({
  value: z.number().int().min(0).max(2), rationale: z.string().trim().min(1), evidence: z.array(z.string().trim().min(1)).min(1),
}).strict();
export const scopeAssessmentSchema = z.object({
  problem: z.string().trim().min(1), desiredBehavior: z.string().trim().min(1),
  acceptanceCriteria: z.array(z.string().trim().min(1)).min(1), inScope: z.array(z.string()), outOfScope: z.array(z.string()),
  assumptions: z.array(z.string()), affectedAreas: z.array(z.string()), existingBehavior: z.array(z.string()),
  questions: z.array(z.string().trim().min(1)).max(30), blockers: z.array(z.string().trim().min(1)), issues: z.array(z.string()),
  complexity: assessmentScoreSchema.nullable(), risk: assessmentScoreSchema.nullable(),
}).strict();
export type ScopeAssessment = z.infer<typeof scopeAssessmentSchema>;
export function scopeReady(scope: ScopeAssessment): boolean {
  return !scope.questions.length && !scope.blockers.length && scope.complexity !== null && scope.risk !== null;
}
export const designOptionSchema = z.object({
  id: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(200),
  architecture: z.string().trim().min(1), interfaces: z.array(z.string()), compatibility: z.string().trim().min(1),
  effort: z.string().trim().min(1), migration: z.string().trim().min(1), maintenance: z.string().trim().min(1),
  tradeoffs: z.array(z.string().trim().min(1)).min(1), plan: planSchema,
}).strict();
// A single object (rather than a top-level union) is compatible with strict provider output schemas.
export const designResultSchema = z.object({
  outcome: z.enum(['design', 'return_to_planning']), summary: z.string().trim().min(1),
  options: z.array(designOptionSchema).max(2), comparison: z.string(), recommendedOptionId: z.string().nullable(),
  findings: z.array(z.string().trim().min(1)),
}).strict();
export type DesignResult = z.infer<typeof designResultSchema>;
export type DesignOption = z.infer<typeof designOptionSchema>;
export interface ScopeRevision { id: string; task_id: string; revision_number: number; body_json: string; sha256_digest: string; created_by_run_id: string; created_at: string }
export interface DesignRevision extends ScopeRevision { scope_revision_id: string; scope_digest: string }
export const executionPlanSchema = planSchema.extend({ provenance: z.object({
  scopeRevisionId: z.string().uuid(), scopeDigest: z.string().length(64), designRevisionId: z.string().uuid(), designDigest: z.string().length(64), optionId: z.string(),
}), scope: scopeAssessmentSchema, architecture: z.string(), interfaces: z.array(z.string()), compatibility: z.string(), migration: z.string(), maintenance: z.string(), tradeoffs: z.array(z.string()) });
export type ExecutionPlan = z.infer<typeof executionPlanSchema>;
export const implementationSchema = z.object({ summary: z.string().min(1).max(20000), limitations: z.array(z.string().max(4000)).max(100), blocked: z.boolean().optional() });
export type ImplementationResult = z.infer<typeof implementationSchema>;
export const dependencyRequestSchema = z.object({
  manager: z.enum(['npm', 'cargo']), operation: z.enum(['install', 'resolve', 'verify']),
  directory: z.string().max(500).default('.'), reason: z.string().trim().min(1).max(4000),
  runScripts: z.boolean().default(false).describe('Allow npm lifecycle scripts. Cargo verification may execute crate build scripts regardless; this flag applies only to npm.'),
}).strict().refine(value => value.manager === 'npm' || !value.runScripts, 'runScripts controls npm lifecycle scripts only; Cargo verification may execute crate build scripts.');
export type DependencyRequestInput = z.infer<typeof dependencyRequestSchema>;
export interface DependencyRequest {
  id: string; task_id: string; run_id: string; status: string; body_json: string;
  sha256_digest: string; workspace_digest: string; feedback: string; log_text: string;
  exit_code: number | null; created_at: string; decided_at: string | null; finished_at: string | null;
}
export interface DependencyRequestBody extends DependencyRequestInput {
  argv: string[]; networkAccess: boolean; manifests: { path: string; content: string }[];
}
export interface DependencyResult { status: string; approved: boolean; feedback: string; exitCode?: number; log?: string; commitSha?: string; validationId?: string }
export const manualVerificationSchema = z.object({ name: z.string().trim().min(1).max(200), result: z.enum(['passed', 'failed', 'not_run']), notes: z.string().trim().min(1).max(10000) }).strict();
export interface ManualVerification extends z.infer<typeof manualVerificationSchema> { id: number; task_id: string; commit_sha: string; plan_id: string; actor: 'local-human'; created_at: string }
export const reviewSchema = z.object({
  commitSha: z.string().regex(/^[a-f0-9]{40,64}$/), verdict: z.enum(['pass', 'changes_requested', 'blocked']),
  summary: z.string().min(1).max(20000),
  findings: z.array(z.object({ severity: z.enum(['critical', 'high', 'medium', 'low']), category: z.enum(['code_defect', 'environment', 'evidence', 'scope', 'other']).optional(), origin: z.enum(['introduced', 'pre_existing', 'unknown']).optional(), file: z.string().max(2000), line: z.number().int().positive().nullable(), title: z.string().min(1).max(500), rationale: z.string().min(1).max(4000), suggestedFix: z.string().max(4000) })).max(100),
});
export type ReviewResult = z.infer<typeof reviewSchema>;
export interface Review { id: string; task_id: string; run_id: string; commit_sha: string; verdict: string; findings_json: string; summary: string; status: string; created_at: string }
export interface EvidenceBundle { id: string; task_id: string; commit_sha: string; body_json: string; sha256_digest: string; created_at: string }
export const validationCommandSchema = z.object({ name: z.string().trim().min(1).max(100), argv: z.array(z.string().max(4000)).min(1).max(100), timeoutMs: z.number().int().min(100).max(300000).default(60000) }).refine(value => value.argv[0].trim().length > 0 && value.argv.every(arg => !arg.includes('\0')), 'Commands require a nonempty executable and no NUL bytes');
export const executionConfigSchema = z.object({ executionEnabled: z.boolean(), trustedRepository: z.boolean(), validationCommands: z.array(validationCommandSchema).max(12), implementationTimeoutMs: z.number().int().min(1000).max(1800000).default(900000), maxImplementationAttempts: z.number().int().min(1).max(5).default(2) });
export type ExecutionConfig = z.infer<typeof executionConfigSchema>;
const repositoryCommand = (maximum: number) => z.object({
  name: z.string().trim().min(1).max(100), run: z.array(z.string().max(4000)).min(1).max(100),
  timeout_seconds: z.number().min(.1).max(maximum).default(60),
}).strict().refine(command => command.run[0].trim().length > 0 && command.run.every(arg => !arg.includes('\0')), 'Commands require an executable and no NUL bytes');
export const repositoryConfigurationSchema = z.object({
  version: z.literal(1),
  worktree_init: z.object({ network: z.boolean().default(false), commands: z.array(repositoryCommand(1800)).max(12) }).strict(),
  verification: z.object({ commands: z.array(repositoryCommand(300)).max(12) }).strict(),
}).strict().refine(config => [config.worktree_init.commands, config.verification.commands].every(commands => new Set(commands.map(command => command.name)).size === commands.length), 'Command names must be unique within each section');
export type RepositoryConfiguration = z.infer<typeof repositoryConfigurationSchema>;
export const roleSchema = z.enum(['scope-planning', 'design', 'implementation', 'review']);
export type AgentRole = z.infer<typeof roleSchema>;
export const roleFilenames: Readonly<Record<AgentRole, string>> = Object.freeze({
  'scope-planning': '.kulumin/roles/scope-planning.yml', design: '.kulumin/roles/design.yml',
  implementation: '.kulumin/roles/implementation.yml', review: '.kulumin/roles/review.yml',
});
const instructionText = z.string().max(65536).refine(value => !value.includes('\0'), 'NUL bytes are not supported');
export const roleInstructionDocumentSchema = z.object({ version: z.literal(1), general: instructionText, nonessential: instructionText }).strict();
export type RoleInstructionDocument = z.infer<typeof roleInstructionDocumentSchema>;
const roleDigest = z.string().regex(/^[a-f0-9]{64}$/);
export const roleInstructionStateSchema = z.object({
  projectId: z.string().uuid(), repositoryName: z.string(), repositoryPath: z.string(), role: roleSchema,
  relativePath: z.string(), document: roleInstructionDocumentSchema.nullable(), defaults: roleInstructionDocumentSchema,
  source: z.enum(['defaults', 'repository', 'error']), digest: roleDigest.nullable(),
  error: z.string().nullable(), canRestore: z.boolean(),
}).strict();
export type RoleInstructionState = z.infer<typeof roleInstructionStateSchema>;
export const roleInstructionPreviewStageSchema = z.object({
  stage: z.enum(['scope', 'legacy-plan', 'design', 'implementation', 'repair', 'review']),
  label: z.string(), developerInstructions: z.string(), stageContract: z.string(),
  taskEvidence: z.string(), context: z.array(z.object({ label: z.string(), value: z.string() }).strict()),
  tools: z.array(z.object({ name: z.string(), description: z.string(), availability: z.string(), definition: z.string() }).strict()),
  outputSchema: z.string(),
}).strict();
export const roleInstructionPreviewSchema = z.object({
  projectId: z.string().uuid(), repositoryName: z.string(), repositoryPath: z.string(), role: roleSchema,
  relativePath: z.string(), catalogVersion: z.number().int(), observedAt: z.string().datetime(),
  source: z.enum(['defaults', 'repository', 'unavailable']), digest: roleDigest.nullable(),
  guidance: z.discriminatedUnion('status', [
    z.object({ status: z.literal('available'), submittedJSON: z.string(), submittedDigest: roleDigest, redacted: z.boolean() }).strict(),
    z.object({ status: z.literal('unavailable'), error: z.string() }).strict(),
  ]),
  stages: z.array(roleInstructionPreviewStageSchema),
}).strict();
export type RoleInstructionPreview = z.infer<typeof roleInstructionPreviewSchema>;

export interface ResolvedRoleInstructions {
  readonly role: AgentRole; readonly document: Readonly<RoleInstructionDocument>; readonly effectiveText: string;
  readonly catalogVersion: number; readonly source: 'defaults' | 'repository'; readonly fileDigest: string | null;
  readonly effectiveDigest: string; readonly capturedAt: string;
}

export const modelSelectionSchema = z.string().trim().min(1).max(120).nullable();
export const agentDefaultsSchema = z.object({
  provider: z.enum(['fake', 'codex']),
  planningModel: modelSelectionSchema, designModel: modelSelectionSchema.optional(), implementationModel: modelSelectionSchema, reviewModel: modelSelectionSchema,
});
export type AgentDefaults = z.infer<typeof agentDefaultsSchema>;
export const defaultAgentSettings: AgentDefaults = { provider: 'codex', planningModel: null, designModel: null, implementationModel: null, reviewModel: null };
export const taskPolicySchema = agentDefaultsSchema.extend({ requestVersion: z.number().int().positive() });
export const agentOverridesSchema = agentDefaultsSchema.partial();
export function resolveAgentDefaults(defaults: AgentDefaults, overrides: z.infer<typeof agentOverridesSchema>): AgentDefaults {
  return agentDefaultsSchema.parse({ ...defaults, ...Object.fromEntries(Object.entries(agentOverridesSchema.parse(overrides)).filter(([, value]) => value !== undefined)) });
}
export const localProjectSettingsSchema = executionConfigSchema.omit({ validationCommands: true }).extend({ initializationNetworkAllowed: z.boolean().default(false), ...agentDefaultsSchema.shape });
export type LocalProjectSettings = z.infer<typeof localProjectSettingsSchema>;
export interface RepositoryConfigurationState { path: string; exists: boolean; digest: string | null; configuration: RepositoryConfiguration | null; committed: boolean; error: string | null; authorized: boolean; local: LocalProjectSettings; legacyVerification: ExecutionConfig['validationCommands'] }
export interface InitializationRun { id: string; task_id: string; workspace_id: string; run_id: string; source_sha: string; file_digest: string; config_digest: string; status: string; log_text: string; reason: string | null; results_json: string; started_at: string; finished_at: string | null }
const version = z.number().int().positive();
const id = z.string().uuid();
const text = z.string().trim().min(1).max(20000);
export const applicationSettingsSchema = z.object({
  desktopNotificationsEnabled: z.boolean().default(false),
  workerLimit: z.number().int().min(1).max(32),
  maxImplementationAttempts: z.number().int().min(1).max(20),
}).strict();
export type ApplicationSettings = z.infer<typeof applicationSettingsSchema>;
export const applicationSettingsPatchSchema = applicationSettingsSchema.partial().extend({ desktopNotificationsEnabled: z.boolean().optional() });
export const defaultApplicationSettings: ApplicationSettings = { desktopNotificationsEnabled: false, workerLimit: 2, maxImplementationAttempts: 2 };
export const commandSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('task.recordVerification'), taskId: id, expectedVersion: version, expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/), expectedWorkspaceDigest: z.string().length(64), ...manualVerificationSchema.shape }),
  z.object({ type: z.literal('dependency.decide'), requestId: id, digest: z.string().length(64), action: z.enum(['approve', 'deny']), feedback: z.string().max(4000).default('') }),
  z.object({ type: z.literal('snapshot') }),
  z.object({ type: z.literal('settings.get') }),
  z.object({ type: z.literal('settings.update'), settings: applicationSettingsPatchSchema }),
  z.object({ type: z.literal('events.list'), afterSequence: z.number().int().nonnegative() }),
  z.object({ type: z.literal('project.add'), path: text, name: z.string().trim().min(1).max(120) }),
  z.object({ type: z.literal('project.roles.preview'), projectId: id, role: roleSchema }).strict(),
  z.object({ type: z.literal('project.roles.get'), projectId: id, role: roleSchema }).strict(),
  z.object({ type: z.literal('project.roles.save'), projectId: id, role: roleSchema, expectedDigest: roleDigest.nullable(), document: roleInstructionDocumentSchema }).strict(),
  z.object({ type: z.literal('project.roles.restore'), projectId: id, role: roleSchema, expectedDigest: roleDigest.nullable() }).strict(),
  z.object({ type: z.literal('project.configuration.get'), projectId: id }),
  z.object({ type: z.literal('project.configuration.save'), projectId: id, expectedVersion: version, expectedDigest: z.string().length(64).nullable(), configuration: repositoryConfigurationSchema, local: localProjectSettingsSchema }),
  z.object({ type: z.literal('project.configure'), projectId: id, expectedVersion: version, config: executionConfigSchema }),
  z.object({ type: z.literal('request.create'), projectId: id, title: z.string().trim().min(1).max(200), body: text, kind: z.enum(['feature', 'bug', 'refactor', 'chore']), priority: z.enum(['low', 'normal', 'high']), acceptanceCriteria: z.array(text).max(30) }),
  z.object({ type: z.literal('request.update'), requestId: id, expectedVersion: version, projectId: id, title: z.string().trim().min(1).max(200), body: text, kind: z.enum(['feature', 'bug', 'refactor', 'chore']), priority: z.enum(['low', 'normal', 'high']), acceptanceCriteria: z.array(text).max(30) }),
  z.object({ type: z.literal('request.archive'), requestId: id, expectedVersion: version, archived: z.boolean() }),
  z.object({ type: z.literal('request.startTask'), requestId: id, expectedVersion: version, ...agentOverridesSchema.shape }).strict(),
  z.object({ type: z.literal('request.duplicate'), requestId: id, expectedVersion: version }),
  z.object({ type: z.literal('diagnostics.get') }),
  z.object({ type: z.literal('diagnostics.export') }),
  z.object({ type: z.literal('backup.create') }),
  z.object({ type: z.literal('storage.open') }),
  z.object({ type: z.literal('task.createFromRequest'), requestId: id }),
  z.object({ type: z.literal('provider.health'), provider: z.literal('codex') }),
  z.object({ type: z.literal('task.assign'), taskId: id, expectedVersion: version, ...agentOverridesSchema.shape }).strict(),
  z.object({ type: z.literal('task.retry'), taskId: id, expectedVersion: version, planningModel: modelSelectionSchema.optional(), designModel: modelSelectionSchema.optional(), stage: z.enum(['plan', 'design']).optional() }).strict(),
  z.object({ type: z.literal('task.startReview'), taskId: id, expectedVersion: version }),
  z.object({ type: z.literal('task.run'), taskId: id, expectedVersion: version }),
  z.object({ type: z.literal('task.resume'), taskId: id, expectedVersion: version, stage: z.enum(['implement', 'validate', 'review', 'initialize']), expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/), expectedWorkspaceDigest: z.string().length(64) }),
  z.object({ type: z.literal('task.prepareOverride'), taskId: id, expectedVersion: version, expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/), expectedWorkspaceDigest: z.string().length(64) }),
  z.object({ type: z.literal('task.reviewFinal'), taskId: id, expectedVersion: version, bundleId: id, digest: z.string().length(64), expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/), action: z.enum(['accept', 'accept_override', 'request_changes', 'reject']), feedback: z.string().max(20000).default('') }),
  z.object({ type: z.literal('delivery.inspect'), taskId: id }),
  z.object({ type: z.literal('delivery.merge'), taskId: id, expectedVersion: version, expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/), expectedDefaultHead: z.string().regex(/^[a-f0-9]{40,64}$/) }),
  z.object({ type: z.literal('delivery.push'), taskId: id, expectedVersion: version, target: z.enum(['task', 'default']), remote: z.string().min(1).max(200), expectedHead: z.string().regex(/^[a-f0-9]{40,64}$/) }),
  z.object({ type: z.literal('workspace.inspect'), taskId: id }),
  z.object({ type: z.literal('workspace.open'), taskId: id }),
  z.object({ type: z.literal('agents.stopAll'), reason: text }),
  z.object({ type: z.literal('task.reviewDesign'), taskId: id, expectedVersion: version, revisionId: id, digest: z.string().length(64), optionId: z.string().min(1).max(80).optional(), action: z.enum(['approve', 'request_changes', 'reject']), feedback: z.string().max(20000).default('') }).strict(),
  z.object({ type: z.literal('task.reviseScope'), taskId: id, expectedVersion: version, feedback: text }).strict(),
  z.object({ type: z.literal('task.answerQuestions'), taskId: id, expectedVersion: version, scopeRevisionId: id.optional(), answers: z.array(z.object({ questionId: id, answer: text })).min(1).max(30) }),
  z.object({ type: z.literal('task.reviewPlan'), taskId: id, expectedVersion: version, revisionId: id, digest: z.string().length(64), action: z.enum(['approve', 'request_changes', 'reject']), feedback: z.string().max(20000).default('') }),
  z.object({ type: z.literal('task.cancel'), taskId: id, expectedVersion: version, reason: text }),
]);
export type Command = z.input<typeof commandSchema>;
export interface Project { id: string; name: string; repo_path: string; default_branch: string; config_json: string; version: number; created_at: string; updated_at: string }
export interface Request { id: string; project_id: string; title: string; body: string; type: string; priority: string; acceptance_criteria_json: string; status: string; version: number; created_at: string; updated_at: string }
export interface RequestRevision { request_id: string; version: number; body_json: string; created_at: string }
export interface Task { workflow_version?: number; current_scope_revision_id?: string | null; current_design_revision_id?: string | null; design_return_count?: number; selected_option_id?: string | null; id: string; request_id: string; project_id: string; title: string; status: TaskStatus; version: number; provider_policy_json: string; accepted_commit_sha: string | null; current_plan_revision_id: string | null; approved_plan_revision_id: string | null; reason: string | null; recovery_action: string | null; created_at: string; updated_at: string }
export interface PlanRevision { id: string; task_id: string; revision_number: number; body_json: string; body_markdown: string; sha256_digest: string; created_at: string }
export interface DomainEvent { sequence: number; project_id: string | null; task_id: string | null; type: string; payload_json: string; created_at: string }
export interface Approval { id: string; task_id: string; gate: string; action: string; artifact_id: string; artifact_digest: string; feedback: string; actor: string; decided_at: string }
export interface TokenUsage { totalTokens: number; inputTokens: number; cachedInputTokens: number; cacheWriteInputTokens: number | null; outputTokens: number; reasoningOutputTokens: number }
export interface AgentRun { id: string; task_id: string; stage: string; provider: string; model: string | null; status: string; provider_session_ref: string | null; turn_ref: string | null; attempt: number; started_at: string; finished_at: string | null; error_code: string | null; summary: string | null; heartbeat_at?: string | null; recovery_stage?: string | null; token_usage_json?: string | null }
export interface Workspace { id: string; task_id: string; path: string; branch: string; base_sha: string; head_sha: string | null; cleanup_status: string; created_at: string }
export interface WorkspaceDetails extends Workspace { reviewBaseSha: string; currentHead: string; workspaceDigest: string; dirty: boolean; changedFiles: string[]; diff: string; truncated: boolean }
export interface DeliveryDetails { defaultBranch: string; defaultHead: string; taskBranch: string; remotes: string[]; mergeBlocker: string | null }
export interface ValidationRun { id: string; task_id: string; commit_sha: string; name: string; argv_json: string; exit_code: number | null; status: string; log_text: string; reason: string | null; started_at: string; finished_at: string | null }
export interface Question { id: string; task_id: string; plan_revision_id: string | null; scope_revision_id?: string | null; prompt: string; answer: string | null; status: string }
export interface ProviderUsageWindow {
  id: 'primary' | 'secondary';
  remainingPercent: number | null;
  durationMinutes: number | null;
  resetsAt: string | null;
}
export interface ProviderUsageGroup {
  id: string;
  name: string | null;
  scope: 'shared' | 'model';
  model: string | null;
  windows: ProviderUsageWindow[];
  plan: string | null;
  credits: { hasCredits: boolean | null; unlimited: boolean | null; balance: string | null } | null;
}
export interface ProviderUsage {
  status: 'ready' | 'signed_out' | 'unavailable' | 'unsupported' | 'error';
  checkedAt: string;
  explanation: string;
  groups: ProviderUsageGroup[];
  accountPrimary?: ProviderUsageWindow | null;
}
export interface ProviderHealth { id: 'fake' | 'codex'; available: boolean; authenticated: boolean; message: string; version?: string; models?: { model: string; name: string; isDefault: boolean }[]; usage?: ProviderUsage }
export interface Snapshot { scopes: ScopeRevision[]; designs: DesignRevision[]; manualVerifications: ManualVerification[]; dependencyRequests: DependencyRequest[]; projects: Project[]; requests: Request[]; requestRevisions: RequestRevision[]; tasks: Task[]; plans: PlanRevision[]; approvals: Approval[]; events: DomainEvent[]; runs: AgentRun[]; questions: Question[]; reviews: Review[]; evidence: EvidenceBundle[]; workspaces: Workspace[]; validations: ValidationRun[]; initializations: InitializationRun[]; providers: ProviderHealth[]; cursor: number; health: { provider: 'mixed'; mode: string; service: string } }
export type ErrorCode = 'ROLE_INSTRUCTIONS_INVALID' | 'ROLE_WRITE_FAILED' | 'INVALID_TRANSITION' | 'STALE_VERSION' | 'APPROVAL_REQUIRED' | 'STALE_PLAN_REVISION' | 'STALE_EVIDENCE' | 'NOT_FOUND' | 'INVALID_INPUT' | 'PROJECT_INVALID' | 'WORKSPACE_CONFLICT' | 'POLICY_DENIED' | 'REPAIR_LIMIT' | 'CONFLICT' | 'INTERNAL_ERROR';
export type Response<T = unknown> = { ok: true; data: T } | { ok: false; error: { code: ErrorCode; message: string } };

export interface Diagnostics {
  formatVersion: 1; generatedAt: string; application: { version: string; packaged: boolean; platform: string; arch: string; node: string; nodeAbi: string; uptimeSeconds: number };
  storage: { schemaVersion: number; integrity: string; databaseBytes: number; walBytes: number; availableBytes: number | null };
  counts: { projects: number; openRequests: number; archivedRequests: number; tasks: Record<string, number>; runs: Record<string, number>; eventCursor: number; staleHeartbeats: number };
  provider: { checked: boolean; available: boolean; authenticated: boolean }; recentErrors: { stage: string; code: string; count: number }[]; notices: string[];
}
export interface StoredExport { path: string; filename: string; bytes: number; sha256: string }
