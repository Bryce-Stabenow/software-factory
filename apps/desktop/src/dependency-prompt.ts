import { computed, ref, watch } from 'vue';
import type { DependencyRequest } from '../../../packages/contracts/src/index';

export function useDependencyPrompt(requests: () => DependencyRequest[]) {
  const open = ref(false), selectedId = ref<string | null>(null);
  const pending = computed(() => requests().filter(request => request.status === 'pending'));
  const current = computed(() => pending.value.find(request => request.id === selectedId.value) ?? pending.value[0]);
  watch(() => pending.value.map(request => request.id), (ids, previous = []) => {
    const incoming = ids.find(id => !previous.includes(id));
    if (incoming) { selectedId.value = incoming; open.value = true; }
    else if (!ids.length) open.value = false;
  }, { immediate: true, flush: 'sync' });
  return { open, pending, current };
}
