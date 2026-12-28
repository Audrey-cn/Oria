import { Client } from '@modelcontextprotocol/client';
import { closeRpeClient, removeRpeWorkspace } from './helpers/rpe-mcp-cleanup';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import {
  assertRpeMcpToolBoundary,
  buildRpeMcpServerConfig,
  rpeOperationFromToolCompletion,
} from '../../electron/modules/rpe-workflow/mcp-connector';
import { createRpeHostCliRunner } from '../../electron/modules/rpe-workflow/runner';
import { createRpeWorkflowService } from '../../electron/modules/rpe-workflow/service';

const packagedPython = process.env.ORIA_VERIFY_RPE_PYTHON;
const sourceRoot = resolve(process.cwd(), '../rpe-harness/src');
const siblingPython = resolve(
  sourceRoot,
  '../.venv',
  process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'
);

// Release verification always provides ORIA_VERIFY_RPE_PYTHON. A missing or
// broken packaged executable must fail this test, never select a sibling.
it.skipIf(packagedPython === undefined && !existsSync(siblingPython))(
  'delivers a normalized file from a real MCP proposal after independent Host adoption and confirmation',
  async () => {
    const workspace = await realpath(await mkdtemp(join(tmpdir(), 'oria-rpe-delivery-')));
    const dbPath = join(workspace, 'host.sqlite');
    const runtime =
      packagedPython === undefined
        ? { sourceRoot }
        : { pythonPath: packagedPython, sourceRoot: null };
    const runner = createRpeHostCliRunner({ managedDbPath: dbPath, ...runtime });
    const service = createRpeWorkflowService({
      runner,
      dbPath,
      statePath: join(workspace, 'parents.json'),
      bundledOriaCoreVersion: 'delivery-test',
      resolveOwnerIdentity: (id) => 'window-' + id,
      buildMcpConfig: (options) => buildRpeMcpServerConfig({ ...options, ...runtime }),
    });
    const client = new Client({ name: 'oria-rpe-delivery', version: '1.0.0' });
    try {
      // Exercise UTF-8 in the MCP request, Host receipt and final on-disk path on Windows.
      const inputPath = join(workspace, '输入 📄.json');
      const outputPath = join(workspace, '整理结果 🧾.json');
      const original = '{"hello":"world"}\n';
      await writeFile(inputPath, original);
      const sessionId = 'delivery-test';
      const status = await service.getStatus(1);
      expect(status, JSON.stringify(status)).toMatchObject({
        available: true,
        capabilities: { mcpStdio: true },
      });
      const config = await service.getMcpServerConfig(1, sessionId, workspace);
      expect(config?.command).toEqual(packagedPython ?? siblingPython);
      await client.connect(new StdioClientTransport({ ...config!, stderr: 'pipe' }), {
        timeout: 5000,
      });
      const names = (await client.listTools()).tools.map((tool) => tool.name);
      assertRpeMcpToolBoundary(names);
      expect(names.sort()).toEqual([
        'rpe_capabilities',
        'rpe_reconcile_task',
        'rpe_show_task',
        'rpe_start_task',
      ]);
      const task = 'Normalize JSON · 整理记录 🧾';
      const result = await client.callTool({
        name: 'rpe_start_task',
        arguments: {
          task,
          draft: {
            capability: 'json.normalize',
            constraints: [],
            unresolved: [],
            execution: { input_path: inputPath, output_path: outputPath, style: 'pretty' },
            requirements: [
              {
                text: task,
                quote: task,
                fields: [
                  '/capability',
                  '/constraints',
                  '/execution/input_path',
                  '/execution/output_path',
                  '/execution/style',
                ],
              },
            ],
          },
        },
      });
      expect(result.isError).not.toBe(true);
      const operationId = rpeOperationFromToolCompletion({
        name: 'mcp__oria_rpe_harness__rpe_start_task',
        result,
      });
      expect(operationId).toBeTypeOf('string');
      const context = { operationId: operationId!, workspace, sessionId };
      expect(await service.adoptMcpTask(2, context)).toBeNull();
      expect(await service.adoptMcpTask(1, { ...context, sessionId: 'other' })).toBeNull();
      const view = await service.adoptMcpTask(1, context);
      expect(view).toMatchObject({
        status: 'awaiting_confirmation',
        operationId,
        jobId: expect.any(String),
      });
      expect(existsSync(outputPath)).toBe(false);
      const confirmation = await service.confirmTask(1, {
        operationId: operationId!,
        digest: view!.digest!,
        generation: view!.generation!,
      });
      expect(confirmation.status).toBe('confirmed');
      expect(existsSync(outputPath)).toBe(false);
      const receipt = await service.executeOperation(1, operationId!);
      expect(receipt, JSON.stringify(receipt)).toMatchObject({
        status: 'succeeded',
        runId: expect.any(String),
        artifact: { path: outputPath, published: true },
      });
      const normalized = await readFile(outputPath, 'utf8');
      expect(JSON.parse(normalized)).toEqual({ hello: 'world' });
      expect(normalized).toMatch(/\n\s+"hello": "world"/);
      expect(await readFile(inputPath, 'utf8')).toBe(original);
      expect(await service.showTask(1, { operationId: operationId! })).toMatchObject({
        status: 'succeeded',
        runId: receipt.runId,
      });
    } finally {
      try {
        await closeRpeClient(client);
      } finally {
        service.dispose();
      }
      await removeRpeWorkspace(workspace);
    }
  },
  60_000
);
