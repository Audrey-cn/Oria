export const isDevelopment = process.env.NODE_ENV === 'development';

// electron-vite dev sets ELECTRON_RENDERER_URL before spawning Electron
// Fall back to the old Vite standalone dev port for backwards compat
const viteUrl = process.env.ELECTRON_RENDERER_URL || process.env.VITE_DEV_SERVER_URL;
export const rendererDevUrl = viteUrl || 'http://localhost:4188';
