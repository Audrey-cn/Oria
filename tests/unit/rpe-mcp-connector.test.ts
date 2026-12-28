import { existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { closeRpeClient, removeRpeWorkspace } from './helpers/rpe-mcp-cleanup';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  assertRpeMcpToolBoundary,
  buildRpeMcpServerConfig,
  RPE_MCP_FORBIDDEN_MODEL_TOOLS,
  RPE_MCP_SAFE_TOOLS,
} from '../../electron/modules/rpe-workflow/mcp-connector';

const safeTools = ['rpe_capabilities', 'rpe_start', 'rpe_show', 'rpe_reconcile'];
const privilegedTools = ['confirm', 'execute', 'cancel', 'handoff'];
const inputs = {
  dbPath: path.join(tmpdir(), 'oria rpe', 'host.sqlite'),
  workspaceRoot: path.join(tmpdir(), '项目 workspace'),
  owner: 'window-1',
  sessionId: 'session-1',
  pythonPath: path.join(tmpdir(), 'trusted python'),
};

afterEach(() => vi.unstubAllEnvs());

describe('RPE MCP launch config', () => {
  it('binds the trusted host identity and allowlists the Python environment', async () => {
    vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', undefined);
    vi.stubEnv('PATH', '/usr/bin:/bin');
    vi.stubEnv('LANG', 'en_US.UTF-8');
    for (const key of [
      'OPENAI_API_KEY',
      'ANTHROPIC_API_KEY',
      'GEMINI_API_KEY',
      'AWS_SECRET_ACCESS_KEY',
      'PYTHONPATH',
      'PYTHONUTF8',
      'PYTHONIOENCODING',
      'PYTHONSTARTUP',
      'VIRTUAL_ENV',
      'DYLD_INSERT_LIBRARIES',
      'LD_PRELOAD',
      'RPE_MCP_OWNER',
      'RPE_MCP_SESSION_ID',
      'RPE_MCP_WORKSPACE',
    ]) {
      vi.stubEnv(key, 'must-not-inherit');
    }

    const config = await buildRpeMcpServerConfig(inputs);
    expect(config).toMatchObject({
      key: { sourceKind: 'connector', sourceId: 'oria-rpe-harness' },
      trustedBuiltin: true,
      type: 'stdio',
      command: inputs.pythonPath,
      args: [
        '-I',
        '-B',
        '-X',
        'utf8',
        '-m',
        'rpe_harness',
        'mcp',
        '--db',
        inputs.dbPath,
        '--owner',
        inputs.owner,
        '--session-id',
        inputs.sessionId,
        '--workspace',
        inputs.workspaceRoot,
      ],
      env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', PYTHONDONTWRITEBYTECODE: '1' },
    });
    expect(Object.keys(config.env).sort()).toEqual(
      ['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_CTYPE']
        .filter((key) => process.env[key])
        .concat('PYTHONDONTWRITEBYTECODE')
        .sort()
    );
  });

  describe.each(['dbPath', 'workspaceRoot', 'sourceRoot', 'pythonPath'] as const)('%s', (field) => {
    it.each([
      ['', 'empty'],
      ['relative/path', 'relative'],
      ...['\0', '\r', '\n', '\t', '\x7f', '\u0085'].map((char) => [
        path.join(tmpdir(), `bad${char}path`),
        `control character U+${char.codePointAt(0)?.toString(16)}`,
      ]),
    ])('rejects %j (%s)', async (value) => {
      await expect(buildRpeMcpServerConfig({ ...inputs, [field]: value })).rejects.toThrow(field);
    });
  });

  it('validates overrides from the environment and defaults to python3', async () => {
    const { pythonPath: _, ...defaultInputs } = inputs;
    vi.stubEnv('NEW_CC_RPE_PYTHON', 'relative/python');
    vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', undefined);
    await expect(buildRpeMcpServerConfig(defaultInputs)).rejects.toThrow('pythonPath');
    vi.stubEnv('NEW_CC_RPE_PYTHON', undefined);
    expect((await buildRpeMcpServerConfig(defaultInputs)).command).toBe('python3');
    vi.stubEnv('NEW_CC_RPE_SOURCE_ROOT', 'relative/src');
    await expect(buildRpeMcpServerConfig(defaultInputs)).rejects.toThrow('sourceRoot');
  });

  it.each(['owner', 'sessionId'] as const)('rejects invalid %s identities', async (field) => {
    for (const value of ['', ' padded ', '--workspace', 'line\nbreak']) {
      await expect(buildRpeMcpServerConfig({ ...inputs, [field]: value })).rejects.toThrow(field);
    }
  });
});

describe('RPE MCP discovery boundary', () => {
  it('accepts the four model-safe tools', () => {
    expect(RPE_MCP_SAFE_TOOLS).toEqual(safeTools);
    expect(RPE_MCP_FORBIDDEN_MODEL_TOOLS).toEqual(privilegedTools);
    expect(() => assertRpeMcpToolBoundary(safeTools)).not.toThrow();
  });

  it.each(privilegedTools)('rejects %s in bare, prefixed, or task form', (name) => {
    for (const tool of [name, `rpe_${name}`, `rpe_${name}_task`]) {
      expect(() => assertRpeMcpToolBoundary([...safeTools, tool])).toThrow(/boundary/i);
    }
  });

  it('rejects an unknown tool', () => {
    expect(() => assertRpeMcpToolBoundary([...safeTools, 'rpe_custom'])).toThrow(/boundary/i);
  });
});

const siblingRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../rpe-harness'
);
const sourceRoot = path.join(siblingRoot, 'src');
const siblingPython = path.join(
  siblingRoot,
  '.venv',
  ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'])
);

it.skipIf(!existsSync(path.join(sourceRoot, 'rpe_harness', 'mcp_server.py')))(
  'initializes the sibling RPE server over stdio and lists exactly four safe tools',
  async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'oria-rpe-mcp-smoke-'));
    const client = new Client({ name: 'oria-rpe-mcp-smoke', version: '1.0.0' });
    try {
      const pythonPath =
        process.env.NEW_CC_RPE_PYTHON ?? (existsSync(siblingPython) ? siblingPython : undefined);
      const config = await buildRpeMcpServerConfig({
        ...inputs,
        dbPath: path.join(directory, 'host.sqlite'),
        workspaceRoot: directory,
        pythonPath,
        sourceRoot,
      });
      const transport = new StdioClientTransport({ ...config, stderr: 'pipe' });
      let stderr = '';
      transport.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-4096);
      });
      try {
        await client.connect(transport, { timeout: 5000 });
        expect(client.getServerVersion()?.name).toBe('rpe-harness');
        expect(client.getServerCapabilities()?.tools).toBeDefined();
        const { tools, nextCursor } = await client.listTools(undefined, { timeout: 5000 });
        expect(nextCursor).toBeUndefined();
        const names = tools.map(({ name }) => name);
        assertRpeMcpToolBoundary(names);
        expect(names.map((name) => name.replace(/_task$/, '')).sort()).toEqual(
          [...safeTools].sort()
        );
      } catch (error) {
        if (stderr) throw new Error(stderr, { cause: error });
        throw error;
      } finally {
        await closeRpeClient(client);
      }
    } finally {
      await removeRpeWorkspace(directory);
    }
  },
  60_000
);
