<script setup lang="ts">
import { computed } from 'vue';
import type { AgentRun } from '../../../packages/contracts/src/index';
import { runTokenUsage, stageTokenUsage } from './stage-token-usage';
const props = defineProps<{ runs: AgentRun[]; workflowVersion: number }>();
const stages = computed(() => stageTokenUsage(props.runs));
const attempts = computed(() => props.runs.filter(run => !['validate', 'initialize'].includes(run.stage)).map(run => ({ ...run, usage: runTokenUsage(run) })));
const label = (stage: string) => ({ plan: props.workflowVersion === 2 ? 'Scope' : 'Planning', design: 'Design', implement: 'Implementation', repair: 'Repair', review: 'Review' }[stage] ?? stage);
const number = (value: number | null | undefined) => value == null ? 'Unavailable' : value.toLocaleString();
</script>

<template>
  <section class="issue-section stage-token-usage" aria-label="Token usage by stage">
    <h3>Token usage by stage</h3>
    <p class="field-note">Provider-reported totals across attempts, including failed runs. Cached input is included in input; reasoning is included in output. These counts do not measure your subscription allowance. Older runs may have no recorded usage.</p>
    <div class="token-table-scroll"><table>
      <thead><tr><th>Stage</th><th>Reported runs</th><th>Input</th><th>Cached input</th><th>Output</th><th>Reasoning</th><th>Total</th></tr></thead>
      <tbody><tr v-for="row in stages" :key="row.stage"><th scope="row">{{ label(row.stage) }}</th><td>{{ row.reported }} / {{ row.runs }}</td><td>{{ number(row.reported ? row.usage.inputTokens : null) }}</td><td>{{ number(row.reported ? row.usage.cachedInputTokens : null) }}</td><td>{{ number(row.reported ? row.usage.outputTokens : null) }}</td><td>{{ number(row.reported ? row.usage.reasoningOutputTokens : null) }}</td><td>{{ number(row.reported ? row.usage.totalTokens : null) }}<span v-if="row.reported && row.reported < row.runs"> (partial)</span></td></tr></tbody>
    </table></div>
    <p v-if="!stages.length" class="field-note">Usage will appear when an agent runs. Initialization and validation execute commands without model inference.</p>
    <details v-if="attempts.length"><summary>Usage per attempt</summary><div v-for="run in attempts" :key="run.id" class="token-attempt"><strong>{{ label(run.stage) }} · attempt {{ run.attempt }}</strong><span>{{ run.model ?? 'Model unavailable' }} · {{ run.status }} · {{ number(run.usage?.totalTokens) }} tokens</span><small v-if="run.usage">Input {{ number(run.usage.inputTokens) }} · cached {{ number(run.usage.cachedInputTokens) }} · cache writes {{ number(run.usage.cacheWriteInputTokens) }} · output {{ number(run.usage.outputTokens) }} · reasoning {{ number(run.usage.reasoningOutputTokens) }}</small></div></details>
  </section>
</template>

<style scoped>
.token-table-scroll { overflow-x: auto; margin: 12px 0; }
table { width: 100%; border-collapse: collapse; font-size: 12px; }
th, td { text-align: right; padding: 8px; border-bottom: 1px solid var(--line); white-space: nowrap; }
th:first-child { text-align: left; }
summary { cursor: pointer; font-size: 12px; margin: 12px 0; }
.token-attempt { display: grid; gap: 4px; margin: 12px 0; font-size: 12px; }
.token-attempt span, .token-attempt small { color: var(--muted); overflow-wrap: anywhere; }
</style>
