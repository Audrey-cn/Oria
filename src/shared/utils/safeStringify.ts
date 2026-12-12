export function safeStringify(value: unknown): string {
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(
      value,
      (_, item) => {
        if (typeof item === 'bigint') return item.toString();
        if (typeof item === 'function') return `[Function ${item.name || 'anonymous'}]`;
        if (item && typeof item === 'object') {
          if (seen.has(item)) return '[Circular]';
          seen.add(item);
        }
        return item;
      },
      2
    );
  } catch (error) {
    return error instanceof Error ? `[Unable to render value: ${error.message}]` : String(value);
  }
}
