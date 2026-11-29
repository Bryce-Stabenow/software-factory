import type { TaskStatus } from '../../../packages/contracts/src/index.js';

export const isCompleted = (status: TaskStatus | undefined): boolean => status === 'ACCEPTED' || status === 'MERGED';
export const isCancelled = (status: TaskStatus | undefined): boolean => status === 'CANCELLED';
export const isRejected = (status: TaskStatus | undefined): boolean => status === 'REJECTED';
export const isOutstanding = (status: TaskStatus | undefined): boolean => !isCompleted(status) && !isCancelled(status) && !isRejected(status);
export function needsAttention(status: TaskStatus, pendingDependency = false): boolean {
  return isOutstanding(status) && (pendingDependency || ['PLAN_REVIEW', 'FINAL_REVIEW', 'PLANNING_BLOCKED', 'BLOCKED', 'FAILED'].includes(status));
}
export interface BoardColumn { name: string; statuses: TaskStatus[] }
export const boardColumns: BoardColumn[] = [
  { name: 'Inbox', statuses: ['INBOX'] }, { name: 'Planning', statuses: ['PLANNING', 'PLANNING_BLOCKED'] },
  { name: 'Designing', statuses: ['DESIGNING'] }, { name: 'Design review', statuses: ['PLAN_REVIEW'] }, { name: 'Build & verify', statuses: ['QUEUED_FOR_BUILD', 'BUILDING', 'VALIDATING', 'REPAIRING'] },
  { name: 'Code review', statuses: ['CODE_REVIEW'] }, { name: 'Final review', statuses: ['FINAL_REVIEW'] },
  { name: 'Done', statuses: ['ACCEPTED', 'MERGED'] }, { name: 'Needs attention', statuses: ['FAILED', 'BLOCKED'] },
  { name: 'Rejected', statuses: ['REJECTED'] }, { name: 'Cancelled', statuses: ['CANCELLED'] },
];
export const visibleBoardColumns = (showCancelled = false): BoardColumn[] => boardColumns.filter(column => showCancelled || !column.statuses.some(isCancelled));
export const isIssueVisible = (status: TaskStatus, showCancelled = false): boolean => showCancelled || !isCancelled(status);
