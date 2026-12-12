import { renderToStaticMarkup } from 'react-dom/server';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  OutputArtifacts,
  extractOutputArtifacts,
} from '../../src/modules/chat-shell/components/OutputArtifacts';

describe('output artifacts', () => {
  it('copies the scoped file path from the actions menu and returns focus to its trigger', async () => {
    const writeClipboard = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('electronAPI', { writeClipboard });
    try {
      render(
        <OutputArtifacts
          taskSessionId="s1"
          language="en"
          workspaceRoot="/demo"
          outcome={{
            id: 'r1',
            sessionId: 's1',
            runId: 'r1',
            status: 'complete',
            startedAt: new Date(),
            updatedAt: new Date(),
            outputs: [
              { id: 'preview:bundle', kind: 'file', value: 'dist/bundle.ZIP', title: 'bundle.ZIP' },
            ],
          }}
        />
      );
      expect(
        screen.getByRole('button', { name: 'bundle.ZIP Open with default app ZIP' })
      ).toBeTruthy();
      const actions = screen.getByRole('button', { name: 'More actions · bundle.ZIP' });
      fireEvent.click(actions);
      fireEvent.click(screen.getByRole('menuitem', { name: 'Copy path' }));
      await waitFor(() => expect(writeClipboard).toHaveBeenCalledWith('/demo/dist/bundle.ZIP'));
      expect(document.activeElement).toBe(actions);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('promotes the latest diff summary into a Codex-style change artifact', () => {
    const artifacts = extractOutputArtifacts(
      'Saved: /tmp/docs/report.html\nGenerated URL: https://example.test/preview',
      [
        {
          id: 'step-read',
          kind: 'tool',
          title: 'read_file',
        },
        {
          id: 'step-diff',
          kind: 'diff',
          title: 'File changes',
          diffSummary: {
            fileCount: 2,
            additions: 48,
            deletions: 17,
            hasChanges: true,
            reviewRequired: true,
            reviewStatus: 'pending',
            files: [
              { path: 'src/TurnOutcomeCard.tsx', kind: 'added', additions: 36, deletions: 0 },
              { path: 'src/MessageRows.tsx', kind: 'modified', additions: 12, deletions: 17 },
            ],
          },
        },
      ]
    );

    expect(artifacts[0]).toMatchObject({
      kind: 'change',
      fileCount: 2,
      additions: 48,
      deletions: 17,
      stepIds: ['step-diff'],
    });
    expect(artifacts.find((artifact) => artifact.kind === 'url')).toMatchObject({
      url: 'https://example.test/preview',
    });
    expect(artifacts.find((artifact) => artifact.kind === 'file')).toMatchObject({
      path: '/tmp/docs/report.html',
    });
  });

  it('renders preview cards before the review card with diff stats and file rows', () => {
    const html = renderToStaticMarkup(
      <OutputArtifacts
        taskSessionId="task-1"
        language="zh"
        outcome={{
          id: 'run-1',
          sessionId: 'task-1',
          runId: 'run-1',
          status: 'complete',
          startedAt: new Date('2026-08-22T00:00:00Z'),
          updatedAt: new Date('2026-08-22T00:00:01Z'),
          outputs: [
            { id: 'output', kind: 'file', value: '/tmp/report.html', title: 'report.html' },
          ],
          changes: {
            fileCount: 2,
            additions: 48,
            deletions: 17,
            hasChanges: true,
            files: [
              { path: 'src/TurnOutcomeCard.tsx', kind: 'added', additions: 36, deletions: 0 },
              { path: 'src/MessageRows.tsx', kind: 'modified', additions: 12, deletions: 17 },
            ],
          },
        }}
      />
    );

    expect(html).toContain('已编辑 2 个文件');
    expect(html).toContain('审核');
    expect(html).not.toContain('撤销');
    // New TurnDiffSummaryCard shows summary + expandable list (collapsed by default)
    expect(html).toContain('data-deliverable-pill');
    expect(html).not.toContain('data-preview-card');
    expect(html.indexOf('data-deliverable-pill')).toBeLessThan(
      html.indexOf('data-turn-diff-summary-card')
    );
    expect(html).toContain('data-diff-stat-badge');
    expect(html).toContain('48');
    expect(html).toContain('17');
  });

  it('recognizes a generated TXT file reported with a Chinese file-location label', () => {
    const artifacts = extractOutputArtifacts(
      '文档已生成。\n\n**文件位置：**`/Users/example/Desktop/硬件配置信息.txt`'
    );

    expect(artifacts).toContainEqual({
      kind: 'file',
      path: '/Users/example/Desktop/硬件配置信息.txt',
      label: '/Users/example/Desktop/硬件配置信息.txt',
    });
  });

  it('promotes a structured runtime file artifact into an output card', () => {
    const artifacts = extractOutputArtifacts('', [
      {
        id: 'artifact-report',
        kind: 'artifact',
        title: '硬件配置信息.txt',
        result: '/Users/example/Desktop/硬件配置信息.txt',
      },
    ]);

    expect(artifacts).toContainEqual({
      kind: 'file',
      path: '/Users/example/Desktop/硬件配置信息.txt',
      label: '硬件配置信息.txt',
    });
  });

  it('promotes structured local shell scripts as files instead of URL resources', () => {
    expect(
      extractOutputArtifacts('', [
        {
          id: 'artifact-shell-script',
          kind: 'artifact',
          title: 'setup.sh',
          result: '/tmp/setup.sh',
        },
        {
          id: 'artifact-powershell-script',
          kind: 'artifact',
          title: 'setup.ps1',
          result: 'C:\\tmp\\setup.ps1',
        },
      ])
    ).toEqual([
      { kind: 'file', path: '/tmp/setup.sh', label: 'setup.sh' },
      { kind: 'file', path: 'C:\\tmp\\setup.ps1', label: 'setup.ps1' },
    ]);
  });

  it('does not infer a file artifact from a presentation-shaped summary block', () => {
    expect(
      extractOutputArtifacts('', [
        {
          id: 'summary-report',
          kind: 'summary',
          title: '最新版.txt',
          result: '/Users/example/Desktop/最新版.txt',
        },
      ])
    ).toEqual([]);
  });

  it('does not create a file artifact from an unresolvable relative filename', () => {
    expect(extractOutputArtifacts('新版本已保存为：`最新版.txt`')).toEqual([]);
  });

  it('does not promote referenced install-script URLs from command examples into output cards', () => {
    expect(
      extractOutputArtifacts(`
\`\`\`bash
curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash
iex (irm https://hermes-agent.nousresearch.com/install.ps1)
\`\`\`

信息来源：https://github.com/NousResearch/hermes-agent
`)
    ).toEqual([]);
  });

  it('classifies an explicitly generated remote script separately from a generated web link', () => {
    expect(
      extractOutputArtifacts(
        'Generated script: https://downloads.example.test/bootstrap.sh\nGenerated URL: https://example.test/preview'
      )
    ).toEqual([
      {
        kind: 'remote-file',
        url: 'https://downloads.example.test/bootstrap.sh',
        label: 'bootstrap.sh',
      },
      { kind: 'url', url: 'https://example.test/preview' },
    ]);
  });

  it('renders remote scripts as preview-only script resources instead of URL cards', () => {
    const html = renderToStaticMarkup(
      <OutputArtifacts
        taskSessionId="task-remote-script"
        language="zh"
        outcome={{
          id: 'run-remote-script',
          sessionId: 'task-remote-script',
          runId: 'run-remote-script',
          status: 'complete',
          startedAt: new Date('2026-08-22T00:00:00Z'),
          updatedAt: new Date('2026-08-22T00:00:01Z'),
          outputs: [
            {
              id: 'bootstrap-script',
              kind: 'remote-file',
              value: 'https://downloads.example.test/bootstrap.sh',
              title: 'bootstrap.sh',
              source: 'structured',
            },
          ],
        }}
      />
    );

    expect(html).toContain('远程脚本');
    expect(html).toContain('data-file-type-icon="code"');
    expect(html).toContain('data-artifact-open-mode="preview"');
    expect(html).not.toContain('已生成链接');
  });
});
