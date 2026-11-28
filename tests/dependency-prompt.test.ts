import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectScope, ref } from 'vue';
import type { DependencyRequest } from '../packages/contracts/src/index.js';
import { useDependencyPrompt } from '../apps/desktop/src/dependency-prompt.js';

const request = (id: string): DependencyRequest => ({ id, task_id: 'task', run_id: 'run', status: 'pending', body_json: '{}', sha256_digest: 'a'.repeat(64), workspace_digest: 'b'.repeat(64), feedback: '', log_text: '', exit_code: null, created_at: '', decided_at: null, finished_at: null });
test('new dependency requests open an app-wide prompt; dismissal never approves or repeatedly reopens it', () => {
  const scope = effectScope(), rows = ref<DependencyRequest[]>([]);
  const prompt = scope.run(() => useDependencyPrompt(() => rows.value))!;
  try {
    assert.equal(prompt.open.value, false);
    rows.value = [request('npm')];
    assert.equal(prompt.open.value, true); assert.equal(prompt.current.value?.id, 'npm');
    prompt.open.value = false;
    rows.value = [request('npm')];
    assert.equal(prompt.open.value, false); assert.equal(rows.value[0].status, 'pending');
    rows.value = [request('npm'), request('cargo')];
    assert.equal(prompt.open.value, true); assert.equal(prompt.current.value?.id, 'cargo');
    rows.value = rows.value.map(row => ({ ...row, status: 'cancelled' }));
    assert.equal(prompt.open.value, false); assert.equal(prompt.current.value, undefined);
  } finally { scope.stop(); }
});
