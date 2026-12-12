import { act, create, type RenderedTree } from '../helpers/render-tree';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SidebarPrTag } from '../../src/widgets/codex-shell/ui/SidebarPrTag';
import { useSessionPullRequest } from '../../src/widgets/codex-shell/hooks/useSessionPullRequest';

function renderTag(pr: { url: string; state: string; number: number } | null) {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(<SidebarPrTag pr={pr} language="en" />);
  });
  return renderer!;
}

describe('SidebarPrTag', () => {
  it('renders an open PR chip with number and url', () => {
    const renderer = renderTag({
      url: 'https://github.com/x/y/pull/12',
      state: 'open',
      number: 12,
    });
    const link = renderer.root.findByProps({ 'data-sidebar-pr-tag': true });
    expect(link.props.href).toBe('https://github.com/x/y/pull/12');
    expect(link.props['data-pr-state']).toBe('open');
    expect(link.props['aria-label']).toBe('Open pull request #12');
    expect(link.props.title).toBeUndefined();
    expect(JSON.stringify(renderer.toJSON())).toContain('#12');
  });

  it('renders nothing when no pr is present', () => {
    const renderer = renderTag(null);
    expect(renderer.root.findAllByProps({ 'data-sidebar-pr-tag': true })).toHaveLength(0);
  });
});

function Probe({ sessionId }: { sessionId: string }) {
  const pr = useSessionPullRequest(sessionId);
  return <span data-pr-number={pr?.number ?? null}>{pr?.state ?? 'none'}</span>;
}

describe('useSessionPullRequest', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches through the gitPanel bridge and caches per session', async () => {
    const shipInfo = vi.fn(async () => ({
      ghReady: true,
      pr: { url: 'https://github.com/x/y/pull/7', state: 'open', number: 7 },
    }));
    vi.stubGlobal('window', { electronAPI: { gitPanel: { shipInfo } } });

    let first: RenderedTree | undefined;
    let second: RenderedTree | undefined;
    act(() => {
      first = create(<Probe sessionId="s1" />);
      second = create(<Probe sessionId="s1" />);
    });
    await act(async () => undefined);

    expect(shipInfo).toHaveBeenCalledTimes(1);
    expect(first!.root.findByProps({ 'data-pr-number': 7 })).toBeTruthy();
    expect(second!.root.findByProps({ 'data-pr-number': 7 })).toBeTruthy();
  });

  it('degrades to no PR when the bridge is missing or rejects', async () => {
    vi.stubGlobal('window', { electronAPI: {} });
    let renderer: RenderedTree | undefined;
    act(() => {
      renderer = create(<Probe sessionId="s2" />);
    });
    await act(async () => undefined);
    expect(renderer!.root.findByProps({ 'data-pr-number': null })).toBeTruthy();
  });
});
