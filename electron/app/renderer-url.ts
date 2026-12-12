import { app } from 'electron';
import { pathToFileURL } from 'node:url';
import { isDevelopment, rendererDevUrl } from './environment';
import { resolveDesktopAssetPaths } from './runtime-assets';

export function buildRendererUrl(searchParams?: Record<string, string>) {
  if (isDevelopment) {
    const url = new URL(rendererDevUrl);
    Object.entries(searchParams ?? {}).forEach(([key, value]) => {
      url.searchParams.set(key, value);
    });
    return url.toString();
  }

  const fileUrl = pathToFileURL(resolveDesktopAssetPaths(app.getAppPath()).mainRenderer);
  Object.entries(searchParams ?? {}).forEach(([key, value]) => {
    fileUrl.searchParams.set(key, value);
  });
  return fileUrl.toString();
}
