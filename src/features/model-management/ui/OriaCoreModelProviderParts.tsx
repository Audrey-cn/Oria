import { Bot, Star } from 'lucide-react';

import { ConnectorBrandIcon } from '../../../shared/ui';
import { tLang } from '@/shared/i18n';
import type { PublicOriaCoreModelProvider } from './OriaCoreModelCenterHelpers';

export type ProviderTestState =
  | { phase: 'testing' }
  | {
      phase: 'done';
      ok: boolean;
      reachable: boolean;
      authenticated: boolean;
      message: string | null;
    };

export interface ProviderHealth {
  dot: string;
  label: string;
  tone: 'danger' | 'warning' | '';
  detail: string | null;
}

export function providerHealth(
  provider: PublicOriaCoreModelProvider,
  test: ProviderTestState | undefined,
  language: 'en' | 'zh'
): ProviderHealth {
  if (provider.slug === 'moa') {
    return {
      dot: 'bg-accent',
      label: tLang(language, 'oriaCoreModelCenter.providerHealthVirtual'),
      tone: '',
      detail: null,
    };
  }
  if (!test) {
    return {
      dot: 'bg-text-400',
      label: tLang(language, 'oriaCoreModelCenter.providerHealthNotTested'),
      tone: '',
      detail: null,
    };
  }
  if (test.phase === 'testing') {
    return {
      dot: 'bg-accent animate-pulse',
      label: tLang(language, 'oriaCoreModelCenter.providerHealthTesting'),
      tone: '',
      detail: null,
    };
  }
  if (test?.phase === 'done' && !test.reachable) {
    return {
      dot: 'bg-danger',
      label: tLang(language, 'oriaCoreModelCenter.providerHealthUnreachable'),
      tone: 'danger',
      detail: test.message,
    };
  }
  if (test?.phase === 'done' && !test.authenticated) {
    return {
      dot: 'bg-warning',
      label: tLang(language, 'oriaCoreModelCenter.providerHealthReachableNeedAuth'),
      tone: 'warning',
      detail: test.message,
    };
  }
  return {
    dot: 'bg-success',
    label: tLang(language, 'oriaCoreModelCenter.providerHealthReachable'),
    tone: '',
    detail: null,
  };
}

export function authKindLabel(
  provider: PublicOriaCoreModelProvider,
  language: 'en' | 'zh'
): string {
  if (provider.authKind === 'local') return tLang(language, 'oriaCoreModelCenter.localCredential');
  if (provider.slug === 'moa') return tLang(language, 'oriaCoreModelCenter.virtualProvider');
  if (provider.slug === 'copilot') {
    return tLang(
      language,
      provider.authenticated
        ? 'oriaCoreModelCenter.copilotCredentialConnected'
        : 'oriaCoreModelCenter.copilotCredentialRequired'
    );
  }
  if (provider.authKind === 'oauth') {
    return tLang(
      language,
      provider.authenticated
        ? 'oriaCoreModelCenter.oauthConnected'
        : 'oriaCoreModelCenter.oauthRequired'
    );
  }
  if (provider.authKind === 'api_key') {
    return tLang(
      language,
      provider.authenticated
        ? 'oriaCoreModelCenter.apiKeyConfigured'
        : 'oriaCoreModelCenter.apiKeyRequired'
    );
  }
  return tLang(language, 'oriaCoreModelCenter.noCredentialRequired');
}

export function ProviderBrandIcon({
  provider,
  size = 22,
}: {
  provider: PublicOriaCoreModelProvider;
  size?: number;
}) {
  return (
    <ConnectorBrandIcon
      id={provider.slug}
      name={provider.name}
      size={size}
      fallback={
        <span
          aria-hidden="true"
          className="inline-flex shrink-0 items-center justify-center text-xs font-semibold text-text-400"
          style={{ width: size, height: size }}
        >
          {provider.userDefined || provider.source === 'custom' ? (
            provider.name.trim().slice(0, 1).toUpperCase()
          ) : (
            <Bot size={size} />
          )}
        </span>
      }
    />
  );
}

export function ProviderConfigurationStatus({
  provider,
  language,
  isDefault = false,
  compactOnMobile = false,
}: {
  provider: PublicOriaCoreModelProvider;
  language: 'en' | 'zh';
  isDefault?: boolean;
  compactOnMobile?: boolean;
}) {
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 text-[11px] leading-4 ${
        isDefault
          ? 'text-[var(--oria-accent-teal-soft)]'
          : provider.configured
            ? 'text-[var(--oria-accent-teal-soft)]'
            : 'text-text-500'
      }`}
    >
      {isDefault ? (
        <Star aria-hidden="true" size={10} className="fill-current" />
      ) : (
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${provider.configured ? 'bg-[var(--oria-accent-teal-soft)]' : 'bg-text-500'}`}
        />
      )}
      <span className={compactOnMobile ? 'hidden sm:inline' : undefined}>
        {isDefault
          ? tLang(language, 'oriaCoreModelCenter.default')
          : provider.configured
            ? language === 'zh'
              ? '已配置'
              : 'Configured'
            : language === 'zh'
              ? '未配置'
              : 'Not configured'}
      </span>
    </span>
  );
}

export function sanitizeProviderTestDiagnostic(message: string | null | undefined): string | null {
  const sanitized = message
    ?.split('')
    .map((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127 ? ' ' : character;
    })
    .join('')
    .trim();
  return sanitized ? sanitized.slice(0, 240) : null;
}

export async function runWithConcurrency<T, R>(
  items: readonly T[],
  maxConcurrency: number,
  operation: (item: T) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];

  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const worker = async () => {
    while (nextIndex < items.length) {
      const index = nextIndex++;
      results[index] = await operation(items[index]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(maxConcurrency, items.length) }, worker));
  return results;
}
