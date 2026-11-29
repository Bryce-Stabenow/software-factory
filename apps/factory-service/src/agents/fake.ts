import type { ScopeAssessment, DesignResult, Plan, Request } from '../../../../packages/contracts/src/index.js';

export interface AgentAdapter {
  readonly id: string;
  health(): { available: boolean; simulation: boolean };
  plan(request: Request, feedback: string[]): Plan;
}

// Deterministic simulation: no provider, repository reads, subprocesses, or source edits.
export class FakeAgent implements AgentAdapter {
  readonly id = 'fake';
  health() { return { available: true, simulation: true }; }
  assess(request: Request, feedback: string[]): ScopeAssessment {
    return { problem: request.body, desiredBehavior: request.title, acceptanceCriteria: JSON.parse(request.acceptance_criteria_json).length ? JSON.parse(request.acceptance_criteria_json) : [request.title],
      inScope: [request.title], outOfScope: [], assumptions: ['Simulation: no repository was inspected.', ...feedback], affectedAreas: [], existingBehavior: [], questions: [], blockers: [], issues: ['Simulated scores are not repository assessments.'],
      complexity: { value: 0, rationale: 'Simulated localized change.', evidence: ['Simulation fixture; no repository inspected.'] }, risk: { value: 0, rationale: 'Simulated low risk.', evidence: ['Simulation fixture; no repository inspected.'] } };
  }
  design(scope: ScopeAssessment): DesignResult {
    return { outcome: 'design', summary: 'Simulated design; no repository inspected.', findings: [], recommendedOptionId: 'simulation', comparison: '', options: [{
      id: 'simulation', title: 'Simulated approach', architecture: 'Use the existing application structure (simulation).', interfaces: [], effort: 'Small (simulation)', compatibility: 'Preserve behavior (simulation)', migration: 'None identified in simulation', maintenance: 'Follow existing conventions (simulation)', tradeoffs: ['No repository analysis was performed.'],
      plan: { summary: scope.desiredBehavior, assumptions: scope.assumptions, questions: [], steps: ['Implement the scoped behavior.', 'Check the acceptance criteria.'], affectedAreas: scope.affectedAreas, acceptanceCriteria: scope.acceptanceCriteria, testStrategy: ['Run all configured project checks and focused acceptance checks.'], risks: ['Simulation cannot authorize real execution.'] },
    }] };
  }
  plan(request: Request, feedback: string[]): Plan {
    return {
      summary: `Proposed approach: ${request.title}`,
      assumptions: ['This is a simulated proposal for testing the workflow.', ...feedback.map(note => `Revision feedback: ${note}`)],
      questions: [],
      steps: ['Inspect the relevant source and existing conventions in a read-only planning session.', `Implement the approved scope: ${request.title}.`, 'Run configured checks and request an independent review.'],
      affectedAreas: ['To be identified by the real planner'],
      acceptanceCriteria: JSON.parse(request.acceptance_criteria_json),
      testStrategy: ['Run the project’s configured validation commands.', 'Check each acceptance criterion against the resulting diff.'],
      risks: ['No repository analysis has been performed.', 'Implementation and validation are not enabled in this milestone.'],
    };
  }
}
