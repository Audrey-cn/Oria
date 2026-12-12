import { lazy, Suspense } from 'react';
import { useAppStore } from '../../../stores/useAppStore';
import { resolveLocale } from '../../../shared/i18n';
import { loadOriaCoreChatShell } from '../../oria-shell';
import { ChatShellCapabilityLoadingFallback } from './ChatShellStates';

const LazyOriaCoreChatShell = lazy(loadOriaCoreChatShell);

export function ChatShell() {
  const language = resolveLocale(useAppStore((state) => state.settings.language));
  return (
    <Suspense fallback={<ChatShellCapabilityLoadingFallback language={language} />}>
      <LazyOriaCoreChatShell />
    </Suspense>
  );
}
