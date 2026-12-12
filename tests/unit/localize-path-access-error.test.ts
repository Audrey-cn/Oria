import { describe, expect, it } from 'vitest';
import { localizePathAccessError } from '../../src/shared/ui/ArtifactQuickLook';

describe('localizePathAccessError', () => {
  it('localizes blocked / missing / open-failed to Chinese', () => {
    expect(localizePathAccessError('zh', { ok: false, code: 'outside-workspace' }, 'open')).toBe(
      '该文件不在本会话的工作区或产物中，已拦截'
    );
    expect(localizePathAccessError('zh', { ok: false, code: 'missing' }, 'open')).toBe(
      '文件不存在或已被移动'
    );
    expect(
      localizePathAccessError(
        'zh',
        { ok: false, code: 'open-failed', error: 'Permission denied' },
        'open'
      )
    ).toBe('无法用默认应用打开：Permission denied');
  });

  it('keeps English fallbacks', () => {
    expect(localizePathAccessError('en', { ok: false, code: 'outside-workspace' }, 'open')).toMatch(
      /outside the session workspace/i
    );
  });
});
