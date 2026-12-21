import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MermaidDiagram } from '../../src/shared/ui/MermaidDiagram';

const state = vi.hoisted(() => ({ theme: 'light', render: vi.fn(), initialize: vi.fn() }));
vi.mock('mermaid', () => ({ default: { initialize: state.initialize, render: state.render } }));
vi.mock('../../src/shared/hooks/useTheme', () => ({ useTheme: () => ({ resolved: state.theme }) }));

describe('Mermaid interactive card', () => {
  it('removes Mermaid intrinsic inline width caps so zoom can exceed source dimensions', async () => {
    state.render.mockResolvedValueOnce({
      svg: '<svg viewBox="0 0 100 100" width="100%" style="max-width: 100px;"><text>Diagram</text></svg>',
    });
    const { container } = render(<MermaidDiagram chart="flowchart TD\nA-->B" />);
    await waitFor(() =>
      expect(container.querySelector('[data-mermaid-viewport] svg')).not.toBeNull()
    );
    const svg = container.querySelector('[data-mermaid-viewport] svg') as SVGSVGElement;
    expect(svg.style.maxWidth).toBe('none');
    expect(svg.style.width).toBe('100%');
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect((svg.parentElement as HTMLElement).style.width).toBe('125%');
  });
  beforeEach(() => {
    state.theme = 'light';
    state.render
      .mockReset()
      .mockResolvedValue({ svg: '<svg viewBox="0 0 100 100"><text>Diagram</text></svg>' });
    state.initialize.mockClear();
  });

  it.each(['flowchart TD\nA-->B', 'mindmap\n  root((Root))', 'sequenceDiagram\nA->>B: hello'])(
    'renders %s with source copy and bounded zoom controls',
    async (chart) => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const { container } = render(<MermaidDiagram chart={chart} />);
      await waitFor(() =>
        expect(container.querySelector('[data-mermaid-viewport] svg')).not.toBeNull()
      );
      fireEvent.click(screen.getByRole('button', { name: 'Copy source' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(chart));
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      expect(container.querySelector('[data-mermaid-viewport]')?.getAttribute('data-zoom')).toBe(
        '1.25'
      );
      fireEvent.click(screen.getByRole('button', { name: 'Zoom out' }));
      expect(container.querySelector('[data-mermaid-viewport]')?.getAttribute('data-zoom')).toBe(
        '1'
      );
      fireEvent.click(screen.getByRole('button', { name: 'Zoom in' }));
      fireEvent.click(screen.getByRole('button', { name: 'Reset zoom' }));
      expect(container.querySelector('[data-mermaid-viewport]')?.getAttribute('data-zoom')).toBe(
        '1'
      );
    }
  );

  it('rerenders on theme changes and shows source after a syntax error', async () => {
    const { container, rerender } = render(<MermaidDiagram chart="flowchart TD\nA-->B" />);
    await waitFor(() =>
      expect(container.querySelector('[data-mermaid-viewport] svg')).not.toBeNull()
    );
    state.theme = 'dark';
    rerender(<MermaidDiagram chart="flowchart TD\nA-->B" />);
    await waitFor(() =>
      expect(state.initialize).toHaveBeenLastCalledWith(
        expect.objectContaining({
          theme: 'dark',
          layout: 'dagre',
          securityLevel: 'strict',
          fontFamily:
            '-apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif',
          flowchart: expect.objectContaining({
            padding: 18,
            wrappingWidth: 280,
          }),
        })
      )
    );
    const { default: mermaid } = await vi.importActual<typeof import('mermaid')>('mermaid');
    mermaid.initialize(state.initialize.mock.lastCall![0]);
    const result = await mermaid.render('themeCheck', 'flowchart TD\nA[Start] --> B[End]');
    expect(result.warnings ?? []).toEqual([]);
    const svg = new DOMParser().parseFromString(result.svg, 'image/svg+xml');
    expect(svg.querySelector('foreignObject')).toBeNull();
    expect(svg.querySelector('text')?.textContent).toContain('Start');

    state.render.mockRejectedValueOnce(new Error('Invalid diagram'));
    rerender(<MermaidDiagram chart="invalid diagram source" />);
    await waitFor(() =>
      expect(container.querySelector('pre')?.textContent).toBe('invalid diagram source')
    );
    expect(screen.getByRole('status').textContent).toContain('could not');
    expect(screen.queryByRole('button', { name: 'Zoom in' })).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Copy source' }) as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it('normalizes the legacy ELK header for the real Mermaid parser and preserves original source', async () => {
    const { default: realMermaid } = await vi.importActual<typeof import('mermaid')>('mermaid');
    const chart = '  flowchart-elk TD\nA[Original] --> B';
    state.render.mockImplementationOnce(async (_id: string, normalized: string) => {
      realMermaid.initialize({ startOnLoad: false, layout: 'dagre' });
      const parsed = await realMermaid.parse(normalized);
      expect(parsed).toMatchObject({ diagramType: 'flowchart-v2' });
      expect(normalized).toBe('  flowchart TD\nA[Original] --> B');
      return { svg: '<svg><text>Original</text></svg>' };
    });
    const { container } = render(<MermaidDiagram chart={chart} language="en" />);
    expect(await screen.findByRole('button', { name: 'Zoom in' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Source' }));
    expect(container.querySelector('pre code')?.textContent).toBe(chart);
    expect(screen.queryByRole('button', { name: 'Zoom out' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Diagram' }));
    expect(container.querySelector('[data-mermaid-viewport] svg')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset zoom' }).textContent).toBe('100%');
  });

  it('ignores a stale rendering result after the chart changes', async () => {
    let resolveOld!: (value: { svg: string }) => void;
    state.render.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        })
    );
    const { container, rerender } = render(<MermaidDiagram chart="old" />);
    await waitFor(() => expect(state.render).toHaveBeenCalled());
    rerender(<MermaidDiagram chart="new" />);
    expect(container.querySelector('[data-mermaid-viewport]')).toBeNull();
    await act(async () => resolveOld({ svg: '<svg><text>Old</text></svg>' }));
    await waitFor(() =>
      expect(container.querySelector('[data-mermaid-viewport] svg')?.textContent).toBe('Diagram')
    );
    expect(container.querySelector('[data-mermaid-viewport] svg')?.textContent).toBe('Diagram');
  });
});
