const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const APP_ROOT = path.join(__dirname, '..');
const results = [];
let mainWindow;

function log(category, name, passed, detail) {
  results.push({ category, name, passed, detail });
  const icon = passed ? '✅' : '❌';
  console.log(`${icon} [${category}] ${name}${detail ? ': ' + detail : ''}`);
}

async function runTests() {
  console.log('\n=== Electron Runtime Verification ===\n');

  require(path.join(APP_ROOT, 'dist', 'electron', 'app', 'index.js'));
  const { registerIpcHandlers } = require(
    path.join(APP_ROOT, 'dist', 'electron', 'ipc', 'index.js')
  );
  registerIpcHandlers();

  await app.whenReady();
  await new Promise((r) => setTimeout(r, 1000));

  const { createMainWindow, getMainWindow } = require(
    path.join(APP_ROOT, 'dist', 'electron', 'app', 'main-window.js')
  );
  createMainWindow();
  await new Promise((r) => setTimeout(r, 3000));

  mainWindow = getMainWindow();
  if (!mainWindow) {
    console.log('❌ No window');
    app.quit();
    return;
  }

  const wc = mainWindow.webContents;
  log(
    'app',
    'window created',
    true,
    `${mainWindow.getBounds().width}x${mainWindow.getBounds().height}`
  );

  const hasApi = await wc.executeJavaScript('typeof window.electronAPI === "object"');
  log('app', 'electronAPI exposed', hasApi);
  if (!hasApi) {
    printSummary();
    return;
  }

  const tests = [
    [
      'session-store',
      'getSessions',
      'window.electronAPI.store.getSessions()',
      (v) => Array.isArray(v),
      (v) => `count: ${v?.length ?? 0}`,
    ],
    [
      'model-settings',
      'get',
      'window.electronAPI.modelSettings.get()',
      (v) => !!v,
      (v) => `provider: ${v?.modelProvider || 'N/A'}`,
    ],
    [
      'sandbox',
      'allow safe',
      'window.electronAPI.sandbox.validateCommand("node --version")',
      (v) => v?.allowed === true,
      (v) => `allowed: ${v?.allowed}`,
    ],
    [
      'sandbox',
      'block dangerous',
      'window.electronAPI.sandbox.validateCommand("rm -rf /")',
      (v) => v?.allowed === false,
      (v) => `reason: ${v?.reason?.slice(0, 60)}`,
    ],
    [
      'usage-tracker',
      'getSummary',
      'window.electronAPI.usageTracker.getSummary("month")',
      (v) => Array.isArray(v),
      (v) => `entries: ${v?.length ?? 0}`,
    ],
    [
      'usage-tracker',
      'getTotalCost',
      'window.electronAPI.usageTracker.getTotalCost("month")',
      (v) => typeof v === 'number',
      (v) => `$${v?.toFixed(4)}`,
    ],
    [
      'logger',
      'writeLog',
      'window.electronAPI.logger.writeLog("info","verify","test")',
      () => true,
      () => 'sent',
    ],
    [
      'logger',
      'getLogDir',
      'window.electronAPI.logger.getLogDir()',
      (v) => typeof v === 'string',
      (v) => v || 'N/A',
    ],
    [
      'notifications',
      'isSupported',
      'window.electronAPI.notifications.isSupported()',
      (v) => typeof v === 'boolean',
      (v) => `${v}`,
    ],
    [
      'git-panel',
      'getStatus',
      `window.electronAPI.gitPanel.getStatus(${JSON.stringify(process.cwd())})`,
      (v) => !!v,
      (v) => `branch: ${v?.branch || 'N/A'}`,
    ],
    [
      'provider-registry',
      'list',
      'window.electronAPI.providerRegistry.list()',
      (v) => Array.isArray(v),
      (v) => `count: ${v?.length ?? 0}`,
    ],
    [
      'change-tracker',
      'getChangesState',
      `window.electronAPI.changeTracker.getChangesState({rootPath:${JSON.stringify(process.cwd())}})`,
      (v) => !!v && typeof v === 'object',
      (v) => `ok: ${v?.ok ?? 'N/A'}`,
    ],
    [
      'context-engine',
      'compactSession',
      'typeof window.electronAPI.contextEngine.compactSession === "function"',
      (v) => v === true,
      (v) => `${v}`,
    ],
    [
      'tool-registry',
      'getCapabilities',
      'window.electronAPI.tool.getCapabilities()',
      (v) => !!v,
      (v) => `type: ${typeof v}`,
    ],
    [
      'mcp',
      'getConnections',
      'window.electronAPI.mcp.getConnections()',
      (v) => Array.isArray(v),
      (v) => `count: ${v?.length ?? 0}`,
    ],
    [
      'automations',
      'list',
      'window.electronAPI.automations.list()',
      (v) => v !== undefined,
      (v) => `type: ${typeof v}, count: ${Array.isArray(v) ? v.length : 'N/A'}`,
    ],
  ];

  for (const [cat, name, js, check, detail] of tests) {
    try {
      const result = await wc.executeJavaScript(js);
      log(cat, name, check(result), detail(result));
    } catch (e) {
      log(cat, name, false, e.message?.slice(0, 120));
    }
  }

  // Session resume
  try {
    const sessions = await wc.executeJavaScript('window.electronAPI.store.getSessions()');
    if (sessions && sessions.length > 0) {
      const sid = sessions[0].id;
      const resume = await wc.executeJavaScript(`window.electronAPI.store.resumeSession("${sid}")`);
      log('session-store', 'resumeSession', !!resume, `sid: ${sid.slice(0, 20)}`);
    } else {
      log('session-store', 'resumeSession', true, 'no sessions (fresh install)');
    }
  } catch (e) {
    log('session-store', 'resumeSession', false, e.message?.slice(0, 120));
  }

  // webviewTag
  try {
    const hasWebview = await wc.executeJavaScript(
      'typeof document.createElement("webview") !== "undefined"'
    );
    log('app', 'webviewTag enabled', hasWebview);
  } catch (e) {
    log('app', 'webviewTag enabled', false, e.message?.slice(0, 120));
  }

  // Verify log file exists
  try {
    const logDir = await wc.executeJavaScript('window.electronAPI.logger.getLogDir()');
    if (logDir) {
      const files = fs.readdirSync(logDir).filter((f) => f.endsWith('.log'));
      log('logger', 'log files exist', files.length > 0, `files: ${files.length}`);
    }
  } catch (e) {
    log('logger', 'log files exist', false, e.message?.slice(0, 120));
  }

  printSummary();
}

function printSummary() {
  console.log('\n=== Summary ===\n');
  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;
  console.log(`Total: ${results.length} | Passed: ${passed} | Failed: ${failed}`);

  if (failed > 0) {
    console.log('\nFailed tests:');
    results
      .filter((r) => !r.passed)
      .forEach((r) => {
        console.log(`  ❌ [${r.category}] ${r.name}: ${r.detail}`);
      });
  }

  const reportPath = path.join(APP_ROOT, 'test-results', 'electron-runtime.json');
  try {
    fs.mkdirSync(path.dirname(reportPath), { recursive: true });
    fs.writeFileSync(
      reportPath,
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          results,
          summary: { total: results.length, passed, failed },
        },
        null,
        2
      )
    );
    console.log(`\nReport: ${reportPath}`);
  } catch {
    /* ignore */
  }

  mainWindow?.close();
  app.quit();
}

runTests().catch((e) => {
  console.error('Fatal:', e);
  app.quit();
});
