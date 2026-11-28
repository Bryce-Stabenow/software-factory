<script setup lang="ts">
import { ref } from 'vue';
import type { ManualVerification, WorkspaceDetails } from '../../../packages/contracts/src/index';
defineProps<{ details: WorkspaceDetails; reports: ManualVerification[]; busy: boolean }>();
const emit = defineEmits<{ record: [input: { name: string; result: 'passed' | 'failed' | 'not_run'; notes: string }] }>();
const name = ref(''), result = ref<'passed' | 'failed' | 'not_run'>('not_run'), notes = ref('');
</script>

<template>
  <section class="next-step-card mb-5">
    <h3>Record manual verification</h3>
    <p>Report checks you performed on this exact task build, such as macOS permission grant/denial or minimized notification delivery. Human observations stay separate from automated checks.</p>
    <code class="check-commit">{{ details.currentHead }}</code>
    <UFormField label="Check name" class="mt-3"><UInput v-model="name" maxlength="200" placeholder="Packaged macOS notification exercise" class="w-full" /></UFormField>
    <UFormField label="Result" class="mt-3"><USelect v-model="result" :items="[{ label: 'Not run', value: 'not_run' }, { label: 'Passed', value: 'passed' }, { label: 'Failed', value: 'failed' }]" class="w-full" /></UFormField>
    <UFormField label="Steps and observed results" description="Describe the build tested, steps taken, and what you observed. Do not mark unperformed checks as passed." class="mt-3"><UTextarea v-model="notes" :rows="4" maxlength="10000" class="w-full" /></UFormField>
    <UButton class="mt-3" :disabled="busy || !name.trim() || !notes.trim()" @click="emit('record', { name, result, notes })">Record manual result</UButton>
    <p class="field-note">Recording does not accept the task. When the missing checks are complete, choose Revalidate &amp; review above.</p>
    <details v-if="reports.length"><summary>Recorded human checks</summary><article v-for="report in reports.slice().reverse()" :key="report.id" class="check-card"><strong>{{ report.name }} · {{ report.commit_sha === details.currentHead ? report.result : 'stale' }}</strong><code class="check-commit">{{ report.commit_sha }}</code><p>{{ report.notes }}</p><UButton color="neutral" variant="ghost" size="xs" :disabled="busy" @click="name = report.name; result = 'not_run'; notes = ''">Repeat this check</UButton></article></details>
  </section>
</template>
