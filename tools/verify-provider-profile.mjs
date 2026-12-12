#!/usr/bin/env node

const args = new Map();
for (let i = 2; i < process.argv.length; i += 1) {
  const arg = process.argv[i];
  if (!arg.startsWith('--')) continue;
  const key = arg.slice(2);
  const next = process.argv[i + 1];
  if (!next || next.startsWith('--')) {
    args.set(key, 'true');
  } else {
    args.set(key, next);
    i += 1;
  }
}

function printHelp() {
  console.log(`Usage:
  node tools/verify-provider-profile.mjs --url <base-url> [--key <api-key>] [--path <models-path>]
       [--chat] [--provider <id>] [--model <id>] [--reasoning <low|medium|high>] [--max-tokens <n>]

Lists a provider's models, and (with --chat) runs a minimal pre-save completion
probe so a profile can be validated end-to-end (auth + headers + token param +
a real reply) before it is saved.

Examples:
  node tools/verify-provider-profile.mjs --url http://localhost:8000/v1
  node tools/verify-provider-profile.mjs --url http://localhost:4000 --path models
  node tools/verify-provider-profile.mjs --url https://gateway.example.com/v1 --key sk-...
  node tools/verify-provider-profile.mjs --url https://openrouter.ai/api/v1 --key sk-... \\
    --chat --provider openrouter --model openai/gpt-4o
  node tools/verify-provider-profile.mjs --url https://api.anthropic.com/v1 --key sk-... \\
    --chat --provider anthropic --model claude-3-5-haiku-20241022
`);
}

/**
 * Pre-save completion probe. Sends one minimal request shaped for the provider
 * family and returns a short reply preview, exercising auth, headers and the
 * token parameter the real request builder uses.
 */
async function chatProbe({ baseUrl, apiKey, provider, model, reasoning, maxTokens }) {
  const trimmedBase = baseUrl.replace(/\/+$/, '');
  const startedAt = Date.now();

  if (provider === 'anthropic') {
    const response = await fetch(`${trimmedBase}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': apiKey || '',
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
      }),
    });
    const latencyMs = Date.now() - startedAt;
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        `Chat probe failed (${response.status} ${response.statusText}). ${body.slice(0, 180)}`.trim()
      );
    }
    const payload = await response.json();
    const reply = Array.isArray(payload?.content)
      ? payload.content
          .map((part) => part?.text ?? '')
          .join('')
          .trim()
      : '';
    return { model, latencyMs, replyPreview: reply.slice(0, 120) };
  }

  // OpenAI-compatible (openai / openrouter / deepseek / ollama / custom).
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://github.com/Audrey-cn/Oria';
    headers['X-Title'] = 'Oria';
  }
  const body = {
    model,
    messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
    max_completion_tokens: maxTokens,
  };
  if (reasoning) body.reasoning_effort = reasoning;

  const response = await fetch(`${trimmedBase}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const latencyMs = Date.now() - startedAt;
  if (!response.ok) {
    const body2 = await response.text().catch(() => '');
    // Some OpenAI-compatible servers only accept max_tokens — retry once.
    if (/max_completion_tokens|unknown.*parameter|unsupported/i.test(body2)) {
      const retry = await fetch(`${trimmedBase}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
          max_tokens: maxTokens,
          ...(reasoning ? { reasoning_effort: reasoning } : {}),
        }),
      });
      if (retry.ok) {
        const payload = await retry.json();
        const reply = payload?.choices?.[0]?.message?.content ?? '';
        return {
          model,
          latencyMs: Date.now() - startedAt,
          replyPreview: String(reply).slice(0, 120),
          tokenParam: 'max_tokens',
        };
      }
    }
    throw new Error(
      `Chat probe failed (${response.status} ${response.statusText}). ${body2.slice(0, 180)}`.trim()
    );
  }
  const payload = await response.json();
  const reply = payload?.choices?.[0]?.message?.content ?? '';
  return {
    model,
    latencyMs,
    replyPreview: String(reply).slice(0, 120),
    tokenParam: 'max_completion_tokens',
  };
}

function joinEndpoint(baseUrl, endpoint) {
  return `${baseUrl.replace(/\/+$/, '')}/${endpoint.replace(/^\/+/, '')}`;
}

function candidatePaths(baseUrl, explicitPath) {
  const first = explicitPath?.trim() || 'models';
  const paths = [first];
  try {
    const url = new URL(baseUrl);
    if (first === 'models' && !url.pathname.replace(/\/+$/, '').endsWith('/v1')) {
      paths.push('v1/models');
    }
  } catch {
    if (first === 'models') paths.push('v1/models');
  }
  return Array.from(new Set(paths));
}

function normalizeModels(payload) {
  const rawModels = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : [];
  return rawModels
    .map((item) => {
      if (typeof item === 'string') return item;
      if (typeof item?.id === 'string') return item.id;
      if (typeof item?.name === 'string') return item.name;
      if (typeof item?.model === 'string') return item.model;
      return '';
    })
    .filter(Boolean);
}

async function main() {
  if (args.has('help') || args.has('h')) {
    printHelp();
    return;
  }

  const baseUrl = args.get('url');
  if (!baseUrl) {
    printHelp();
    process.exitCode = 2;
    return;
  }

  const headers = { Accept: 'application/json' };
  const apiKey = args.get('key') || process.env.PROVIDER_API_KEY;
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const attempts = [];
  for (const path of candidatePaths(baseUrl, args.get('path'))) {
    const url = joinEndpoint(baseUrl, path);
    const startedAt = Date.now();
    try {
      const response = await fetch(url, { headers });
      const latencyMs = Date.now() - startedAt;
      if (!response.ok) {
        const body = await response.text().catch(() => '');
        attempts.push({
          path,
          url,
          ok: false,
          status: response.status,
          statusText: response.statusText,
        });
        if (response.status === 401 || response.status === 403) {
          throw new Error(
            `Authentication failed (${response.status} ${response.statusText}). ${body.slice(0, 180)}`.trim()
          );
        }
        continue;
      }

      let payload;
      try {
        payload = await response.json();
      } catch (error) {
        throw new Error(
          `Response is not valid JSON at ${url}: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }

      const models = normalizeModels(payload);
      if (models.length === 0) {
        throw new Error(`Endpoint responded but returned no models at ${url}.`);
      }

      const result = {
        ok: true,
        url,
        latencyMs,
        modelCount: models.length,
        sampleModels: models.slice(0, 8),
      };

      if (args.has('chat')) {
        const provider = (args.get('provider') || 'openai-compatible').toLowerCase();
        const model = args.get('model') || models[0];
        const reasoning = args.get('reasoning');
        const maxTokens = Number(args.get('max-tokens')) || 16;
        try {
          result.chat = await chatProbe({ baseUrl, apiKey, provider, model, reasoning, maxTokens });
        } catch (error) {
          console.error(
            JSON.stringify(
              {
                ok: false,
                stage: 'chat',
                error: error instanceof Error ? error.message : String(error),
              },
              null,
              2
            )
          );
          process.exitCode = 1;
          return;
        }
      }

      console.log(JSON.stringify(result, null, 2));
      return;
    } catch (error) {
      if (
        error instanceof Error &&
        /Authentication failed|not valid JSON|returned no models/.test(error.message)
      ) {
        console.error(error.message);
        process.exitCode = 1;
        return;
      }
      attempts.push({
        path,
        url,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  console.error(
    JSON.stringify(
      {
        ok: false,
        error: 'No compatible model list endpoint responded.',
        attempts,
      },
      null,
      2
    )
  );
  process.exitCode = 1;
}

await main();
