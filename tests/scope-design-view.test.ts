import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, compileScript } from '@vue/compiler-sfc';
import { createSSRApp, h } from 'vue';
import { renderToString } from '@vue/server-renderer';
import ts from 'typescript';
import { assessment, proposal } from './scope-design-fixtures.js';
import { statusMeta } from '../apps/desktop/src/presentation.js';
import { boardColumns, needsAttention } from '../apps/desktop/src/status-view.js';

async function component() {
  const filename = resolve('apps/desktop/src/ScopeDesignPanel.vue'), { descriptor } = parse(readFileSync(filename, 'utf8'), { filename });
  const script = compileScript(descriptor, { id: 'scope-design-view-test', inlineTemplate: true });
  const output = ts.transpileModule(script.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
    .replaceAll('from "vue"', 'from ' + JSON.stringify(import.meta.resolve('vue'))).replaceAll("from 'vue'", 'from ' + JSON.stringify(import.meta.resolve('vue')));
  return (await import('data:text/javascript;base64,' + Buffer.from(output).toString('base64'))).default;
}
async function render(props: Record<string, unknown>) {
  const scope = assessment(2, 2), design = proposal(scope);
  const app = createSSRApp(await component(), { tab: 'design', busy: false, hasBuildRun: false, workerActive: false, simulation: false, questions: [],
    task: { id: 'task', status: 'PLAN_REVIEW', workflow_version: 2, version: 1, current_scope_revision_id: 'scope', current_design_revision_id: 'design' },
    scopes: [{ id: 'scope', task_id: 'task', revision_number: 1, body_json: JSON.stringify(scope), sha256_digest: 'scope-digest' }],
    designs: [{ id: 'design', task_id: 'task', scope_revision_id: 'scope', revision_number: 1, body_json: JSON.stringify(design), sha256_digest: 'design-digest' }], ...props });
  for (const [name, tag] of [['UButton', 'button'], ['UBadge', 'span'], ['UFormField', 'label'], ['UTextarea', 'textarea'], ['UCollapsible', 'section'], ['UAlert', 'aside']]) app.component(name, { inheritAttrs: false, setup: (_: unknown, { attrs, slots }: any) => () => h(tag, attrs, [slots.default?.(), ...(name === 'UCollapsible' ? [slots.content?.()] : [])]) });
  return renderToString(app);
}
test('design comparison never preselects a recommendation and disables approval until a choice exists', async () => {
  const html = (await render({})).replace(/<!--[\s\S]*?-->/g, '');
  assert.equal((html.match(/type="radio"/g) ?? []).length, 2); assert.doesNotMatch(html, / checked/);
  assert.match(html, /Designer recommendation/); assert.match(html, /<button[^>]*disabled[^>]*>Approve selected design<\/button>/);
  assert.match(html, /Request design changes/); assert.match(html, /Revise scope or scores/);
  assert.match(html, /All configured project checks remain required/);
});
test('scope renders independent score evidence, provisional unknown scores and unresolved blockers', async () => {
  const scope = { ...assessment(0, 2), risk: null, questions: ['Which callers must remain compatible?'], blockers: ['Confirm supported API'] };
  const html = await render({ tab: 'scope', task: { id: 'task', status: 'PLANNING_BLOCKED', version: 2, current_scope_revision_id: 'scope' }, scopes: [{ id: 'scope', task_id: 'task', revision_number: 2, body_json: JSON.stringify(scope) }], questions: [{ id: 'q', task_id: 'task', scope_revision_id: 'scope', status: 'open', prompt: scope.questions[0] }] });
  assert.match(html, /Low \(0\)/); assert.match(html, /Unassessed/); assert.match(html, /Confirm supported API/); assert.match(html, /greeting.cjs exports greet/);
  assert.match(html, /Answer &amp; reassess/); assert.match(html, /Revise scope or scores/); assert.doesNotMatch(html, /Implementation steps/);
});
test('designer return history remains visible with a direction action when repeated returns pause work', async () => {
  const design = { outcome: 'return_to_planning', summary: 'Repeated scope issue', options: [], findings: ['First unresolved issue', 'Second unresolved issue'], recommendedOptionId: null, comparison: '' };
  const html = await render({ task: { id: 'task', status: 'BLOCKED', version: 3, current_scope_revision_id: 'scope', current_design_revision_id: 'design', design_return_count: 2 }, designs: [{ id: 'design', scope_revision_id: 'scope', revision_number: 2, body_json: JSON.stringify(design) }] });
  assert.match(html, /First unresolved issue/); assert.match(html, /Second unresolved issue/); assert.match(html, /Direction for the planner/); assert.doesNotMatch(html, /Approve selected design/);
});
test('design statuses map to board, presentation, attention and running indicators', () => {
  assert.equal(statusMeta('PLAN_REVIEW').label, 'Design review'); assert.equal(statusMeta('DESIGNING').icon, 'i-lucide-loader-circle');
  assert.equal(boardColumns.find(item => item.statuses.includes('DESIGNING'))?.name, 'Designing');
  assert.equal(needsAttention('DESIGNING'), false); assert.equal(needsAttention('PLAN_REVIEW'), true);
});
