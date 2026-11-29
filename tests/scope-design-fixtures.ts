import type { ScopeAssessment, DesignResult } from '../packages/contracts/src/index.js';

export function assessment(complexity = 0, risk = 0): ScopeAssessment {
  return { problem: 'Add an optional formal greeting.', desiredBehavior: 'Support formal greetings and preserve defaults.', acceptanceCriteria: ['Default greeting stays unchanged'], inScope: ['Formal greeting'], outOfScope: ['Translations'], assumptions: [], affectedAreas: ['greeting.cjs'], existingBehavior: ['Default greeting'], questions: [], blockers: [], issues: [],
    complexity: { value: complexity, rationale: 'Change and coordination required.', evidence: ['greeting.cjs exports greet.'] }, risk: { value: risk, rationale: 'Existing callers must remain compatible.', evidence: ['Default greeting callers.'] } };
}
export function proposal(scope: ScopeAssessment): DesignResult {
  const count = scope.complexity?.value === 2 ? 2 : 1;
  return { outcome: 'design', summary: 'Architectural proposals', findings: [], recommendedOptionId: 'option-0', comparison: count === 2 ? 'An optional parameter is smaller; a policy object accommodates future modes with more maintenance.' : '', options: Array.from({ length: count }, (_, index) => ({
    id: `option-${index}`, title: index ? 'Policy object' : 'Optional parameter', architecture: index ? 'Introduce a greeting policy object.' : 'Extend the existing function with an optional parameter.', interfaces: ['Preserve default calls'], compatibility: 'Defaults stay compatible', effort: index ? 'Larger' : 'Small', migration: 'No caller migration required', maintenance: index ? 'Policy abstraction' : 'Existing function', tradeoffs: [index ? 'More extensible, more indirection' : 'Simple, less extensible'],
    plan: { summary: `Greeting approach ${index}`, assumptions: [], questions: [], steps: [index ? 'Introduce policy type and delegate greeting' : 'Add optional argument'], affectedAreas: ['greeting.cjs'], acceptanceCriteria: scope.acceptanceCriteria, testStrategy: [scope.risk?.value === 2 ? 'Broad regression, domain failure cases and recovery checks' : scope.risk?.value === 1 ? 'Automated regression and error path tests' : 'Focused greeting acceptance check', 'Run all configured project checks'], risks: [] },
  })) };
}
