import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CompanionMicroPanel } from '../../src/companion/CompanionMicroPanel';
import { extractPeek, isEnglishUi } from '../../src/companion/companionPeek';

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('probes full CSV locally and respects the current language setting', async () => {
  localStorage.setItem('oria-settings', JSON.stringify({ language: 'en' }));
  expect(isEnglishUi()).toBe(true);
  const file = new File(['name,value\na,1\nb,2\n'], 'data.csv', { type: 'text/csv' });
  const peek = await extractPeek({ files: [file] } as unknown as DataTransfer);
  expect(peek?.kind).toBe('tabular');
  expect(peek?.facts?.summary).toMatch(/2 rows · 2 cols/);
  expect(peek?.facts?.badge).toBe('0-token local probe');
});

it('shows a dismissible digest, heartbeat header and close action', async () => {
  const onClose = vi.fn();
  const onRestore = vi.fn();
  const approvalAction = vi.fn().mockResolvedValue('succeeded');
  vi.stubGlobal('electronAPI', { companion: { surface: 'companion', approvalAction } });
  render(
    <CompanionMicroPanel
      snapshot={{
        runningCount: 0,
        pendingApprovalCount: 0,
        deliveredCount: 1,
        engineStatus: 'ready',
        items: [
          {
            id: 'd',
            title: 'Report',
            detail: 'Summary',
            status: 'delivered',
            restoreMode: 'workbench',
          },
        ],
        chiefBotAppearance: { silhouette: 'luma', accentColor: '#fff', name: 'Nova' },
      }}
      onRestore={onRestore}
      onClose={onClose}
    />
  );
  expect(screen.getByText('Nova')).toBeInTheDocument();
  expect(screen.getAllByText('Report')).toHaveLength(1);
  fireEvent.click(screen.getByText('Report'));
  expect(screen.getByText(/Summary/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '打开任务' }));
  await waitFor(() =>
    expect(approvalAction).toHaveBeenCalledWith({ action: 'inspect', itemId: 'd' })
  );
  expect(onRestore).not.toHaveBeenCalled();
  const dismiss = screen.getByRole('button', { name: '关闭摘要' });
  await waitFor(() => expect(dismiss).toBeEnabled());
  fireEvent.click(dismiss);
  expect(screen.queryByText('Report')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '收起小窗' }));
  expect(onClose).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.getByText('Nova')).toBeInTheDocument());
});

it('probes JSON, text, TSV and images without sending a request', async () => {
  const probe = (file: File) => extractPeek({ files: [file] } as unknown as DataTransfer);
  expect((await probe(new File(['{"a":1,"b":2}'], 'a.json')))?.facts?.summary).toContain('2 个键');
  expect((await probe(new File(['[1,2,3]'], 'a.json')))?.facts?.summary).toContain('3 项');
  expect((await probe(new File(['first\nsecond\n'], 'a.log')))?.facts?.summary).toContain('2 行');
  expect((await probe(new File(['a\tb\n1\t2\n'], 'a.tsv')))?.facts?.summary).toContain(
    '1 行 · 2 列'
  );
  expect((await probe(new File(['abc'], 'a.png', { type: 'image/png' })))?.facts?.summary).toBe(
    '3 B'
  );
});

it('renders dropped facts, table actions and verifiable approval controls', async () => {
  const onApproval = vi.fn().mockResolvedValue('succeeded');
  vi.stubGlobal('electronAPI', { companion: { surface: 'companion', approvalAction: onApproval } });
  const snapshot = {
    runningCount: 0,
    pendingApprovalCount: 1,
    deliveredCount: 0,
    items: [
      {
        id: 'a',
        title: 'Change',
        status: 'pending-approval' as const,
        approvalId: '1',
        decisions: ['approve' as const],
      },
    ],
    chiefBotAppearance: { silhouette: 'luma', accentColor: '#fff', name: 'Nova' },
  };
  render(<CompanionMicroPanel snapshot={snapshot} onRestore={() => {}} />);
  const panel = screen.getByRole('region', { name: '桌面伙伴' });
  fireEvent.dragOver(panel);
  expect(screen.getByText('松开即可在本地预览')).toBeInTheDocument();
  fireEvent.drop(panel, { dataTransfer: { files: [new File(['a,b\n1,2'], 'data.csv')] } });
  expect(await screen.findByTestId('companion-peek-fact-chip')).toHaveTextContent('1 行 · 2 列');
  expect(screen.getByRole('button', { name: '清洗汇总' })).toBeInTheDocument();
  fireEvent.click(screen.getByText('Change'));
  fireEvent.click(screen.getByRole('button', { name: '仅允许这次' }));
  expect(onApproval).toHaveBeenCalledWith({ action: 'approve', itemId: 'a', approvalId: '1' });
  expect(await screen.findByText('已允许这次 · Change')).toBeInTheDocument();
});
