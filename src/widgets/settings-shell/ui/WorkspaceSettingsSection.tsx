import { useCallback, useEffect, useRef, useState } from 'react';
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

interface WorkspaceSettingsProps {
  language: AppSettings['language'];
  onDirtyChange?: (dirty: boolean) => void;
}

function DefaultProjectDirSetting({ language, onDirtyChange }: WorkspaceSettingsProps) {
  const lang = language === 'zh' ? 'zh' : 'en';
  const tk = useCallback(
    (key: string, params?: Record<string, string>) => tLang(lang, key, params),
    [lang]
  );

  type Snapshot = Awaited<ReturnType<DefaultProjectDirBridge['getDefaultProjectDir']>>;
  const [saved, setSaved] = useState<Snapshot>();
  const [draft, setDraft] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(true);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const busy = useRef(false);
  const original = saved?.unavailableDir ?? saved?.dir ?? null;
  const dirty = draft !== original;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const key = (name: string) => tk('settings.oriaCoreWorkspace.defaultDir' + name);

  useEffect(() => {
    const api = getDefaultProjectDirBridge();
    if (!api) return;
    let alive = true;
    setPending(true);
    setError('');
    void api
      .getDefaultProjectDir()
      .then((result) => {
        if (!alive) return;
        setSaved(result);
        setDraft(result.unavailableDir ?? result.dir);
      })
      .catch(() => {
        if (alive) setError('ReadFailed');
      })
      .finally(() => {
        if (alive) setPending(false);
      });
    return () => {
      alive = false;
    };
  }, [reload]);

  function edit(next: string | null) {
    setDraft(next);
    setNote('');
    setError('');
  }

  async function run(action: 'choose' | 'save') {
    const api = getDefaultProjectDirBridge();
    if (!api || !saved || busy.current) return;
    busy.current = true;
    setPending(true);
    setNote('');
    try {
      if (action === 'choose') {
        const picked = await api.pickDefaultProjectDir();
        if (!picked.canceled && picked.dir) edit(picked.dir);
        return;
      }
      if (!dirty) return;
      const result = await api.setDefaultProjectDir(draft);
      if (!result.ok) {
        setError(draft ? 'UpdateFailed' : 'ClearFailed');
        return;
      }
      const current = await api.getDefaultProjectDir();
      setSaved(current);
      if (current.dir !== result.dir || current.unavailableDir) {
        setError('VerifyFailed');
        return;
      }
      edit(result.dir);
      setNote('Updated');
    } catch {
      setError(action === 'choose' ? 'PickFailed' : 'UpdateFailed');
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  if (!getDefaultProjectDirBridge()) return null;
  const fallback = saved?.resolvedCwd || saved?.defaultLabel || '~';
  return (
    <SettingsRow
      layout="stack"
      title={key('Title')}
      description={key('Desc')}
      icon={<FolderOpen size={16} />}
    >
      <div data-default-project-dir="block" className="flex flex-col gap-2">
        {saved ? (
          <>
            <div
              data-default-project-dir="value"
              className="break-all text-sm font-medium text-text-100"
            >
              {draft ?? key('NotSet')}
            </div>
            <p
              data-default-project-dir="description"
              className="break-all text-xs leading-4 text-text-500"
            >
              {dirty
                ? tk('settings.oriaCoreWorkspace.defaultDirDraft', { label: original ?? fallback })
                : saved.unavailableDir
                  ? tk('settings.oriaCoreWorkspace.defaultDirUnavailable', { label: fallback })
                  : draft
                    ? key('Fixed')
                    : tk('settings.oriaCoreWorkspace.defaultDirDefaultsTo', { label: fallback })}
            </p>
            <SettingsActionGroup>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => void run('choose')}
                disabled={pending}
              >
                <FolderOpen size={13} />
                {draft ? key('Change') : key('Choose')}
              </Button>
              {draft ? (
                <Button size="sm" variant="secondary" onClick={() => edit(null)} disabled={pending}>
                  {key('Clear')}
                </Button>
              ) : null}
              {dirty ? (
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => edit(original)}
                    disabled={pending}
                  >
                    {tk('common.cancel')}
                  </Button>
                  <Button size="sm" onClick={() => void run('save')} disabled={pending}>
                    {tk('common.save')}
                  </Button>
                </>
              ) : null}
            </SettingsActionGroup>
          </>
        ) : pending ? (
          <span role="status">{tk('settings.oriaCoreChat.loading')}</span>
        ) : (
          <Button size="sm" onClick={() => setReload((n) => n + 1)}>
            {tk('settings.oriaCoreChat.refresh')}
          </Button>
        )}
        {note ? (
          <p role="status" className="text-xs text-success">
            {key(note)}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {key(error)}
          </p>
        ) : null}
      </div>
    </SettingsRow>
  );
}

export function WorkspaceSettingsSection({ language, onDirtyChange }: WorkspaceSettingsProps) {
  if (!getDefaultProjectDirBridge()) return null;
  return (
    <SettingsSection title={language === 'zh' ? '项目目录' : 'Project directory'}>
      <SettingsCard>
        <SettingsRowStack>
          <DefaultProjectDirSetting language={language} onDirtyChange={onDirtyChange} />
        </SettingsRowStack>
      </SettingsCard>
    </SettingsSection>
  );
}
