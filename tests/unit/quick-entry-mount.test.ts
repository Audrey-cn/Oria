import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { createRoot, render, bootstrapQuickTheme } = vi.hoisted(() => {
  const render = vi.fn();
  return {
    render,
    createRoot: vi.fn(() => ({ render })),
    bootstrapQuickTheme: vi.fn(async () => {}),
  };
});

vi.mock('react-dom/client', () => ({ default: { createRoot } }));
vi.mock('../../src/QuickApp', () => ({ default: () => null }));
vi.mock('../../src/shared/lib/themeRendererSync', () => ({ bootstrapQuickTheme }));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.quickSurface;
});

it('leaves Workbench alone when a shared bundle loads the Quick entry', async () => {
  document.body.innerHTML = '<div id="root"></div>';
  document.documentElement.dataset.quickSurface = 'existing';
  await import('../../src/quick');
  expect(createRoot).not.toHaveBeenCalled();
  expect(bootstrapQuickTheme).not.toHaveBeenCalled();
  expect(document.documentElement.dataset.quickSurface).toBe('existing');
});

it('bootstraps the quick window and mounts on its own root', async () => {
  document.body.innerHTML = '<div id="quick-root"></div>';
  await import('../../src/quick');
  expect(bootstrapQuickTheme).toHaveBeenCalledOnce();
  expect(createRoot).toHaveBeenCalledWith(document.getElementById('quick-root'));
  expect(render).toHaveBeenCalledOnce();
});
