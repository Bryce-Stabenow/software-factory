import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, compileScript } from '@vue/compiler-sfc';
import { createSSRApp } from 'vue';
import { renderToString } from '@vue/server-renderer';
import ts from 'typescript';
import { previewStage } from '../apps/factory-service/src/agents/instruction-preview.js';
import type { RoleInstructionPreview } from '../packages/contracts/src/index.js';

async function component() {
  const filename = resolve('apps/desktop/src/RoleInstructionPreview.vue'), { descriptor } = parse(readFileSync(filename, 'utf8'), { filename });
  const script = compileScript(descriptor, { id: 'role-preview-view-test', inlineTemplate: true });
  const output = ts.transpileModule(script.content, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText
    .replaceAll('from "vue"', 'from ' + JSON.stringify(import.meta.resolve('vue'))).replaceAll("from 'vue'", 'from ' + JSON.stringify(import.meta.resolve('vue')));
  return (await import('data:text/javascript;base64,' + Buffer.from(output).toString('base64'))).default;
}
const preview: RoleInstructionPreview = {
  projectId: '11111111-1111-4111-8111-111111111111', repositoryName: '<script>repository</script>', repositoryPath: '/repo', role: 'scope-planning',
  relativePath: '.kulumin/roles/scope-planning.yml', source: 'repository', digest: 'a'.repeat(64), catalogVersion: 2, observedAt: '2026-12-01T10:00:00.000Z',
  guidance: { status: 'available', submittedJSON: '{"general":"<img src=x onerror=alert(1)>","nonessential":""}', submittedDigest: 'b'.repeat(64), redacted: true },
  stages: [previewStage('scope'), previewStage('legacy-plan')],
};
async function render(props: Record<string, unknown> = {}) {
  return renderToString(createSSRApp(await component(), { preview, loading: false, error: '', draft: false, changed: false, role: 'scope-planning', repository: 'Selected repository', ...props }));
}
test('read-only preview labels saved semantics, application visibility, all stage layers and escapes text', async () => {
  const html = await render({ draft: true, changed: true });
  for (const text of ['Generic settings preview', 'Unsaved draft', 'unsaved edits', 'current invocations', 'Provider-owned instructions', 'Observed at:', 'Guidance source:', 'Saved repository file',
    'General (general)', 'Nonessential (nonessential)', 'Redaction:', 'Scope assessment', 'Legacy planning', 'Built-in role instructions', 'Task context categories', 'Stage preamble and task evidence template', 'Tool and output requirements']) {
    assert.ok(html.toLowerCase().includes(text.toLowerCase()), text);
  }
  assert.match(html, /saved guidance changed/);
  assert.match(html, /&lt;script&gt;repository&lt;\/script&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<script>|<img /);
  assert.match(html, /<details><summary>Exact provider output schema<\/summary>/);
  assert.match(html, /<details><summary>search_repository/);
  assert.match(html, /<pre>/); assert.doesNotMatch(html, /<textarea|contenteditable/);
  assert.match(html, /role="status"/);
});
test('loading and transport failure have announcements and an explicit native retry button', async () => {
  const loading = await render({ preview: null, loading: true });
  assert.match(loading, /role="status" aria-live="polite"/); assert.match(loading, /Loading saved instruction context/);
  assert.match(loading, /<button[^>]*disabled/);
  const failed = await render({ preview: null, error: 'Preview unavailable' });
  assert.match(failed, /role="alert">Preview unavailable/);
  assert.match(failed, /<button type="button">Retry instruction preview<\/button>/);
});
test('invalid guidance remains unavailable with built-in instructions visible and no default guidance rendering', async () => {
  const html = await render({ preview: { ...preview, source: 'unavailable', guidance: { status: 'unavailable', error: 'Saved guidance is invalid. No effective defaults substituted.' } } });
  assert.match(html, /Guidance source: Unavailable/); assert.match(html, /role="alert">Saved guidance is invalid/);
  assert.match(html, /Scope assessment/); assert.match(html, /Mandatory stage contract/); assert.match(html, /Exact provider output schema/);
  assert.doesNotMatch(html, /general&quot;:/);
  const defaults = await render({ preview: { ...preview, source: 'defaults', digest: null } });
  assert.match(defaults, /App defaults \(role file missing\)/);
});
test('settings uses a native disclosure and labeled field help with visible keyboard focus styling', () => {
  const source = readFileSync(resolve('apps/desktop/src/ProjectRoleSettings.vue'), 'utf8');
  const { descriptor, errors } = parse(source); assert.deepEqual(errors, []);
  assert.doesNotThrow(() => compileScript(descriptor, { id: 'role-settings-view-test', inlineTemplate: true }));
  assert.match(source, /Agent behavior customization/);
  assert.match(source, /v-if="editor.dirty" role="status">Unsaved behavioral draft/);
  assert.match(source, /Edits replace only the editable General defaults/);
  assert.match(source, /not the full agent prompt/);
  assert.match(source, /These fields supplement built-in role\/stage instructions, tools, output requirements and task context/);
  assert.match(source, /<details :open="editor.previewOpen" @toggle=/);
  assert.match(source, /<summary class="preview-summary">Preview instruction context<\/summary>/);
  assert.match(source, /aria-describedby="role-general-help"/); assert.match(source, /aria-describedby="role-nonessential-help"/);
  assert.match(source, /preview-summary:focus-visible/);
  const view = readFileSync(resolve('apps/desktop/src/RoleInstructionPreview.vue'), 'utf8');
  assert.match(view, /white-space: pre-wrap/); assert.match(view, /overflow-wrap: anywhere/); assert.match(view, /user-select: text/);
  assert.doesNotMatch(view, /v-html/);
});
