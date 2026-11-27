<script setup lang="ts">
import { ref } from 'vue';
import type { NotificationState } from './notification-controller';
const props = defineProps<{
  state: NotificationState;
  loaded: boolean;
  native: boolean;
  save: (enabled: boolean) => Promise<void>;
}>();
const busy = ref(false), saved = ref(false), error = ref('');
async function toggle(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked;
  busy.value = true; saved.value = false; error.value = '';
  try { await props.save(enabled); saved.value = true; }
  catch { error.value = 'Could not save notification settings. Check the factory connection and try again.'; }
  finally { busy.value = false; }
}
const permissionLabels = {
  granted: 'Allowed by the operating system',
  denied: 'Denied. Allow Kulumin notifications in system settings, then return to the app.',
  prompt: 'Permission has not been granted yet. Enable notifications to request it.',
  unavailable: 'Notification permission is unavailable.',
};
</script>

<template>
  <section class="settings-content">
    <section class="settings-section">
      <div class="section-title"><h3>Desktop notifications</h3><span class="section-caption">Saved on this computer for all projects</span></div>
      <div class="surface p-5">
        <label class="flex items-center gap-3">
          <input type="checkbox" role="switch" :checked="state.enabled" :disabled="busy || !loaded || !native" aria-describedby="notification-description" @change="toggle" />
          <span>Notify me when attention is needed</span>
        </label>
        <p id="notification-description" class="field-note">Planner questions, plan approvals, final reviews, blocked work, and workflow errors across all projects. New events only; previous alerts are not replayed.</p>
        <p class="field-note">Notifications are off by default. Keep Kulumin running to receive alerts while minimized or unfocused. Closing the app stops the service and notifications.</p>
        <p v-if="!native" role="status">Desktop notifications require the native Kulumin app.</p>
        <p v-else role="status">OS permission: {{ permissionLabels[state.permission] }}</p>
        <p v-if="native" class="field-note">System notification settings and Focus modes can silence banners even when permission is allowed.</p>
        <p v-if="saved" role="status">Notification preference saved: {{ state.enabled ? 'on' : 'off' }}.</p>
        <p v-if="error || state.error" role="alert">{{ error || state.error }}</p>
      </div>
    </section>
  </section>
</template>
