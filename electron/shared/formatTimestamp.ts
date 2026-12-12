export function formatTimestamp(value?: number): string | undefined {
  if (!value) return undefined;
  return new Date(value).toISOString();
}
