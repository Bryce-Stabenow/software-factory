import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Command, DomainEvent } from '../packages/contracts/src/index.js';
import { classifyNotification, NotificationController, type NotificationAdapter, type NotificationPermission } from '../apps/desktop/src/notification-controller.js';

import { createNativeNotifications, notificationPermission } from '../apps/desktop/src/notification-adapter.js';

function event(sequence: number, type: string, payload: Record<string, unknown> = {}, task = '12345678-1234-1234-1234-123456789012'): DomainEvent {
  return { sequence, type, task_id: task, project_id: 'project', payload_json: JSON.stringify(payload), created_at: '2026-01-01T00:00:00Z' };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return { promise, resolve };
}
function harness(history: DomainEvent[] = []) {
  const events = [...history], sent: string[] = [], reads: number[] = [];
  let permission: NotificationPermission = 'granted', requests = 0, offline = false;
  const adapter: NotificationAdapter = {
    permission: async () => permission,
    requestPermission: async () => { requests++; return permission; },
    send: async body => { sent.push(body); },
  };
  const source = {
    baseline: async () => events.at(-1)?.sequence ?? 0,
    events: async (after: number) => {
      reads.push(after);
      if (offline) throw new Error('private transport details');
      return events.filter(e => e.sequence > after).slice(0, 500);
    },
  };
  const controller = new NotificationController(source, adapter);
  return { controller, events, sent, reads, source, adapter, permission: (p: NotificationPermission) => { permission = p; }, offline: (value: boolean) => { offline = value; }, requests: () => requests };
}

test('classifies human checkpoints and failures with predefined private messages', () => {
  for (const to of ['PLANNING_BLOCKED', 'PLAN_REVIEW', 'FINAL_REVIEW', 'BLOCKED', 'FAILED']) {
    const result = classifyNotification(event(1, 'task.changed', { from: 'PLANNING', to, reason: '/private/path secret prompt' }));
    assert.ok(result); assert.match(result.body, /^KUL-123456 /); assert.doesNotMatch(result.body, /private|secret|prompt/);
  }
  for (const type of ['run.failed', 'build.failed', 'run.interrupted', 'build.interrupted', 'run.permission_denied']) assert.ok(classifyNotification(event(1, type)));
  for (const payload of [{ status: 'failed' }, { status: 'timed_out' }, { exitCode: 1 }, { exitCode: 124 }, { exitCode: 0, stale: true }]) assert.ok(classifyNotification(event(1, 'validation.completed', payload)));
  for (const [type, payload] of [
    ['run.progress', {}], ['review.completed', { verdict: 'pass' }], ['validation.completed', { exitCode: 0, stale: false }],
    ['validation.completed', { status: 'cancelled' }], ['build.interrupted', { code: 'CANCELLED' }],
    ['task.cancelled', { to: 'CANCELLED' }], ['task.changed', { from: 'PLAN_REVIEW', to: 'PLAN_REVIEW' }],
  ] as const) assert.equal(classifyNotification(event(1, type, payload)), null);
  assert.equal(classifyNotification({ ...event(1, 'run.progress'), payload_json: '{broken' }), null);
});

test('startup and enablement baseline without replay; snapshots never advance the consumer', async () => {
  const h = harness([event(1, 'plan.proposed', { to: 'PLAN_REVIEW' })]);
  await h.controller.setEnabled(true);
  await h.controller.poll(); assert.equal(h.sent.length, 0);
  h.events.push(event(2, 'question.opened', { to: 'PLANNING_BLOCKED' }));
  // A UI snapshot may see sequence 2 before notifications poll it.
  assert.equal(await h.source.baseline(), 2);
  await h.controller.poll(); await h.controller.poll();
  assert.equal(h.sent.length, 1);
  await h.controller.setEnabled(false);
  h.events.push(event(3, 'run.failed'));
  await h.controller.poll(); assert.equal(h.sent.length, 1);
  h.events.push(event(4, 'plan.proposed', { to: 'PLAN_REVIEW' }));
  await h.controller.setEnabled(true);
  await h.controller.poll(); assert.equal(h.sent.length, 1);
  h.events.push(event(5, 'final_review.ready', { to: 'FINAL_REVIEW' }));
  await h.controller.poll(); assert.equal(h.sent.length, 2);
});

