import path from 'node:path';
import { codesign } from './sign-mac.mjs';

export default async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  codesign(['--verify', '--deep', '--strict', '--verbose=2', app]);
}
