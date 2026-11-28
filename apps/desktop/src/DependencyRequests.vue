<script setup lang="ts">
import { computed, ref } from 'vue';
import type { DependencyRequest, DependencyRequestBody } from '../../../packages/contracts/src/index';

const props = defineProps<{ requests: DependencyRequest[]; busy: boolean }>();
const emit = defineEmits<{ decide: [request: DependencyRequest, action: 'approve' | 'deny', feedback: string] }>();
const feedback = ref<Record<string, string>>({});
const items = computed(() => props.requests.slice().reverse().map(request => ({ request, body: JSON.parse(request.body_json) as DependencyRequestBody })));
</script>

<template>
  <section v-if="items.length" class="issue-section dependency-requests">
    <h3>Dependency &amp; verification approvals</h3>
    <article v-for="{ request, body } in items" :key="request.id" class="next-step-card">
      <h3>{{ request.status === 'pending' ? body.operation === 'verify' ? 'Builder is waiting for verification approval' : 'Builder is waiting for package approval' : `${body.operation === 'verify' ? 'Approved verification' : 'Dependency preparation'} · ${request.status}` }}</h3>
      <p>{{ body.reason }}</p>
      <p>Directory: <code>{{ body.directory }}</code></p>
      <pre class="dependency-command">{{ body.argv.join(' ') }}</pre>
      <p v-if="body.operation === 'verify'">{{ body.manager === 'npm' ? 'Performs a clean install from the committed lockfile. This replaces installed packages and may download the locked dependencies.' : 'Compiles the Rust application with the existing lockfile, offline. Crate build scripts may run inside the task worktree.' }} Results are captured against the checked commit.</p>
      <p v-else>Allows package downloads and updates to this task’s dependency files{{ body.operation === 'install' ? ' and installed packages' : '' }}.</p>
      <p>Network: {{ body.networkAccess ? 'allowed for this operation' : 'disabled' }}.</p>
      <p v-if="body.runScripts">Approval also allows npm install scripts from these packages to execute in the task worktree.</p>
      <p v-else-if="body.manager === 'npm'">Npm install scripts are disabled for this operation.</p>
      <p v-else-if="body.operation !== 'verify'">Cargo preparation downloads or resolves crates without building them.</p>
      <details><summary>Review dependency manifests</summary><div v-for="manifest in body.manifests" :key="manifest.path"><h4><code>{{ manifest.path }}</code></h4><pre class="dependency-command">{{ manifest.content }}</pre></div></details>
      <template v-if="request.status === 'pending'">
        <UFormField label="Feedback to builder" class="mt-3"><UTextarea v-model="feedback[request.id]" placeholder="Optional instructions or reason for denial" class="w-full" /></UFormField>
        <div class="action-row"><UButton :disabled="busy" icon="i-lucide-check" @click="emit('decide', request, 'approve', feedback[request.id] ?? '')">Approve &amp; continue builder</UButton><UButton :disabled="busy" color="neutral" variant="outline" @click="emit('decide', request, 'deny', feedback[request.id] ?? '')">Deny &amp; send feedback</UButton></div>
        <p class="field-note">This approval covers this request once. Changing the worktree requires a new request. Stopping or restarting the worker expires the request.</p>
      </template>
      <p v-if="request.feedback">Your feedback: {{ request.feedback }}</p>
      <details v-if="request.log_text"><summary>Package manager output{{ request.exit_code !== null ? ` · exit ${request.exit_code}` : '' }}</summary><pre class="dependency-command">{{ request.log_text }}</pre></details>
    </article>
  </section>
</template>

<style scoped>
.dependency-command { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 24rem; overflow: auto; font-size: 0.8rem; }
summary { cursor: pointer; margin: 0.6rem 0; }
</style>
