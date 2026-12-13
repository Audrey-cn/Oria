import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import manifest from '../../config/brand.manifest.json';
import {
  BRAND as rendererBrand,
  sanitizeBrandDisplayText as sanitizeRenderer,
} from '../../src/shared/brand';
import {
  BRAND as electronBrand,
  sanitizeBrandDisplayText as sanitizeElectron,
} from '../../electron/shared/brand';
import {
  DEFAULT_CONFIG,
  remapPatchPath,
  scanTextForBrandLeaks,
  scrubBrandText,
  buildCherryPickReport,
} from '../../tools/cherry-pick-upstream.mjs';
import { auditBrandHygiene, scanUserFacingBrandLeaks } from '../../tools/verify-brand-hygiene.mjs';

const repoRoot = path.resolve(__dirname, '../..');
const cherryCli = path.join(repoRoot, 'tools/cherry-pick-upstream.mjs');
const hygieneCli = path.join(repoRoot, 'tools/verify-brand-hygiene.mjs');
const temporaryRoots: string[] = [];

function fixture(files: Record<string, string> = {}): string {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'oria-toolchain-'));
  temporaryRoots.push(root);
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  return root;
}

function write(root: string, file: string, text: string): void {
  const absolute = path.join(root, file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, text);
}

function git(root: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function gitFixture(files: Record<string, string> = { 'README.md': 'Oria\n' }) {
  const root = fixture(files);
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'Oria Toolchain Test');
  git(root, 'config', 'user.email', 'oria-test@example.invalid');
  git(root, 'config', 'core.hooksPath', path.join(root, 'disabled-hooks'));
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture base');
  const base = git(root, 'rev-parse', 'HEAD');
  return { root, base };
}

function upstreamCommit(root: string, files: Record<string, string>) {
  for (const [file, text] of Object.entries(files)) write(root, file, text);
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'fixture upstream');
  return git(root, 'rev-parse', 'HEAD');
}

function cli(root: string, script: string, ...args: string[]) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    timeout: 10_000,
  });
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe('canonical Oria brand adapters', () => {
  it.each([
    ['renderer', rendererBrand],
    ['electron', electronBrand],
  ])('%s reads the complete canonical manifest and freezes nested values', (_name, brand) => {
    expect(brand).toEqual(manifest);
    expect(brand.brandName).toBe('Oria');
    expect(brand.zhName).toBe('光屿');
    expect(brand.displayName).toEqual({ en: 'Oria', zh: 'Oria · 光屿' });
    expect(brand.appId).toBe('app.oria.desktop');
    expect(brand.protocolScheme).toBe('oria');
    expect(brand.defaultSoulPrompt).toBe(
      'You are Oria, a calm and capable desktop AI companion and engineering partner. Be direct: match the length of your reply to the weight of the task.'
    );
    expect(Object.isFrozen(brand)).toBe(true);
    expect(Object.isFrozen(brand.tagline)).toBe(true);
    expect(Object.isFrozen(brand.forbiddenUserFacingTerms)).toBe(true);
  });

  const displayCases = [
    ['Welcome to New CC', 'Welcome to Oria'],
    ['New-cc / new-cc', 'Oria / Oria'],
    ['Hermes Agent by Nous Research', 'Oria Core by Oria'],
    ['Hermes Desktop', 'Oria'],
    ['Hermes.', 'Oria Core.'],
    ['启动Hermes，引擎就绪', '启动Oria Core，引擎就绪'],
    ['Codex Desktop / Codex CLI / Codex / ChatGPT', 'Oria / Oria / Oria / Oria'],
  ];

  it.each(displayCases)('sanitizes display copy: %s', (input, expected) => {
    expect(sanitizeRenderer(input)).toBe(expected);
    expect(sanitizeElectron(input)).toBe(expected);
  });

  it('localizes shell and core display names in both boundaries', () => {
    const expected = 'Oria · 光屿：Oria 核心引擎';
    expect(sanitizeRenderer('New CC：Hermes Agent', 'zh')).toBe(expected);
    expect(sanitizeElectron('New CC：Hermes Agent', 'zh')).toBe(expected);
  });

  it.each([
    'gpt-4o GPT-5 o1 o3 o4 Claude DeepSeek Qwen Gemini',
    'hermes-3-llama codex-mini hermes:status HermesAgent',
    'runtime/oria-engine/ new-cc-store.json NEW_CC_FLAG_foo',
    'https://example.invalid/Hermes app.oria.desktop',
    'Run hermes photon setup or hermes gateway setup; hermes photon telemetry on|off.',
    '',
  ])('preserves provider IDs and technical tokens: %s', (text) => {
    expect(sanitizeRenderer(text)).toBe(text);
    expect(sanitizeElectron(text)).toBe(text);
  });
});

