import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MessageBubble } from '../../src/modules/chat-shell/components/MessageBubble';
import type { MessageSource } from '../../src/entities/session';

function renderMessage(source: MessageSource) {
  return renderToStaticMarkup(
    <MessageBubble
      language="en"
      message={{
        id: `message-${source}`,
        role: 'assistant',
        content: 'Done.',
        timestamp: new Date('2026-07-22T00:00:00.000Z'),
        source,
      }}
    />
  );
}

describe('native source signatures', () => {
  it('hides only the normal native source label', () => {
    expect(renderMessage('newcc-native')).not.toContain('Oria Native');
    expect(renderMessage('fallback')).toContain('Fallback');
    expect(renderMessage('browser-preview')).toContain('Browser preview');
  });

  it('does not start the app server during application bootstrap', () => {
    const lifecycleSource = readFileSync('electron/app/lifecycle.ts', 'utf8');

    expect(lifecycleSource).not.toMatch(/\bstartAppServer\s*\(/);
    expect(lifecycleSource).toContain('stopAppServer');
  });
});
