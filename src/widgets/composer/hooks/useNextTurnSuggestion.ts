import { useCallback, useState } from 'react';
import { useChatStore } from '../../../stores/useChatStore';

export function useNextTurnSuggestion({
  enabled,
  input,
  isResponding,
  sessionId,
  language,
}: {
  enabled: boolean;
  input: string;
  isResponding: boolean;
  sessionId: string;
  language: string;
}) {
  const message = useChatStore((state) => {
    const messages = state.sessions.find((session) => session.id === sessionId)?.messages;
    return messages?.findLast(
      (item) => item.role === 'assistant' && !item.interim && item.content.trim()
    );
  });
  const turnKey = message ? `${sessionId}:${message.id}` : null;
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  const dismiss = useCallback(() => setDismissedKey(turnKey), [turnKey]);
  if (!enabled || input !== '' || isResponding || !message || dismissedKey === turnKey) {
    return { suggestion: null, dismiss };
  }
  const content = message.content;
  const zh = language === 'zh';
  let suggestion: string;
  if (/文件|代码|修改|补丁|差异|\b(file|edit|code|patch|diff)\b/i.test(content)) {
    suggestion = zh ? '运行相关测试并检查 git diff' : 'Run the relevant tests and check git diff';
  } else if (/方案|计划|选项|建议|\b(plan|options?|recommend)\b/i.test(content)) {
    suggestion = zh ? '按推荐方案开始实现' : 'Proceed with the recommended plan';
  } else if (/测试通过|提交|验收|\b(test.*pass|passed.*test|commit|verified)\b/i.test(content)) {
    suggestion = zh ? '整理变更摘要并准备下一步' : 'Summarize the changes and outline next steps';
  } else {
    suggestion = zh ? '请进一步说明接下来该怎么做' : 'What should we do next?';
  }
  return { suggestion, dismiss };
}