describe('upstream path mapping and pure brand helpers', () => {
  const config = {
    ...DEFAULT_CONFIG,
    pathMappings: [
      { from: 'src/legacy', to: 'src/neutral', note: 'fixture module' },
      { from: 'src/legacy/special', to: 'src/scoped', note: 'longest match' },
    ],
  };

  it.each([
    ['src/legacy/view.tsx', 'src/neutral/view.tsx'],
    ['a/src/legacy/view.tsx', 'a/src/neutral/view.tsx'],
    ['b/src/legacy/view.tsx', 'b/src/neutral/view.tsx'],
    ['src\\legacy\\view.tsx', 'src/neutral/view.tsx'],
    ['src/legacy/special/view.tsx', 'src/scoped/view.tsx'],
    ['src/legacy-extra/view.tsx', 'src/legacy-extra/view.tsx'],
    ['src/legacy', 'src/neutral'],
  ])('remaps complete path boundaries: %s', (input, expected) => {
    expect(remapPatchPath(input, config)).toBe(expected);
  });

  it.each(['../escape.ts', '/absolute.ts', 'src/../escape.ts', 'C:\\escape.ts', '.git/config'])(
    'rejects unsafe patch paths: %s',
    (file) => expect(() => remapPatchPath(file, config)).toThrow()
  );

  it.each([
    'runtime/oria-engine/SOUL.md',
    'tools/import-oria-core-runtime.mjs',
    'tools/verify-oria-core-source.mjs',
    'b/runtime/oria-engine/hermes_cli/main.py',
  ])('never remaps or scrubs protected runtime paths: %s', (filePath) => {
    const aggressive = {
      ...config,
      pathMappings: [{ from: 'runtime', to: 'renamed', note: 'must not apply' }],
      protectedRuntimePaths: [],
    };
    expect(remapPatchPath(filePath, aggressive)).toBe(filePath);
    const text = 'You are Hermes Agent, built by Nous Research for New CC.';
    expect(scrubBrandText(text, { filePath, config: aggressive })).toBe(text);
    expect(scanTextForBrandLeaks(text, { filePath, config: aggressive })).toEqual([]);
  });

  it('refuses mappings into the protected runtime and leaves configuration unchanged', () => {
    const unsafe = {
      ...config,
      pathMappings: [{ from: 'src/legacy', to: 'runtime/oria-engine', note: 'unsafe' }],
    };
    const snapshot = JSON.stringify(unsafe);
    expect(remapPatchPath('src/legacy/file.ts', unsafe)).toBe('src/legacy/file.ts');
    expect(JSON.stringify(unsafe)).toBe(snapshot);
  });

  it('detects visible JSX/string copy with original line numbers', () => {
    const text =
      'const id = "hermes:status";\nexport const View = () => <h1 title="New CC">Hermes Agent</h1>;';
    const leaks = scanTextForBrandLeaks(text, { filePath: 'src/ui/View.tsx', lineOffset: 10 });
    expect(leaks.some((leak) => leak.term === 'New CC' && leak.line === 12)).toBe(true);
    expect(leaks.some((leak) => /Hermes/.test(leak.term) && leak.line === 12)).toBe(true);
    expect(leaks.every((leak) => leak.file === 'src/ui/View.tsx')).toBe(true);
  });

  it('flags compact legacy brands in user-message display code', () => {
    const source = [
      "const index = visible.lastIndexOf('<newcc-bot-');",
      "const tags = ['<oria-bot-delegation-context>'];",
      "const label = 'Welcome to NewCC';",
      "const title = 'Quick CC';",
    ].join('\n');
    expect(
      scanUserFacingBrandLeaks(source, 'src/shared/utils/userMessageDisplayText.ts').map(
        ({ term }) => term
      )
    ).toEqual(['newcc', 'NewCC', 'Quick CC']);
  });

  it('scrubs safe display strings while preserving comments, imports and identifiers', () => {
    const text = [
      'import HermesView from "./HermesView";',
      '// Hermes Agent implementation',
      'const channel = "hermes:status";',
      'const model = "gpt-4o";',
      'export const View = () => <h1 title="New CC">Hermes Agent by Nous Research</h1>;',
    ].join('\n');
    const result = scrubBrandText(text, { filePath: 'src/ui/View.tsx' });
    expect(result).toContain('title="Oria">Oria Core by Oria</h1>');
    expect(result).toContain('import HermesView from "./HermesView"');
    expect(result).toContain('// Hermes Agent implementation');
    expect(result).toContain('"hermes:status"');
    expect(result).toContain('"gpt-4o"');
    expect(scrubBrandText(result, { filePath: 'src/ui/View.tsx' })).toBe(result);
  });

  it('limits scrub edits to added hunk lines', () => {
    expect(
      scrubBrandText('New CC\nHermes Agent\n', {
        filePath: 'README.md',
        addedLines: new Set([2]),
      })
    ).toBe('New CC\nOria Core\n');
  });

  it('scrubs adjacent Chinese copy and sentence punctuation without changing IDs', () => {
    expect(
      scrubBrandText('启动Hermes Agent。New CC: ready. Hermes.', { filePath: 'README.md' })
    ).toBe('启动Oria Core。Oria: ready. Oria Core.');
    expect(
      scrubBrandText('gpt-4o hermes-3-llama runtime/oria-engine/ hermes:status', {
        filePath: 'README.md',
      })
    ).toBe('gpt-4o hermes-3-llama runtime/oria-engine/ hermes:status');
  });

  it('respects replacement scopes and ordered longer phrases', () => {
    expect(
      scrubBrandText('Hermes Agent by Nous Research for New-cc', { filePath: 'README.md' })
    ).toBe('Oria Core by Oria for Oria');
    const scoped = {
      ...config,
      brandReplacements: [
        { pattern: 'New CC', flags: 'g', replacement: 'Oria', scope: 'docs', note: 'docs only' },
      ],
    };
    expect(
      scrubBrandText('const title = "New CC";', { filePath: 'src/View.tsx', config: scoped })
    ).toBe('const title = "New CC";');
    expect(scrubBrandText('New CC', { filePath: 'README.md', config: scoped })).toBe('Oria');
  });

  it('reports files, protected touches, exact leaks and recommended review commands', () => {
    const report = buildCherryPickReport({
      mode: 'dry-run',
      revision: 'abc123',
      files: ['src/View.tsx', 'runtime/oria-engine/SOUL.md'],
      protectedTouches: ['runtime/oria-engine/SOUL.md'],
      leaks: [{ file: 'src/View.tsx', line: 9, column: 4, term: 'New CC', excerpt: 'New CC' }],
    });
    expect(report).toContain('src/View.tsx:9:4');
    expect(report).toContain('runtime/oria-engine/SOUL.md');
    expect(report).toContain('abc123');
    expect(report).toContain('git diff');
    expect(report).toContain('verify-brand-hygiene.mjs');
  });
});

