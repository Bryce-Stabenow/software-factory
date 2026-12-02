<script setup lang="ts">
import type { RoleInstructionPreview } from '../../../packages/contracts/src/index';
defineProps<{
  preview: RoleInstructionPreview | null; loading: boolean; error: string;
  draft: boolean; changed: boolean; role: string; repository: string;
}>();
defineEmits<{ refresh: [] }>();
</script>
<template>
  <div class="instruction-preview">
    <p><strong>Generic settings preview</strong> for {{ role }} in {{ repository }}. This is not an exact transcript of a run.</p>
    <p>Only saved guidance observed at the displayed time is included. Unsaved edits are excluded. Opening or refreshing does not save or activate edits.
      The next invocation rereads guidance; current invocations keep their captured instructions.</p>
    <p>Application-owned layers are shown here. Provider-owned instructions are outside this application's visibility.</p>
    <p v-if="draft" role="status"><strong>Unsaved draft:</strong> your edits are excluded from this saved-guidance preview.</p>
    <p v-if="changed" role="status">The saved guidance changed from the editor baseline (source or digest differs). Your draft is retained. Reload explicitly to update the editor.</p>
    <p v-if="loading" role="status" aria-live="polite">Loading saved instruction context…</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <button type="button" :disabled="loading" @click="$emit('refresh')">{{ error ? 'Retry instruction preview' : 'Refresh saved guidance preview' }}</button>
    <template v-if="preview">
      <p>Repository: {{ preview.repositoryName }} — {{ preview.repositoryPath }}<br>Role: {{ preview.role }}<br>
        Observed at: <time :datetime="preview.observedAt">{{ preview.observedAt }}</time><br>
        Guidance source: {{ preview.source === 'defaults' ? 'App defaults (role file missing)' : preview.source === 'repository' ? 'Saved repository file' : 'Unavailable' }}<br>
        File: {{ preview.relativePath }}<br>Observed file digest: {{ preview.digest ?? 'No file digest available' }}<br>Catalog version: {{ preview.catalogVersion }}</p>
      <section aria-label="Saved behavioral guidance">
        <h4>Saved behavioral guidance</h4>
        <template v-if="preview.guidance.status === 'available'">
          <p>Redaction: {{ preview.guidance.redacted ? 'Known credential patterns redacted' : 'No known credential patterns detected' }}. This uses runtime credential redaction and delimiter escaping.</p>
          <h5>General (general) and Nonessential (nonessential)</h5>
          <p>The submitted JSON representation below contains both behavioral sections, including empty strings. It is placed inside the subordinate role_behavior delimiter before task evidence.</p>
          <pre>{{ preview.guidance.submittedJSON }}</pre>
        </template>
        <p v-else role="alert">{{ preview.guidance.error }}</p>
      </section>
      <p>Runtime supplies developer instructions first, then subordinate behavioral JSON followed by task evidence. The stage sections below show the shared definitions with task placeholders.</p>
      <section v-for="stage in preview.stages" :key="stage.stage" :aria-label="stage.label">
        <h4>{{ stage.label }}</h4>
        <h5>Built-in role instructions and mandatory developer contract</h5>
        <pre>{{ stage.developerInstructions }}</pre>
        <details v-if="stage.stageContract"><summary>Stage contract (also repeated in task evidence)</summary><pre>{{ stage.stageContract }}</pre></details>
        <h5>Task context categories</h5>
        <dl><template v-for="item in stage.context" :key="item.label"><dt>{{ item.label }}</dt><dd>{{ item.value }}</dd></template></dl>
        <h5>Stage preamble and task evidence template</h5>
        <pre>{{ stage.taskEvidence }}</pre>
        <h5>Tool and output requirements</h5>
        <p>Agent approval policy: never. The agent sandbox has no network access. Implementation and repair use the approved writable worktree; other stages use a read-only snapshot. Only supplied application tools are available. Dependency tools retain their explicit human approval process, including approved npm downloads.</p>
        <details v-for="tool in stage.tools" :key="tool.name">
          <summary>{{ tool.name }} — {{ tool.availability }}</summary>
          <p>{{ tool.description }}</p><pre>{{ tool.definition }}</pre>
        </details>
        <details><summary>Exact provider output schema</summary><p>The response must satisfy this structured JSON schema.</p><pre>{{ stage.outputSchema }}</pre></details>
      </section>
    </template>
  </div>
</template>
<style scoped>
.instruction-preview { min-width: 0; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; padding: .75rem; background: var(--ui-bg-muted); border-radius: .375rem; }
summary, button { cursor: pointer; }
summary:focus-visible, button:focus-visible { outline: 2px solid var(--ui-primary); outline-offset: 3px; }
dt { font-weight: 600; }
dd { margin: .25rem 0 .75rem; overflow-wrap: anywhere; }
section { margin-top: 1rem; }
</style>
