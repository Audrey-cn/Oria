import { act, renderHook } from '@testing-library/react';
import { expect, it } from 'vitest';
import { useOriaCoreComposerDraft } from '../../src/modules/oria-shell/hooks/useOriaCoreComposerDraft';
import type { OriaCoreChatProjection } from '../../src/modules/oria-shell/model/types';

function projection(profile: string | null, storedSessionId: string) {
  return {
    activeSessionId: 'shared',
    sessions: [{ sessionId: 'shared', profile, storedSessionId }],
  } as OriaCoreChatProjection;
}

it('scopes delayed draft restores to the original profile and durable conversation', () => {
  const { result, rerender } = renderHook(useOriaCoreComposerDraft, {
    initialProps: projection(null, 'root'),
  });
  const restore = result.current[1];
  rerender(projection('work', 'root'));
  act(() => result.current[1]('private work draft'));
  act(() => restore((current) => current || 'failed submission'));
  expect(result.current[0]).toBe('private work draft');
  rerender(projection('work', 'sibling'));
  expect(result.current[0]).toBe('');
  rerender(projection(null, 'root'));
  expect(result.current[0]).toBe('failed submission');
  act(() => result.current[1](''));
  rerender(projection('work', 'root'));
  expect(result.current[0]).toBe('private work draft');
  rerender(projection(null, 'root'));
  expect(result.current[0]).toBe('');
});
