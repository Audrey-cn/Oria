export type PluginErrorSource = 'registry' | 'builtin' | 'marketplace' | 'runtime';
export type PluginSourceErrors = Partial<Record<PluginErrorSource, string>>;

export function updatePluginSourceError(
  current: PluginSourceErrors,
  source: PluginErrorSource,
  message: string
): PluginSourceErrors {
  const normalized = message.trim();
  if (!normalized) {
    const next = { ...current };
    delete next[source];
    return next;
  }
  return { ...current, [source]: normalized };
}
