<script setup lang="ts">
import { computed } from 'vue';
import type { ProviderHealth } from '../../../packages/contracts/src/index';
import { usageIndicator } from './provider-usage';
const props = defineProps<{ health?: ProviderHealth; connected: boolean; loading: boolean; refreshError?: string }>();
const state = computed(() => usageIndicator(props.health, props.connected, props.loading, props.refreshError));
</script>

<template>
  <div class="provider-usage-indicator">
    <UTooltip :text="state.label">
      <button type="button" class="usage-indicator-trigger" :aria-label="state.label" :aria-busy="loading">
        <span class="usage-indicator-logo" aria-hidden="true">
          <span class="usage-indicator-layer" />
          <span v-if="state.remainingPercent !== null" class="usage-indicator-layer usage-indicator-fill" :style="{ clipPath: 'inset(0 ' + (100 - state.remainingPercent) + '% 0 0)' }" />
        </span>
      </button>
    </UTooltip>
  </div>
</template>
