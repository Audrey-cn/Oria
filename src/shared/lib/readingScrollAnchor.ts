/** Keep the first visible conversation row at its reading offset as text wraps. */
export function captureReadingRow(viewport: HTMLElement, selector: string) {
  const rows = viewport.querySelectorAll<HTMLElement>(selector);
  const top = viewport.getBoundingClientRect().top;
  let start = 0;
  let end = rows.length;
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (rows[middle].getBoundingClientRect().bottom <= top) start = middle + 1;
    else end = middle;
  }
  const row = rows[start];
  return row ? { row, offset: row.getBoundingClientRect().top - top } : null;
}

export function scrollTopForReadingRow(
  viewport: HTMLElement,
  anchor: ReturnType<typeof captureReadingRow>,
  fallback: number
) {
  if (!anchor || !viewport.contains(anchor.row) || !viewport.clientWidth) return fallback;
  return (
    viewport.scrollTop +
    anchor.row.getBoundingClientRect().top -
    viewport.getBoundingClientRect().top -
    anchor.offset
  );
}
