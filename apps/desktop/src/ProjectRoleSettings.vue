<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import type { AgentRole, Project } from '../../../packages/contracts/src/index';
import { roleFilenames } from '../../../packages/contracts/src/index';
import { command } from './api';
import { RoleEditor } from './role-editor';
const props = defineProps<{ project: Project }>();
const editor = reactive(new RoleEditor(props.project, command));
const roles: { value: AgentRole; label: string }[] = [
  { value: 'scope-planning', label: 'Scope & planning' }, { value: 'design', label: 'Design' },
  { value: 'implementation', label: 'Implementation & repair' }, { value: 'review', label: 'Independent review' },
];
const confirmation = ref<'edit' | 'restore' | 'reload' | 'switch' | null>(null);
const nextRole = ref<AgentRole>('scope-planning');
const generalField = ref<HTMLTextAreaElement>();
const confirmationOpen = computed({ get: () => confirmation.value !== null, set: (value: boolean) => { if (!value) confirmation.value = null; } });
const confirmationText = computed(() => confirmation.value === 'edit'
  ? 'General instructions replace the shipped behavioral defaults for this role. This does not change permissions, approvals, required checks or output contracts.'
  : confirmation.value === 'restore' ? 'Replace both instruction sections for this role with the defaults shipped with this app? Unsaved edits will be discarded. Other roles and execution settings stay unchanged.'
  : 'Discard the unsaved draft and load instructions from the repository?');
watch(() => props.project.id, () => { confirmation.value = null; void editor.select(props.project, 'scope-planning'); }, { immediate: true });
onBeforeUnmount(() => editor.dispose());
function selectRole(event: Event) {
  const select = event.target as HTMLSelectElement;
  nextRole.value = select.value as AgentRole;
  select.value = editor.role;
  if (editor.dirty) confirmation.value = 'switch';
  else { confirmation.value = null; void editor.select(props.project, nextRole.value); }
}
async function confirm() {
  const action = confirmation.value; confirmation.value = null;
  if (action === 'edit') { editor.confirmGeneralEdit(); await nextTick(); generalField.value?.focus(); }
  else if (action === 'restore') await editor.save(true);
  else if (action === 'reload') await editor.load();
  else if (action === 'switch') await editor.select(props.project, nextRole.value);
}
</script>
<template>
  <section class="project-role-settings project-settings-panel" aria-labelledby="role-settings-title">
    <h3 id="role-settings-title" class="setup-section-title">Agent role instructions</h3>
    <p><strong>{{ project.name }}</strong><br><span class="field-note">{{ project.repo_path }}</span></p>
    <label for="role-selection">Role</label>
    <select id="role-selection" :value="editor.role" :disabled="editor.busy" @change="selectRole"><option v-for="role in roles" :key="role.value" :value="role.value">{{ role.label }}</option></select>
    <p class="field-note">{{ roleFilenames[editor.role] }}</p>
    <p class="field-note">Instructions apply from the connected repository filesystem before each real agent invocation. No commit or activation approval is needed. Simulation stays deterministic.</p>
    <p v-if="editor.busy" role="status">Reading or saving role instructions…</p>
    <template v-if="editor.state">
      <p>Source: {{ editor.state.source === 'defaults' ? 'App defaults (no custom file)' : editor.state.source === 'repository' ? 'Repository file' : 'Unavailable' }}</p>
      <UAlert v-if="editor.state.error" color="error" title="Role instructions could not be loaded" :description="editor.state.error" />
      <template v-if="editor.state.document">
        <label for="role-general">General instructions {{ editor.generalEditable ? '' : '(read-only)' }}</label>
        <textarea id="role-general" ref="generalField" v-model="editor.general" rows="8" :readonly="!editor.generalEditable" :disabled="editor.busy" class="role-text" />
        <UButton v-if="!editor.generalEditable" color="neutral" variant="outline" :disabled="editor.busy" @click="confirmation = 'edit'">Edit general instructions…</UButton>
        <label for="role-nonessential">Nonessential instructions</label>
        <textarea id="role-nonessential" v-model="editor.nonessential" rows="5" :disabled="editor.busy" class="role-text" />
      </template>
    </template>
    <UAlert v-if="editor.error" color="error" title="Draft retained" :description="editor.error" />
    <p v-if="editor.notice" role="status">{{ editor.notice }}</p>
    <div class="action-row">
      <UButton color="neutral" variant="ghost" :disabled="editor.busy" @click="editor.dirty ? confirmation = 'reload' : editor.load()">Reload / discard draft</UButton>
      <UButton color="neutral" variant="outline" :disabled="editor.busy || !editor.state?.canRestore" @click="confirmation = 'restore'">Restore defaults…</UButton>
      <UButton :disabled="editor.busy || !editor.state?.document" @click="editor.save()">Save role instructions</UButton>
    </div>
    <UModal v-model:open="confirmationOpen" :title="confirmation === 'edit' ? 'Edit general instructions?' : confirmation === 'restore' ? 'Restore this role?' : 'Discard draft?'" :description="confirmationText">
      <template #body><div class="action-row"><UButton color="neutral" variant="outline" @click="confirmation = null">Cancel</UButton><UButton @click="confirm">Confirm</UButton></div></template>
    </UModal>
  </section>
</template>
<style scoped>
.role-text { width: 100%; padding: .75rem; border: 1px solid var(--ui-border); border-radius: .375rem; font: inherit; resize: vertical; }
.role-text:read-only { background: var(--ui-bg-muted); }
select { padding: .5rem; border: 1px solid var(--ui-border); border-radius: .375rem; }
</style>
