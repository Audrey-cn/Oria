import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockApi } from '../../src/dev/mock-data/handlers';
import { readState } from '../../src/dev/mock-data/state';

beforeEach(() => localStorage.clear());

describe('Browser view preview mock', () => {
  it('models independent scope history, zoom, and navigation subscriptions', async () => {
    const api = createMockApi(readState()).browserView;
    const updates = vi.fn();
    const unsubscribe = api.onNavigationStateChanged(updates);
    await api.open({ scopeId: 'first', url: 'https://one.test/' });
    await api.open({ scopeId: 'second', url: 'https://other.test/' });
    await api.navigate({ scopeId: 'first', url: 'https://two.test/' });
    await expect(api.goBack({ scopeId: 'first' })).resolves.toMatchObject({
      ok: true,
      state: { url: 'https://one.test/', canGoForward: true },
    });
    await expect(api.getUrl({ scopeId: 'second' })).resolves.toMatchObject({
      url: 'https://other.test/',
    });
    await api.setZoom({ scopeId: 'first', zoomFactor: 100 });
    await expect(api.getZoom({ scopeId: 'first' })).resolves.toMatchObject({ zoomFactor: 2 });
    await expect(api.getZoom({ scopeId: 'second' })).resolves.toMatchObject({ zoomFactor: 1 });
    await api.reload({ scopeId: 'first' });
    expect(updates).toHaveBeenCalledWith(
      expect.objectContaining({ scopeId: 'first', isLoading: true })
    );
    expect(updates).toHaveBeenLastCalledWith(
      expect.objectContaining({ scopeId: 'first', isLoading: false })
    );
    unsubscribe();
    updates.mockClear();
    await api.close({ scopeId: 'first' });
    await expect(api.reload({ scopeId: 'first' })).resolves.toMatchObject({ ok: false });
    expect(updates).not.toHaveBeenCalled();
  });
});
