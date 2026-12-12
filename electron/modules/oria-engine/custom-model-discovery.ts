import type { OriaCoreConnectionTestResult, OriaCoreCustomProviderMutation } from './service-types';

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

type Mode = OriaCoreCustomProviderMutation['apiMode'];

export async function previewCustomModels(
  input: OriaCoreCustomProviderMutation
): Promise<OriaCoreConnectionTestResult> {
  const endpoint = new URL(input.baseUrl);
  const suppliedPath = endpoint.pathname.replace(/\/+$/u, '');
  endpoint.pathname = suppliedPath.replace(
    /\/(chat\/completions|responses|messages|completions)$/iu,
    ''
  );
  endpoint.hash = '';
  const apiKey = input.preview?.apiKey;
  const preferred: Mode =
    /\/messages$/iu.test(suppliedPath) || /(?:^|\.)anthropic\.com$/iu.test(endpoint.hostname)
      ? 'anthropic_messages'
      : /\/responses$/iu.test(suppliedPath)
        ? 'codex_responses'
        : input.apiMode;
  const modes: Mode[] = input.preview?.auto
    ? [preferred, preferred === 'anthropic_messages' ? 'chat_completions' : 'anthropic_messages']
    : [input.apiMode];
  const base = endpoint.pathname.replace(/\/+$/u, '');
  const paths = new Set([
    `${base}/models`,
    base.endsWith('/v1') ? `${base.slice(0, -3)}/models` : `${base}/v1/models`,
  ]);
  const signal = AbortSignal.timeout(5000);
  let reachable = false;

  for (const mode of modes) {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (mode === 'anthropic_messages') {
      headers['anthropic-version'] = '2023-06-01';
      if (apiKey) headers['x-api-key'] = apiKey;
    } else if (apiKey) {
      headers.Authorization = `Bearer ${apiKey}`;
    }
    for (const path of paths) {
      const candidate = new URL(endpoint);
      candidate.pathname = path;
      try {
        const response = await fetch(candidate, { headers, redirect: 'error', signal });
        reachable = true;
        if (!response.ok) continue;
        const payload = record(await response.json());
        const rows = payload?.data ?? payload?.models;
        if (!Array.isArray(rows)) continue;
        const entries = new Map<
          string,
          NonNullable<OriaCoreConnectionTestResult['entries']>[number]
        >();
        const quarantined: string[] = [];
        const expectedProvider = input.provider;
        for (const raw of rows.slice(0, 10000)) {
          const row = record(raw);
          const id = typeof raw === 'string' ? raw : (row.id ?? row.model);
          if (typeof id !== 'string' || !id.trim() || id.trim().length > 512) continue;
          // An endpoint may expose models made by other vendors. Its explicit
          // route identity, when present, must agree with its declared catalog.
          if (
            typeof payload.provider === 'string' &&
            typeof row?.provider === 'string' &&
            row.provider !== payload.provider &&
            row.provider !== expectedProvider
          ) {
            quarantined.push(id.trim());
            continue;
          }
          entries.set(id.trim(), {
            id: id.trim(),
            featured: row?.featured === true,
            capabilities: {
              type: record(row.capabilities).type ?? row.type,
              modality: row?.modality,
              modalities: row?.modalities,
              output_modalities:
                row?.output_modalities ?? record(row.architecture).output_modalities,
              capabilities: row?.capabilities,
            },
          });
        }
        return {
          ok: true,
          reachable,
          models: [...entries.keys()],
          entries: [...entries.values()],
          apiMode: mode,
          quarantined,
        };
      } catch {
        if (signal.aborted) return { ok: false, reachable, models: [] };
      }
    }
  }
  return { ok: false, reachable, models: [] };
}