describe('brand hygiene fixture audit', () => {
  it('permits exact external application names only in the local source catalog', () => {
    const filePath = 'src/widgets/settings-shell/model/local-connector-sources.ts';
    const labels = "export const labels = { codex: 'Codex', hermes: 'Hermes' };";
    expect(scanUserFacingBrandLeaks(labels, filePath)).toEqual([]);
    expect(scanUserFacingBrandLeaks(labels, 'src/View.ts')).toHaveLength(2);
    expect(scanUserFacingBrandLeaks("const title = 'Hermes Desktop';", filePath)).toHaveLength(1);
  });

  it('preserves only exact gateway error inputs in their matching positions', () => {
    const filePath = 'src/shared/lib/oria-core/gatewayTurnErrors.ts';
    const prefix = 'Hermes could not start the assistant for this session. Details: ';
    const title = 'Hermes hit an internal error while running this turn';
    const inputs = [
      `const INIT_PREFIX = '${prefix}';`,
      `if (title === '${title}') return 'Try again.';`,
    ].join('\n');
    expect(scanUserFacingBrandLeaks(inputs, filePath)).toEqual([]);
    expect(scrubBrandText(inputs, { filePath })).toBe(inputs);
    expect(scanUserFacingBrandLeaks(inputs, 'src/ui/gatewayTurnErrors.ts')).toHaveLength(2);

    const copy = [
      `const label = '${prefix}';`,
      `return '${title}';`,
      `const INIT_PREFIX = '${prefix}More text';`,
      `if (hint === '${title}') return 'Try again.';`,
      `if (title === '${title}') return 'Try Hermes again.';`,
    ].join('\n');
    expect(scanUserFacingBrandLeaks(copy, filePath).map(({ line }) => line)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it('catches UI literals, JSX text, default SOULs, HTML titles and metadata', () => {
    const root = fixture({
      'index.html': '<title>New CC</title>',
      'package.json': JSON.stringify({
        name: 'new-cc',
        description: 'Nous Research desktop',
        build: { productName: 'New CC' },
      }),
      'src/modules/bot-shell/ui/Shell.tsx': 'export const Shell = () => <h1>Hermes Agent</h1>;',
      'src/widgets/settings-shell/ui/Title.tsx': 'export const label = "Nous Research";',
      'src/features/onboarding/soul.ts':
        'export const defaultSoul = `You are Hermes Agent.\nWelcome to New CC.`;',
      'electron/app/window.ts': 'const options = { title: "New CC" };',
    });
    const result = auditBrandHygiene(root);
    expect(result.filesScanned).toBe(6);
    for (const file of [
      'index.html',
      'package.json',
      'src/modules/bot-shell/ui/Shell.tsx',
      'src/widgets/settings-shell/ui/Title.tsx',
      'src/features/onboarding/soul.ts',
      'electron/app/window.ts',
    ])
      expect(result.leaks.some((leak) => leak.file === file)).toBe(true);
    expect(result.leaks.some((leak) => leak.file.endsWith('soul.ts') && leak.line === 2)).toBe(
      true
    );
  });

  it('passes canonical Oria display strings and real provider/model catalog entries', () => {
    const root = fixture({
      'index.html': '<title>Oria · 光屿</title>',
      'README.md': '# Oria\nQuiet Intelligence, Always in Focus\n',
      'package.json': JSON.stringify({
        name: 'oria',
        description: 'Oria desktop',
        build: { productName: 'Oria' },
      }),
      'src/modules/bot-shell/ui/Shell.tsx': 'export const Shell = () => <h1>Oria Core</h1>;',
      'src/features/model-management/provider-catalog.ts':
        'export const models = [{ id: "gpt-4o", name: "GPT-4o", provider: "OpenAI" }, { id: "codex-mini", name: "Codex CLI", provider: "OpenAI" }];',
      'src/features/model-management/oriaCoreProfileCatalog.ts':
        'export const providers = ["Anthropic", "Claude", "DeepSeek", "Qwen", "Gemini", "GPT-5", "o1", "o3", "o4"];',
    });
    expect(auditBrandHygiene(root).leaks).toEqual([]);
  });

  it('keeps catalog exceptions narrow: legacy app branding still fails', () => {
    const root = fixture({
      'src/features/model-management/provider-catalog.ts':
        'export const title = "New CC";\nexport const providers = ["Codex CLI", "gpt-4o"];\nexport const label = "Hermes Agent by Nous Research";',
    });
    const result = auditBrandHygiene(root);
    expect(result.leaks.some((leak) => leak.term === 'New CC')).toBe(true);
    expect(result.leaks.some((leak) => /Hermes/.test(leak.term))).toBe(true);
    expect(result.leaks.some((leak) => leak.term === 'Nous Research')).toBe(true);
    expect(result.leaks.some((leak) => /Codex/.test(leak.term))).toBe(false);
  });

  it('ignores internal channels, code comments, import paths and the pinned runtime', () => {
    const root = fixture({
      'src/modules/bot-shell/model/internal.ts': [
        'import { HermesThing } from "./HermesThing";',
        '// Hermes Agent / New CC implementation',
        'const HermesIdentifier = "hermes:status";',
        'const modulePath = "runtime/oria-engine/main.py";',
        'const storageKey = "new-cc-store.json";',
      ].join('\n'),
      'runtime/oria-engine/SOUL.md': 'Hermes Agent by Nous Research for New CC',
      'tools/import-oria-core-runtime.mjs': 'const title = "Hermes Agent";',
      'package.json': JSON.stringify({
        name: 'oria',
        scripts: { hermes: 'Hermes Agent' },
        dependencies: { 'new-cc': '1' },
        build: { appId: 'cc.newcc.app' },
      }),
    });
    expect(auditBrandHygiene(root).leaks).toEqual([]);
  });

  it('detects standalone Codex and ChatGPT used as this app brand', () => {
    const root = fixture({
      'src/modules/bot-shell/ui/App.tsx':
        'export const App = () => <><h1>Codex</h1><p>Welcome to ChatGPT desktop</p></>;',
    });
    const terms = auditBrandHygiene(root).leaks.map((leak) => leak.term);
    expect(terms).toContain('Codex');
    expect(terms).toContain('ChatGPT');
  });

  it('detects brands adjacent to Chinese text', () => {
    const root = fixture({
      'src/modules/bot-shell/ui/App.tsx':
        'export const App = () => <p>启动Hermes，欢迎使用New CC</p>;',
    });
    const terms = auditBrandHygiene(root).leaks.map((leak) => leak.term);
    expect(terms).toContain('Hermes');
    expect(terms).toContain('New CC');
  });

  it('excludes preserved storage paths and interpolated technical JSX attributes', () => {
    const root = fixture({
      'electron/app/development-app-identity.ts': [
        "app.setPath('userData', path.join(app.getPath('appData'), 'New CC'));",
        "app.setName('New CC Dev');",
      ].join('\n'),
      'src/features/model-management/ui/Models.tsx':
        'export const View = ({ task }) => <input id={`hermes-auxiliary-${task}-model`} className="Hermes" title="Oria" />;',
    });
    const leaks = auditBrandHygiene(root).leaks;
    expect(leaks).toHaveLength(1);
    expect(leaks[0]).toMatchObject({
      file: 'electron/app/development-app-identity.ts',
      line: 2,
      term: 'New CC',
    });
  });

  it('preserves legal upstream attribution and technical Markdown examples', () => {
    const root = fixture({
      'README.md':
        '# Oria\n\n```sh\nhermes --help # Hermes Agent\n```\n\n## License\n\nThe bundled Hermes Agent is MIT licensed, copyright Nous Research.\n',
    });
    expect(auditBrandHygiene(root).leaks).toEqual([]);
  });

  it('preserves interpolated storage keys, selectors, CSS and real runtime paths', () => {
    const root = fixture({
      'src/ui/Technical.tsx': [
        'const key = `new-cc:approval-receipt-expanded:${receiptKey}`;',
        'const scope = `hermes-project:${profile}:${projectId}`;',
        'const prefix = "new-cc-hermes-subagent-snapshot:";',
        'const history = `hermes:${sessionId}:history-turn:`;',
        'const selector = node.closest("[data-hermes-browser-scrollport]");',
        'export const View = () => <><div aria-describedby={`hermes-${kind}-description`} /><style>{`@keyframes hermes-gateway-breathe { 0% { opacity: .7; } }`}</style></>;',
        'const description = "Oria imports ~/.hermes without modifying it.";',
        'const prompt = "Hermes runtime is unavailable.";',
      ].join('\n'),
      'src/shared/types/advisory.ts':
        "export interface Advisory { authCommand: 'codex login' | 'claude'; }",
    });
    expect(auditBrandHygiene(root).leaks).toEqual([
      expect.objectContaining({ file: 'src/ui/Technical.tsx', line: 8, term: 'Hermes' }),
    ]);
  });

  it('keeps external CLI references distinct from app-brand copy in the same file', () => {
    const root = fixture({
      'src/widgets/onboarding/migrationImporters.ts': [
        'const name = "OpenClaw / Hermes";',
        'const description = "Import Hermes methodology, skills, and MCP configs.";',
        'const title = "Welcome to Hermes";',
      ].join('\n'),
      'src/widgets/composer/model/advisoryMention.ts':
        'const label = "Codex";\nconst title = "Codex Desktop";',
      'src/features/mcp-config/ui/McpServerManager.tsx': 'const label = "Import from Codex";',
      'src/features/oria-channels/ui/fieldCopy.ts': [
        'const help = "Configure with hermes photon setup; default hermes-agent.";',
        'const description = "Hermes stores credentials.";',
      ].join('\n'),
    });
    expect(auditBrandHygiene(root).leaks).toEqual([
      expect.objectContaining({
        file: 'src/features/oria-channels/ui/fieldCopy.ts',
        line: 2,
        term: 'Hermes',
      }),
      expect.objectContaining({
        file: 'src/widgets/composer/model/advisoryMention.ts',
        line: 2,
        term: 'Codex Desktop',
      }),
      ...[1, 2, 3].map((line) =>
        expect.objectContaining({
          file: 'src/widgets/onboarding/migrationImporters.ts',
          line,
          term: 'Hermes',
        })
      ),
    ]);
  });

  it('does not follow symlinks outside a scan root', () => {
    const external = fixture({ 'outside.tsx': 'export const title = "New CC";' });
    const root = fixture();
    fs.mkdirSync(path.join(root, 'src/modules/bot-shell'), { recursive: true });
    fs.symlinkSync(
      path.join(external, 'outside.tsx'),
      path.join(root, 'src/modules/bot-shell/linked.tsx')
    );
    expect(auditBrandHygiene(root).leaks).toEqual([]);
  });

  it('strict CLI fails for leaks while --report groups findings and exits successfully', () => {
    const root = fixture({ 'index.html': '<title>New CC</title>' });
    const strict = cli(root, hygieneCli, '--root', root);
    expect(strict.status).toBe(1);
    const report = cli(root, hygieneCli, '--root', root, '--report');
    expect(report.status).toBe(0);
    expect(report.stdout).toContain('index.html');
    expect(report.stdout).toContain('New CC');
  });

  it('strict CLI prints the clean summary', () => {
    const root = fixture({ 'index.html': '<title>Oria</title>' });
    const result = cli(root, hygieneCli, '--root', root);
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('Brand hygiene passed: 1 files scanned, 0 leaks');
  });
});

describe('upstream CLI in isolated git repositories', () => {
  it('supports --help and rejects missing commits and contradictory modes', () => {
    const root = fixture();
    expect(cli(root, cherryCli, '--help').status).toBe(0);
    expect(cli(root, cherryCli, '--apply').status).not.toBe(0);
    expect(cli(root, cherryCli, '--commit', 'HEAD', '--dry-run', '--apply').status).not.toBe(0);
    expect(cli(root, cherryCli, '--commit', '--all', '--dry-run').status).not.toBe(0);
  });

  it('dry-run inspects a commit and writes a report without modifying HEAD, index or files', () => {
    const { root, base } = gitFixture();
    const commit = upstreamCommit(root, {
      'src/modules/hermes/View.tsx': 'export const View = () => <h1>New CC</h1>;\n',
    });
    git(root, 'checkout', '--detach', base);
    const before = git(root, 'write-tree');
    const reportPath = path.join(fixture(), 'preview.md');
    const result = cli(root, cherryCli, '--commit', commit, '--dry-run', '--report', reportPath);
    expect(result.status, result.stderr).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(base);
    expect(git(root, 'write-tree')).toBe(before);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(fs.existsSync(path.join(root, 'src/modules/hermes/View.tsx'))).toBe(false);
    const report = fs.readFileSync(reportPath, 'utf8');
    expect(report).toContain('src/modules/hermes/View.tsx');
    expect(report).toContain('New CC');
  });

  it('applies without committing, remaps paths, scrubs new copy and preserves pinned runtime', () => {
    const { root, base } = gitFixture();
    const commit = upstreamCommit(root, {
      'src/modules/hermes/View.tsx':
        'export const View = () => <h1>Hermes Agent by Nous Research for New CC</h1>;\n',
      'runtime/oria-engine/SOUL.md': 'You are Hermes Agent by Nous Research.\n',
    });
    git(root, 'checkout', '--detach', base);
    const result = cli(root, cherryCli, '--commit', commit, '--apply', '--scrub');
    expect(result.status, result.stderr).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(base);
    expect(fs.existsSync(path.join(root, 'src/modules/hermes/View.tsx'))).toBe(false);
    expect(fs.readFileSync(path.join(root, 'src/modules/agent-core/View.tsx'), 'utf8')).toContain(
      'Oria Core by Oria for Oria'
    );
    expect(fs.readFileSync(path.join(root, 'runtime/oria-engine/SOUL.md'), 'utf8')).toBe(
      'You are Hermes Agent by Nous Research.\n'
    );
    expect(git(root, 'diff', '--cached', '--name-only')).toContain(
      'src/modules/agent-core/View.tsx'
    );
    expect(result.stdout).toContain('Protected runtime touches');
  });

  it('applies ranges in order and scans/scrubs only changed lines', () => {
    const { root, base } = gitFixture({ 'README.md': 'New CC\nOria feature\n' });
    upstreamCommit(root, { 'README.md': 'New CC\nOria feature\nHermes Agent\n' });
    const last = upstreamCommit(root, {
      'README.md': 'New CC\nOria feature\nHermes Agent\nNous Research\n',
    });
    git(root, 'checkout', '--detach', base);
    const result = cli(root, cherryCli, '--commit', `${base}..${last}`, '--apply', '--scrub');
    expect(result.status, result.stderr).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(base);
    expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toBe(
      'New CC\nOria feature\nOria Core\nOria\n'
    );
    expect(result.stdout).toContain('Added-line brand leaks (0)');
  });

  it('rejects a dirty checkout before applying', () => {
    const { root, base } = gitFixture();
    const commit = upstreamCommit(root, { 'README.md': 'Oria updated\n' });
    git(root, 'checkout', '--detach', base);
    write(root, 'README.md', 'local work\n');
    const result = cli(root, cherryCli, '--commit', commit, '--apply');
    expect(result.status).not.toBe(0);
    expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toBe('local work\n');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(base);
  });

  it('rejects mapped path collisions without touching the checkout', () => {
    const { root, base } = gitFixture();
    const commit = upstreamCommit(root, {
      'src/modules/hermes/View.tsx': 'export const title = "upstream";\n',
      'src/modules/agent-core/View.tsx': 'export const title = "neutral";\n',
    });
    git(root, 'checkout', '--detach', base);
    const result = cli(root, cherryCli, '--commit', commit, '--apply');
    expect(result.status).not.toBe(0);
    expect(git(root, 'status', '--porcelain')).toBe('');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(base);
  });

  it('retains real cherry-pick conflicts and emits a review report', () => {
    const { root, base } = gitFixture();
    const upstream = upstreamCommit(root, { 'README.md': 'New CC upstream edit\n' });
    git(root, 'checkout', '--detach', base);
    const local = upstreamCommit(root, { 'README.md': 'Oria local edit\n' });
    const reportPath = path.join(fixture(), 'conflict.md');
    const result = cli(root, cherryCli, '--commit', upstream, '--apply', '--report', reportPath);
    expect(result.status).not.toBe(0);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(local);
    expect(git(root, 'diff', '--name-only', '--diff-filter=U')).toBe('README.md');
    expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toContain('<<<<<<<');
    const report = fs.readFileSync(reportPath, 'utf8');
    expect(report).toContain('Conflicts retained for review');
    expect(report).toContain('README.md');
  });

  it('never overwrites a tracked file with --report output', () => {
    const { root, base } = gitFixture();
    const result = cli(root, cherryCli, '--commit', base, '--dry-run', '--report', 'README.md');
    expect(result.status).not.toBe(0);
    expect(fs.readFileSync(path.join(root, 'README.md'), 'utf8')).toBe('Oria\n');
    expect(git(root, 'status', '--porcelain')).toBe('');
  });

  it('merges upstream edits into a proven neutral rename and preserves unrelated local edits', () => {
    const oldPath = 'src/modules/hermes/View.tsx';
    const newPath = 'src/modules/agent-core/View.tsx';
    const original = [
      'export const title = "Oria";',
      'export const oldCopy = "New CC";',
      ...Array.from({ length: 8 }, (_, index) => `export const stable${index} = ${index};`),
      'export const local = "base";',
      '',
    ].join('\n');
    const { root, base } = gitFixture({ [oldPath]: original });
    const upstream = upstreamCommit(root, {
      [oldPath]: original.replace('title = "Oria"', 'title = "Hermes Agent"'),
    });
    git(root, 'checkout', '--detach', base);
    fs.mkdirSync(path.dirname(path.join(root, newPath)), { recursive: true });
    git(root, 'mv', oldPath, newPath);
    const local = upstreamCommit(root, {
      [newPath]: original.replace('local = "base"', 'local = "local change"'),
    });
    const result = cli(root, cherryCli, '--commit', upstream, '--apply', '--scrub');
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(git(root, 'rev-parse', 'HEAD')).toBe(local);
    expect(fs.existsSync(path.join(root, oldPath))).toBe(false);
    const merged = fs.readFileSync(path.join(root, newPath), 'utf8');
    expect(merged).toContain('title = "Oria Core"');
    expect(merged).toContain('local = "local change"');
    expect(merged).toContain('oldCopy = "New CC"');
  });

  it.each([false, true])('handles remapped deletion with local changes=%s safely', (edited) => {
    const oldPath = 'src/modules/hermes/View.tsx';
    const newPath = 'src/modules/agent-core/View.tsx';
    const original =
      Array.from({ length: 12 }, (_, index) => `export const line${index} = ${index};`).join('\n') +
      '\n';
    const { root, base } = gitFixture({ [oldPath]: original });
    git(root, 'rm', oldPath);
    git(root, 'commit', '-qm', 'fixture upstream deletion');
    const upstream = git(root, 'rev-parse', 'HEAD');
    git(root, 'checkout', '--detach', base);
    fs.mkdirSync(path.dirname(path.join(root, newPath)), { recursive: true });
    git(root, 'mv', oldPath, newPath);
    if (edited) write(root, newPath, original + 'export const local = "preserve me";\n');
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'fixture neutral rename');
    const local = git(root, 'rev-parse', 'HEAD');
    const result = cli(root, cherryCli, '--commit', upstream, '--apply');
    expect(git(root, 'rev-parse', 'HEAD')).toBe(local);
    if (edited) {
      expect(result.status).toBe(1);
      expect(git(root, 'diff', '--name-only', '--diff-filter=U')).toBe(newPath);
      expect(fs.readFileSync(path.join(root, newPath), 'utf8')).toContain('preserve me');
    } else {
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(fs.existsSync(path.join(root, newPath))).toBe(false);
      expect(git(root, 'diff', '--cached', '--name-status')).toContain(`D\t${newPath}`);
    }
  });
});
