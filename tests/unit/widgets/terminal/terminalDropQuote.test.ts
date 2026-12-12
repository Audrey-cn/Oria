import { describe, it, expect } from 'vitest';
import {
  shellProgram,
  hasControlCharacter,
  quotePathForShell,
} from '../../../../src/widgets/terminal/lib/terminalDropQuote';

describe('terminalDropQuote', () => {
  describe('shellProgram', () => {
    it('extracts shell name from path', () => {
      expect(shellProgram('/bin/bash')).toBe('bash');
      expect(shellProgram('C:\\Windows\\System32\\pwsh.exe')).toBe('pwsh');
    });

    it('removes login shell prefix', () => {
      expect(shellProgram('-zsh')).toBe('zsh');
    });

    it('removes .exe extension', () => {
      expect(shellProgram('powershell.exe')).toBe('powershell');
    });
  });

  describe('hasControlCharacter', () => {
    it('detects C0 control characters', () => {
      expect(hasControlCharacter('hello\x00world')).toBe(true);
      expect(hasControlCharacter('test\x0dfile')).toBe(true);
    });

    it('detects DEL and C1 controls', () => {
      expect(hasControlCharacter('file\x7fname')).toBe(true);
      expect(hasControlCharacter('path\x9ftest')).toBe(true);
    });

    it('returns false for clean paths', () => {
      expect(hasControlCharacter('clean/path/file.txt')).toBe(false);
    });
  });

  describe('quotePathForShell', () => {
    it('quotes for bash', () => {
      expect(quotePathForShell('file with spaces.txt', 'bash')).toBe("'file with spaces.txt'");
      expect(quotePathForShell("file'with'quotes", 'bash')).toBe("'file'\\''with'\\''quotes'");
    });

    it('quotes for zsh', () => {
      expect(quotePathForShell('test file', 'zsh')).toBe("'test file'");
    });

    it('quotes for fish', () => {
      expect(quotePathForShell('file\\path', 'fish')).toBe("'file\\\\path'");
      expect(quotePathForShell("file'quote", 'fish')).toBe("'file\\'quote'");
    });

    it('quotes for PowerShell', () => {
      expect(quotePathForShell('file with spaces', 'pwsh')).toBe("'file with spaces'");
      expect(quotePathForShell("file'quote", 'powershell')).toBe("'file''quote'");
    });

    it('quotes for cmd', () => {
      const result = quotePathForShell('file with spaces', 'cmd');
      expect(result).toBe('"file with spaces"');
    });

    it('refuses paths with ! in cmd when delayed expansion might be on', () => {
      expect(quotePathForShell('file!name', 'cmd')).toBeNull();
    });

    it('returns plain paths when safe', () => {
      expect(quotePathForShell('simple.txt', 'bash')).toBe('simple.txt');
      expect(quotePathForShell('./path/to/file.sh', 'zsh')).toBe('./path/to/file.sh');
    });

    it('returns null for unknown shells with unsafe paths', () => {
      expect(quotePathForShell('file with spaces', 'unknown-shell')).toBeNull();
    });
  });
});
