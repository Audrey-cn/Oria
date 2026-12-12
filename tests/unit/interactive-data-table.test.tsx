import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { FilePreview } from '../../src/modules/oria-shell/components/FilePreview';
import { InteractiveDataTable } from '../../src/shared/ui/InteractiveDataTable';

afterEach(cleanup);

it('preserves quoted cells, sorts numerically in both directions and restores file order', () => {
  const { container } = render(
    <InteractiveDataTable
      content={'City,Total\n"Paris, France",12\nSeoul,2\nOslo,30'}
      delimiter=","
      language="en"
    />
  );
  const cities = () =>
    [...container.querySelectorAll('tbody tr')].map((row) => row.firstChild?.textContent);
  expect(cities()).toEqual(['Paris, France', 'Seoul', 'Oslo']);
  const header = screen.getByRole('columnheader', { name: 'Total' });
  const sort = screen.getByRole('button', { name: 'Total' });
  fireEvent.click(sort);
  expect(header.getAttribute('aria-sort')).toBe('ascending');
  expect(cities()).toEqual(['Seoul', 'Paris, France', 'Oslo']);
  fireEvent.click(sort);
  expect(header.getAttribute('aria-sort')).toBe('descending');
  expect(cities()).toEqual(['Oslo', 'Paris, France', 'Seoul']);
  fireEvent.click(sort);
  expect(header.hasAttribute('aria-sort')).toBe(false);
  expect(cities()).toEqual(['Paris, France', 'Seoul', 'Oslo']);
  expect(screen.getByRole('cell', { name: '12' }).classList.contains('tabular-nums')).toBe(true);

  fireEvent.change(screen.getByRole('searchbox', { name: 'Filter rows…' }), {
    target: { value: 'FRANCE' },
  });
  expect(cities()).toEqual(['Paris, France']);
  expect(screen.getByRole('status').textContent).toContain('1 / 3 rows');
});

it('uses the shared table for a Workbench TSV and allows switching to source', () => {
  const content = '地区\t总数\n北京\t12';
  const { container } = render(
    <FilePreview
      language="zh"
      target={{
        kind: 'file',
        path: '/workspace/results.TSV',
        source: '/workspace/results.TSV',
        label: 'results.TSV',
        language: 'text',
        previewKind: 'text',
        content,
        truncated: false,
        byteSize: 22,
      }}
    />
  );
  expect(screen.getByRole('button', { name: '表格' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByRole('cell', { name: '北京' })).toBeTruthy();
  expect(screen.getByRole('searchbox', { name: '筛选表格…' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '源码' }));
  expect(screen.queryByRole('table')).toBeNull();
  expect(
    [...container.querySelectorAll('[data-line-content]')]
      .map((line) => line.textContent)
      .join('\n')
  ).toBe(content);
});
