import type { ReactNode } from 'react';

import {
  SettingsRow,
  useSettingsRowA11y,
  type SettingsRowControlA11yProps,
  type SettingsRowProps,
} from './SettingsPrimitives';

export type SettingsFieldControlA11yProps = SettingsRowControlA11yProps;

export function useSettingsFieldA11y() {
  return useSettingsRowA11y();
}

interface SettingsFieldProps {
  title: string;
  description?: string;
  children: ReactNode | ((props: SettingsFieldControlA11yProps) => ReactNode);
  layout?: SettingsRowProps['layout'];
  /** 行级搜索锚点（透传 SettingsRow data-settings-row-id）。 */
  rowId?: string;
  icon?: ReactNode;
}

export function SettingsField({
  title,
  description,
  children,
  layout = 'split',
  rowId,
  icon,
}: SettingsFieldProps) {
  return (
    <SettingsRow title={title} description={description} layout={layout} rowId={rowId} icon={icon}>
      {children}
    </SettingsRow>
  );
}
