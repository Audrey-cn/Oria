import { useCallback, useEffect, useState } from 'react';
import { FolderOpen } from 'lucide-react';

import { tLang } from '../../../shared/i18n';
import {
  Button,
  SettingsActionGroup,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';

type ModelSettingsApi = NonNullable<NonNullable<typeof window.electronAPI>['modelSettings']>;
type DefaultProjectDirBridge = Required<
  Pick<ModelSettingsApi, 'getDefaultProjectDir' | 'setDefaultProjectDir' | 'pickDefaultProjectDir'>
>;

// F16 bridge trio. Fail-closed: the block renders nothing unless ALL three
// functions are present (web/no-bridge builds stay pixel-identical).
function getDefaultProjectDirBridge(): DefaultProjectDirBridge | undefined {
  const settings = typeof window === 'undefined' ? undefined : window.electronAPI?.modelSettings;
  if (!settings) return undefined;
  const { getDefaultProjectDir, setDefaultProjectDir, pickDefaultProjectDir } = settings;
  if (
    typeof getDefaultProjectDir !== 'function' ||
    typeof setDefaultProjectDir !== 'function' ||
    typeof pickDefaultProjectDir !== 'function'
  ) {
    return undefined;
  }
  return { getDefaultProjectDir, setDefaultProjectDir, pickDefaultProjectDir };
}

function DefaultProjectDirSetting({ language }: { language: AppSettings['language'] }) {
  const lang = language === 'zh' ? 'zh' : 'en';
  const tk = useCallback(
    (key: string, params?: Record<string, string>) => tLang(lang, key, params),
    [lang]
  );

  const [dir, setDir] = useState<string | null>(null);
  const [fallback, setFallback] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    // Mirror of the official guard: the bridge only exists inside Electron,
    // so guard the WHOLE chain (non-Electron contexts do nothing).
    const api = getDefaultProjectDirBridge();
    if (!api) return;
    let alive = true;
    void api
      .getDefaultProjectDir()
      .then((result) => {
        if (!alive) return;
        setDir(result.dir);
        setFallback(result.defaultLabel);
      })
      .catch(() => {
        if (alive) setError(tk('settings.oriaCoreWorkspace.defaultDirUpdateFailed'));
      });
    return () => {
      alive = false;
    };
  }, [tk]);

  const choose = useCallback(async () => {
    const api = getDefaultProjectDirBridge();
    if (!api) return;
    setBusy(true);
    setNote('');
    setError('');
    try {
      const picked = await api.pickDefaultProjectDir();
      if (picked.canceled || !picked.dir) return;
      // Oria ok-envelope (F16 deviation from the official throw-on-error):
      // check `ok` before reading `dir`.
      const result = await api.setDefaultProjectDir(picked.dir);
      if (result.ok) {
        setDir(result.dir);
        setNote(tk('settings.oriaCoreWorkspace.defaultDirUpdated'));
      } else {
        setError(result.error || tk('settings.oriaCoreWorkspace.defaultDirUpdateFailed'));
      }
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : tk('settings.oriaCoreWorkspace.defaultDirUpdateFailed')
      );
    } finally {
      setBusy(false);
    }
  }, [tk]);

  const clear = useCallback(async () => {
    const api = getDefaultProjectDirBridge();
    if (!api) return;
    setBusy(true);
    setNote('');
    setError('');
    try {
      const result = await api.setDefaultProjectDir(null);
      if (result.ok) {
        setDir(null);
      } else {
        setError(result.error || tk('settings.oriaCoreWorkspace.defaultDirClearFailed'));
      }
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message
          ? cause.message
          : tk('settings.oriaCoreWorkspace.defaultDirClearFailed')
      );
    } finally {
      setBusy(false);
    }
  }, [tk]);

  const bridgePresent = getDefaultProjectDirBridge() !== undefined;
  if (!bridgePresent) return null;

  return (
    <SettingsRow
      layout="stack"
      title={tk('settings.oriaCoreWorkspace.defaultDirTitle')}
      description={tk('settings.oriaCoreWorkspace.defaultDirDesc')}
      icon={<FolderOpen size={16} />}
    >
      <div data-default-project-dir="block" className="flex flex-col gap-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div
              data-default-project-dir="value"
              className="break-all text-sm font-medium text-text-100"
            >
              {dir ?? tk('settings.oriaCoreWorkspace.defaultDirNotSet')}
            </div>
            <p
              data-default-project-dir="description"
              className="mt-0.5 break-all text-[11px] leading-4 text-text-500"
            >
              {dir ??
                tk('settings.oriaCoreWorkspace.defaultDirDefaultsTo', { label: fallback || '~' })}
            </p>
          </div>
          <SettingsActionGroup>
            <Button size="sm" onClick={() => void choose()} disabled={busy}>
              <FolderOpen size={13} />
              {dir
                ? tk('settings.oriaCoreWorkspace.defaultDirChange')
                : tk('settings.oriaCoreWorkspace.defaultDirChoose')}
            </Button>
            {dir ? (
              <Button size="sm" variant="secondary" onClick={() => void clear()} disabled={busy}>
                {tk('settings.oriaCoreWorkspace.defaultDirClear')}
              </Button>
            ) : null}
          </SettingsActionGroup>
        </div>
        {note ? <p className="text-xs text-success">{note}</p> : null}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
      </div>
    </SettingsRow>
  );
}

export function WorkspaceSettingsSection({ language }: { language: AppSettings['language'] }) {
  if (!getDefaultProjectDirBridge()) return null;
  return (
    <SettingsSection title={language === 'zh' ? '项目目录' : 'Project directory'}>
      <SettingsCard>
        <SettingsRowStack>
          <DefaultProjectDirSetting language={language} />
        </SettingsRowStack>
      </SettingsCard>
    </SettingsSection>
  );
}
