import { roleInstructionPreviewSchema, type AgentRole, type Project, type RoleInstructionPreview } from '../../../../packages/contracts/src/index.js';
import { roleInstructionState } from '../configuration/role-instructions.js';
import { prepareRoleGuidance, roleCatalogVersion } from './role-instructions.js';
import { developerInstructions, providerTools, providerOutputSchema, type InvocationMode } from './provider-profile.js';
import { planningContract, planningEvidence, implementationEvidence, reviewEvidence, type InstructionStage } from './stage-instructions.js';
import { redact } from './snapshot.js';

const variable = (description: string) => '[Task-dependent / unavailable in settings: ' + description + ']';
const absent = (description: string) => '[Inapplicable: ' + description + ']';
const labels: Record<InstructionStage, string> = {
  scope: 'Scope assessment', 'legacy-plan': 'Legacy planning', design: 'Design',
  implementation: 'Implementation', repair: 'Repair', review: 'Independent review',
};
const stagesFor: Record<AgentRole, InstructionStage[]> = {
  'scope-planning': ['scope', 'legacy-plan'], design: ['design'], implementation: ['implementation', 'repair'], review: ['review'],
};
export function previewStage(stage: InstructionStage): RoleInstructionPreview['stages'][number] {
  const planning = stage === 'scope' || stage === 'legacy-plan' || stage === 'design';
  const mode: InvocationMode = stage === 'legacy-plan' ? 'plan' : stage === 'implementation' || stage === 'repair' ? 'implement' : stage;
  const contract = planning ? planningContract(stage) : '';
  const common = {
    task: variable('task ID'),
    request: variable('request title, body and acceptance criteria'),
    scope: stage === 'legacy-plan' ? absent('legacy planning has no split scope assessment; runtime null') : variable('exact supplied current scope assessment, or null when absent; design uses its complexity and risk scores'),
    history: stage === 'legacy-plan' ? absent('legacy planning has no scope/design history; runtime null') : variable('up to four scope revisions and four design revisions, scope feedback and design-return feedback; collections may be empty'),
    priorPlan: variable('prior legacy plan body, or none'),
    feedback: variable('human request-change feedback; empty when absent'),
    answers: variable('answered clarification questions and answers; empty when absent'),
    files: variable('bounded snapshot text-file count'),
    omitted: variable('excluded snapshot entry count; excluded contents are never inferred'),
    base: variable('exact base commit SHA'),
    revision: variable('approved plan revision ID'),
    digest: variable('approved plan SHA-256'),
    plan: variable('exact human-approved plan including scope, scores, design and acceptance criteria'),
    verification: variable('configured verification command definitions'),
    failures: variable('human verification reports; up to eight prior runs and failures; workspace head and changed files; current checks or explicit absence for a dirty worktree; latest review findings and final human feedback, each absent when unavailable'),
    commit: variable('exact reviewed commit SHA'),
    acceptanceCriteria: variable('request acceptance criteria'),
    changedFiles: variable('full changed-file list'),
    diff: variable('captured full diff against the review base, including deletions'),
    checks: variable('captured configured checks and human-approved supplemental verification, including missing/stale evidence'),
    humanVerification: variable('commit-matched local-human observations, empty when absent; never tool authorization'),
    earlierFindings: variable('up to five earlier reviews and findings, empty when absent'),
    limitations: variable('up to four implementation/repair summaries and limitations, empty when absent; untrusted evidence'),
  };
  const taskEvidence = planning ? planningEvidence({ ...common, contract }) :
    stage === 'review' ? reviewEvidence({ ...common, request: variable('request body') }) :
    implementationEvidence({ ...common, action: stage === 'repair' ? 'Repair only defects in' : 'Implement' });
  // Explicitly describe evidence that is not independently supplied in this stage.
  const context = [
    { label: 'Repository source', value: 'Inspected through repository search/read tools. Planning and review snapshots are bounded, exclude sensitive/ignored/binary/symlinked/large entries and redact known credentials. Implementation tools read the approved worktree with existing path and redaction protections.' },
    { label: 'Unavailable task values', value: 'All bracketed values are descriptions, not task records or actual values. No task, source snapshot, diff or historical prompt is loaded for this preview.' },
    { label: 'Clarification answers and feedback', value: planning ? 'Supplied separately as shown in the evidence template; may be empty.' : 'Clarification answers are not supplied as a separate field. Approved-plan context may incorporate them. Implementation/repair receive latest final feedback; review receives earlier findings and human verification.' },
    { label: 'Checks, diff and earlier findings', value: planning ? absent('planning stages do not receive captured build checks, commit diff, human verification reports or code-review findings as separate fields') : stage === 'review' ? 'Supplied as shown below; unavailable checks remain explicitly missing evidence.' : 'Checks, workspace state, review findings, human reports and feedback are inside Defects and human feedback. A full diff is not embedded; source and changes are inspected through tools.' },
    { label: 'Stage contract placement', value: planning ? 'The same stage contract appears in developer instructions and again at the start of task evidence; this runtime duplication is intentional.' : 'No additional developer stage contract is supplied. The mandatory stage preamble is at the start of task evidence below.' },
  ];
  return {
    stage, label: labels[stage], developerInstructions: developerInstructions(mode, contract), stageContract: contract, taskEvidence, context,
    tools: providerTools(mode, true, true).map(tool => ({
      name: tool.name, description: tool.description,
      availability: tool.name === 'run_verification' ? 'Conditional: provided only when the invocation has a verification callback.' :
        tool.name === 'request_dependency_install' ? 'Conditional: provided only when the invocation has a dependency approval callback.' : 'Provided for this invocation mode.',
      definition: JSON.stringify(tool, null, 2),
    })),
    outputSchema: JSON.stringify(providerOutputSchema(mode), null, 2),
  };
}
// Read-only: no task/store access, invocation capture, event recording or provider calls.
export function roleInstructionPreview(project: Pick<Project, 'id' | 'name' | 'repo_path'>, role: AgentRole): RoleInstructionPreview {
  const state = roleInstructionState(project, role);
  const prepared = state.source !== 'error' && state.document ? prepareRoleGuidance(state.document) : null;
  return roleInstructionPreviewSchema.parse({
    projectId: project.id, repositoryName: redact(project.name), repositoryPath: redact(project.repo_path), role,
    relativePath: state.relativePath, catalogVersion: roleCatalogVersion, observedAt: new Date().toISOString(),
    source: prepared ? state.source : 'unavailable', digest: state.digest,
    guidance: prepared ? { status: 'available', submittedJSON: prepared.encoded, submittedDigest: prepared.submittedDigest, redacted: prepared.redacted } :
      { status: 'unavailable', error: 'Saved guidance is unavailable: the file or its repository path is invalid, unreadable, unsafe, unstable or oversized. Repair the saved file/path and refresh. Built-in instructions remain visible; no effective defaults have been substituted.' },
    stages: stagesFor[role].map(previewStage),
  });
}
