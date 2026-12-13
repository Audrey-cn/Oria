import { OriaCoreInitializationGate } from './modules/oria-shell/components/OriaCoreInitialization';
import { RuntimeAuthorityGate } from './modules/chat-shell/RuntimeAuthorityGate';
import {
  AppBootSplash,
  AppBootSplashFallback,
} from './modules/oria-shell/components/AppBootSplash';
import { Suspense, lazy, useEffect, useLayoutEffect, useState } from 'react';
import { useRoutes } from 'react-router';
import { prepareWorkspace, routes } from './routes';
import { useRpeUpdateNotice } from './entities/notification/useRpeUpdateNotice';
import { NotificationToastViewport } from './entities/notification';
import { GlobalConfirmDialog, FindInPageBar } from './shared/ui';
import { TitleTooltipProvider } from './shared/ui/TitleTooltipProvider';
import { useAppStore } from './stores/useAppStore';
import { syncFeatureFlags } from './shared/featureFlags';
import { initSentryRenderer } from './shared/services/sentry';
import { useWindowState } from './shared/hooks/useWindowState';
import { i18n, resolveLocale } from './shared/i18n';
import { applySurfaceMaterial } from './shared/lib/appTheme';
import { setReducedMotionPreference } from './shared/motion/useReducedMotion';

const OnboardingWizard = lazy(() =>
  import('./Onboarding').then((m) => ({ default: m.OnboardingWizard }))
);

const App: React.FC = () => {
  const reduceMotion = useAppStore((s) => s.settings.reduceMotion);
  const surfaceMaterial = useAppStore((s) => s.settings.surfaceMaterial);
  const language = useAppStore((s) => s.settings.language);
  const routeElement = useRoutes(routes);
  const bootFallback = <AppBootSplashFallback language={language} />;
  const [onboardingPreview, setOnboardingPreview] = useState<{ onOpenModels?: () => void } | null>(
    null
  );

  useLayoutEffect(() => {
    const reduced = Boolean(reduceMotion);
    document.documentElement.classList.toggle('reduce-motion', reduced);
    setReducedMotionPreference(reduced);
  }, [reduceMotion]);

  useLayoutEffect(() => {
    applySurfaceMaterial(surfaceMaterial);
  }, [surfaceMaterial]);

  useEffect(() => {
    i18n.setLocale(resolveLocale(language));
  }, [language]);

  useEffect(() => {
    initSentryRenderer();
    void syncFeatureFlags();
  }, []);

  useWindowState();
  useRpeUpdateNotice(resolveLocale(language) === 'zh');

  useEffect(() => {
    const handler = (event: Event) => {
      const { onOpenModels } = (event as CustomEvent).detail ?? {};
      setOnboardingPreview(typeof onOpenModels === 'function' ? { onOpenModels } : {});
    };
    window.addEventListener('oria:open-onboarding-preview', handler);
    return () => window.removeEventListener('oria:open-onboarding-preview', handler);
  }, []);

  return (
    <>
      <RuntimeAuthorityGate fallback={bootFallback}>
        <Suspense fallback={bootFallback}>
          <OriaCoreInitializationGate
            renderFirstRun={(onComplete) => (
              <Suspense fallback={bootFallback}>
                <OnboardingWizard mode="live" onClose={onComplete} />
              </Suspense>
            )}
          >
            <AppBootSplash language={language} prepareWorkspace={prepareWorkspace}>
              {routeElement}
            </AppBootSplash>
          </OriaCoreInitializationGate>
        </Suspense>
        {onboardingPreview && (
          <Suspense fallback={null}>
            <OnboardingWizard
              mode="preview"
              onClose={() => setOnboardingPreview(null)}
              onOpenModels={onboardingPreview.onOpenModels}
            />
          </Suspense>
        )}
      </RuntimeAuthorityGate>
      <NotificationToastViewport />
      <TitleTooltipProvider />
      <GlobalConfirmDialog />
      <FindInPageBar />
    </>
  );
};

export default App;
