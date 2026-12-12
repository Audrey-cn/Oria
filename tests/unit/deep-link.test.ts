import { describe, expect, it, vi } from 'vitest';
import packageJson from '../../package.json';
import {
  createThreadDeepLinkController,
  DEEP_LINK_SCHEMES,
  parseNewCcThreadDeepLink,
} from '../../electron/app/deep-link';

describe('Oria thread deep links', () => {
  it('declares both runtime schemes in the packaged app', () => {
    expect(DEEP_LINK_SCHEMES).toEqual(['oria', 'newcc']);
    expect(packageJson.build.protocols.flatMap(({ schemes }) => schemes)).toEqual(
      DEEP_LINK_SCHEMES
    );
  });

  describe.each(['oria', 'newcc'])('%s scheme', (scheme) => {
    it.each([
      ['session-1', 'session-1'],
      ['%E4%BC%9A%E8%AF%9D%201', '会话 1'],
    ])('parses thread %s', (path, expected) => {
      expect(parseNewCcThreadDeepLink(`${scheme}://threads/${path}`)).toBe(expected);
    });

    it.each([
      'wrong/session-1',
      'user@threads/session-1',
      'threads/session-1?command=delete',
      'threads/session-1#latest',
      'threads/',
      'threads/../session-1',
      'threads/a/b',
      'threads/%E0%A4%A',
      `threads/${'x'.repeat(257)}`,
    ])('rejects unsafe form %s', (path) => {
      expect(parseNewCcThreadDeepLink(`${scheme}://${path}`)).toBeNull();
    });
  });

  it('delivers the latest pending intent and handles both schemes after navigation binds', () => {
    const controller = createThreadDeepLinkController();
    const navigate = vi.fn();
    controller.acceptArguments(['--flag', 'newcc://threads/first']);
    controller.acceptArguments(['--flag', 'oria://threads/second']);
    expect(controller.accept('https://threads/ignored')).toBe(false);
    controller.bind(navigate);
    controller.accept('newcc://threads/third');
    controller.accept('oria://threads/fourth');

    expect(navigate.mock.calls).toEqual([['second'], ['third'], ['fourth']]);
  });
});
