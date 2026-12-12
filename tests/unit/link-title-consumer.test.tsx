import { act, create } from '../helpers/render-tree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  __resetLinkTitleCache,
  fetchLinkTitle,
  isTitleFetchable,
  normalizeExternalUrl,
} from '../../src/modules/chat-shell/lib/linkTitle';
import { DirectiveChip } from '../../src/modules/chat-shell/components/DirectiveChip';

const fetchBridge = vi.fn();

function chipText(renderer: ReturnType<typeof create>, kind: string): string {
  const chip = renderer.root.findByProps({ 'data-ref-kind': kind });

  return chip
    .findAll(
      (node) => node.type === 'span' && node.children.some((child) => typeof child === 'string')
    )
    .map((node) => node.children.filter((child) => typeof child === 'string').join(''))
    .join('');
}

function stubWindow() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('window', { electronAPI: { fetchLinkTitle: fetchBridge } });
}

beforeEach(() => {
  __resetLinkTitleCache();
  fetchBridge.mockReset();
  stubWindow();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('renderer fetchLinkTitle consumer', () => {
  it('normalizes bare domains to https and rejects non-http schemes', () => {
    expect(normalizeExternalUrl('example.dev/docs')).toBe('https://example.dev/docs');
    expect(normalizeExternalUrl('https://example.dev/a')).toBe('https://example.dev/a');
    expect(isTitleFetchable('file:///tmp/a')).toBe(false);
    expect(isTitleFetchable('http://localhost:3000')).toBe(false);
    expect(isTitleFetchable('https://example.dev')).toBe(true);
  });

  it('deduplicates in-flight lookups and caches the final result', async () => {
    let resolveFirst!: (value: string) => void;
    fetchBridge.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        })
    );

    const first = fetchLinkTitle('https://example.dev/a');
    const second = fetchLinkTitle('https://example.dev/a');

    resolveFirst('Example A');
    await expect(first).resolves.toBe('Example A');
    await expect(second).resolves.toBe('Example A');
    expect(fetchBridge).toHaveBeenCalledTimes(1);

    fetchBridge.mockResolvedValue('Example A again');
    await expect(fetchLinkTitle('https://example.dev/a')).resolves.toBe('Example A');
    expect(fetchBridge).toHaveBeenCalledTimes(1);
  });

  it('filters known anti-bot titles to empty', async () => {
    fetchBridge.mockResolvedValue('Just a moment... checking your browser');

    await expect(fetchLinkTitle('https://example.dev/blocked')).resolves.toBe('');
  });

  it('fails closed when the bridge is absent or rejects', async () => {
    fetchBridge.mockRejectedValue(new Error('bridge down'));
    await expect(fetchLinkTitle('https://example.dev/down')).resolves.toBe('');

    vi.stubGlobal('window', {});
    await expect(fetchLinkTitle('https://example.dev/no-bridge')).resolves.toBe('');
  });
});

describe('DirectiveChip url title consumer', () => {
  it('shows the fetched page title on an @url chip, keeping the URL as tooltip', async () => {
    let resolveTitle!: (value: string) => void;
    fetchBridge.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTitle = resolve;
        })
    );

    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(
        <DirectiveChip
          kind="url"
          value="https://example.dev/docs"
          display="@url:`https://example.dev/docs`"
        />
      );
    });

    expect(chipText(renderer, 'url')).toContain('example.dev');

    await act(async () => resolveTitle('Example Docs'));

    expect(chipText(renderer, 'url')).toContain('Example Docs');
    expect(renderer.root.findByProps({ 'data-ref-kind': 'url' }).props.title).toContain(
      'example.dev/docs'
    );
    act(() => renderer.unmount());
  });

  it('keeps non-url chips untouched and does not call the title bridge', () => {
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(
        <DirectiveChip kind="file" value="src/main.ts" display="@file:`src/main.ts`" />
      );
    });

    expect(chipText(renderer, 'file')).toContain('src/main.ts');
    expect(fetchBridge).not.toHaveBeenCalled();
    act(() => renderer.unmount());
  });
});
