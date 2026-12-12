import { useId, useRef, useState, type ChangeEvent, type KeyboardEvent } from 'react';
import { Check, ImagePlus, RotateCcw, Upload } from 'lucide-react';

import {
  ANIMAL_AVATAR_PRESETS,
  DEFAULT_LOCAL_AVATAR,
  DEFAULT_MONOGRAM_PALETTE,
  MONOGRAM_PALETTES,
  normalizeAvatarInitials,
  normalizeLocalAvatar,
  resolveMonogramPalette,
  resolveSystemAvatar,
  type UserAvatarConfig,
} from '../../../shared/constants/localAvatars';
import { tLang } from '../../../shared/i18n';
import { Button, LocalAvatar, Modal } from '../../../shared/ui';
import './AvatarPickerModal.css';

const copy = {
  en: {
    title: 'Change avatar',
    close: 'Close avatar picker',
    animals: 'Animals',
    monogram: 'Monogram',
    upload: 'Upload',
    monogramHint: 'A little color. Your own initials.',
    preview: 'Avatar preview',
    initials: 'Custom initials (optional)',
    initialsHint: 'Leave blank to use your display name.',
    choose: 'Choose image...',
    processing: 'Processing...',
    uploadHint: 'JPG, PNG, or WebP · Up to 5 MB',
    uploadError: 'Choose an image from your device (JPG, PNG, or WebP).',
    uploadTitle: 'Make it yours',
    reset: 'Reset to default',
    custom: 'Custom image',
    useMonogram: 'Use monogram',
  },
  zh: {
    title: '更换头像',
    close: '关闭头像选择',
    animals: '灵动动物',
    monogram: '首字母',
    upload: '上传',
    monogramHint: '一点色彩，属于你的名字。',
    preview: '头像预览',
    initials: '自定义首字母（可选）',
    initialsHint: '留空时使用显示名称。',
    choose: '选择图片...',
    processing: '处理中...',
    uploadHint: 'JPG、PNG 或 WebP · 最大 5 MB',
    uploadError: '从本地选择图片（支持 JPG、PNG 或 WebP）。',
    uploadTitle: '换上你的专属头像',
    reset: '恢复默认头像',
    custom: '自定义图片',
    useMonogram: '使用首字母头像',
  },
};

export function getProfileAvatarCaption(value: unknown, language: string) {
  const config = normalizeLocalAvatar(value);
  const zh = language === 'zh';
  const t = copy[zh ? 'zh' : 'en'];
  if (config.source === 'upload') return t.custom;
  if (config.source === 'monogram') {
    const palette = resolveMonogramPalette(config.paletteId);
    return `${t.monogram} · ${zh ? palette.labelZh : palette.label}`;
  }
  const avatar = resolveSystemAvatar(config);
  return zh ? avatar?.labelZh : avatar?.label;
}

type AvatarTab = 'animals' | 'monogram' | 'upload';
const tabs: AvatarTab[] = ['animals', 'monogram', 'upload'];

interface AvatarPickerModalProps {
  value: unknown;
  displayName: string;
  language: 'en' | 'zh';
  labels: Record<string, string>;
  onChange: (avatar: UserAvatarConfig) => void;
  onClose: () => void;
  onActionError: (message: string) => void;
}

