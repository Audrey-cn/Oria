import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  ComposerErrorRecovery,
  type ComposerErrorRecoveryProps,
} from '../../src/modules/oria-shell/components/ComposerErrorRecovery';

function renderRecovery(overrides: Partial<ComposerErrorRecoveryProps> = {}) {
  return renderToStaticMarkup(
    <ComposerErrorRecovery
      error="Error invoking remote method 'oria-engine:list-turn-queue'"
      language="zh"
      recovery={{
        retry: true,
        diagnostics: true,
        repair: true,
        settings: true,
      }}
      onRetry={vi.fn()}
      onRunDiagnostics={vi.fn()}
      onOpenSettings={vi.fn()}
      {...overrides}
    />
  );
}

/** Raw transport strings / internal channel names must never reach the rail. */
function expectNoRawLeak(html: string) {
  expect(html).not.toContain('Error invoking remote method');
  expect(html).not.toContain('oria-engine:');
  expect(html).not.toContain('list-turn-queue');
}

describe('Hermes composer recovery rail', () => {
  it('maps wrapped queue-read IPC errors to friendly zh copy with no raw transport strings', () => {
    const html = renderRecovery();

    expect(html).toContain('role="status"');
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('无法加载待发送消息，请重试。');
    expectNoRawLeak(html);
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  it('renders en copy and the three recovery actions for lifecycle errors', () => {
    const html = renderRecovery({
      language: 'en',
      error:
        "Error invoking remote method 'oria-engine:gateway-status': Error: Oria Engine stopped",
    });

    expect(html).toContain('Oria Core is stopped. Start it to continue.');
    expectNoRawLeak(html);
    expect(html).toContain('Retry');
    expect(html).toContain('Run diagnostics');
    expect(html).toContain('Settings');
    expect(html.match(/<button/g)).toHaveLength(3);
  });

  it('shows the matching lifecycle copy for every not-ready gateway state', () => {
    const table: Array<[string, string]> = [
      ['starting', 'Oria Core is starting. Please wait.'],
      ['restarting', 'Oria Core is starting. Please wait.'],
      ['stopped', 'Oria Core is stopped. Start it to continue.'],
      ['stopping', 'Oria Core is stopped. Start it to continue.'],
      ['crashed', 'Oria Core crashed. Run diagnostics or restart it.'],
      ['invalid', 'Oria Core runtime is invalid. Run diagnostics or repair.'],
      ['flaky', 'Oria Core is unavailable. Run diagnostics or open settings.'],
    ];
    for (const [state, copy] of table) {
      const html = renderRecovery({
        language: 'en',
        error: `Error invoking remote method 'oria-engine:send-message': Error: Oria Engine is not ready (${state})`,
      });
      expect(html, `state=${state}`).toContain(copy);
      expectNoRawLeak(html);
    }
  });

  it('maps unknown wrapped channels to the friendly unknown copy', () => {
    const html = renderRecovery({
      language: 'en',
      error: "Error invoking remote method 'oria-engine:push-turn': Error: socket hang up",
    });

    expect(html).toContain('Something went wrong. Try again or run diagnostics.');
    expectNoRawLeak(html);
  });

  it('keeps authored business failures readable with only the Electron wrapper stripped', () => {
    const html = renderRecovery({
      language: 'en',
      error:
        "Error invoking remote method 'oria-engine:send-message': Error: Renderer 3 is not authorized for Hermes session abc",
    });

    expect(html).toContain('Renderer 3 is not authorized for Hermes session abc');
    expect(html).not.toContain('Error invoking remote method');
    expect(html).not.toContain('oria-engine:');
  });

  it('keeps OriaCoreJsonRpcError out of both the body and the title tooltip (R11-D07)', () => {
    const html = renderRecovery({
      language: 'en',
      error:
        "Error invoking remote method 'oria-engine:send-message': Error: OriaCoreJsonRpcError: Revision conflict while saving the turn: the session moved on with 4 newer revisions while this renderer held revision 17.",
    });

    expect(html).toContain('Revision conflict while saving the turn');
    // Body text and the span's title= tooltip use the same message; neither
    // may leak the internal error class name.
    expect(html).not.toMatch(/title="[^"]*OriaCoreJsonRpcError/);
    expect(html).not.toContain('OriaCoreJsonRpcError');
    expectNoRawLeak(html);
  });

  it('maps handler-envelope internals to friendly copy with no envelope leak (Codex P2 nit)', () => {
    const html = renderRecovery({
      language: 'en',
      error: "Error occurred in handler for 'oria-engine:send-message': Error: internal digest",
    });

    expect(html).toContain('Something went wrong. Try again or run diagnostics.');
    expect(html).not.toContain('internal digest');
    expect(html).not.toContain('Error occurred in handler');
    expectNoRawLeak(html);
  });

  it('renders long business messages fully readable (wrap, never truncate-only)', () => {
    const longMessage =
      'Revision conflict while saving the turn: the session moved on with 4 newer revisions ' +
      'while this renderer held revision 17. Reopen the conversation to continue, or retry the ' +
      'send after the latest revision has been loaded into this window without losing context.';
    const html = renderRecovery({
      language: 'en',
      error: `Error invoking remote method 'oria-engine:send-message': Error: ${longMessage}`,
    });

    expect(html).toContain(longMessage);
    expect(html).toContain('break-words');
    expect(html).not.toContain('truncate');
  });

  it('does not render action buttons without a safe handler', () => {
    const html = renderRecovery({
      recovery: { retry: true, diagnostics: true, repair: true, settings: true },
      onRetry: undefined,
      onRunDiagnostics: undefined,
      onOpenSettings: undefined,
    });

    expect(html).toContain('无法加载待发送消息，请重试。');
    expectNoRawLeak(html);
    expect(html).not.toContain('<button');
  });

  it('re-enables pointer events on the rail root so overlay buttons stay clickable (R9N-D03)', () => {
    const html = renderRecovery();
    // The shell mounts the rail inside a pointer-events-none overlay; only the
    // rail root opting back in keeps Retry / Run diagnostics hit-testable.
    expect(html).toMatch(/class="[^"]*pointer-events-auto/);
    expect(html).toContain('<button');
  });
});

