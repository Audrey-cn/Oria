export function formatMcpArgs(args: string[] | undefined): string {
  return JSON.stringify(args ?? []);
}

export function parseMcpArgs(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error('Arguments must be a valid JSON array of strings.');
  }
  if (!Array.isArray(parsed)) {
    throw new Error('Arguments must be a JSON array.');
  }
  if (parsed.some((entry) => typeof entry !== 'string')) {
    throw new Error('Arguments must contain only strings.');
  }
  return [...parsed];
}
