<script setup lang="ts">
import { computed } from 'vue';
import type { DependencyRequest, Task } from '../../../packages/contracts/src/index';
import DependencyRequests from './DependencyRequests.vue';
import { useDependencyPrompt } from './dependency-prompt';
import { issueId } from './presentation';

const props = defineProps<{ requests: DependencyRequest[]; tasks: Task[]; busy: boolean; error: string }>();
const emit = defineEmits<{ decide: [request: DependencyRequest, action: 'approve' | 'deny', feedback: string] }>();
const { open, pending, current } = useDependencyPrompt(() => props.requests);
const verifying = computed(() => current.value && JSON.parse(current.value.body_json).operation === 'verify');
</script>

<template>
  <UButton v-if="pending.length" color="warning" variant="soft" icon="i-lucide-package" @click="open = true">Review package approval ({{ pending.length }})</UButton>
  <UModal v-model:open="open" :title="verifying ? 'Approve additional verification' : 'Approve package installation'" description="A builder is waiting for your decision on the exact operation below." :ui="{ content: 'project-dialog', header: 'dialog-header', body: 'dialog-body' }">
    <template #body>
      <template v-if="current">
        <p class="mb-3"><strong>{{ issueId(current.task_id) }}</strong> · {{ tasks.find(task => task.id === current?.task_id)?.title }}</p>
        <UAlert v-if="error" color="error" variant="soft" :description="error" class="mb-3" />
        <DependencyRequests :key="current.id" :requests="[current]" :busy="busy" @decide="(request, action, feedback) => emit('decide', request, action, feedback)" />
        <p class="field-note">Closing this dialog leaves the request waiting. Reopen it from “Review package approval” in the toolbar.</p>
      </template>
    </template>
  </UModal>
</template>