describe('Hermes composer rail docking (R9N-D03 + stacking layout contract)', () => {
  function readShellSource(): string {
    return readFileSync(
      resolve(
        process.cwd(),
        'src/modules/oria-shell/components/renderOriaCoreConversationSurface.tsx'
      ),
      'utf8'
    );
  }

  /** The shared bottom-anchored column that holds both floating rails. */
  function dockBlock(shell: string): string {
    const dockAt = shell.indexOf('data-oria-core-composer-dock');
    expect(dockAt).toBeGreaterThan(-1);
    const composerAt = shell.indexOf('data-oria-core-composer', dockAt + 1);
    expect(composerAt).toBeGreaterThan(dockAt);
    return shell.slice(dockAt, composerAt);
  }

  it('anchors one shared click-through dock past the composer form top edge (R9N-D03)', () => {
    const shell = readShellSource();
    const block = dockBlock(shell);
    // Layout, not z-index alone: the shared wrapper is positioned past the
    // composer form's top edge, so the absolute bottom-0 form never occupies
    // the rails' rectangles (the R9N-D03 occlusion of Retry / Run diagnostics).
    expect(block).toContain('pointer-events-none absolute');
    expect(block).toContain('style={{ bottom: composerHeight + 8, right: overviewRightInset }}');
    // The buttons must opt back into hit-testing inside the click-through dock.
    expect(block).toContain('<ComposerErrorRecovery');
    expect(block).toContain('{decisionCard}');
  });

  it('passes sealed vault receipts to the scrollable timeline instead of the composer dock', () => {
    const shell = readShellSource();
    expect(dockBlock(shell)).not.toContain('SealedVaultReceipt');
    const listAt = shell.indexOf('<OriaCoreConversationMessageList');
    const listEnd = shell.indexOf('data-oria-core-composer-dock', listAt);
    const timeline = shell.slice(listAt, listEnd);
    expect(timeline).toContain('timelineTail={');
    expect(timeline).toContain('<SealedVaultReceipt');
    expect(timeline).toContain('chat.revokeVaultReceipt(summary)');
  });

  it('forbids independently-positioned rails sharing one bottom offset (stacking regression)', () => {
    const shell = readShellSource();
    const block = dockBlock(shell);
    // Exactly one bottom anchor — the dock's. Two absolute wrappers each pinned
    // at `bottom: composerHeight + 8` is precisely the overlap regression: the
    // later (error) wrapper painted over the prompt's input + 提交 controls.
    expect(block.match(/style=\{\{ bottom:/g) ?? []).toHaveLength(1);
    for (const rail of ['data-oria-core-error-rail']) {
      const at = block.indexOf(rail);
      expect(at).toBeGreaterThan(-1);
      const openingTag = block.slice(at, block.indexOf('>', at));
      // Rail wrappers are plain in-column boxes: no absolute pinning, no z-index
      // arms race, no independent offsets of their own.
      expect(openingTag).not.toContain('absolute');
      expect(openingTag).not.toContain('bottom:');
      expect(openingTag).not.toContain('style={{');
    }
  });
});
