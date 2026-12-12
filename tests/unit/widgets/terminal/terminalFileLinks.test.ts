import { describe, it, expect } from 'vitest';
import {
  parseFileLinkMatch,
  resolveFilePath,
} from '../../../../src/widgets/terminal/lib/terminalFileLinks';

describe('terminalFileLinks', () => {
  describe('parseFileLinkMatch', () => {
    it('parses path:line', () => {
      const match = parseFileLinkMatch('src/App.tsx:42');
      expect(match).toEqual({ path: 'src/App.tsx', line: 42, col: undefined });
    });

    it('parses path:line:col', () => {
      const match = parseFileLinkMatch('src/App.tsx:42:10');
      expect(match).toEqual({ path: 'src/App.tsx', line: 42, col: 10 });
    });

    it('parses relative paths', () => {
      const match = parseFileLinkMatch('./foo/bar.py:12');
      expect(match).toEqual({ path: './foo/bar.py', line: 12, col: undefined });
    });

    it('parses absolute paths', () => {
      const match = parseFileLinkMatch('/abs/path/file.ts:8');
      expect(match).toEqual({ path: '/abs/path/file.ts', line: 8, col: undefined });
    });

    it('parses home paths', () => {
      const match = parseFileLinkMatch('~/Documents/test.txt:5');
      expect(match).toEqual({ path: '~/Documents/test.txt', line: 5, col: undefined });
    });
  });

  describe('resolveFilePath', () => {
    it('resolves absolute paths as-is', () => {
      const resolved = resolveFilePath('/abs/path/file.txt', '/cwd', '/workspace');
      expect(resolved).toBe('/abs/path/file.txt');
    });

    it('resolves relative paths against cwd', () => {
      const resolved = resolveFilePath('src/file.ts', '/home/user/project', '/home/user/project');
      expect(resolved).toBe('/home/user/project/src/file.ts');
    });

    it('resolves ./ paths against cwd', () => {
      const resolved = resolveFilePath('./file.ts', '/home/user/project', '/home/user/project');
      expect(resolved).toBe('/home/user/project/file.ts');
    });

    it('resolves ~/ paths against workspace root', () => {
      const resolved = resolveFilePath('~/file.txt', '/cwd', '/home/user/workspace');
      expect(resolved).toBe('/home/user/file.txt');
    });

    it('collapses multiple slashes', () => {
      const resolved = resolveFilePath('src//sub//file.ts', '/home/user', undefined);
      expect(resolved).toBe('/home/user/src/sub/file.ts');
    });
  });
});
