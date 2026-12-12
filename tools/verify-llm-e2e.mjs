#!/usr/bin/env node
/* global window */
import { createServer } from 'node:http';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForMainRenderer } from './verify-electron-contract.mjs';
import {
  configuredProviderCases,
  buildWorkspaceToolContract,
  canonicalizeTemporaryDirectory,
  cleanupOwnedRunResources,
  configuredProviderVerifierReadiness,
  handleWorkspaceToolApprovalRequest,
  projectNativeRunEvidenceEvent,
  finalizeConfiguredProviderCase,
  removeOwnedDirectoryAndAcknowledge as acknowledgeOwnedDirectoryRemoval,
  redactConfiguredProviderReport,
  validateNativeRunEvidence,
  validateWorkspaceToolExecution,
} from './llm-e2e-cases.mjs';

const outputDir = path.resolve(process.cwd(), '..', '.log', 'llm-verify');
const reportPath = path.join(outputDir, 'latest-e2e.json');
const NO_CONFIGURED_PROVIDER = 'No configured provider found.';

function fail(message) {
  throw new Error(message);
}

async function removeOwnedDirectoryAndAcknowledge(directory) {
  return acknowledgeOwnedDirectoryRemoval(directory, { remove: rm, access });
}

function createSyntheticPdfBase64(marker) {
  const stream = `BT\n/F1 18 Tf\n72 720 Td\n(${marker}) Tj\nET\n`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}endstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdf += `startxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'ascii').toString('base64');
}

function configuredProviderErrorCategory(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (message === NO_CONFIGURED_PROVIDER) return 'needs-context';
  if (/timeout/i.test(message)) return 'timeout';
  if (/cleanup/i.test(message)) return 'cleanup';
  if (/attachment/i.test(message)) return 'attachment';
  if (/workspace|marker|tool/i.test(message)) return 'workspace-tool';
  if (/configure|provider/i.test(message)) return 'provider-setup';
  return 'provider-runtime';
}

function parseWireFixtureTargets(argv = process.argv.slice(2)) {
  const flag = argv.find((arg) => arg === '--wire-fixture' || arg.startsWith('--wire-fixture='));
  if (!flag) return null;
  const raw = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1).trim() : 'all';
  const values = raw === 'all' ? ['openai', 'anthropic'] : raw.split(',');
  const targets = Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
  const allowed = new Set(['openai', 'anthropic']);
  for (const target of targets) {
    if (!allowed.has(target)) {
      fail(`Unsupported --wire-fixture target "${target}". Use openai, anthropic, or all.`);
    }
  }
  return targets.length > 0 ? targets : ['openai', 'anthropic'];
}

function parseCostAuthorisedFixtureTarget(argv = process.argv.slice(2)) {
  const flag = argv.find(
    (arg) => arg === '--cost-authorised-fixture' || arg.startsWith('--cost-authorised-fixture=')
  );
  if (!flag) return null;
  const raw = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1).trim() : 'all';
  const values = raw === 'all' ? ['openai', 'anthropic'] : raw.split(',');
  const targets = Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));
  const allowed = new Set(['openai', 'anthropic']);
  for (const target of targets) {
    if (!allowed.has(target)) {
      fail(
        `Unsupported --cost-authorised-fixture target "${target}". Use openai, anthropic, or all.`
      );
    }
  }
  return targets.length > 0 ? targets : ['openai', 'anthropic'];
}

function writeSse(response, chunks) {
  response.writeHead(200, {
    'Content-Type': 'text/event-stream',
    Connection: 'keep-alive',
    'Cache-Control': 'no-cache',
  });
  for (const chunk of chunks) response.write(`data: ${JSON.stringify(chunk)}\n\n`);
  response.end('data: [DONE]\n\n');
}

async function readRequestBody(request) {
  let body = '';
  for await (const chunk of request) body += chunk;
  return body;
}

function summarizeOpenAiRequest(request, body) {
  const parsed = JSON.parse(body);
  const firstUserMessage = Array.isArray(parsed.messages)
    ? parsed.messages.find((message) => message.role === 'user')
    : undefined;
  const firstUserContent = Array.isArray(firstUserMessage?.content) ? firstUserMessage.content : [];
  const pdfFile = firstUserContent.find((part) => part.type === 'file');
  return {
    method: request.method,
    path: request.url,
    contentType: request.headers['content-type'] || null,
    accept: request.headers.accept || null,
    authorizationHeaderPresent: Boolean(request.headers.authorization),
    model: parsed.model,
    stream: parsed.stream,
    includeUsage: parsed.stream_options?.include_usage === true,
    messageRoles: Array.isArray(parsed.messages)
      ? parsed.messages.map((message) => message.role)
      : [],
    hasSystemMessage: Array.isArray(parsed.messages)
      ? parsed.messages.some((message) => message.role === 'system')
      : false,
    firstUserContentTypes: firstUserContent.map((part) => part.type),
    hasPdfFileData:
      typeof pdfFile?.file?.file_data === 'string' &&
      pdfFile.file.file_data.startsWith('JVBERi0xLjQ'),
    pdfFilename: pdfFile?.file?.filename || null,
    toolCount: Array.isArray(parsed.tools) ? parsed.tools.length : 0,
  };
}

function summarizeAnthropicRequest(request, body) {
  const parsed = JSON.parse(body);
  const firstContent = Array.isArray(parsed.messages?.[0]?.content)
    ? parsed.messages[0].content
    : [];
  const pdfDocument = firstContent.find((block) => block.type === 'document');
  return {
    method: request.method,
    path: request.url,
    contentType: request.headers['content-type'] || null,
    accept: request.headers.accept || null,
    anthropicVersion: request.headers['anthropic-version'] || null,
    apiKeyHeaderPresent: Boolean(request.headers['x-api-key']),
    model: parsed.model,
    stream: parsed.stream,
    maxTokensType: typeof parsed.max_tokens,
    hasSystem: typeof parsed.system === 'string' && parsed.system.length > 0,
    messageRoles: Array.isArray(parsed.messages)
      ? parsed.messages.map((message) => message.role)
      : [],
    firstBlockTypes: firstContent.map((block) => block.type),
    hasPdfDocument:
      pdfDocument?.source?.media_type === 'application/pdf' &&
      typeof pdfDocument?.source?.data === 'string' &&
      pdfDocument.source.data.startsWith('JVBERi0xLjQ'),
    pdfTitle: pdfDocument?.title || null,
    toolCount: Array.isArray(parsed.tools) ? parsed.tools.length : 0,
  };
}

function validateWireSummary(format, summary, marker) {
  if (summary.method !== 'POST') return `Expected POST for ${format}, got ${summary.method}.`;
  if (format === 'openai') {
    if (summary.path !== '/v1/chat/completions') {
      return `Expected OpenAI path /v1/chat/completions, got ${summary.path}.`;
    }
    if (summary.model !== 'fixture-openai-wire-model') return 'OpenAI fixture model mismatch.';
    if (summary.stream !== true || summary.includeUsage !== true) {
      return 'OpenAI fixture did not request streaming usage.';
    }
    if (!summary.messageRoles.includes('user')) return 'OpenAI fixture did not send a user turn.';
    if (!summary.firstUserContentTypes.includes('file') || !summary.hasPdfFileData) {
      return 'OpenAI fixture did not send a native PDF file part.';
    }
    if (summary.pdfFilename !== 'wire-fixture.pdf') return 'OpenAI PDF filename mismatch.';
    if (!marker.includes('OPENAI')) return 'OpenAI marker mismatch.';
    return null;
  }
  if (summary.path !== '/v1/messages') {
    return `Expected Anthropic path /v1/messages, got ${summary.path}.`;
  }
  if (summary.model !== 'fixture-anthropic-wire-model') {
    return 'Anthropic fixture model mismatch.';
  }
  if (summary.stream !== true || summary.maxTokensType !== 'number') {
    return 'Anthropic fixture did not request streaming messages with max_tokens.';
  }
  if (!summary.messageRoles.includes('user') || !summary.firstBlockTypes.includes('text')) {
    return 'Anthropic fixture did not send a text user turn.';
  }
  if (!summary.firstBlockTypes.includes('document') || !summary.hasPdfDocument) {
    return 'Anthropic fixture did not send a native PDF document block.';
  }
  if (summary.pdfTitle !== 'wire-fixture.pdf') return 'Anthropic PDF title mismatch.';
  if (!summary.anthropicVersion) return 'Anthropic version header missing.';
  if (!marker.includes('ANTHROPIC')) return 'Anthropic marker mismatch.';
  return null;
}

async function startWireFixtureServer(format) {
  const requests = [];
  const marker = format === 'openai' ? 'WIRE-OPENAI-OK' : 'WIRE-ANTHROPIC-OK';
  const server = createServer(async (request, response) => {
    try {
      const body = await readRequestBody(request);
      const summary =
        format === 'openai'
          ? summarizeOpenAiRequest(request, body)
          : summarizeAnthropicRequest(request, body);
      requests.push(summary);
      if (format === 'openai') {
        writeSse(response, [
          { choices: [{ delta: { content: marker } }] },
          {
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: 12,
              completion_tokens: 3,
              prompt_tokens_details: { cached_tokens: 2 },
            },
          },
        ]);
        return;
      }
      writeSse(response, [
        {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 11,
              output_tokens: 0,
              cache_read_input_tokens: 1,
              cache_creation_input_tokens: 0,
            },
          },
        },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: marker } },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { input_tokens: 0, output_tokens: 3 },
        },
      ]);
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain' });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') fail('Fixture model server failed.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    marker,
    requests,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

async function waitForElectronPage(app) {
  const page = await waitForMainRenderer(app);
  await page.waitForLoadState('domcontentloaded', { timeout: 15_000 }).catch(() => {});
  await page.waitForFunction(() => typeof window.electronAPI === 'object', null, {
    timeout: 15_000,
  });
  return page;
}

async function runWireFixture() {
  await mkdir(outputDir, { recursive: true });
  const targets = parseWireFixtureTargets() ?? ['openai', 'anthropic'];
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'newcc-llm-wire-fixture-'));
  const pdfBase64 = Buffer.from('%PDF-1.4\n%%EOF', 'utf8').toString('base64');
  let app;
  try {
    app = await electron.launch({
      args: [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        `--user-data-dir=${userDataDir}`,
        process.cwd(),
      ],
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev',
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      },
    });
  } catch (error) {
    const cleanupAcknowledged = await cleanupOwnedRunResources(userDataDir, {
      close: async () => undefined,
      remove: rm,
      access,
    });
    if (!cleanupAcknowledged) fail('Wire fixture cleanup failed after launch failure.');
    throw error;
  }
  const consoleErrors = [];
  const pageErrors = [];
  const cases = [];
  let report;

  try {
    const page = await waitForElectronPage(app);
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));

    for (const format of targets) {
      const fixture = await startWireFixtureServer(format);
      try {
        const result = await page.evaluate(
          async ({ baseUrl, format, marker, pdfBase64 }) => {
            const providerId = format;
            const modelId = `fixture-${format}-wire-model`;
            const providerType = format;
            const sessionId = `llm-wire-${format}-${Date.now()}`;
            await window.electronAPI.modelSettings?.setProviderConfig({
              providerId,
              providerType,
              displayName: `Fixture ${format} wire`,
              baseUrl,
              apiKey: 'fixture-no-cost-key',
              chatCompletionPath: format === 'openai' ? '/v1/chat/completions' : undefined,
              models: [{ id: modelId, name: modelId }],
            });
            await window.electronAPI.modelSettings?.set({
              modelProvider: providerId,
              modelName: modelId,
              temperature: 0,
              maxTokens: 64,
            });
            await window.electronAPI.database?.createSession({
              id: sessionId,
              title: `LLM ${format} wire fixture`,
              description: 'Created by verify-llm-e2e.mjs',
              mode: 'chat',
              workspaceKind: 'projectless',
            });
            const stored = await window.electronAPI.filesystem?.saveClipboardFile(
              'wire-fixture.pdf',
              pdfBase64
            );
            if (!stored?.success || !stored.attachmentId?.startsWith('sha256:')) {
              throw new Error(`Unable to store wire attachment: ${stored?.error || 'missing id'}`);
            }
            const response = await window.electronAPI.agent.sendMessage({
              sessionId,
              mode: 'chat',
              message: `No-cost ${format} wire fixture. Reply with ${marker}.`,
              attachmentPaths: [stored.attachmentId],
              modelProvider: providerId,
              modelName: modelId,
              modelPreferences: {
                intelligence: 'standard',
                speed: 'standard',
                thinking: 'auto',
              },
            });
            const content = String(response?.content || '');
            return {
              format,
              source: response?.source,
              contentLength: content.length,
              contentPreview: content.slice(0, 160),
              ok: content.includes(marker) && response?.source === 'newcc-native',
            };
          },
          { baseUrl: fixture.baseUrl, format, marker: fixture.marker, pdfBase64 }
        );
        const requestSummary = fixture.requests[0] ?? null;
        const validationError = requestSummary
          ? (validateWireSummary(format, requestSummary, fixture.marker) ??
            (fixture.requests.length === 1
              ? null
              : `Expected one ${format} fixture request, got ${fixture.requests.length}.`))
          : `No ${format} fixture request received.`;
        cases.push({
          ...result,
          request: requestSummary,
          requestCount: fixture.requests.length,
          ok: result.ok && !validationError,
          validationError,
        });
      } finally {
        await fixture.close();
      }
    }

    report = {
      ok: cases.every((item) => item.ok),
      mode: 'wire-fixture',
      targets,
      cases,
      consoleErrors,
      pageErrors,
      checkedAt: new Date().toISOString(),
    };
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    if (!report.ok) {
      fail(`LLM wire fixture failed: ${JSON.stringify(cases, null, 2)}`);
    }
  } finally {
    const cleanupAcknowledged = await cleanupOwnedRunResources(userDataDir, {
      close: () => app.close(),
      remove: rm,
      access,
    });
    if (!cleanupAcknowledged) fail('Wire fixture cleanup failed.');
  }
  console.log(JSON.stringify({ ...report, reportPath }, null, 2));
}

const COST_AUTHORISED_PRICING = Object.freeze({
  openai: { promptTokenUsd: 2.5e-6, completionTokenUsd: 10e-6, cachedTokenUsd: 1.25e-6 },
  anthropic: { promptTokenUsd: 3e-6, completionTokenUsd: 15e-6, cachedTokenUsd: 0.3e-6 },
});

async function startCostAuthorisedFixtureServer(format) {
  const requests = [];
  const pricing = COST_AUTHORISED_PRICING[format];
  const server = createServer(async (request, response) => {
    try {
      const body = await readRequestBody(request);
      const summary =
        format === 'openai'
          ? summarizeOpenAiRequest(request, body)
          : summarizeAnthropicRequest(request, body);
      requests.push(summary);
      if (format === 'openai') {
        const promptTokens = summary.model ? 12 : 12;
        const completionTokens = 8;
        const cachedTokens = 2;
        writeSse(response, [
          { choices: [{ delta: { content: 'COST-AUTHORISED-OK' } }] },
          {
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: {
              prompt_tokens: promptTokens,
              completion_tokens: completionTokens,
              prompt_tokens_details: { cached_tokens: cachedTokens },
            },
          },
        ]);
        return;
      }
      writeSse(response, [
        {
          type: 'message_start',
          message: {
            usage: {
              input_tokens: 11,
              output_tokens: 0,
              cache_read_input_tokens: 1,
              cache_creation_input_tokens: 0,
            },
          },
        },
        {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'COST-AUTHORISED-OK' },
        },
        {
          type: 'message_delta',
          delta: { stop_reason: 'end_turn' },
          usage: { input_tokens: 0, output_tokens: 8 },
        },
      ]);
    } catch (error) {
      response.writeHead(500, { 'Content-Type': 'text/plain' });
      response.end(error instanceof Error ? error.message : String(error));
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') fail('Cost-authorised fixture server failed.');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    requests,
    pricing,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      ),
  };
}

async function runCostAuthorisedFixture() {
  await mkdir(outputDir, { recursive: true });
  const targets = parseCostAuthorisedFixtureTarget() ?? ['openai'];
  const userDataDir = await mkdtemp(path.join(tmpdir(), 'newcc-llm-cost-authorised-fixture-'));
  const pdfBase64 = Buffer.from('%PDF-1.4\n%%EOF', 'utf8').toString('base64');
  let app;
  try {
    app = await electron.launch({
      args: [
        ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
        `--user-data-dir=${userDataDir}`,
        process.cwd(),
      ],
      env: {
        ...process.env,
        NODE_ENV: 'test',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev',
        ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      },
    });
  } catch (error) {
    const cleanupAcknowledged = await cleanupOwnedRunResources(userDataDir, {
      close: async () => undefined,
      remove: rm,
      access,
    });
    if (!cleanupAcknowledged) fail('Cost-authorised fixture cleanup failed after launch failure.');
    throw error;
  }
  const consoleErrors = [];
  const pageErrors = [];
  const cases = [];
  let report;
  try {
    const page = await waitForElectronPage(app);
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', (error) => pageErrors.push(error.message));

    for (const format of targets) {
      const fixture = await startCostAuthorisedFixtureServer(format);
      try {
        const result = await page.evaluate(
          async ({ baseUrl, format, pdfBase64 }) => {
            const providerId = `cost-authorised-${format}`;
            const modelId = `fixture-${format}-cost-authorised-model`;
            const providerType = format;
            const sessionId = `llm-cost-authorised-${format}-${Date.now()}`;
            await window.electronAPI.modelSettings?.setProviderConfig({
              providerId,
              providerType,
              displayName: `Cost-authorised fixture ${format}`,
              baseUrl,
              apiKey: 'cost-authorised-fixture-key',
              chatCompletionPath: format === 'openai' ? '/v1/chat/completions' : undefined,
              models: [{ id: modelId, name: modelId }],
            });
            await window.electronAPI.modelSettings?.set({
              modelProvider: providerId,
              modelName: modelId,
              temperature: 0,
              maxTokens: 64,
            });
            await window.electronAPI.database?.createSession({
              id: sessionId,
              title: `LLM cost-authorised ${format} fixture`,
              description: 'Created by verify-llm-e2e.mjs --cost-authorised-fixture',
              mode: 'chat',
              workspaceKind: 'projectless',
            });
            const stored = await window.electronAPI.filesystem?.saveClipboardFile(
              'wire-fixture.pdf',
              pdfBase64
            );
            if (!stored?.success || !stored.attachmentId?.startsWith('sha256:')) {
              throw new Error(`Unable to store wire attachment: ${stored?.error || 'missing id'}`);
            }
            const response = await window.electronAPI.agent.sendMessage({
              sessionId,
              mode: 'chat',
              message: `Cost-authorised ${format} fixture. Reply with COST-AUTHORISED-OK.`,
              attachmentPaths: [stored.attachmentId],
              modelProvider: providerId,
              modelName: modelId,
              modelPreferences: {
                intelligence: 'standard',
                speed: 'standard',
                thinking: 'auto',
              },
            });
            const content = String(response?.content || '');
            return {
              format,
              source: response?.source,
              contentLength: content.length,
              contentPreview: content.slice(0, 160),
              ok: content.includes('COST-AUTHORISED-OK') && response?.source === 'newcc-native',
            };
          },
          { baseUrl: fixture.baseUrl, format, pdfBase64 }
        );
        const requestSummary = fixture.requests[0] ?? null;
        cases.push({
          ...result,
          request: requestSummary,
          requestCount: fixture.requests.length,
          ok: result.ok,
        });
      } finally {
        await fixture.close();
      }
    }

    report = {
      ok: cases.every((item) => item.ok),
      mode: 'cost-authorised-fixture',
      targets,
      cases,
      consoleErrors,
      pageErrors,
      checkedAt: new Date().toISOString(),
    };
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    if (!report.ok) {
      fail(`LLM cost-authorised fixture failed: ${JSON.stringify(cases, null, 2)}`);
    }
  } finally {
    const cleanupAcknowledged = await cleanupOwnedRunResources(userDataDir, {
      close: () => app.close(),
      remove: rm,
      access,
    });
    if (!cleanupAcknowledged) fail('Cost-authorised fixture cleanup failed.');
  }
  console.log(JSON.stringify({ ...report, reportPath }, null, 2));
}

async function run() {
  await mkdir(outputDir, { recursive: true });

  const startedAt = Date.now();
  const suffix = `${Date.now().toString(36)}-${process.pid}`;
  const pdfMarker = `NEWCC_SYNTHETIC_PDF_${suffix.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const continuationMarker = `NEWCC_CONTINUATION_${suffix.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const workspaceMarker = `NEWCC_WORKSPACE_${suffix.replace(/[^a-zA-Z0-9]/g, '_')}`;
  const syntheticPdfBase64 = createSyntheticPdfBase64(pdfMarker);
  const createdRunRoot = await mkdtemp(path.join(tmpdir(), 'newcc-llm-configured-provider-'));
  let runRoot;
  try {
    runRoot = await canonicalizeTemporaryDirectory(createdRunRoot, realpath);
  } catch (error) {
    await removeOwnedDirectoryAndAcknowledge(createdRunRoot);
    throw error;
  }
  const workspaceRoot = path.join(runRoot, 'workspace');
  const attachmentStoreRoot = path.join(runRoot, 'attachments');
  const markerPath = path.join(workspaceRoot, 'configured-provider-marker.txt');
  const verifierPath = path.join(workspaceRoot, 'verify.mjs');
  try {
    await mkdir(workspaceRoot);
    await mkdir(attachmentStoreRoot);
    await writeFile(markerPath, 'before\n', 'utf8');
    await writeFile(
      verifierPath,
      [
        "import { readFile } from 'node:fs/promises';",
        "const actual = await readFile(new URL('./configured-provider-marker.txt', import.meta.url), 'utf8');",
        `if (actual !== ${JSON.stringify(`${workspaceMarker}\n`)}) process.exit(1);`,
      ].join('\n'),
      'utf8'
    );
  } catch (error) {
    await removeOwnedDirectoryAndAcknowledge(runRoot);
    throw error;
  }

  let app;
  try {
    app = await electron.launch({
      args: [process.cwd()],
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEW_CC_E2E: '1',
        NEW_CC_RUNTIME_AUTHORITY: 'legacy-dev',
        NEW_CC_E2E_ATTACHMENT_STORE_ROOT: attachmentStoreRoot,
      },
    });
  } catch (error) {
    await removeOwnedDirectoryAndAcknowledge(runRoot);
    throw error;
  }

  let consoleErrorCount = 0;
  let pageErrorCount = 0;
  const cases = [];
  let runError;
  let outerCleanupFailed = false;

  try {
    const page = await waitForElectronPage(app);
    page.on('console', (message) => {
      if (message.type() === 'error') consoleErrorCount += 1;
    });
    page.on('pageerror', () => {
      pageErrorCount += 1;
    });
    await page.exposeFunction(
      '__newccConfiguredProviderVerifierReadiness',
      configuredProviderVerifierReadiness
    );
    try {
      await page.waitForFunction(
        async () => {
          const api = window.electronAPI;
          let settingsReadable = false;
          try {
            await api?.modelSettings?.get?.();
            settingsReadable = true;
          } catch {
            settingsReadable = false;
          }
          const readiness = await window.__newccConfiguredProviderVerifierReadiness({
            modelSettingsGet: typeof api?.modelSettings?.get === 'function',
            settingsReadable,
            agentConfigure: typeof api?.agent?.configure === 'function',
            agentSendMessage: typeof api?.agent?.sendMessage === 'function',
            databaseSessions:
              typeof api?.database?.createSession === 'function' &&
              typeof api?.database?.deleteSession === 'function' &&
              typeof api?.database?.getRunEvents === 'function',
            databaseProjects:
              typeof api?.database?.createProject === 'function' &&
              typeof api?.database?.deleteProject === 'function',
            toolApprovals:
              typeof api?.tool?.onRequestApproval === 'function' &&
              typeof api?.tool?.resolve === 'function' &&
              typeof api?.tool?.getRunMode === 'function' &&
              typeof api?.tool?.setRunMode === 'function',
            filesystemAttachments: typeof api?.filesystem?.saveClipboardFile === 'function',
          });
          return readiness.ready === true;
        },
        null,
        { timeout: 15_000, polling: 'raf' }
      );
    } catch {
      fail('Configured provider verifier readiness timeout.');
    }

    const setup = await page.evaluate(async () => {
      const settings = await window.electronAPI.modelSettings.get();
      const providers = Object.values(settings.providers || {});
      const provider = providers.find(
        (candidate) =>
          candidate.providerId === settings.modelProvider &&
          (candidate.apiKeyConfigured ||
            candidate.providerType === 'ollama' ||
            candidate.providerId === 'ollama')
      );

      if (!provider || !settings.modelName) return { ok: false, needsContext: true };

      const configure = await window.electronAPI.agent.configure({
        providerId: provider.providerId,
        modelId: settings.modelName,
        baseUrl: provider.baseUrl,
        temperature: 0,
        maxTokens: 256,
      });

      return {
        ok: Boolean(configure.configured),
        providerId: provider.providerId,
        modelId: settings.modelName,
      };
    });

    if (setup.needsContext) fail(NO_CONFIGURED_PROVIDER);
    if (!setup.ok) fail('Configured provider setup failed.');

    await page.exposeFunction('__newccProjectNativeRunEvidenceEvent', (event) =>
      projectNativeRunEvidenceEvent(event)
    );

    const chatCases = configuredProviderCases.filter((item) => item.kind !== 'workspace-tool');
    const chatResults = await page.evaluate(
      async ({ definitions, providerId, modelId, pdfBase64, pdfMarker, continuationMarker }) => {
        const safeSource = (source) =>
          source === 'newcc-native' || source === 'fallback' ? source : 'unknown';
        const readEvidence = async (sessionId) => {
          const records = await window.electronAPI.database.getRunEvents(sessionId, 200);
          const events = records.flatMap((record) => {
            try {
              return [JSON.parse(record.event_json)];
            } catch {
              return [];
            }
          });
          const completedTools = events.filter(
            (event) => event.kind === 'tool' && event.status === 'complete'
          );
          const nativeEvents = (
            await Promise.all(
              events.map((event) =>
                window.__newccProjectNativeRunEvidenceEvent({
                  eventType: event.eventType,
                  kind: event.kind,
                  status: event.status,
                  runId: event.runId,
                  input: {
                    modelCallId: event.input?.modelCallId,
                    phase: event.input?.phase,
                    outcome: event.input?.outcome,
                    stopReason: event.input?.stopReason,
                  },
                })
              )
            )
          ).flat();
          return {
            nativeEvents,
            toolEvidence: completedTools.map((event, index) => ({
              id: event.toolUseId || event.id || `tool-${index}`,
              toolName: event.toolName,
            })),
          };
        };
        const send = (sessionId, message, attachmentPaths) =>
          window.electronAPI.agent.sendMessage({
            sessionId,
            mode: 'chat',
            message,
            attachmentPaths,
            modelProvider: providerId,
            modelName: modelId,
            modelPreferences: {
              intelligence: 'standard',
              speed: 'standard',
              thinking: 'auto',
            },
          });
        const createSession = async (sessionId, title) => {
          const created = await window.electronAPI.database.createSession({
            id: sessionId,
            title,
            description: 'Synthetic configured-provider verification',
            mode: 'chat',
            workspaceKind: 'projectless',
            kind: 'root',
          });
          if (created !== true) throw new Error('SESSION_CREATE_FAILED');
        };
        const results = [];

        for (const definition of definitions) {
          const caseStartedAt = Date.now();
          const sessionId = `llm-configured-${definition.name}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
          let result;
          const cleanup = { sessionDeleted: false };
          try {
            await createSession(sessionId, `Configured provider ${definition.name}`);
            if (definition.kind === 'exact-text') {
              const response = await send(
                sessionId,
                'Connectivity check. Reply with exactly two uppercase letters: OK. Do not call tools. Do not explain.'
              );
              const content = String(response?.content || '');
              const evidence = await readEvidence(sessionId);
              result = {
                ...definition,
                assertionsOk: content.trim() === 'OK' && evidence.toolEvidence.length === 0,
                source: safeSource(response?.source),
                contentLength: content.length,
                ...evidence,
              };
              continue;
            }
            if (definition.kind === 'normal-text') {
              const response = await send(
                sessionId,
                'Connectivity smoke test. In one short sentence, say that the model connection is working. Do not call tools.'
              );
              const content = String(response?.content || '');
              const evidence = await readEvidence(sessionId);
              result = {
                ...definition,
                assertionsOk:
                  Boolean(content.trim()) &&
                  !content.startsWith('Agent execution failed:') &&
                  !/no assistant text was returned/i.test(content) &&
                  evidence.toolEvidence.length === 0,
                source: safeSource(response?.source),
                contentLength: content.length,
                ...evidence,
              };
              continue;
            }
            if (definition.kind === 'attachment') {
              const stored = await window.electronAPI.filesystem?.saveClipboardFile(
                'configured-provider-synthetic.pdf',
                pdfBase64
              );
              if (!stored?.success || !stored.attachmentId?.startsWith('sha256:')) {
                throw new Error('ATTACHMENT_REGISTRATION_FAILED');
              }
              const response = await send(
                sessionId,
                `Read the attached synthetic PDF. Reply with exactly the marker ${pdfMarker} and do not call tools.`,
                [stored.attachmentId]
              );
              const content = String(response?.content || '');
              const evidence = await readEvidence(sessionId);
              result = {
                ...definition,
                assertionsOk:
                  content.includes(pdfMarker) &&
                  !content.startsWith('Agent execution failed:') &&
                  !/no assistant text was returned/i.test(content) &&
                  evidence.toolEvidence.length === 0,
                source: safeSource(response?.source),
                contentLength: content.length,
                ...evidence,
              };
              continue;
            }
            const first = await send(
              sessionId,
              `Remember this synthetic marker for the next turn: ${continuationMarker}. Reply only ACK and do not call tools.`
            );
            const second = await send(
              sessionId,
              'Reply with exactly the synthetic marker from my previous message. Do not call tools.'
            );
            const firstContent = String(first?.content || '');
            const secondContent = String(second?.content || '');
            const evidence = await readEvidence(sessionId);
            const source =
              first?.source === 'newcc-native' && second?.source === 'newcc-native'
                ? 'newcc-native'
                : first?.source === 'fallback' || second?.source === 'fallback'
                  ? 'fallback'
                  : 'unknown';
            result = {
              ...definition,
              assertionsOk:
                Boolean(firstContent.trim()) &&
                !firstContent.startsWith('Agent execution failed:') &&
                !/no assistant text was returned/i.test(firstContent) &&
                !secondContent.startsWith('Agent execution failed:') &&
                !/no assistant text was returned/i.test(secondContent) &&
                secondContent.includes(continuationMarker) &&
                evidence.toolEvidence.length === 0,
              source,
              contentLength: secondContent.length,
              ...evidence,
            };
          } catch (error) {
            let evidence = { nativeEvents: [], toolEvidence: [] };
            try {
              evidence = await readEvidence(sessionId);
            } catch {
              // The case remains failed; missing persisted evidence is represented as zero.
            }
            result = {
              ...definition,
              assertionsOk: false,
              source: 'unknown',
              contentLength: 0,
              ...evidence,
              errorCategory:
                error instanceof Error && /ATTACHMENT/.test(error.message)
                  ? 'attachment'
                  : 'provider-runtime',
            };
          } finally {
            try {
              cleanup.sessionDeleted =
                (await window.electronAPI.database.deleteSession(sessionId)) === true;
            } catch {
              cleanup.sessionDeleted = false;
            }
            results.push({
              ...result,
              cleanup,
              durationMs: Date.now() - caseStartedAt,
            });
          }
        }
        return results;
      },
      {
        definitions: chatCases,
        providerId: setup.providerId,
        modelId: setup.modelId,
        pdfBase64: syntheticPdfBase64,
        pdfMarker,
        continuationMarker,
      }
    );
    const attachmentStoreDeleted = await removeOwnedDirectoryAndAcknowledge(attachmentStoreRoot);
    cases.push(
      ...chatResults.map((result) => {
        const continuation = result.kind === 'continuation';
        const nativeEvidence = validateNativeRunEvidence(result.nativeEvents, {
          ...(continuation ? { expectedCalls: 2 } : { minCalls: 1, maxCalls: 4 }),
          expectedTerminals: continuation ? 2 : 1,
        });
        return finalizeConfiguredProviderCase({
          ...result,
          assertionsOk: result.assertionsOk && nativeEvidence.ok,
          modelCallEvidence: nativeEvidence.modelCallEvidence,
          cleanup: {
            ...result.cleanup,
            ...(result.kind === 'attachment' ? { attachmentStoreDeleted } : {}),
          },
          ...(nativeEvidence.ok ? {} : { errorCategory: 'model-evidence' }),
        });
      })
    );

    const toolDefinition = configuredProviderCases.find((item) => item.kind === 'workspace-tool');
    if (!toolDefinition) fail('Workspace tool case is missing.');
    const toolStartedAt = Date.now();
    const toolProjectId = `llm-configured-project-${suffix}`;
    const toolSessionId = `llm-configured-tool-${suffix}`;
    const expectedPatch = [
      '*** Begin Patch',
      '*** Update File: configured-provider-marker.txt',
      '@@',
      '-before',
      `+${workspaceMarker}`,
      '*** End Patch',
    ].join('\n');
    const toolContract = buildWorkspaceToolContract({
      sessionId: toolSessionId,
      workspaceRoot,
      patch: expectedPatch,
    });
    await page.exposeFunction(
      '__newccHandleWorkspaceToolApprovalRequest',
      (request, approvedToolCallIds) =>
        handleWorkspaceToolApprovalRequest(request, toolContract, approvedToolCallIds)
    );
    const toolResult = await page.evaluate(
      async ({
        definition,
        providerId,
        modelId,
        projectId,
        sessionId,
        workspaceRoot,
        contract,
      }) => {
        let projectCreated = false;
        let sessionCreated = false;
        let previousRunMode;
        const approved = [];
        let approvalViolation = false;
        let result;
        const cleanup = {
          approvalDisposed: false,
          runModeRestored: true,
          sessionDeleted: false,
          projectDeleted: false,
        };
        const safeSource = (source) =>
          source === 'newcc-native' || source === 'fallback' ? source : 'unknown';
        const readEvidence = async () => {
          const records = await window.electronAPI.database.getRunEvents(sessionId, 240);
          const events = records.flatMap((record) => {
            try {
              return [JSON.parse(record.event_json)];
            } catch {
              return [];
            }
          });
          const completedTools = events.filter(
            (event) => event.kind === 'tool' && event.status === 'complete'
          );
          const nativeEvents = (
            await Promise.all(
              events.map((event) =>
                window.__newccProjectNativeRunEvidenceEvent({
                  eventType: event.eventType,
                  kind: event.kind,
                  status: event.status,
                  runId: event.runId,
                  input: {
                    modelCallId: event.input?.modelCallId,
                    phase: event.input?.phase,
                    outcome: event.input?.outcome,
                    stopReason: event.input?.stopReason,
                  },
                })
              )
            )
          ).flat();
          return {
            nativeEvents,
            toolEvidence: completedTools.map((event, index) => ({
              id: event.toolUseId || event.id || `tool-${index}`,
              toolName: event.toolName,
              commandExitedZero:
                event.toolName === 'run_commands' &&
                /exit code:\s*0/i.test(String(event.result || '')),
            })),
          };
        };
        try {
          await window.electronAPI.database.createProject({
            id: projectId,
            name: 'Configured provider synthetic workspace',
            rootPath: workspaceRoot,
          });
          projectCreated = true;
          sessionCreated =
            (await window.electronAPI.database.createSession({
              id: sessionId,
              title: 'Configured provider workspace tool verification',
              description: 'Synthetic configured-provider verification',
              mode: 'code',
              projectId,
              workspaceRoot,
              workspaceKind: 'project',
              kind: 'root',
            })) === true;
          if (!sessionCreated) throw new Error('SESSION_CREATE_FAILED');

          previousRunMode = await window.electronAPI.tool?.getRunMode();
          if (!previousRunMode || 'ok' in previousRunMode) {
            throw new Error('RUN_MODE_READ_FAILED');
          }
          const standardMode = await window.electronAPI.tool?.setRunMode('standard');
          if (!standardMode || 'ok' in standardMode || standardMode.runMode !== 'standard') {
            throw new Error('RUN_MODE_SET_FAILED');
          }
          window.__llmVerifierApprovalDisposer?.();
          const handleWorkspaceToolApprovalEvent = async (request) => {
            const decision = await window.__newccHandleWorkspaceToolApprovalRequest(
              request,
              approved.map((item) => item.toolCallId)
            );
            if (decision.caseViolation) approvalViolation = true;
            const resolution = await window.electronAPI.tool?.resolve(
              request.toolCallId,
              decision.action
            );
            if (!resolution || !('resolved' in resolution) || resolution.resolved !== true) {
              approvalViolation = true;
              return;
            }
            if (decision.allowed) {
              approved.push({ toolCallId: request.toolCallId, toolName: request.toolName });
            }
          };
          window.__llmVerifierApprovalDisposer = window.electronAPI.tool?.onRequestApproval(
            handleWorkspaceToolApprovalEvent
          );

          const response = await window.electronAPI.agent.sendMessage({
            sessionId,
            mode: 'code',
            message: [
              'This is a bounded synthetic verification in the provided workspace.',
              `Call apply_patch once with this exact input string: ${JSON.stringify(contract.approvals[0].input.input)}.`,
              'Then call run_commands once with exactly {"commands":["node verify.mjs"]}.',
              'Do not modify any other file and finish after the verification command exits successfully.',
            ].join(' '),
            projectContext: {
              name: 'configured-provider-synthetic-workspace',
              rootPath: workspaceRoot,
            },
            modelProvider: providerId,
            modelName: modelId,
            modelPreferences: {
              intelligence: 'standard',
              speed: 'standard',
              thinking: 'auto',
            },
          });
          const evidence = await readEvidence();
          const completedNames = new Set(evidence.toolEvidence.map((event) => event.toolName));
          const commandExitedZero = evidence.toolEvidence.some(
            (event) => event.toolName === 'run_commands' && event.commandExitedZero
          );
          const content = String(response?.content || '');
          result = {
            ...definition,
            assertionsOk:
              !approvalViolation &&
              approved.length === contract.maxApprovals &&
              completedNames.size === contract.maxApprovals &&
              completedNames.has('apply_patch') &&
              completedNames.has('run_commands') &&
              commandExitedZero,
            source: safeSource(response?.source),
            contentLength: content.length,
            approved,
            ...evidence,
          };
        } catch {
          let evidence = { nativeEvents: [], toolEvidence: [] };
          try {
            evidence = await readEvidence();
          } catch {
            // The case remains failed; missing persisted evidence is represented as zero.
          }
          result = {
            ...definition,
            assertionsOk: false,
            source: 'unknown',
            contentLength: 0,
            approved,
            ...evidence,
            errorCategory: 'workspace-tool',
          };
        } finally {
          try {
            window.__llmVerifierApprovalDisposer?.();
            cleanup.approvalDisposed = true;
          } catch {
            cleanup.approvalDisposed = false;
          }
          window.__llmVerifierApprovalDisposer = undefined;
          if (
            previousRunMode &&
            !('ok' in previousRunMode) &&
            previousRunMode.runMode !== 'standard'
          ) {
            try {
              const restored = await window.electronAPI.tool?.setRunMode(previousRunMode.runMode);
              cleanup.runModeRestored =
                Boolean(restored) &&
                !('ok' in restored) &&
                restored.runMode === previousRunMode.runMode;
            } catch {
              cleanup.runModeRestored = false;
            }
          }
          if (sessionCreated) {
            try {
              cleanup.sessionDeleted =
                (await window.electronAPI.database.deleteSession(sessionId)) === true;
            } catch {
              cleanup.sessionDeleted = false;
            }
          } else {
            cleanup.sessionDeleted = true;
          }
          if (projectCreated) {
            try {
              cleanup.projectDeleted =
                (await window.electronAPI.database.deleteProject(projectId)) === true;
            } catch {
              cleanup.projectDeleted = false;
            }
          } else {
            cleanup.projectDeleted = true;
          }
        }
        return { ...result, cleanup };
      },
      {
        definition: toolDefinition,
        providerId: setup.providerId,
        modelId: setup.modelId,
        projectId: toolProjectId,
        sessionId: toolSessionId,
        workspaceRoot,
        contract: toolContract,
      }
    );
    const markerVerified =
      (await readFile(markerPath, 'utf8').catch(() => undefined)) === `${workspaceMarker}\n`;
    const toolNativeEvidence = validateNativeRunEvidence(toolResult.nativeEvents, {
      minCalls: 2,
      maxCalls: 4,
      expectedTerminals: 1,
    });
    const toolExecutionVerified = validateWorkspaceToolExecution({
      approved: toolResult.approved,
      completed: toolResult.toolEvidence,
    });
    cases.push(
      finalizeConfiguredProviderCase({
        ...toolResult,
        assertionsOk:
          toolResult.assertionsOk &&
          markerVerified &&
          toolNativeEvidence.ok &&
          toolExecutionVerified,
        modelCallEvidence: toolNativeEvidence.modelCallEvidence,
        durationMs: Date.now() - toolStartedAt,
        ...(markerVerified && toolNativeEvidence.ok && toolExecutionVerified
          ? {}
          : { errorCategory: 'workspace-tool' }),
      })
    );

    const report = {
      ok: cases.length === configuredProviderCases.length && cases.every((item) => item.ok),
      mode: 'configured-provider',
      caseCount: cases.length,
      passedCount: cases.filter((item) => item.ok).length,
      failedCount: cases.filter((item) => !item.ok).length,
      durationMs: Date.now() - startedAt,
      cases: cases.map(redactConfiguredProviderReport),
      consoleErrorCount,
      pageErrorCount,
      checkedAt: new Date().toISOString(),
    };
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');

    if (!report.ok) {
      console.error('configured-provider-cases-failed');
      process.exitCode = 1;
    } else {
      console.log(JSON.stringify({ ...report, reportPath }, null, 2));
    }
  } catch (error) {
    runError = error;
  } finally {
    try {
      await app.close();
    } catch {
      outerCleanupFailed = true;
    }
    try {
      if (!(await removeOwnedDirectoryAndAcknowledge(runRoot))) {
        outerCleanupFailed = true;
      }
    } catch {
      outerCleanupFailed = true;
    }
  }
  if (outerCleanupFailed) throw new Error('Configured provider cleanup failed.');
  if (runError) throw runError;
}

const shouldRunWireFixture = Boolean(parseWireFixtureTargets());
const shouldRunCostFixture = Boolean(parseCostAuthorisedFixtureTarget());

(shouldRunWireFixture
  ? runWireFixture()
  : shouldRunCostFixture
    ? runCostAuthorisedFixture()
    : run()
).catch(async (error) => {
  if (shouldRunWireFixture || shouldRunCostFixture) {
    const report = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      mode: shouldRunWireFixture ? 'wire-fixture' : 'cost-authorised-fixture',
      checkedAt: new Date().toISOString(),
    };
    await mkdir(outputDir, { recursive: true });
    await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
    console.error(report.error);
    process.exit(1);
    return;
  }
  const errorCategory = configuredProviderErrorCategory(error);
  const report = {
    ok: false,
    mode: 'configured-provider',
    errorCategory,
    cases: null,
    checkedAt: new Date().toISOString(),
  };
  await mkdir(outputDir, { recursive: true });
  await writeFile(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.error(errorCategory === 'needs-context' ? NO_CONFIGURED_PROVIDER : errorCategory);
  process.exit(1);
});
