import { statuses, type Request, type Task } from '../../../packages/contracts/src/index.js';
import { issueId, statusMeta } from './presentation.js';

import { isCompleted, isOutstanding, needsAttention } from './status-view.js';

export type RequestGrouping = 'status' | 'project';
type LinkedTask = Pick<Task, 'status' | 'provider_policy_json'>;
export type RequestTaskLookup = (requestId: string) => LinkedTask | undefined;
export interface RequestFilters {
  hideCompleted?: boolean;
  archive?: string;
  query?: string;
  projectId?: string;
  priority?: string;
  provider?: string;
  attentionOnly?: boolean;
  attentionRequestIds?: string[];
}
export function isRequestCompleted(task: Pick<Task, 'status'> | undefined): boolean {
  return isCompleted(task?.status);
}
export function filterRequests(requests: readonly Request[], taskFor: RequestTaskLookup, filters: RequestFilters = {}): Request[] {
  return requests.filter(request => {
    const task = taskFor(request.id);
    return (!(filters.hideCompleted ?? true) || !isRequestCompleted(task))
      && ((filters.archive ?? 'open') === 'all' || request.status === (filters.archive ?? 'open'))
      && (!filters.projectId || request.project_id === filters.projectId)
      && (!filters.priority || filters.priority === 'all' || request.priority === filters.priority)
      && (!filters.provider || filters.provider === 'all' || !!task && JSON.parse(task.provider_policy_json).provider === filters.provider)
      && (!filters.attentionOnly || !!task && needsAttention(task.status, !!filters.attentionRequestIds?.includes(request.id)))
      && `${request.title} ${request.id} ${issueId(request.id)} REQ-${request.id.slice(0, 5)}`.toLowerCase().includes((filters.query ?? '').toLowerCase());
  });
}
export interface RequestGroup { key: string; label: string; requests: Request[] }
export function groupRequests(requests: readonly Request[], taskFor: RequestTaskLookup, grouping: RequestGrouping, projectName: (id: string) => string): RequestGroup[] {
  const groups = new Map<string, RequestGroup>();
  for (const request of requests) {
    const status = taskFor(request.id)?.status;
    const key = grouping === 'project' ? request.project_id : status ?? 'saved';
    let group = groups.get(key);
    if (!group) {
      group = { key, label: grouping === 'project' ? projectName(key) : status ? statusMeta(status).label : 'Saved for later', requests: [] };
      groups.set(key, group);
    }
    group.requests.push(request);
  }
  // Projects retain first appearance order; statuses follow the contract, then taskless requests.
  return grouping === 'project' ? [...groups.values()] : [...statuses, 'saved'].flatMap(key => {
    const group = groups.get(key);
    return group ? [group] : [];
  });
}

export function countOutstandingRequests(requests: readonly Request[], taskFor: RequestTaskLookup, projectId?: string): number {
  return requests.filter(request => request.status === 'open' && (!projectId || request.project_id === projectId) && isOutstanding(taskFor(request.id)?.status)).length;
}
