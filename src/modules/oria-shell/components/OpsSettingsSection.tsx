import { OriaCoreImportSettings } from './OriaCoreInitialization';
import type { AppSettings } from '../../../types';

export function OpsSettingsSection({ language }: { language: AppSettings['language'] }) {
  return <OriaCoreImportSettings language={language} />;
}
