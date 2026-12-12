// Companion and thread windows can navigate before the main workspace.
// Recheck existing pages too, since navigating from about:blank emits no window event.
export async function waitForMainRenderer(app, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const main = app.windows().filter((page) => {
      const value = page.url();
      if (!URL.canParse(value)) return false;
      const url = new URL(value);
      return (
        url.protocol === 'file:' &&
        url.pathname.endsWith('/index.html') &&
        !url.searchParams.has('mode')
      );
    });
    if (main.length > 1) throw new Error('Multiple main Electron renderers were created.');
    if (main.length === 1) return main[0];
    if (Date.now() >= deadline) throw new Error('No main Electron renderer was created.');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const TERMINAL_MARKER_PREFIX = '__NEW_CC_TERMINAL_DONE__:';
const ESCAPE_CODE = 0x1b;
const BELL_CODE = 0x07;

function stripTerminalControlSequences(value) {
  let rendered = '';
  for (let index = 0; index < value.length;) {
    if (value.charCodeAt(index) !== ESCAPE_CODE) {
      rendered += value[index];
      index += 1;
      continue;
    }

    const kind = value[index + 1];
    if (kind === '[') {
      index += 2;
      while (index < value.length) {
        const code = value.charCodeAt(index);
        index += 1;
        if (code >= 0x40 && code <= 0x7e) break;
      }
      continue;
    }

    if (kind === ']') {
      index += 2;
      while (index < value.length) {
        if (value.charCodeAt(index) === BELL_CODE) {
          index += 1;
          break;
        }
        if (value.charCodeAt(index) === ESCAPE_CODE && value[index + 1] === '\\') {
          index += 2;
          break;
        }
        index += 1;
      }
      continue;
    }

    index += Math.min(2, value.length - index);
  }
  return rendered;
}

export function unwrapMcpConnections(snapshot) {
  if (Array.isArray(snapshot)) return snapshot;
  if (snapshot && typeof snapshot === 'object' && Array.isArray(snapshot.connections)) {
    return snapshot.connections;
  }
  throw new TypeError('MCP getConnections response must contain a connections array.');
}

export function isExpectedProjectRecord(value, expected) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    value.id === expected.id &&
    value.root_path === expected.rootPath
  );
}

export function extractTerminalCompletion(rawOutput, markerId) {
  if (typeof rawOutput !== 'string') {
    throw new TypeError('Terminal output must be a string.');
  }
  if (typeof markerId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(markerId)) {
    throw new TypeError(
      'Terminal marker id must contain only letters, numbers, underscores, or dashes.'
    );
  }

  const renderedOutput = stripTerminalControlSequences(rawOutput).replace(/\r\n?/g, '\n');
  const markerPrefix = `${TERMINAL_MARKER_PREFIX}${markerId}:`;

  for (const line of renderedOutput.split('\n')) {
    if (!line.startsWith(markerPrefix)) continue;
    const exitCodeText = line.slice(markerPrefix.length);
    if (!/^-?\d+$/.test(exitCodeText)) continue;
    const exitCode = Number(exitCodeText);
    if (!Number.isSafeInteger(exitCode)) continue;
    return { markerLine: `${markerPrefix}${exitCodeText}`, exitCode };
  }

  return null;
}

export function summarizeVerificationChecks(checks) {
  const failedCount = checks.filter((check) => check.status === 'fail').length;
  const passedCount = checks.filter((check) => check.status === 'pass').length;
  const skippedCount = checks.filter((check) => check.status === 'skip').length;

  return {
    failedCount,
    passedCount,
    skippedCount,
    exitCode: failedCount > 0 ? 1 : 0,
  };
}

export function applyVerificationExitCode(checks, runtime = process) {
  const { exitCode } = summarizeVerificationChecks(checks);
  const existingExitCode = Number.isInteger(runtime.exitCode) ? runtime.exitCode : 0;
  runtime.exitCode = Math.max(existingExitCode, exitCode);
  return runtime.exitCode;
}