/** Mounted only while open, so each session starts on the currently selected avatar source. */
export function AvatarPickerModal({
  value,
  displayName,
  language,
  labels,
  onChange,
  onClose,
  onActionError,
}: AvatarPickerModalProps) {
  const config = normalizeLocalAvatar(value);
  const [tab, setTab] = useState<AvatarTab>(config.source === 'system' ? 'animals' : config.source);
  const [paletteId, setPaletteId] = useState(
    config.source === 'monogram' ? config.paletteId : DEFAULT_MONOGRAM_PALETTE
  );
  const [initials, setInitials] = useState(
    config.source === 'monogram' ? (config.initials ?? '') : ''
  );
  const [processing, setProcessing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const id = useId();
  const t = copy[language];
  const zh = language === 'zh';
  const monogram: UserAvatarConfig = {
    source: 'monogram',
    paletteId,
    ...(normalizeAvatarInitials(initials) ? { initials: normalizeAvatarInitials(initials) } : {}),
  };

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    setTab(tabs[next]);
    tabRefs.current[next]?.focus();
  }

  function selectMonogram(nextPalette: string, nextInitials: string) {
    const normalized = normalizeAvatarInitials(nextInitials);
    setPaletteId(nextPalette);
    setInitials(normalized ?? '');
    onChange({
      source: 'monogram',
      paletteId: nextPalette,
      ...(normalized ? { initials: normalized } : {}),
    });
  }

  function onFileSelected(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      onActionError(labels.avatarUploadDesc ?? t.uploadError);
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      onActionError(tLang(language, 'settings.imageSizeLimit'));
      return;
    }
    onActionError('');
    setProcessing(true);
    try {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string')
          onChange({ source: 'upload', uploadData: reader.result });
        else onActionError(tLang(language, 'settings.imageReadError'));
        setProcessing(false);
      };
      reader.onerror = () => {
        onActionError(tLang(language, 'settings.imageReadError'));
        setProcessing(false);
      };
      reader.readAsDataURL(file);
    } catch {
      onActionError(tLang(language, 'settings.imageReadError'));
      setProcessing(false);
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={t.title}
      closeLabel={t.close}
      className="avatar-picker-modal"
      size="md"
    >
      <div role="tablist" aria-label={t.title} className="avatar-picker-tabs">
        {tabs.map((key, index) => (
          <button
            key={key}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`${id}-${key}-tab`}
            aria-controls={`${id}-${key}-panel`}
            aria-selected={tab === key}
            tabIndex={tab === key ? 0 : -1}
            onClick={() => setTab(key)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {t[key]}
          </button>
        ))}
      </div>
      <div
        role="tabpanel"
        id={`${id}-${tab}-panel`}
        aria-labelledby={`${id}-${tab}-tab`}
        className="avatar-picker-panel"
      >
        {tab === 'animals' ? (
          <>
            <div className="avatar-picker-live">
              <LocalAvatar
                value={config}
                displayName={displayName}
                alt={t.preview}
                className="h-16 w-16"
              />
              <p className="avatar-picker-hint">{getProfileAvatarCaption(config, language)}</p>
            </div>
            <div data-avatar-preset-grid className="avatar-picker-curated">
              {ANIMAL_AVATAR_PRESETS.map((avatar) => {
                const selected = config.source === 'system' && config.systemId === avatar.id;
                const label = zh ? avatar.labelZh : avatar.label;
                return (
                  <button
                    key={avatar.id}
                    type="button"
                    aria-label={label}
                    aria-pressed={selected}
                    className="avatar-picker-choice"
                    onClick={() => {
                      onActionError('');
                      onChange({ source: 'system', systemId: avatar.id });
                    }}
                  >
                    <span className="avatar-picker-art">
                      <LocalAvatar
                        value={{ source: 'system', systemId: avatar.id }}
                        alt=""
                        className="h-full w-full"
                      />
                      {selected ? (
                        <span className="avatar-picker-selected">
                          <Check size={10} strokeWidth={3} />
                        </span>
                      ) : null}
                    </span>
                    <span className="avatar-picker-choice-label">{label}</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : null}
        {tab === 'monogram' ? (
          <div className="avatar-picker-monogram">
            <p className="avatar-picker-hint">{t.monogramHint}</p>
            <LocalAvatar
              value={monogram}
              displayName={displayName}
              alt={t.preview}
              className="h-24 w-24"
            />
            <div className="avatar-picker-palettes">
              {MONOGRAM_PALETTES.map((palette) => (
                <button
                  key={palette.id}
                  type="button"
                  aria-label={zh ? palette.labelZh : palette.label}
                  title={zh ? palette.labelZh : palette.label}
                  aria-pressed={paletteId === palette.id}
                  style={{ backgroundImage: palette.gradient }}
                  onClick={() => selectMonogram(palette.id, initials)}
                >
                  {paletteId === palette.id ? (
                    <Check size={14} style={{ color: palette.color }} />
                  ) : null}
                </button>
              ))}
            </div>
            <div className="avatar-picker-initials">
              <label htmlFor={`${id}-initials`}>{t.initials}</label>
              <input
                id={`${id}-initials`}
                value={initials}
                placeholder={displayName}
                aria-describedby={`${id}-initials-hint`}
                onChange={(event) => selectMonogram(paletteId, event.target.value)}
                autoComplete="off"
              />
              <p id={`${id}-initials-hint`} className="avatar-picker-hint">
                {t.initialsHint}
              </p>
            </div>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => selectMonogram(paletteId, initials)}
            >
              {t.useMonogram}
            </Button>
          </div>
        ) : null}
        {tab === 'upload' ? (
          <div className="avatar-picker-upload">
            <div className="avatar-picker-upload-preview">
              <LocalAvatar
                value={config}
                displayName={displayName}
                alt={t.preview}
                className="h-24 w-24"
              />
              <span className="avatar-picker-upload-symbol">
                <ImagePlus size={15} />
              </span>
            </div>
            <div className="text-center">
              <p className="text-sm font-medium text-text-100">{t.uploadTitle}</p>
              <p className="avatar-picker-hint mt-1">{t.uploadHint}</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              hidden
              tabIndex={-1}
              aria-label={labels.avatarUploadButton ?? t.choose}
              accept="image/jpeg,image/png,image/webp"
              onChange={onFileSelected}
            />
            <Button
              variant="secondary"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              disabled={processing}
            >
              <Upload size={14} />
              {processing ? t.processing : t.choose}
            </Button>
            <button
              type="button"
              className="avatar-picker-reset"
              disabled={processing}
              onClick={() => {
                onActionError('');
                onChange({ ...DEFAULT_LOCAL_AVATAR });
              }}
            >
              <RotateCcw size={12} />
              {t.reset}
            </button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
