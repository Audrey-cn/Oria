// 镜像自 Codex v26.818.41509 · 逻辑重写 / 文案逐字转录
// 契约：docs/codex-alignment/2026-08-25-summary-popup-subagents-projectless.md §2
// hermes 实时子智能体投影 → 摘要行模型（R3 镜像重写：Codex 的子智能体状态来自其
// Rust 侧会话存储，Oria 无对应查询，唯一数据源 = gateway subagent.* 事件投影）。
import type { OriaCoreSubagentActivityDoc, OriaCoreSubagentActivityProjection } from './types';
import type { ProgressSubagentSummary, SidebarSubagentSummary } from '../../../widgets/codex-shell';

function statusFor(
  status: OriaCoreSubagentActivityDoc['status']
): ProgressSubagentSummary['status'] {
  if (status === 'done') return 'complete';
  if (status === 'interrupted') return 'cancelled';
  if (status === 'error' || status === 'timeout') return status;
  return 'running';
}

function toSummary(doc: OriaCoreSubagentActivityDoc): ProgressSubagentSummary {
  return {
    id: doc.id,
    displayName: doc.displayName || doc.id,
    status: statusFor(doc.status),
    // 契约勘误三（B1-B3）：投影已富集 objective/result/startedAt/completedAt，
    // 全量透传 → 弹窗行有副标题、详情页有结果文本与时长。
    ...(doc.objective ? { objective: doc.objective } : {}),
    ...(doc.result ? { result: doc.result } : {}),
    ...(doc.startedAt ? { startedAt: doc.startedAt } : {}),
    ...(doc.completedAt ? { completedAt: doc.completedAt } : {}),
    ...(doc.toolCalls ? { toolCalls: doc.toolCalls } : {}),
  };
}

/**
 * open 行在前（进行中），groups 为 message.complete 的时间正序追加 → 行序取
 * 最近优先（组内倒序、组间倒序）。按 id 去重（open 与 groups 理论不重叠）。
 */
export function buildOriaCoreSubagentSummaries(
  projection: OriaCoreSubagentActivityProjection
): ProgressSubagentSummary[] {
  const seen = new Set<string>();
  const rows: ProgressSubagentSummary[] = [];
  for (const doc of projection.open) {
    if (seen.has(doc.id)) continue;
    seen.add(doc.id);
    rows.push(toSummary(doc));
  }
  for (let index = projection.groups.length - 1; index >= 0; index -= 1) {
    const items = projection.groups[index].items;
    for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const doc = items[itemIndex];
      if (seen.has(doc.id)) continue;
      seen.add(doc.id);
      rows.push(toSummary(doc));
    }
  }
  return rows;
}

/**
 * 侧栏会话行徽章（subagentSummaryBySessionId）使用的是 Codex 的
 * `SidebarSubagentSummary`（按会话聚合的 queued/running/needsAttention/finished 计数）。
 * Hermes 网关不区分排队态，因此 queued 恒为 0；running 对应 active/updated，
 * finished 对应 done，其他终态计入 needsAttention。
 */
export function oriaCoreSubagentProjectionToSummary(
  projection: OriaCoreSubagentActivityProjection
): SidebarSubagentSummary {
  const summary: SidebarSubagentSummary = {
    total: 0,
    queued: 0,
    running: 0,
    needsAttention: 0,
    finished: 0,
  };
  const tally = (doc: OriaCoreSubagentActivityDoc): void => {
    summary.total += 1;
    if (doc.status === 'active' || doc.status === 'updated') summary.running += 1;
    else if (doc.status === 'done') summary.finished += 1;
    else summary.needsAttention += 1;
  };
  for (const doc of projection.open) tally(doc);
  for (const group of projection.groups) {
    for (const item of group.items) tally(item);
  }
  return summary;
}
