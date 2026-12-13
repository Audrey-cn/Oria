import { describe, expect, it } from 'vitest';
import {
  formatDiagnostic,
  scanFiles,
  scanSource,
  shouldScanPath,
} from '../../tools/verify-open-source-hygiene.mjs';

const personalHome = ['', 'Users', 'private-owner'].join('/');
const windowsHome = ['C:', 'Users', 'private-owner'].join('\\');
const fakeToken = ['ghp', '0123456789abcdefABCDEF0123456789xy'].join('_');

describe('open-source hygiene gate', () => {
  it('accepts portable paths, neutral home fixtures and token placeholders', () => {
    expect(
      scanSource(
        'tests/unit/portable.test.ts',
        [
          "const root = resolve(process.cwd(), '../rpe-harness/src');",
          "const home = '/Users/example/Desktop/report.txt';",
          "const home2 = 'C:\\\\Users\\\\test\\\\report.txt';",
          "const preview = 'C:\\\\Users\\\\Preview\\\\NewCCMock';",
          '// Windows path template: C:\\Users\\...',
          'const dynamic = `/Users/${username}/project`;',
          "const environment = 'C:\\\\Users\\\\%USERNAME%\\\\project';",
          "const apiUrl = 'https://api.example.com/v1.0/contact/users/me';",
          "const localApi = 'http://127.0.0.1:23119/api/users/0/items/top';",
          "const placeholder = 'Bearer github_pat_…';",
        ].join('\n')
      )
    ).toEqual([]);
  });

  it.each([personalHome, windowsHome, windowsHome.replaceAll('\\', '\\\\')])(
    'reports personal home literals with one-based line and column: %s',
    (home) => {
      expect(scanSource('tools/example.mjs', `// portable\r\nconst home = '${home}';`)).toEqual([
        expect.objectContaining({
          file: 'tools/example.mjs',
          line: 2,
          column: 15,
          rule: 'personal-home',
        }),
      ]);
    }
  );

  it('rejects personal home names case-insensitively and in file URLs', () => {
    expect(
      scanSource('src/example.ts', `const url = 'file:///${windowsHome.toUpperCase()}';`)
    ).toHaveLength(1);
  });

  it.each([
    ['sk-ant', 'api03-AbCdEf0123456789ZyXwVuTs'].join('-'),
    fakeToken,
    ['github_pat', '11ABCDEFG_0123456789abcdefABCDEF0123456789abcdef'].join('_'),
  ])('rejects secret-like tokens without echoing their contents: %s', (token) => {
    const diagnostics = scanSource('electron/example.ts', `const token = '${token}';`);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0].rule).toBe('secret-token');
    expect(formatDiagnostic(diagnostics[0])).toMatch(
      /^electron\/example.ts:1:16: \[secret-token\]/
    );
    expect(JSON.stringify(diagnostics)).not.toContain(token);
  });

  it('allows an inline token fixture marker only on its own unit-test line', () => {
    const marked = `const token = '${fakeToken}'; // oss-hygiene: allow-fixture`;
    expect(scanSource('tests/unit/security.test.ts', marked)).toEqual([]);
    expect(
      scanSource('tests/unit/security.test.ts', `${marked}\nconst leaked = '${fakeToken}';`)
    ).toEqual([expect.objectContaining({ line: 2, rule: 'secret-token' })]);
    expect(scanSource('src/security.ts', marked)).toHaveLength(1);
    expect(
      scanSource('tests/unit/security.test.ts', `// oss-hygiene: allow-fixture\n'${fakeToken}'`)
    ).toHaveLength(1);
    expect(
      scanSource('tests/unit/security.test.ts', `'${personalHome}'; // oss-hygiene: allow-fixture`)
    ).toHaveLength(1);
  });

  it('limits existing security fixture exceptions to the exact file and fake token', () => {
    expect(scanSource('tests/unit/redact-secrets.test.ts', `'${fakeToken}'`)).toEqual([]);
    expect(scanSource('tests/unit/unrelated.test.ts', `'${fakeToken}'`)).toHaveLength(1);
    expect(scanSource('tests/unit/redact-secrets.test.ts', `'${fakeToken}changed'`)).toHaveLength(
      1
    );
  });

  it.each(['KunAgent', 'references/Kun', 'references\\Kun'])(
    'rejects legacy references throughout active source, including comments: %s',
    (reference) => {
      expect(scanSource('src/example.ts', `// Ported from ${reference}`)).toEqual([
        expect.objectContaining({ rule: 'legacy-reference', line: 1 }),
      ]);
      expect(scanSource('electron/example.ts', reference)).toHaveLength(1);
      expect(scanSource('tests/unit/example.test.ts', reference)).toEqual([]);
      expect(scanSource('tools/example.mjs', reference)).toEqual([]);
    }
  );

  it('scans only owned source, Electron, tool and test paths', () => {
    for (const file of ['src/a.ts', 'electron/a.ts', 'tools/a.mjs', 'tests/unit/a.test.ts']) {
      expect(shouldScanPath(file)).toBe(true);
    }
    for (const file of [
      'runtime/oria-engine/src/a.py',
      'packages/agent-core/src/a.ts',
      'docs/a.md',
      'src-other/a.ts',
      '../src/a.ts',
      'src/../runtime/oria-engine/a.py',
      '/src/a.ts',
    ]) {
      expect(shouldScanPath(file)).toBe(false);
    }
    expect(shouldScanPath('electron\\modules\\a.ts')).toBe(true);
  });

  it('skips binaries and out-of-scope files and returns stable file/line ordering', () => {
    expect(
      scanFiles([
        { file: 'tools/z.mjs', source: `'${personalHome}'\n'${fakeToken}'` },
        { file: 'runtime/oria-engine/a.py', source: personalHome },
        { file: 'tests/binary.png', source: `\0${fakeToken}` },
        { file: 'src/a.ts', source: '// KunAgent' },
      ]).map(({ file, line, rule }) => ({ file, line, rule }))
    ).toEqual([
      { file: 'src/a.ts', line: 1, rule: 'legacy-reference' },
      { file: 'tools/z.mjs', line: 1, rule: 'personal-home' },
      { file: 'tools/z.mjs', line: 2, rule: 'secret-token' },
    ]);
  });
});
