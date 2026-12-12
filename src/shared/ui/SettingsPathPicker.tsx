import { useLayoutEffect, useRef, useState } from 'react';
import { FolderOpen } from 'lucide-react';
import { i18n } from '../i18n';
import Button from './Button';

type PickLocalPath = NonNullable<NonNullable<ElectronAPI['modelSettings']>['pickLocalPath']>;

type Props = {
  purpose: Parameters<PickLocalPath>[0];
  value: string;
  onPick: (path: string) => void;
  disabled?: boolean;
};

export function SettingsPathPicker({ purpose, value, onPick, disabled }: Props) {
  const pick =
    typeof window === 'undefined' ? undefined : window.electronAPI?.modelSettings?.pickLocalPath;
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef<symbol | null>(null);
  // A native sheet may outlive its draft, including when the user switches forms.
  useLayoutEffect(() => {
    setPending(false);
    setFailed(false);
    return () => {
      request.current = null;
    };
  }, [purpose, value, disabled]);

  if (!pick) return null;
  const choose = async () => {
    if (request.current || disabled) return;
    const id = Symbol();
    request.current = id;
    setPending(true);
    setFailed(false);
    try {
      const path = await pick(purpose);
      if (id === request.current && path) onPick(path);
    } catch {
      if (id === request.current) setFailed(true);
    } finally {
      if (id === request.current) {
        request.current = null;
        setPending(false);
      }
    }
  };
  const label =
    purpose === 'ssh-private-key'
      ? i18n.t('settings.path.choosePrivateKey')
      : i18n.t('settings.path.chooseFolder');
  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={disabled || pending}
        aria-busy={pending}
        onClick={choose}
        data-settings-path-picker={purpose}
      >
        <FolderOpen size={14} aria-hidden="true" />
        {label}
      </Button>
      {failed && (
        <span role="alert" className="max-w-36 text-xs text-danger">
          {i18n.t('settings.path.pickFailed')}
        </span>
      )}
    </div>
  );
}
