const generatedDirectoryNames = new Set([
  '.mypy_cache',
  '.pytest_cache',
  '.pytest-cache',
  '.ruff_cache',
  '.venv',
  '__pycache__',
  'node_modules',
]);

const generatedDirectoryPrefixes = ['apps/desktop/build/', 'apps/desktop/dist/'];
const generatedFileNames = new Set(['test_durations.json']);

export function isOriaCoreGeneratedPath(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/').replace(/^\.\//, '');
  const segments = normalized.split('/');
  return (
    segments.some(
      (segment) => generatedDirectoryNames.has(segment) || segment.endsWith('.egg-info')
    ) ||
    generatedDirectoryPrefixes.some((prefix) => normalized.startsWith(prefix)) ||
    generatedFileNames.has(normalized) ||
    /\.py[co]$/.test(normalized)
  );
}
