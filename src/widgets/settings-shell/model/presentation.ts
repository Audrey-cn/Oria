import type { SettingsPageWidth } from '../../../shared/ui';
import type { SettingsView } from './types';

export type SettingsPane = 'directory' | 'detail';

export function settingsPageWidthFor(_view: SettingsView): SettingsPageWidth {
  return 'normal';
}
