export const SHARED_DESKTOP_NAME = 'oria-shared-desktop';
export const SHARED_DESKTOP_IMAGE = 'oria/shared-desktop:latest';
export const SHARED_DESKTOP_TARGET_FILE = 'shared-desktop-target.json';
export const SHARED_DESKTOP_IMAGE_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,255}$/;
export const SHARED_DESKTOP_RESOLUTION_PATTERN =
  /^(800x600|1024x768|1280x720|1280x800|1440x900|1920x1080)$/;

export interface SharedDesktopStartOptions {
  image?: string;
  resolution?: string;
}

export type SharedDesktopStatus =
  | { state: 'running'; wsUrl: string; vncPassword: string }
  | { state: 'unavailable' | 'stopped' | 'starting' | 'error'; message?: string };
