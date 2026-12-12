import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';
import { useEffect, useState } from 'react';
import { Select, SettingsField, Toggle } from '../../src/shared/ui';
import type { SettingsFieldControlA11yProps } from '../../src/shared/ui';
import { searchSettingsCatalog } from '../../src/widgets/settings-shell/model/catalog';
import type {
  SettingsDestination,
  SettingsNavGroup,
} from '../../src/widgets/settings-shell/model/types';
import { SettingsNavigation } from '../../src/widgets/settings-shell/ui/SettingsNavigation';
import {
  SettingsSearch,
  SettingsSearchResults,
} from '../../src/widgets/settings-shell/ui/SettingsSearch';

function attribute(markup: string, elementPattern: RegExp, name: string) {
  const element = markup.match(elementPattern)?.[0];
  return element?.match(new RegExp(`${name}="([^"]+)"`))?.[1];
}

describe('Settings controls accessibility', () => {
  it('names and describes a Toggle from its SettingsField', () => {
    const html = renderToStaticMarkup(
      <SettingsField title="Reduce motion" description="Use simpler transitions.">
        <Toggle checked={false} onChange={vi.fn()} />
      </SettingsField>
    );

    const labelId = attribute(html, /<div\b[^>]*id="[^"]+-label"[^>]*>/, 'id');
    const descriptionId = attribute(html, /<p\b[^>]*>/, 'id');
    const switchLabelledBy = attribute(
      html,
      /<button\b[^>]*role="switch"[^>]*>/,
      'aria-labelledby'
    );
    const switchDescribedBy = attribute(
      html,
      /<button\b[^>]*role="switch"[^>]*>/,
      'aria-describedby'
    );

    expect(labelId).toBeTruthy();
    expect(descriptionId).toBeTruthy();
    expect(switchLabelledBy).toBe(labelId);
    expect(switchDescribedBy).toBe(descriptionId);
    expect(html).toContain('data-settings-row="default"');
    expect(html).toContain('px-4');
    expect(html).toContain('py-3');
    expect(html).toContain('min-h-[var(--settings-row-min-height)]');
    expect(html).not.toContain('border-b border-border-subtle');
  });

  it('names and describes a Select from its SettingsField', () => {
    const html = renderToStaticMarkup(
      <SettingsField title="Language" description="Choose the interface language.">
        <Select options={[{ value: 'en', label: 'English' }]} value="en" />
      </SettingsField>
    );

    const labelId = attribute(html, /<div\b[^>]*id="[^"]+-label"[^>]*>/, 'id');
    const descriptionId = attribute(html, /<p\b[^>]*>/, 'id');
    const selectLabelledBy = attribute(html, /<select\b[^>]*>/, 'aria-labelledby');
    const selectDescribedBy = attribute(html, /<select\b[^>]*>/, 'aria-describedby');

    expect(selectLabelledBy).toBe(labelId);
    expect(selectDescribedBy).toBe(descriptionId);
  });

  it('provides accessibility props to a render-prop native control', () => {
    const html = renderToStaticMarkup(
      <SettingsField title="Display name" description="Shown in the local workspace.">
        {(props: SettingsFieldControlA11yProps) => <input {...props} defaultValue="Avery" />}
      </SettingsField>
    );

    const labelId = attribute(html, /<div\b[^>]*id="[^"]+-label"[^>]*>/, 'id');
    const descriptionId = attribute(html, /<p\b[^>]*>/, 'id');
    const inputId = attribute(html, /<input\b[^>]*>/, 'id');
    const inputLabelledBy = attribute(html, /<input\b[^>]*>/, 'aria-labelledby');
    const inputDescribedBy = attribute(html, /<input\b[^>]*>/, 'aria-describedby');

    expect(inputId).toBeTruthy();
    expect(inputLabelledBy).toBe(labelId);
    expect(inputDescribedBy).toBe(descriptionId);
  });

  it('gives the localized Settings search and active row their accessible names', () => {
    const catalog = [
      {
        id: 'personal' as const,
        label: 'Personal',
        items: [
          {
            id: 'models',
            label: 'Models',
            description: 'Models',
            keywords: ['model'],
            destination: { kind: 'internal' as const, view: 'models' as const },
          },
        ],
      },
    ];
    const html = renderToStaticMarkup(
      <>
        <SettingsSearch
          query=""
          onQueryChange={() => {}}
          labels={{
            searchSettings: 'Search settings',
            searchPlaceholder: 'Search settings…',
            clearSearch: 'Clear settings search',
          }}
        />
        <SettingsNavigation
          groups={catalog}
          active={{ kind: 'internal', view: 'models' }}
          labels={{ settings: 'Settings' }}
          onNavigate={vi.fn()}
        />
      </>
    );

    expect(html).toContain('type="text"');
    expect(html).toContain('role="searchbox"');
    expect(html).toContain('aria-label="Search settings"');
    expect(html).toContain('placeholder="Search settings…"');
    expect(html).toMatch(/data-settings-nav-item="models"[^>]*aria-current="page"/);
  });

  it('visually separates static group labels from icon-bearing interactive rows', () => {
    const catalog = [
      {
        id: 'personal' as const,
        label: 'Personal',
        items: [
          {
            id: 'models',
            label: 'Models',
            description: 'Models',
            keywords: ['model'],
            destination: { kind: 'internal' as const, view: 'models' as const },
          },
          {
            id: 'permissions',
            label: 'Permissions',
            description: 'Permissions',
            keywords: ['permission'],
            destination: { kind: 'internal' as const, view: 'permissions' as const },
          },
        ],
      },
    ];
    const html = renderToStaticMarkup(
      <SettingsNavigation
        groups={catalog}
        active={{ kind: 'internal', view: 'models' }}
        labels={{ settings: 'Settings' }}
        onNavigate={vi.fn()}
      />
    );

    const groupLabelClasses = attribute(
      html,
      /<h2\b[^>]*data-settings-nav-group-label="personal"[^>]*>/,
      'class'
    );
    expect(groupLabelClasses?.split(' ')).toEqual(
      expect.arrayContaining(['select-none', 'text-text-500'])
    );
    const page = new DOMParser().parseFromString(html, 'text/html');
    const groupLabel = page.querySelector('[data-settings-nav-group-label="personal"]');
    expect(groupLabel?.tagName).toBe('H2');
    expect(groupLabel?.getAttribute('tabindex')).toBeNull();
    expect(groupLabel?.querySelector('button, a')).toBeNull();
    const activeRowClasses = attribute(
      html,
      /<button\b[^>]*data-settings-nav-item="models"[^>]*>/,
      'class'
    );
    const inactiveRowClasses = attribute(
      html,
      /<button\b[^>]*data-settings-nav-item="permissions"[^>]*>/,
      'class'
    );
    expect(activeRowClasses?.split(' ')).toEqual(
      expect.arrayContaining(['cursor-pointer', 'items-center', 'text-left'])
    );
    expect(inactiveRowClasses?.split(' ')).toEqual(
      expect.arrayContaining(['cursor-pointer', 'items-center', 'text-left'])
    );
    expect(page.querySelector('[data-settings-nav-item="models"]')?.getAttribute('type')).toBe(
      'button'
    );
    expect(page.querySelector('[data-settings-nav-item="models"]')?.getAttribute('tabindex')).toBe(
      '0'
    );
    expect(
      page.querySelector('[data-settings-nav-item="permissions"]')?.getAttribute('tabindex')
    ).toBe('-1');
    expect(html).toMatch(
      /data-settings-nav-item="models"[^>]*>[\s\S]*?<svg[^>]*class="[^"]*h-\[18px\][^"]*"[^>]*aria-hidden="true"/
    );
    expect(html).toMatch(/data-settings-nav-item="models"[^>]*>[\s\S]*?<span[^>]*>Models<\/span>/);
  });

  it('moves roving navigation focus without replacing native button activation', () => {
    const onNavigate = vi.fn();
    const catalog = [
      {
        id: 'personal' as const,
        label: 'Personal',
        items: [
          {
            id: 'general',
            label: 'General',
            description: 'General',
            keywords: [],
            destination: { kind: 'internal' as const, view: 'general' as const },
          },
          {
            id: 'appearance',
            label: 'Appearance',
            description: 'Appearance',
            keywords: [],
            destination: { kind: 'internal' as const, view: 'appearance' as const },
          },
        ],
      },
    ];
    let renderer: RenderedTree | undefined;

    act(() => {
      renderer = create(
        <SettingsNavigation
          groups={catalog}
          active={{ kind: 'internal', view: 'general' }}
          labels={{ settings: 'Settings' }}
          onNavigate={onNavigate}
        />
      );
    });
    const _general = renderer!.root.findByProps({ 'data-settings-nav-item': 'general' });
    const _appearance = renderer!.root.findByProps({ 'data-settings-nav-item': 'appearance' });
    const generalButton = {
      disabled: false,
      tabIndex: 0,
      focus: vi.fn(),
      click: vi.fn(),
    };
    const appearanceButton = {
      disabled: false,
      tabIndex: -1,
      focus: vi.fn(),
      click: vi.fn(),
    };
    const nav = renderer!.root.findByType('nav');
    const currentTarget = {
      querySelectorAll: () => [generalButton, appearanceButton],
    };

    act(() =>
      nav.props.onKeyDown({
        key: 'ArrowDown',
        target: generalButton,
        currentTarget,
        preventDefault: vi.fn(),
      })
    );
    expect(appearanceButton.focus).toHaveBeenCalledOnce();
    expect(generalButton.tabIndex).toBe(-1);
    expect(appearanceButton.tabIndex).toBe(0);

    const enterPreventDefault = vi.fn();
    act(() =>
      nav.props.onKeyDown({
        key: 'Enter',
        target: appearanceButton,
        currentTarget,
        preventDefault: enterPreventDefault,
      })
    );
    const spacePreventDefault = vi.fn();
    act(() =>
      nav.props.onKeyDown({
        key: ' ',
        target: appearanceButton,
        currentTarget,
        preventDefault: spacePreventDefault,
      })
    );
    expect(enterPreventDefault).not.toHaveBeenCalled();
    expect(spacePreventDefault).not.toHaveBeenCalled();
    expect(generalButton.click).not.toHaveBeenCalled();
    expect(appearanceButton.click).not.toHaveBeenCalled();
    expect(onNavigate).not.toHaveBeenCalled();

    act(() => renderer?.unmount());
  });

  it('selects the highlighted catalog result with keyboard navigation and closes results on Escape', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const onNavigate = vi.fn();
    const catalog: SettingsNavGroup[] = [
      {
        id: 'personal',
        label: 'Personal',
        items: [
          {
            id: 'models',
            label: 'Models',
            description: 'Settings',
            keywords: ['model'],
            destination: { kind: 'internal', view: 'models' },
          },
          {
            id: 'permissions',
            label: 'Permissions',
            description: 'Settings',
            keywords: ['permission'],
            destination: { kind: 'internal', view: 'permissions' },
          },
        ],
      },
    ];
    // Mirrors the SettingsPanel wiring: the pill input is controlled, results
    // replace the navigation list while the query is active, Enter activates
    // the highlighted result, Escape clears the query.
    function SearchHarness() {
      const [query, setQuery] = useState('');
      const results = searchSettingsCatalog(catalog, query);
      const [highlightedIndex, setHighlightedIndex] = useState(0);
      useEffect(() => {
        setHighlightedIndex(0);
      }, [query]);
      const onInputKeyDown = (event: { key: string; preventDefault(): void }) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          setQuery('');
          return;
        }
        if (results.length === 0) return;
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setHighlightedIndex((index) => (index + 1) % results.length);
        } else if (event.key === 'ArrowUp') {
          event.preventDefault();
          setHighlightedIndex((index) => (index - 1 + results.length) % results.length);
        } else if (event.key === 'Enter') {
          event.preventDefault();
          const result = results[Math.min(highlightedIndex, results.length - 1)];
          if (!result) return;
          setQuery('');
          onNavigate(result.destination satisfies SettingsDestination);
        }
      };
      return (
        <>
          <SettingsSearch
            query={query}
            onQueryChange={setQuery}
            labels={{
              searchSettings: 'Search settings',
              searchPlaceholder: 'Search settings…',
              clearSearch: 'Clear settings search',
            }}
            onInputKeyDown={onInputKeyDown as never}
          />
          <SettingsSearchResults
            results={results}
            highlightedIndex={highlightedIndex}
            labels={{ noResults: 'No results found' }}
            onHoverResult={setHighlightedIndex}
            onNavigate={onNavigate}
          />
        </>
      );
    }
    let renderer: RenderedTree | undefined;

    act(() => {
      renderer = create(<SearchHarness />);
    });
    const input = renderer!.root.findByProps({ role: 'searchbox' });
    act(() => input.props.onChange({ target: { value: 'settings' } }));

    const results = renderer!.root.findAll(
      (node) => typeof node.props['data-settings-search-result'] === 'string'
    );
    expect(results.map((result) => result.props['data-settings-search-result'])).toEqual([
      'models',
      'permissions',
    ]);
    expect(results[0].props.className.split(' ')).toContain('bg-control-hover');
    expect(results[1].props.className.split(' ')).not.toContain('bg-control-hover');

    act(() => input.props.onKeyDown({ key: 'ArrowDown', preventDefault: vi.fn() }));
    act(() => input.props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() }));

    expect(onNavigate).toHaveBeenCalledWith({ kind: 'internal', view: 'permissions' });
    expect(renderer!.root.findByProps({ role: 'searchbox' }).props.value).toBe('');
    expect(
      renderer!.root.findAll(
        (node) => typeof node.props['data-settings-search-result'] === 'string'
      )
    ).toHaveLength(0);

    const prevented = { key: 'Enter', preventDefault: vi.fn() };
    act(() => input.props.onKeyDown(prevented));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(prevented.preventDefault).not.toHaveBeenCalled();

    act(() => input.props.onChange({ target: { value: 'settings' } }));
    act(() => input.props.onKeyDown({ key: 'Escape', preventDefault: vi.fn() }));
    expect(renderer!.root.findByProps({ role: 'searchbox' }).props.value).toBe('');
    act(() => renderer?.unmount());
    vi.unstubAllGlobals();
  });
});
