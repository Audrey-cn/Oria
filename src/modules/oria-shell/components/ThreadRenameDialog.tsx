import { useState } from 'react';

import { tLang } from '../../../shared/i18n';
import Modal from '../../../shared/ui/Modal';

export function ThreadRenameDialog({
  initialValue,
  language,
  onCancel,
  onSave,
}: {
  initialValue: string;
  language: 'zh' | 'en';
  onCancel: () => void;
  onSave: (title: string) => void;
}) {
  const [value, setValue] = useState(initialValue);
  const nextTitle = value.trim();
  const canSave = nextTitle.length > 0 && nextTitle !== initialValue.trim();
  return (
    <Modal
      isOpen
      onClose={onCancel}
      title={tLang(language, 'shell.threadHeader.renameDialogTitle')}
    >
      <div className="flex flex-col gap-3">
        <input
          autoFocus
          type="text"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && canSave) onSave(nextTitle);
            if (event.key === 'Escape') onCancel();
          }}
          className="h-9 w-full rounded-md border border-border-subtle bg-control px-2 text-[13px] text-text-100 outline-none focus:border-accent"
        />
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 rounded-md bg-control px-3 text-[13px] text-text-400 transition-colors hover:bg-control-hover hover:text-text-200"
          >
            {tLang(language, 'shell.threadHeader.renameDialogCancel')}
          </button>
          <button
            type="button"
            disabled={!canSave}
            onClick={() => canSave && onSave(nextTitle)}
            className="h-8 rounded-md bg-accent px-3 text-[13px] text-accent-fg transition-colors hover:bg-accent-hover disabled:cursor-default disabled:opacity-60"
          >
            {tLang(language, 'shell.threadHeader.renameDialogSave')}
          </button>
        </div>
      </div>
    </Modal>
  );
}
