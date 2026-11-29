import type { Command, DomainEvent } from '../../../packages/contracts/src/index';
import { issueId } from './presentation';

export type NotificationPermission = 'granted' | 'denied' | 'prompt' | 'unavailable';
export interface NotificationAdapter {
  permission(): Promise<NotificationPermission>;
  requestPermission(): Promise<NotificationPermission>;
  send(body: string): Promise<void>;
}
export interface NotificationState {
  enabled: boolean;
  permission: NotificationPermission;
  error: string;
}
export interface NotificationSource {
  baseline(): Promise<number>;
  events(after: number): Promise<DomainEvent[]>;
}
export interface Attention {
  kind: 'checkpoint' | 'failure';
  body: string;
}
function payload(event: DomainEvent): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(event.payload_json);
    return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}
const checkpointMessages: Record<string, string> = {
  PLANNING_BLOCKED: 'needs answers to planner questions.',
  PLAN_REVIEW: 'needs design approval.',
  FINAL_REVIEW: 'needs final review.',
};
export function classifyNotification(event: DomainEvent): Attention | null {
  const p = payload(event);
  if (p.code === 'CANCELLED' || p.status === 'cancelled' || p.to === 'CANCELLED' || event.type === 'run.cancelled') return null;
  const label = event.task_id ? issueId(event.task_id) : 'Workspace';
  if (typeof p.to === 'string' && p.to !== p.from) {
    if (checkpointMessages[p.to]) return { kind: 'checkpoint', body: label + ' ' + checkpointMessages[p.to] };
    if (p.to === 'BLOCKED' || p.to === 'FAILED') return { kind: 'failure', body: label + ' needs attention. Inspect the issue to recover.' };
  }
  if (event.type === 'validation.completed' && (p.status === 'failed' || p.status === 'timed_out' || p.status === 'stale' || p.stale === true || typeof p.exitCode === 'number' && p.exitCode !== 0)) {
    return { kind: 'failure', body: label + ' failed validation. Inspect the checks.' };
  }
  if (event.type === 'run.permission_denied') return { kind: 'failure', body: label + ' needs attention after an agent permission was denied.' };
  if (['run.failed', 'build.failed', 'run.interrupted', 'build.interrupted'].includes(event.type)) {
    return { kind: 'failure', body: label + ' could not finish. Inspect the issue to recover.' };
  }
  return null;
}

interface Episode {
  failed: boolean;
  cancelled: boolean;
  run?: unknown;
  validation?: unknown;
  transition?: unknown;
}
export interface CommandObservation { sequence: number; generation: number; taskId?: string }

/** Owns a cursor unrelated to UI snapshots. All event reads and delivery are serialized. */
export class NotificationController {
  readonly state: NotificationState = { enabled: false, permission: 'unavailable', error: '' };
  private cursor: number | null = null;
  private ready = false;
  private generation = 0;
  private stopped = false;
  private disconnected = false;
  private queue: Promise<void> = Promise.resolve();
  private polling: Promise<void> | null = null;
  private episodes = new Map<string, Episode>();
  private failures = new Map<string, number>();

