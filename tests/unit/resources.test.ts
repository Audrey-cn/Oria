import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock electron app
vi.mock('electron', () => ({
  app: {
    getAppPath: vi.fn(() => '/mock/app/path'),
  },
}));

// Mock fs
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  const patched = { ...actual, existsSync: vi.fn(() => true) };
  return { ...patched, default: patched };
});

// Mock environment module - we need to control isDevelopment per test
let mockIsDev = false;
vi.mock('@electron/app/environment', () => ({
  get isDevelopment() {
    return mockIsDev;
  },
}));

import { app } from 'electron';
import { existsSync } from 'fs';
import { getResourcePaths } from '@electron/app/resources';

describe('getResourcePaths', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
  });

  it('should use parent/resources path in development mode', () => {
    mockIsDev = true;
    const result = getResourcePaths();

    expect(app.getAppPath).toHaveBeenCalled();
    // In dev: resourcesBase = join(appPath, '..', 'resources')
    // binariesBase = join(resourcesBase, 'binaries')
    expect(result.rg).toContain('resources');
    expect(result.rg).toContain('binaries');
    expect(result.rg).toContain('rg.exe');
  });

  it('should use app/resources path in production mode', () => {
    mockIsDev = false;
    const result = getResourcePaths();

    expect(app.getAppPath).toHaveBeenCalled();
    expect(result.rg).toContain('resources');
    expect(result.rg).toContain('binaries');
    expect(result.rg).toContain('rg.exe');
  });

  it('should return undefined for rg when binary does not exist', () => {
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const result = getResourcePaths();

    expect(result.rg).toBeUndefined();
  });

  it('should return rg path when binary exists', () => {
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const result = getResourcePaths();

    expect(result.rg).toBeDefined();
    expect(result.rg).toMatch(/rg\.exe$/);
  });

  it('should return object with rg property', () => {
    const result = getResourcePaths();
    expect(result).toHaveProperty('rg');
  });
});