test('drains more than 500 events across projects and deduplicates repeated sequences', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  for (let i = 1; i <= 1102; i++) h.events.push(event(i, i === 501 || i === 1102 ? 'plan.proposed' : 'run.progress', i === 501 || i === 1102 ? { to: 'PLAN_REVIEW' } : {}, i === 501 ? 'abcdef00-other-project' : undefined));
  await h.controller.poll();
  assert.deepEqual(h.reads, [0, 500, 1000]); assert.equal(h.sent.length, 2); assert.match(h.sent[0], /KUL-ABCDEF/);
  h.source.events = async () => [h.events[500], h.events[1101]];
  await h.controller.poll(); assert.equal(h.sent.length, 2);
});

test('coalesces correlated failures while notifying subsequent validation attempts and revisions', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  h.events.push(
    event(1, 'run.started', { runId: 'r1' }),
    event(2, 'run.permission_denied', { runId: 'r1' }),
    event(3, 'task.planning_failed', { to: 'BLOCKED', version: 2 }),
    event(4, 'run.failed', { runId: 'r1' }),
  );
  await h.controller.poll(); assert.equal(h.sent.length, 1);
  h.events.push(event(5, 'task.retried', { from: 'BLOCKED', to: 'PLANNING' }), event(6, 'run.started', { runId: 'r2' }), event(7, 'run.failed', { runId: 'r2' }));
  await h.controller.poll(); assert.equal(h.sent.length, 2);
  h.events.push(event(8, 'validation.command_started', { validationId: 'v1' }), event(9, 'validation.completed', { validationId: 'v1', exitCode: 1 }), event(10, 'build.blocked', { to: 'BLOCKED', version: 7 }), event(11, 'build.failed', { runId: 'r2' }));
  await h.controller.poll(); assert.equal(h.sent.length, 3);
  h.events.push(event(12, 'repair.started', { to: 'REPAIRING' }), event(13, 'validation.completed', { validationId: 'v2', status: 'timed_out' }));
  await h.controller.poll(); assert.equal(h.sent.length, 4);
  h.events.push(event(14, 'plan.proposed', { from: 'PLANNING', to: 'PLAN_REVIEW', version: 10 }), event(15, 'plan.request_changes', { to: 'PLANNING' }), event(16, 'plan.proposed', { from: 'PLANNING', to: 'PLAN_REVIEW', version: 12 }));
  await h.controller.poll(); assert.equal(h.sent.length, 6);
});

test('deliberate cancellation suppresses trailing failure events until a new attempt', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  h.events.push(event(1, 'task.cancelled', { to: 'CANCELLED' }), event(2, 'validation.completed', { status: 'failed', validationId: 'v1' }), event(3, 'build.interrupted', { code: 'CANCELLED' }));
  await h.controller.poll(); assert.equal(h.sent.length, 0);
  h.events.push(event(4, 'task.retried', { to: 'PLANNING' }), event(5, 'run.failed', { runId: 'new' }));
  await h.controller.poll(); assert.equal(h.sent.length, 1);
});

test('permission is requested only on explicit enablement and denied permission prevents delivery', async () => {
  const h = harness(); h.permission('denied');
  await h.controller.setEnabled(false); await h.controller.setEnabled(true);
  assert.equal(h.requests(), 0);
  await h.controller.setEnabled(true, true); assert.equal(h.requests(), 1);
  h.events.push(event(1, 'plan.proposed', { to: 'PLAN_REVIEW' })); await h.controller.poll();
  assert.equal(h.sent.length, 0); assert.equal(h.controller.state.permission, 'denied');
  h.permission('granted'); await h.controller.recheckPermission();
  assert.equal(h.controller.state.permission, 'granted');
  h.events.push(event(2, 'final_review.ready', { to: 'FINAL_REVIEW' })); await h.controller.poll(); assert.equal(h.sent.length, 1);
});

test('disabling while permission is pending cancels all queued delivery', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  const pending = deferred<NotificationPermission>(), entered = deferred<void>();
  h.adapter.permission = () => { entered.resolve(); return pending.promise; };
  h.events.push(event(1, 'plan.proposed', { to: 'PLAN_REVIEW' }), event(2, 'question.opened', { to: 'PLANNING_BLOCKED' }));
  const poll = h.controller.poll(); await entered.promise;
  await h.controller.setEnabled(false); pending.resolve('granted'); await poll;
  assert.equal(h.sent.length, 0);
});

