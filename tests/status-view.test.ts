import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statuses } from '../packages/contracts/src/index.js';
import { boardColumns, visibleBoardColumns, isIssueVisible, isCompleted, isCancelled, isRejected, isOutstanding, needsAttention } from '../apps/desktop/src/status-view.js';

test('every status has exactly one board column with separate historical outcomes', () => {
  for (const status of statuses) assert.equal(boardColumns.filter(column => column.statuses.includes(status)).length, 1, status);
  for (const [name, expected] of [['Done', ['ACCEPTED', 'MERGED']], ['Needs attention', ['FAILED', 'BLOCKED']], ['Rejected', ['REJECTED']], ['Cancelled', ['CANCELLED']]] as const) {
    assert.deepEqual(boardColumns.find(column => column.name === name)?.statuses, expected);
  }
});

test('default board and list visibility exclude only cancelled tickets', () => {
  for (const showCancelled of [false, true]) {
    const visible = visibleBoardColumns(showCancelled).flatMap(column => column.statuses);
    assert.deepEqual([...visible].sort(), statuses.filter(status => isIssueVisible(status, showCancelled)).sort());
    assert.equal(visible.includes('CANCELLED'), showCancelled);
    assert.ok(visible.includes('REJECTED'));
  }
  assert.equal(visibleBoardColumns().some(column => column.name === 'Cancelled'), false);
});

test('classification and attention cover all contract statuses', () => {
  for (const status of statuses) {
    assert.equal(isCompleted(status), ['ACCEPTED', 'MERGED'].includes(status));
    assert.equal(isCancelled(status), status === 'CANCELLED');
    assert.equal(isRejected(status), status === 'REJECTED');
    assert.equal(isOutstanding(status), !['ACCEPTED', 'MERGED', 'CANCELLED', 'REJECTED'].includes(status));
    assert.equal(needsAttention(status), ['PLAN_REVIEW', 'FINAL_REVIEW', 'PLANNING_BLOCKED', 'BLOCKED', 'FAILED'].includes(status));
    assert.equal(needsAttention(status, true), isOutstanding(status));
  }
  assert.equal(isOutstanding(undefined), true);
});
