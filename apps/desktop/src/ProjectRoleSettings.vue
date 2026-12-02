<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import type { AgentRole, Project } from '../../../packages/contracts/src/index';
import { roleFilenames } from '../../../packages/contracts/src/index';
import { command } from './api';
import { RoleEditor } from './role-editor';
import RoleInstructionPreview from './RoleInstructionPreview.vue';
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
  ? 'General guidance replaces only the editable General behavioral defaults for this role, not the complete prompt. Built-in role/stage instructions, tools, task context, permissions, approvals, required checks and output contracts still apply.'
  : confirmation.value === 'restore' ? 'Replace both behavioral sections for this role with the defaults shipped with this app? Unsaved edits will be discarded. Other roles and execution settings stay unchanged.'
  : 'Discard the unsaved draft and load behavioral guidance from the repository?');
watch(() => [props.project.id, props.project.repo_path], () => { confirmation.value = null; void editor.select(props.project, 'scope-planning'); }, { immediate: true });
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
    <h3 id="role-settings-title" class="setup-section-title">Agent behavior customization</h3>
    <p><strong>{{ project.name }}</strong><br><span class="field-note">{{ project.repo_path }}</span></p>
    <label for="role-selection">Role</label>
    <select id="role-selection" :value="editor.role" :disabled="editor.busy" @change="selectRole"><option v-for="role in roles" :key="role.value" :value="role.value">{{ role.label }}</option></select>
    <p class="field-note">{{ roleFilenames[editor.role] }}</p>
    <p class="field-note">These fields supplement built-in role/stage instructions, tools, output requirements and task context. They cannot change application workflow rules.</p>
    <p class="field-note">Saved behavioral guidance applies from the connected repository filesystem before each real agent invocation. No commit or activation approval is needed. Simulation stays deterministic.</p>
    <p v-if="editor.busy" role="status">Reading or saving behavioral guidance…</p>
    <template v-if="editor.state">
      <p>Source: {{ editor.state.source === 'defaults' ? 'App defaults (no custom file)' : editor.state.source === 'repository' ? 'Repository file' : 'Unavailable' }}</p>
      <UAlert v-if="editor.state.error" color="error" title="Behavioral guidance could not be loaded" :description="editor.state.error" />
      <template v-if="editor.state.document">
        <label for="role-general">General guidance {{ editor.generalEditable ? '' : '(read-only)' }}</label>
        <p id="role-general-help" class="field-note">Edits replace only the editable General defaults for this role, not the full agent prompt. Built-in instructions and task context are also supplied.</p>
        <textarea aria-describedby="role-general-help" id="role-general" ref="generalField" v-model="editor.general" rows="8" :readonly="!editor.generalEditable" :disabled="editor.busy" class="role-text" />
        <UButton v-if="!editor.generalEditable" color="neutral" variant="outline" :disabled="editor.busy" @click="confirmation = 'edit'">Edit General guidance…</UButton>
        <label for="role-nonessential">Nonessential guidance</label>
        <p id="role-nonessential-help" class="field-note">A separate behavioral section for additional preferences, subject to the same built-in instructions and workflow boundaries.</p>
        <textarea aria-describedby="role-nonessential-help" id="role-nonessential" v-model="editor.nonessential" rows="5" :disabled="editor.busy" class="role-text" />
      </template>
    </template>
    <UAlert v-if="editor.error" color="error" title="Draft retained" :description="editor.error" />
    <p v-if="editor.notice" role="status">{{ editor.notice }}</p>
    <p v-if="editor.dirty" role="status">Unsaved behavioral draft. The instruction preview excludes these edits until they are saved.</p>
    <div class="action-row">
      <UButton color="neutral" variant="ghost" :disabled="editor.busy" @click="editor.dirty ? confirmation = 'reload' : editor.load()">Reload / discard draft</UButton>
      <UButton color="neutral" variant="outline" :disabled="editor.busy || !editor.state?.canRestore" @click="confirmation = 'restore'">Restore defaults…</UButton>
      <UButton :disabled="editor.busy || !editor.state?.document" @click="editor.save()">Save behavioral guidance</UButton>
    </div>
    <details :open="editor.previewOpen" @toggle="editor.setPreviewOpen(($event.target as HTMLDetailsElement).open)">
      <summary class="preview-summary">Preview instruction context</summary>
      <RoleInstructionPreview v-if="editor.previewOpen" :preview="editor.preview" :loading="editor.previewBusy" :error="editor.previewError"
        :draft="editor.dirty" :changed="editor.previewChanged" :role="editor.role" :repository="project.name" @refresh="editor.refreshPreview()" />
    </details>
    <UModal v-model:open="confirmationOpen" :title="confirmation === 'edit' ? 'Edit General guidance?' : confirmation === 'restore' ? 'Restore this role?' : 'Discard draft?'" :description="confirmationText">
      <template #body><div class="action-row"><UButton color="neutral" variant="outline" @click="confirmation = null">Cancel</UButton><UButton @click="confirm">Confirm</UButton></div></template>
    </UModal>
  </section>
</template>
<style scoped>
.preview-summary { cursor: pointer; padding: .75rem 0; }
.preview-summary:focus-visible { outline: 2px solid var(--ui-primary); outline-offset: 3px; }
.role-text { width: 100%; padding: .75rem; border: 1px solid var(--ui-border); border-radius: .375rem; font: inherit; resize: vertical; }
.role-text:read-only { background: var(--ui-bg-muted); }
select { padding: .5rem; border: 1px solid var(--ui-border); border-radius: .375rem; }
</style>
