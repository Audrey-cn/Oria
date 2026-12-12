import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { buildToolCatalogTools } from '../../electron/modules/tool-registry/tool-catalog';
import { buildBackendUiDiagnosticTools } from '../../electron/modules/tool-registry/diagnostic-tools';

const temporaryRoots: string[] = [];

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('tool catalog', () => {
  const catalog = buildToolCatalogTools(() => [
    {
      name: 'mcp_linear_create_issue',
      description: 'Create a Linear issue.',
      inputSchema: { type: 'object', properties: { title: { type: 'string' } } },
      execute: async () => 'created',
    },
    {
      name: 'read_files',
      description: 'Read workspace files.',
      inputSchema: { type: 'object', properties: {} },
      execute: async () => 'read',
    },
  ]);

  it('finds tools by name and description without returning every schema', async () => {
    const search = catalog.find((tool) => tool.name === 'tool_catalog_search');
    const output = await search?.execute(
      { query: 'Linear issue', limit: 5 },
      { agentId: 'test', iteration: 1 }
    );

    expect(String(output)).toContain('mcp_linear_create_issue');
    expect(String(output)).not.toContain('properties');
  });

  it('describes one exact tool with its typed schema', async () => {
    const describeTool = catalog.find((tool) => tool.name === 'tool_catalog_describe');
    const output = await describeTool?.execute(
      { name: 'mcp_linear_create_issue' },
      { agentId: 'test', iteration: 1 }
    );

    expect(JSON.parse(String(output))).toMatchObject({
      name: 'mcp_linear_create_issue',
      inputSchema: { properties: { title: { type: 'string' } } },
    });
  });
});

describe('backend-derived UI diagnostics', () => {
  it('traces a symbol through backend, preload, renderer types, UI, and tests', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-diagnostic-'));
    temporaryRoots.push(root);
    for (const directory of [
      'electron/modules/example',
      'electron/preload-api',
      'src/types',
      'src/ui',
      'tests/unit',
    ]) {
      mkdirSync(join(root, directory), { recursive: true });
    }
    writeFileSync(join(root, 'electron/modules/example/ipc.ts'), "ipcMain.handle('demo:run')");
    writeFileSync(join(root, 'electron/preload-api/demo.ts'), "invoke('demo:run')");
    writeFileSync(join(root, 'src/types/demo.d.ts'), "run: typeof 'demo:run'");
    writeFileSync(join(root, 'src/ui/Demo.tsx'), "electronAPI.demo.run('demo:run')");
    writeFileSync(join(root, 'tests/unit/demo.test.ts'), "expect('demo:run')");

    const tools = buildBackendUiDiagnosticTools(root);
    const verify = tools.find((tool) => tool.name === 'verify_electron_workflow');
    const output = JSON.parse(
      String(await verify?.execute({ contract: 'demo:run' }, { agentId: 'test', iteration: 1 }))
    );

    expect(output.complete).toBe(true);
    expect(output.layers).toMatchObject({
      backend: { found: true },
      preload: { found: true },
      rendererTypes: { found: true },
      rendererUi: { found: true },
      tests: { found: true },
    });
  });

  it('reports an incomplete chain instead of claiming success', async () => {
    const root = mkdtempSync(join(tmpdir(), 'newcc-diagnostic-'));
    temporaryRoots.push(root);
    mkdirSync(join(root, 'electron'), { recursive: true });
    writeFileSync(join(root, 'electron', 'main.ts'), "ipcMain.handle('missing:ui')");

    const verify = buildBackendUiDiagnosticTools(root).find(
      (tool) => tool.name === 'verify_electron_workflow'
    );
    const output = JSON.parse(
      String(await verify?.execute({ contract: 'missing:ui' }, { agentId: 'test', iteration: 1 }))
    );

    expect(output.complete).toBe(false);
    expect(output.missingLayers).toContain('preload');
    expect(output.missingLayers).toContain('rendererUi');
  });

  it('verifies the real cross-agent import contract across Electron and UI layers', async () => {
    const verify = buildBackendUiDiagnosticTools(process.cwd()).find(
      (tool) => tool.name === 'verify_electron_workflow'
    );
    const output = JSON.parse(
      String(
        await verify?.execute(
          { contract: 'mcp:import-from-agent' },
          { agentId: 'test', iteration: 1 }
        )
      )
    );

    expect(output).toMatchObject({
      complete: true,
      rendererSymbol: 'importFromAgent',
      layers: {
        backend: { found: true, needle: 'mcp:import-from-agent' },
        preload: { found: true, needle: 'mcp:import-from-agent' },
        rendererTypes: { found: true, needle: 'importFromAgent' },
        rendererUi: { found: true, needle: 'importFromAgent' },
        tests: { found: true, needle: 'mcp:import-from-agent' },
      },
    });
  });
});
