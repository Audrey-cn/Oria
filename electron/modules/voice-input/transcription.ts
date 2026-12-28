/**
 * OpenAI-compatible `/v1/audio/transcriptions` 客户端。
 * 支持 Groq / OpenAI 等实现该路由的兼容服务（whisper.cpp 官方 server 路由为 `/inference`，
 * 需第三方 OpenAI 兼容层才能对接本客户端）。
 * 端点来自 AppSettings.voiceTranscriptionEndpoint；留空时回退到平台原生识别。
 */

import {
  EMPTY_TRANSCRIPT,
  isLoopbackTranscriptionEndpoint,
} from '../../shared/voiceTranscriptionEndpoint';
import { isLoopbackHost, validateExternalNavigationUrl } from '../../shared/url-safety';

export interface TranscribeResult {
  ok: boolean;
  transcript?: string;
  error?: string;
}

/**
 * The endpoint is caller-supplied and the request carries the user's API key, so
 * it is an SSRF and cleartext-credential boundary. Same rule as the model
 * provider base URL: HTTPS anywhere, plain HTTP only on loopback (local whisper
 * servers), and never a private-range or link-local target.
 */
export function resolveSafeTranscriptionEndpoint(
  endpoint: string
): { ok: true; url: string } | { ok: false; error: string } {
  const validation = validateExternalNavigationUrl(endpoint, { allowLocalHttp: true });
  if (!validation.ok) return validation;
  const url = new URL(validation.url);
  if (url.protocol !== 'https:' && !isLoopbackHost(url.hostname)) {
    return {
      ok: false,
      error: 'Transcription endpoint must use HTTPS, or HTTP for a localhost address.',
    };
  }
  return { ok: true, url: validation.url };
}

/** Resolve both routes relative to the same API root, including pasted transcription URLs. */
function resolveVoiceUrl(endpoint: string, route: 'audio/transcriptions' | 'models'): string {
  const url = new URL(endpoint);
  const path = url.pathname.replace(/\/+$/, '').replace(/\/v1\/models$/, '/v1');
  const base = path.endsWith('/audio/transcriptions')
    ? path.slice(0, -'/audio/transcriptions'.length)
    : path.endsWith('/v1')
      ? path
      : `${path}/v1`;
  url.pathname = `${base}/${route}`;
  return url.toString();
}

export function resolveTranscriptionUrl(endpoint: string): string {
  return resolveVoiceUrl(endpoint, 'audio/transcriptions');
}

/** 归一化模型列表探测 URL（测试连接用）：GET {base}/v1/models。 */
export function resolveModelsUrl(endpoint: string): string {
  return resolveVoiceUrl(endpoint, 'models');
}

function authHeaders(apiKey?: string): Record<string, string> {
  if (!apiKey) return {};
  return { Authorization: `Bearer ${apiKey}` };
}

/** Sends a recording or a loopback-only preview snapshot as WebM. */
export async function transcribeAudio(
  audioBase64: string,
  endpoint: string,
  model: string,
  apiKey?: string,
  partial = false
): Promise<TranscribeResult> {
  if (!endpoint) return { ok: false, error: 'No transcription endpoint configured.' };

  if (partial && !isLoopbackTranscriptionEndpoint(endpoint)) {
    return { ok: false, error: 'Partial transcription requires a loopback endpoint.' };
  }

  const safeEndpoint = resolveSafeTranscriptionEndpoint(endpoint);
  if (!safeEndpoint.ok) return { ok: false, error: safeEndpoint.error };

  try {
    const audioBuffer = Buffer.from(audioBase64, 'base64');
    const url = resolveTranscriptionUrl(safeEndpoint.url);
    const form = new FormData();
    const blob = new Blob([audioBuffer], { type: 'audio/webm' });
    form.set('file', blob, 'recording.webm');
    if (model) form.set('model', model);
    form.set('response_format', 'text');

    const response = await fetch(url, {
      method: 'POST',
      headers: authHeaders(apiKey),
      body: form,
      redirect: partial ? 'error' : 'follow',
      signal: AbortSignal.timeout(partial ? 4_000 : 60_000),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      return {
        ok: false,
        error: `HTTP ${response.status}: ${body.slice(0, 200) || response.statusText}`,
      };
    }

    const transcript = (await response.text()).trim();
    if (!transcript) return { ok: false, error: EMPTY_TRANSCRIPT };
    return { ok: true, transcript };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

// A compatible server may return HTML, an empty body or a very large directory.
// Discovery is optional and never changes the result of a successful HTTP probe.
async function readModelIds(response: Response): Promise<string[]> {
  const reader = response.body?.getReader();
  if (!reader) return [];
  const maxBytes = 1024 * 1024;
  let size = 0;
  let text = '';
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return [];
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
  const data: unknown = JSON.parse(text + decoder.decode())?.data;
  if (!Array.isArray(data)) return [];
  const ids = new Set<string>();
  for (const item of data) {
    const id: unknown = item?.id;
    if (typeof id !== 'string' || id.length > 128 || !/^[\p{L}\p{N}_.:/+@-]+$/u.test(id)) continue;
    ids.add(id);
    if (ids.size >= 4096) break;
  }
  return [...ids];
}

/** 测试端点连通性：GET {base}/v1/models（带鉴权头，可一并校验密钥）。 */
export async function testTranscriptionEndpoint(
  endpoint: string,
  apiKey?: string
): Promise<{ ok: boolean; models?: string[]; error?: string }> {
  if (!endpoint) return { ok: false, error: 'Endpoint is empty.' };
  const safeEndpoint = resolveSafeTranscriptionEndpoint(endpoint);
  if (!safeEndpoint.ok) return { ok: false, error: safeEndpoint.error };
  try {
    const response = await fetch(resolveModelsUrl(safeEndpoint.url), {
      method: 'GET',
      headers: authHeaders(apiKey),
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) {
        return { ok: false, error: `Unauthorized (HTTP ${response.status}): check the API key.` };
      }
      return { ok: false, error: `HTTP ${response.status}` };
    }
    return { ok: true, models: await readModelIds(response).catch(() => []) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
