import { describe, expect, it } from 'vitest';
import { projectOriaCoreProductMessages } from '../../src/modules/oria-shell/model/projectOriaCoreProductShell';
import type { OriaCoreProjectedMessage } from '../../src/modules/oria-shell/model/types';

describe('projectOriaCoreProductMessages turnSegments', () => {
  it('preserves stamped turnSegments onto ChatMessage', () => {
    const messages: OriaCoreProjectedMessage[] = [
      {
        id: 'a1',
        role: 'assistant',
        content: '最终结论',
        timestamp: new Date().toISOString(),
        thinking: { text: 'plan', elapsedMs: 3000 },
        turnSegments: [
          { id: 'th1', kind: 'thinking', text: 'plan', elapsedMs: 3000 },
          { id: 'to1', kind: 'tools', toolIds: ['t1'] },
          { id: 'tx1', kind: 'text', text: '最终结论' },
        ],
      },
    ];
    const out = projectOriaCoreProductMessages(messages, new Date());
    expect(out[0]?.turnSegments?.map((s) => s.kind)).toEqual(['thinking', 'tools', 'text']);
  });
});
