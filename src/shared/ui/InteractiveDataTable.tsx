import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from 'lucide-react';
import { parseArtifactTable } from '../lib/artifactSnippet';

interface SortOrder {
  column: number;
  ascending: boolean;
}

function numericCell(value: string): boolean {
  return (
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value))
  );
}

export function InteractiveDataTable({
  content,
  delimiter,
  language,
}: {
  content: string;
  delimiter: ',' | '\t';
  language: 'zh' | 'en';
}) {
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<SortOrder | null>(null);
  const zh = language === 'zh';
  const filterLabel = zh ? '筛选表格…' : 'Filter rows…';
  const { header, body, columns, numeric } = useMemo(() => {
    const rows = parseArtifactTable(content, delimiter);
    const [header = [], ...body] = rows;
    const columns = Array.from(
      { length: rows.reduce((count, row) => Math.max(count, row.length), 0) },
      (_, index) => index
    );
    const numeric = columns.map((column) => {
      const values = body.map((row) => row[column]?.trim()).filter(Boolean);
      return values.length > 0 && values.every(numericCell);
    });
    return { header, body, columns, numeric };
  }, [content, delimiter]);

  const visible = useMemo(() => {
    const query = filter.trim().toLocaleLowerCase();
    const rows = body
      .map((cells, index) => ({ cells, index }))
      .filter(
        ({ cells }) => !query || cells.some((cell) => cell.toLocaleLowerCase().includes(query))
      );
    if (!sort || sort.column >= columns.length) return rows;
    const direction = sort.ascending ? 1 : -1;
    const collator = new Intl.Collator(language, { sensitivity: 'base' });
    return rows.sort((a, b) => {
      const left = a.cells[sort.column]?.trim() ?? '';
      const right = b.cells[sort.column]?.trim() ?? '';
      if (!left || !right) return Number(!left) - Number(!right);
      const order = numeric[sort.column]
        ? Number(left) - Number(right)
        : collator.compare(left, right);
      return direction * order;
    });
  }, [body, columns.length, filter, language, numeric, sort]);

  return (
    <div
      data-interactive-data-table
      className="flex h-full min-h-0 flex-1 flex-col bg-panel text-text-200"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
        <span
          role="status"
          className="rounded-md bg-control px-2 py-1 text-xs tabular-nums text-text-400"
        >
          {visible.length === body.length ? body.length : `${visible.length} / ${body.length}`}{' '}
          {zh ? '行' : body.length === 1 ? 'row' : 'rows'}
        </span>
        <label className="flex min-w-0 max-w-full items-center gap-1.5 rounded-md border border-border-subtle bg-control px-2 text-text-400 focus-within:border-accent">
          <Search size={13} className="shrink-0" aria-hidden="true" />
          <input
            type="search"
            aria-label={filterLabel}
            placeholder={filterLabel}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            className="h-7 min-w-0 bg-transparent text-xs text-text-100 placeholder:text-text-400 focus:outline-none"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-separate border-spacing-0 text-[13px]">
          <thead className="sticky top-0 z-10 bg-panel-elevated">
            <tr>
              {columns.map((column) => {
                const active = sort?.column === column;
                const Icon = active ? (sort.ascending ? ArrowUp : ArrowDown) : ArrowUpDown;
                return (
                  <th
                    key={column}
                    scope="col"
                    aria-sort={active ? (sort.ascending ? 'ascending' : 'descending') : undefined}
                    className="border-b border-border-subtle p-0 font-medium"
                  >
                    <button
                      type="button"
                      className={`flex w-full items-center gap-1.5 whitespace-nowrap px-3 py-2 hover:bg-control-hover focus-visible:outline-accent ${numeric[column] ? 'justify-end text-right tabular-nums' : 'text-left'}`}
                      onClick={() =>
                        setSort((previous) =>
                          previous?.column !== column
                            ? { column, ascending: true }
                            : previous.ascending
                              ? { column, ascending: false }
                              : null
                        )
                      }
                    >
                      {header[column] || (zh ? `第 ${column + 1} 列` : `Column ${column + 1}`)}
                      <Icon
                        size={12}
                        aria-hidden="true"
                        className={active ? 'text-accent' : 'text-text-400'}
                      />
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visible.map(({ cells, index }) => (
              <tr key={index} className="even:bg-control/30 hover:bg-control-hover">
                {columns.map((column) => (
                  <td
                    key={column}
                    className={`whitespace-pre-wrap border-b border-border-subtle px-3 py-1.5 align-top ${numeric[column] ? 'text-right tabular-nums' : 'text-left'}`}
                  >
                    {cells[column]}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!visible.length && (
          <p className="px-3 py-4 text-center text-xs text-text-400">
            {zh ? '没有匹配的数据行' : 'No matching rows'}
          </p>
        )}
      </div>
    </div>
  );
}
