import { Bell } from 'lucide-react';
import {
  Button,
  SettingsCard,
  SettingsRow,
  SettingsRowStack,
  SettingsSection,
  Toggle,
} from '../../../shared/ui';
import type { AppSettings } from '../../../types';
interface NotificationsSectionProps {
  language: AppSettings['language'];
  inAppNotifications: boolean;
  systemNotifications: boolean;
  onNotificationsChange: (enabled: boolean) => void;
  onTestNotification: () => void;
  t: { notifications: string; sendTestNotification: string };
}

export function NotificationsSection({
  language,
  inAppNotifications,
  systemNotifications,
  onNotificationsChange,
  onTestNotification,
  t,
}: NotificationsSectionProps) {
  const enabled = inAppNotifications || systemNotifications;

  return (
    <div data-settings-view-registry="notifications" data-settings-anchor="notifications">
      <div className="flex flex-col gap-[var(--settings-section-gap)]">
        <SettingsSection title={t.notifications}>
          <SettingsCard>
            <SettingsRowStack>
              <SettingsRow
                layout="split"
                icon={<Bell className="icon-sm" aria-hidden="true" />}
                title={t.notifications}
                description={
                  language === 'zh'
                    ? '接收应用内和系统通知。'
                    : 'Receive in-app and system notifications.'
                }
                rowId="general.notifications"
              >
                <Toggle
                  aria-label={t.notifications}
                  checked={enabled}
                  onChange={onNotificationsChange}
                />
              </SettingsRow>
              {enabled ? (
                <SettingsRow
                  size="nested"
                  title={language === 'zh' ? '通知测试' : 'Notification test'}
                >
                  <Button variant="secondary" size="sm" onClick={onTestNotification}>
                    {t.sendTestNotification}
                  </Button>
                </SettingsRow>
              ) : null}
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </div>
    </div>
  );
}
