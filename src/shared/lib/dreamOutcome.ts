import type { DreamRunStatus } from '../../types/electron-api-features';

const reasons: Record<DreamRunStatus['outcome'], [string, string]> = {
  'no-pairs': ['没有找到适合一起分析的新记忆', 'No new pair of related notes to compare'],
  'model-empty': ['模型没有发现值得建议的新联系', 'The model found no useful new connection'],
  filtered: ['候选灵感未通过质量核验', 'The proposed insight did not pass verification'],
  duplicate: ['与已有灵感重复', 'This idea was already recorded'],
  changed: ['关联记忆已变更，未采用本次结果', 'The source notes changed during analysis'],
  generated: ['已生成一条灵感', 'One new insight was saved'],
  'model-call': [
    '模型调用未完成，请检查连接或稍后重试',
    'The model request failed. Check your connection or retry later.',
  ],
  'reasoning-only': [
    '模型只返回了思考内容，未给出最终答案',
    'The model returned reasoning without a final answer.',
  ],
  blocked: ['模型服务拦截了本次回复', 'The provider blocked this reply.'],
  truncated: [
    '模型达到输出上限，未能返回完整灵感',
    'The model reached its output limit before finishing the idea.',
  ],
  'invalid-response': [
    '模型回复格式不完整，可重试或更换模型',
    'The reply could not be read. Retry or choose another model.',
  ],
};

export function dreamOutcome(status: DreamRunStatus, zh: boolean) {
  if (status.scannedNotes === 0) return zh ? '记忆库暂时为空' : 'Your memory vault is empty';
  return reasons[status.outcome][zh ? 0 : 1];
}