test('overlapping polls share one drain; enabling during an old read cannot replay its events', async () => {
  const h = harness(); await h.controller.setEnabled(false);
  const pending = deferred<DomainEvent[]>(), entered = deferred<void>();
  const read = h.source.events;
  h.source.events = async after => { entered.resolve(); return pending.promise; };
  const first = h.controller.poll(); assert.equal(h.controller.poll(), first); await entered.promise;
  h.events.push(event(1, 'plan.proposed', { to: 'PLAN_REVIEW' }));
  const enabling = h.controller.setEnabled(true);
  pending.resolve([...h.events]); await first; await enabling;
  h.source.events = read; await h.controller.poll(); assert.equal(h.sent.length, 0);
});

test('delivery and permission failures stay inline and never stop event consumption', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  h.adapter.send = async () => { throw new Error('private native exception'); };
  h.events.push(event(1, 'plan.proposed', { to: 'PLAN_REVIEW' })); await h.controller.poll();
  assert.match(h.controller.state.error, /could not be delivered/); assert.doesNotMatch(h.controller.state.error, /private/);
  h.adapter.permission = async () => { throw new Error('private permission exception'); };
  h.events.push(event(2, 'question.opened', { to: 'PLANNING_BLOCKED' })); await h.controller.poll();
  h.adapter.permission = async () => 'granted'; h.adapter.send = async body => { h.sent.push(body); };
  h.events.push(event(3, 'final_review.ready', { to: 'FINAL_REVIEW' })); await h.controller.poll();
  assert.equal(h.sent.length, 1); assert.equal(h.requests(), 0);
});

test('command errors coalesce with events even when polling consumed them before the response', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  const command: Command = { type: 'task.run', taskId: '12345678-1234-1234-1234-123456789012', expectedVersion: 1 };
  const observation = h.controller.observeCommand();
  h.events.push(event(1, 'build.failed', { runId: 'r1' }));
  await h.controller.poll(); await h.controller.commandFailed(command, observation);
  assert.equal(h.sent.length, 1);
  await h.controller.commandFailed(command, h.controller.observeCommand());
  await h.controller.commandFailed(command, h.controller.observeCommand());
  assert.equal(h.sent.length, 3); // two distinct user attempts without events
  await h.controller.commandFailed({ type: 'settings.get' }, h.controller.observeCommand());
  assert.equal(h.sent.length, 3);
});

test('service disconnect alerts once per episode and rearms after recovery', async () => {
  const h = harness(); await h.controller.setEnabled(true);
  h.offline(true);
  await assert.rejects(h.controller.poll()); await assert.rejects(h.controller.poll()); await assert.rejects(h.controller.poll());
  assert.equal(h.sent.length, 1);
  h.offline(false); await h.controller.poll();
  h.offline(true); await assert.rejects(h.controller.poll()); await assert.rejects(h.controller.poll());
  assert.equal(h.sent.length, 2);
});

test('browser permission is unavailable and unmount cancels pending work', async () => {
  const h = harness(); h.permission('unavailable'); await h.controller.setEnabled(true, true);
  assert.equal(h.requests(), 0);
  h.events.push(event(1, 'run.failed')); await h.controller.poll(); assert.equal(h.sent.length, 0);
  h.permission('granted');
  const pending = deferred<NotificationPermission>(), entered = deferred<void>();
  h.adapter.permission = () => { entered.resolve(); return pending.promise; };
  h.events.push(event(2, 'plan.proposed', { to: 'PLAN_REVIEW' }));
  const poll = h.controller.poll(); await entered.promise;
  h.controller.stop(); pending.resolve('granted'); await poll; assert.equal(h.sent.length, 0);
});

test('native permission values are normalized for the settings UI', () => {
  for (const value of [true, 'granted']) assert.equal(notificationPermission(value), 'granted');
  assert.equal(notificationPermission('denied'), 'denied');
  assert.equal(notificationPermission(false, true), 'denied');
  for (const value of [false, null, 'default', 'prompt', 'prompt-with-rationale']) assert.equal(notificationPermission(value), 'prompt');
  assert.equal(notificationPermission('unexpected'), 'unavailable');
});

