import { useEffect } from 'react';
import { ArrowUpCircle } from 'lucide-react';
import { tLang } from '../i18n';
import { useAppUpdate } from '../stores/useAppUpdate';
import Button from './Button';
import { OriaNoticeStrip } from './OriaNoticeStrip';

export function AppUpdateNotice({
  language,
  settingsOpen,
  onOpenAbout,
}: {
  language: string;
  settingsOpen: boolean;
  onOpenAbout: () => void;
}) {
  const { update, session } = useAppUpdate();
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    const timer = window.setTimeout(() => void session.checkOnLaunch(), 10_000);
    return () => window.clearTimeout(timer);
  }, [session]);

  if (
    settingsOpen ||
    session.isDismissed() ||
    (update.status !== 'available' && update.status !== 'ready')
  )
    return null;
  const zh = language === 'zh';
  return (
    <div className="fixed bottom-10 right-4 z-toast w-80 max-w-[calc(100vw-2rem)] shadow-popover">
      <OriaNoticeStrip
        role="status"
        tone="info"
        icon={<ArrowUpCircle size={16} aria-hidden="true" />}
        onDismiss={session.dismiss}
        dismissLabel={zh ? '关闭更新提醒' : 'Dismiss update'}
        actions={
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              session.dismiss();
              onOpenAbout();
            }}
          >
            {zh ? '查看更新' : 'View update'}
          </Button>
        }
      >
        {update.status === 'ready'
          ? zh
            ? `Oria v${update.version} 已下载，可重启安装。`
            : `Oria v${update.version} is ready to install.`
          : tLang(language, 'settings.about.updateAvailable', { version: update.version })}
      </OriaNoticeStrip>
    </div>
  );
}
