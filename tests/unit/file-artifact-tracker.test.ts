import { describe, expect, it } from 'vitest';
import { join, resolve } from 'node:path';
import { createFileArtifactTracker } from '../../electron/modules/agent-bridge/kernel/file-artifact-tracker';

const temporaryPath = '/Users/example/Desktop/临时.txt';
const finalPath = '/Users/example/Desktop/最新版.txt';

function observeEditorWrite(
  tracker: ReturnType<typeof createFileArtifactTracker>,
  options: { complete?: boolean; path?: string } = {}
) {
  tracker.observe({
    type: 'tool_call:start',
    toolUseId: 'write-1',
    toolName: 'editor',
    input: { path: options.path ?? temporaryPath },
  });
  tracker.observe(
    options.complete === false
      ? {
          type: 'tool_call:error',
          toolUseId: 'write-1',
          toolName: 'editor',
          error: 'write failed',
        }
      : {
          type: 'tool_call:complete',
          toolUseId: 'write-1',
          toolName: 'editor',
          output: 'File created successfully',
        }
  );
}

function observeRunCommands(
  tracker: ReturnType<typeof createFileArtifactTracker>,
  command: string,
  output: string
) {
  tracker.observe({
    type: 'tool_call:start',
    toolUseId: 'move-1',
    toolName: 'run_commands',
    input: { commands: [command] },
  });
  tracker.observe({
    type: 'tool_call:complete',
    toolUseId: 'move-1',
    toolName: 'run_commands',
    output,
  });
}

describe('file artifact tracker', () => {
  it('resolves project-relative writes against the run workspace', () => {
    const workspace = resolve('workspace', 'project');
    const projectPath = join(workspace, 'notes.txt');
    const tracker = createFileArtifactTracker({
      basePath: workspace,
      pathExists: (path) => path === projectPath,
    });

    observeEditorWrite(tracker, { path: 'notes.txt' });

    expect(tracker.finalArtifacts().map((artifact) => artifact.value)).toEqual([projectPath]);
  });

  it('keeps only the final path after a successful editor write and mv', () => {
    const tracker = createFileArtifactTracker({ pathExists: (path) => path === finalPath });
    observeEditorWrite(tracker);

    const command = `mv ${temporaryPath} ${finalPath}`;
    observeRunCommands(tracker, command, `${command}\nsuccess: true`);

    expect(tracker.finalArtifacts()).toEqual([
      {
        type: 'artifact',
        kind: 'file',
        value: finalPath,
        title: '最新版.txt',
      },
    ]);
  });

  it('tracks a successful structured mv command using the same argv shape as run_commands', () => {
    const tracker = createFileArtifactTracker({ pathExists: (path) => path === finalPath });
    observeEditorWrite(tracker);
    const rendered =
      process.platform === 'win32'
        ? `"mv" "${temporaryPath}" "${finalPath}"`
        : `'mv' '${temporaryPath}' '${finalPath}'`;

    tracker.observe({
      type: 'tool_call:start',
      toolUseId: 'structured-move',
      toolName: 'run_commands',
      input: { commands: [{ command: 'mv', args: [temporaryPath, finalPath] }] },
    });
    tracker.observe({
      type: 'tool_call:complete',
      toolUseId: 'structured-move',
      toolName: 'run_commands',
      output: `${rendered}\nsuccess: true`,
    });

    expect(tracker.finalArtifacts().map((artifact) => artifact.value)).toEqual([finalPath]);
  });

  it('does not replace a candidate after a failed rename', () => {
    const tracker = createFileArtifactTracker({ pathExists: (path) => path === temporaryPath });
    observeEditorWrite(tracker);

    const command = `mv ${temporaryPath} ${finalPath}`;
    observeRunCommands(tracker, command, `${command}\nsuccess: false`);

    expect(tracker.finalArtifacts().map((artifact) => artifact.value)).toEqual([temporaryPath]);
  });

  it('does not publish failed writes or missing final files', () => {
    const failedTracker = createFileArtifactTracker({ pathExists: () => true });
    observeEditorWrite(failedTracker, { complete: false });
    expect(failedTracker.finalArtifacts()).toEqual([]);

    const missingTracker = createFileArtifactTracker({ pathExists: () => false });
    observeEditorWrite(missingTracker);
    expect(missingTracker.finalArtifacts()).toEqual([]);
  });

  it('ignores complex shell commands instead of guessing their side effects', () => {
    const tracker = createFileArtifactTracker({ pathExists: () => true });
    const command = `mv ${temporaryPath} ${finalPath} && echo done`;
    observeRunCommands(tracker, command, `${command}\nsuccess: true`);

    expect(tracker.finalArtifacts()).toEqual([]);
  });

  it('deduplicates repeated writes to the same final path', () => {
    const tracker = createFileArtifactTracker({ pathExists: (path) => path === finalPath });
    observeEditorWrite(tracker, { path: finalPath });

    tracker.observe({
      type: 'tool_call:start',
      toolUseId: 'write-2',
      toolName: 'write_file',
      input: { filePath: finalPath },
    });
    tracker.observe({
      type: 'tool_call:complete',
      toolUseId: 'write-2',
      toolName: 'write_file',
      output: 'ok',
    });

    expect(tracker.finalArtifacts()).toHaveLength(1);
  });
});