test('enablement requests permission through a baseline outage and resumes with new events only', async () => {
  const h = harness();
  const baseline = h.source.baseline;
  h.source.baseline = async () => { throw new Error('service unavailable'); };
  h.permission('prompt');
  await h.controller.setEnabled(true, true);
  assert.equal(h.requests(), 1);
  assert.match(h.controller.state.error, /waiting for the factory service/);
  h.events.push(event(1, 'plan.proposed', { to: 'PLAN_REVIEW' }));
  await assert.rejects(h.controller.poll());
  h.source.baseline = baseline;
  h.permission('granted');
  await h.controller.poll();
  assert.equal(h.controller.state.error, '');
  assert.equal(h.sent.length, 0);
  h.events.push(event(2, 'final_review.ready', { to: 'FINAL_REVIEW' }));
  await h.controller.poll();
  assert.equal(h.sent.length, 1);
  assert.equal(h.requests(), 1);
});

test('fresh native permission stays prompt until enablement, and denial survives restart', async () => {
  let authorizationKnown = false, requests = 0, granted = false;
  const api = {
    isNative: () => true,
    invoke: async (command: string) => {
      if (command.endsWith('|request_permission')) { requests++; return 'denied'; }
      return granted;
    },
    readAuthorizationKnown: () => authorizationKnown,
    writeAuthorizationKnown: () => { authorizationKnown = true; },
  };
  const adapter = createNativeNotifications(api);
  const controller = new NotificationController({ baseline: async () => 0, events: async () => [] }, adapter);
  await controller.setEnabled(false);
  assert.equal(controller.state.permission, 'prompt');
  assert.equal(authorizationKnown, false);
  assert.equal(requests, 0);
  await controller.setEnabled(true, true);
  assert.equal(controller.state.permission, 'denied');
  assert.equal(requests, 1);
  assert.equal(authorizationKnown, true);
  const restarted = createNativeNotifications(api);
  assert.equal(await restarted.permission(), 'denied');
  granted = true;
  assert.equal(await restarted.permission(), 'granted');
  granted = false;
  assert.equal(await restarted.permission(), 'denied');
});

test('native permission records existing grants and does not record failed requests as denials', async () => {
  let authorizationKnown = false, result: unknown = false, fail = true;
  const api = {
    isNative: () => true,
    invoke: async (command: string) => {
      if (command.endsWith('|request_permission') && fail) throw new Error('native failure');
      return result;
    },
    readAuthorizationKnown: () => authorizationKnown,
    writeAuthorizationKnown: () => { authorizationKnown = true; },
  };
  const adapter = createNativeNotifications(api);
  await assert.rejects(adapter.requestPermission());
  assert.equal(await adapter.permission(), 'prompt');
  assert.equal(authorizationKnown, false);
  fail = false; result = 'default';
  assert.equal(await adapter.requestPermission(), 'prompt');
  assert.equal(authorizationKnown, false);
  result = true;
  assert.equal(await adapter.permission(), 'granted');
  assert.equal(authorizationKnown, true);
  result = false;
  assert.equal(await createNativeNotifications(api).permission(), 'denied');
});

test('native adapter tolerates unavailable storage and browser calls never invoke native APIs', async () => {
  let result: unknown = false, calls = 0;
  const api = {
    isNative: () => true,
    invoke: async () => { calls++; return result; },
    readAuthorizationKnown: (): boolean => { throw new Error('storage unavailable'); },
    writeAuthorizationKnown: () => { throw new Error('storage unavailable'); },
  };
  const adapter = createNativeNotifications(api);
  assert.equal(await adapter.permission(), 'prompt');
  assert.equal(await adapter.requestPermission(), 'denied');
  assert.equal(await adapter.permission(), 'denied');
  result = true;
  assert.equal(await adapter.permission(), 'granted');
  const before = calls;
  const browser = createNativeNotifications({ ...api, isNative: () => false });
  assert.equal(await browser.permission(), 'unavailable');
  assert.equal(await browser.requestPermission(), 'unavailable');
  await assert.rejects(browser.send('Test'));
  assert.equal(calls, before);
});
