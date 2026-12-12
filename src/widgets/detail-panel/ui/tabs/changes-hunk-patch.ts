/** Keep Git's original headers and newline markers; never reconstruct patches from rendered lines. */
export function extractHunkPatch(diff: string, filePath: string, hunkIndex: number): string | null {
  if (!Number.isInteger(hunkIndex) || hunkIndex < 0) return null;
  const decodePath = (value: string) => {
    const path = value.split('\t')[0];
    try {
      const quoted = path.replace(/(?:\\[0-7]{1,3})+/g, (encoded) => {
        const percentBytes = encoded.replace(
          /\\([0-7]{1,3})/g,
          (_match, octal: string) => `%${Number.parseInt(octal, 8).toString(16).padStart(2, '0')}`
        );
        return JSON.stringify(decodeURIComponent(percentBytes)).slice(1, -1);
      });
      return (path.startsWith('"') ? (JSON.parse(quoted) as string) : path).replace(/^[ab]\//, '');
    } catch {
      return '';
    }
  };
  const files = diff.split(/(?=^diff --git )/m).filter((file) => file.trim());
  for (const file of files) {
    const lines = file.split('\n');
    const oldPath = lines.find((line) => line.startsWith('--- '))?.slice(4);
    const newPath = lines.find((line) => line.startsWith('+++ '))?.slice(4);
    const matches = (path: string | undefined) => {
      const decoded = decodePath(path ?? '');
      return decoded === filePath || (files.length === 1 && decoded.endsWith(`/${filePath}`));
    };
    if (!matches(newPath) && !matches(oldPath)) continue;
    const starts = lines.flatMap((line, index) =>
      /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.test(line) ? [index] : []
    );
    const start = starts[hunkIndex];
    if (start === undefined) return null;
    const header = lines.slice(0, starts[0]);
    const hunk = lines.slice(start, starts[hunkIndex + 1] ?? lines.length);
    while (hunk.at(-1) === '') hunk.pop();
    return [...header, ...hunk, ''].join('\n');
  }
  return null;
}