  constructor(private source: NotificationSource, private adapter: NotificationAdapter, private changed: (state: NotificationState) => void = () => {}) {}
  private publish() { this.changed({ ...this.state }); }
  private serialize(action: () => Promise<void>): Promise<void> {
    const result = this.queue.then(async () => { if (!this.stopped) await action(); });
    this.queue = result.catch(() => {});
    return result;
  }
  private current(generation: number) { return !this.stopped && this.state.enabled && this.generation === generation; }
  async recheckPermission() {
    const generation = this.generation;
    try {
      const permission = await this.adapter.permission();
      if (!this.stopped && generation === this.generation) { this.state.permission = permission; this.publish(); }
    } catch {
      if (!this.stopped && generation === this.generation) { this.state.permission = 'unavailable'; this.state.error = 'Could not check notification permission.'; this.publish(); }
    }
  }
  setEnabled(enabled: boolean, requestPermission = false): Promise<void> {
    const generation = ++this.generation;
    this.state.enabled = enabled;
    this.state.error = '';
    this.publish();
    if (!enabled && this.cursor !== null) return Promise.resolve();
    this.ready = false;
    return this.serialize(async () => {
      if (generation !== this.generation) return;
      // A temporary service outage must not discard an explicit permission request.
      // Polling retries the baseline before any workflow events can be delivered.
      try { await this.baseline(); } catch { /* The waiting state is already published. */ }
      if (generation !== this.generation) return;
      this.episodes.clear();
      this.failures.clear();
      if (!enabled) { await this.recheckPermission(); return; }
      try {
        let permission = await this.adapter.permission();
        if (!this.current(generation)) return;
        if (requestPermission && permission !== 'granted' && permission !== 'unavailable') permission = await this.adapter.requestPermission();
        if (!this.current(generation)) return;
        this.state.permission = permission;
        this.publish();
      } catch {
        if (this.current(generation)) { this.state.permission = 'unavailable'; this.state.error = 'Could not check notification permission.'; this.publish(); }
      }
    });
  }
  private async baseline() {
    try {
      const cursor = await this.source.baseline();
      if (this.stopped) return;
      this.cursor = cursor;
      this.ready = true;
      this.connection(true);
      if (this.state.error === 'Notifications are waiting for the factory service.') {
        this.state.error = '';
        this.publish();
      }
    } catch {
      if (this.stopped) return;
      this.connection(false);
      this.state.error = 'Notifications are waiting for the factory service.';
      this.publish();
      throw new Error('Notification baseline unavailable.');
    }
  }
  connection(available: boolean) {
    if (this.stopped) return;
    if (available) { this.disconnected = false; return; }
    if (this.disconnected) return;
    this.disconnected = true;
    const generation = this.generation;
    if (this.state.enabled && this.ready) void this.serialize(() => this.deliver('The factory service disconnected. Open Operations & recovery.', generation));
  }
  observeCommand(): CommandObservation {
    return { sequence: this.cursor ?? 0, generation: this.generation };
  }
  commandFailed(command: Command, observation: CommandObservation): Promise<void> {
    if (!isWorkflowCommand(command)) return Promise.resolve();
    const taskId = 'taskId' in command ? command.taskId : undefined;
    return this.serialize(async () => {
      if (!this.current(observation.generation) || !this.ready) return;
      // Service commands persist their events before returning. Drain those first,
      // including failures already consumed while the command was in flight.
      try { await this.drain(); } catch { return; }
      if (taskId && (this.failures.get(taskId) ?? 0) > observation.sequence) return;
      await this.deliver((taskId ? issueId(taskId) : 'Workspace') + ' could not complete the requested action. Open the app to review the error.', observation.generation);
    });
  }
  poll(): Promise<void> {
    if (this.polling) return this.polling;
    const result = this.serialize(async () => {
      if (!this.ready) { await this.baseline(); return; }
      await this.drain();
    });
    this.polling = result;
    void result.finally(() => { if (this.polling === result) this.polling = null; }).catch(() => {});
    return result;
  }
  private async drain() {
    while (!this.stopped && this.ready) {
      let events: DomainEvent[];
      const generation = this.generation;
      try { events = await this.source.events(this.cursor ?? 0); this.connection(true); }
      catch (error) { this.connection(false); throw error; }
      const previous = this.cursor ?? 0;
      for (const event of [...events].sort((a, b) => a.sequence - b.sequence)) {
        if (event.sequence <= (this.cursor ?? 0)) continue;
        this.cursor = event.sequence;
        const attention = this.consume(event);
        if (attention) await this.deliver(attention.body, generation);
      }
      if (events.length < 500 || this.cursor === previous) return;
    }
  }
  private consume(event: DomainEvent): Attention | null {
    const p = payload(event), key = event.task_id ?? 'workspace';
    let episode = this.episodes.get(key);
    if (!episode) { episode = { failed: false, cancelled: false }; this.episodes.set(key, episode); }
    // A new run, validation command, or workflow transition starts a fresh attempt.
    // Output and heartbeat events deliberately do not reset failure coalescing.
    const newRun = ['run.queued', 'build.queued', 'run.started'].includes(event.type) && p.runId !== episode.run;
    const newValidation = event.type === 'validation.command_started' && p.validationId !== episode.validation;
    const progress = typeof p.to === 'string' && p.to !== p.from && !['BLOCKED', 'FAILED', 'CANCELLED'].includes(p.to);
    if (newRun || newValidation || progress) {
      episode.failed = false; episode.cancelled = false; episode.transition = undefined;
    }
    if (newRun) episode.run = p.runId;
    if (newValidation) episode.validation = p.validationId;
    if (p.to === 'CANCELLED') episode.cancelled = true;
    if (episode.cancelled) return null;
    const attention = classifyNotification(event);
    if (!attention || attention.kind === 'checkpoint') return attention;
    this.failures.set(key, event.sequence);
    if (event.type === 'validation.completed' && p.validationId !== episode.validation) {
      episode.failed = false; episode.validation = p.validationId;
    }
    if (p.to === 'BLOCKED' || p.to === 'FAILED') {
      if (episode.transition !== undefined && p.version !== episode.transition) episode.failed = false;
      episode.transition = p.version;
    }
    if (episode.failed) return null;
    episode.failed = true;
    return attention;
  }
  private async deliver(body: string, generation: number) {
    if (!this.current(generation)) return;
    try {
      const permission = await this.adapter.permission();
      if (!this.current(generation)) return;
      this.state.permission = permission;
      this.publish();
      if (permission !== 'granted') return;
      // No await between the last enabled check and submitting to the OS.
      await this.adapter.send(body);
    } catch {
      if (this.current(generation)) {
        this.state.error = 'A desktop notification could not be delivered. Workflow details remain available in the app.';
        this.publish();
      }
    }
  }
  stop() { this.stopped = true; this.generation++; }
}

export function isWorkflowCommand(command: Command) {
  return command.type.startsWith('task.') || command.type === 'request.startTask' ||
    command.type === 'delivery.merge' || command.type === 'delivery.push' || command.type === 'agents.stopAll';
}
