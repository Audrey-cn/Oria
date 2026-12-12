import type { ComponentType, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type RenderedTree } from '../helpers/render-tree';
import { describe, expect, it, vi } from 'vitest';

import * as sharedUi from '../../src/shared/ui';

interface SettingsCardProps {
  children: ReactNode;
  className?: string;
  variant?: 'default' | 'secondary';
}

interface SettingsSectionProps {
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  subtitle?: ReactNode;
  title?: ReactNode;
}

interface ContainerProps {
  children: ReactNode;
  className?: string;
}

interface SettingsRowControlProps {
  id: string;
  'aria-labelledby': string;
  'aria-describedby'?: string;
}

interface SettingsRowProps {
  children: ReactNode | ((props: SettingsRowControlProps) => ReactNode);
  className?: string;
  description?: ReactNode;
  icon?: ReactNode;
  layout?: 'split' | 'stack' | 'horizontal';
  size?: 'default' | 'compact' | 'nested';
  title: ReactNode;
}

interface SettingsStateRowProps {
  action?: ReactNode;
  description?: ReactNode;
  state: 'loading' | 'empty' | 'error';
  title: ReactNode;
}

type SettingsPageWidth = 'normal' | 'embedded' | 'wide' | 'full';

interface SettingsPageProps {
  action?: ReactNode;
  backSlot?: ReactNode;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  stickyControls?: ReactNode;
  subtitle?: ReactNode;
  title: ReactNode;
  width?: SettingsPageWidth;
}

const SettingsCard = (sharedUi as Record<string, unknown>).SettingsCard as
  ComponentType<SettingsCardProps> | undefined;
const SettingsSection = (sharedUi as Record<string, unknown>).SettingsSection as
  ComponentType<SettingsSectionProps> | undefined;
const SettingsRowStack = (sharedUi as Record<string, unknown>).SettingsRowStack as
  ComponentType<ContainerProps> | undefined;
const SettingsActionGroup = (sharedUi as Record<string, unknown>).SettingsActionGroup as
  ComponentType<ContainerProps> | undefined;
const SettingsRow = (sharedUi as Record<string, unknown>).SettingsRow as
  ComponentType<SettingsRowProps> | undefined;
const SettingsStateRow = (sharedUi as Record<string, unknown>).SettingsStateRow as
  ComponentType<SettingsStateRowProps> | undefined;
const SettingsPage = (sharedUi as Record<string, unknown>).SettingsPage as
  ComponentType<SettingsPageProps> | undefined;

function renderTree(element: ReactNode) {
  let renderer: RenderedTree | undefined;
  act(() => {
    renderer = create(element);
  });
  return renderer!;
}

describe('Settings presentation primitives', () => {
  it('composes pages at the requested width with Codex Settings geometry', () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    expect(SettingsPage).toBeTypeOf('function');
    if (
      !SettingsPage ||
      !SettingsSection ||
      !SettingsCard ||
      !SettingsRowStack ||
      !SettingsRow ||
      !SettingsStateRow
    )
      return;

    const renderer = renderTree(
      <SettingsPage title="Configuration" subtitle="Description" width="normal">
        <SettingsSection title="Agent defaults">
          <SettingsCard>
            <SettingsRowStack>
              <SettingsRow title="Approval policy">
                <button type="button">On request</button>
              </SettingsRow>
              <SettingsStateRow state="empty" title="No other settings" />
            </SettingsRowStack>
          </SettingsCard>
        </SettingsSection>
      </SettingsPage>
    );
    const tree = renderer.root;

    expect(tree.findByProps({ 'data-settings-page': 'normal' }).props.className).toContain(
      'max-w-[var(--settings-page-normal)]'
    );
    expect(tree.findByProps({ 'data-settings-row': 'default' }).props.className).toContain(
      'min-h-[var(--settings-row-min-height)]'
    );
    expect(tree.findByProps({ 'data-settings-row-stack': 'true' }).props.className).toContain(
      'after:h-[var(--settings-divider-width)]'
    );

    const widthClasses = {
      normal: 'max-w-[var(--settings-page-normal)]',
      embedded: 'max-w-[var(--settings-page-embedded)]',
      wide: 'max-w-[var(--settings-page-normal)]',
      full: 'max-w-none',
    } satisfies Record<SettingsPageWidth, string>;

    for (const width of ['normal', 'embedded', 'wide', 'full'] as const) {
      const pageRenderer = renderTree(
        <SettingsPage title="Page" width={width}>
          <div />
        </SettingsPage>
      );
      const page = pageRenderer.root;
      expect(page.findByProps({ 'data-settings-page': width }).props.className).toContain(
        widthClasses[width]
      );
      // Content-width contract: the max-width applies to the content column
      // itself; the page padding is applied OUTSIDE on the scroll container.
      expect(page.findByProps({ 'data-settings-page': width }).props.className).not.toContain(
        'px-[var(--settings-page-padding)]'
      );
      act(() => pageRenderer.unmount());
    }
    act(() => renderer.unmount());
    vi.unstubAllGlobals();
  });

  it('groups settings rows in one clipped sixteen-pixel panel', () => {
    expect(SettingsCard).toBeTypeOf('function');
    if (!SettingsCard) return;

    const html = renderToStaticMarkup(
      <SettingsCard>
        <div>First setting</div>
        <div>Second setting</div>
      </SettingsCard>
    );

    expect(html).toContain('data-settings-card="default"');
    expect(html).toContain('rounded-[var(--settings-card-radius)]');
    expect(html).toContain('overflow-hidden');
    expect(html).toContain('border-border');
  });

  it('keeps section copy and compact actions in a consistent hierarchy', () => {
    expect(SettingsSection).toBeTypeOf('function');
    expect(SettingsActionGroup).toBeTypeOf('function');
    if (!SettingsSection || !SettingsActionGroup) return;

    const html = renderToStaticMarkup(
      <SettingsSection
        title="Behavior"
        subtitle="Controls how the desktop app responds."
        actions={
          <SettingsActionGroup>
            <button type="button">Reset</button>
          </SettingsActionGroup>
        }
      >
        <div>Rows</div>
      </SettingsSection>
    );

    expect(html).toContain('data-settings-section="true"');
    expect(html).toContain('text-[16px] font-medium leading-5 text-text-100');
    expect(html).toContain('text-[13.5px] leading-[18px] text-text-400');
    expect(html).toContain('data-settings-action-group="true"');
  });

  it('owns inset separators between rows instead of making each row a card', () => {
    expect(SettingsRowStack).toBeTypeOf('function');
    if (!SettingsRowStack) return;

    const html = renderToStaticMarkup(
      <SettingsRowStack>
        <div data-settings-row>First</div>
        <div data-settings-row>Second</div>
      </SettingsRowStack>
    );

    expect(html).toContain('data-settings-row-stack="true"');
    expect(html).toContain('after:left-[var(--settings-divider-inset)]');
    expect(html).toContain('after:right-[var(--settings-divider-inset)]');
    expect(html).toContain('after:h-[var(--settings-divider-width)]');
  });

  it('aligns row copy and controls while wiring their accessible names', () => {
    expect(SettingsRow).toBeTypeOf('function');
    if (!SettingsRow) return;

    const html = renderToStaticMarkup(
      <SettingsRow
        title="Theme"
        description="Choose the interface appearance."
        icon={<span>◐</span>}
      >
        {(props) => (
          <select {...props} defaultValue="system">
            <option>system</option>
          </select>
        )}
      </SettingsRow>
    );

    expect(html).toContain('data-settings-row="default"');
    expect(html).toContain('gap-6');
    expect(html).toContain('px-4');
    expect(html).toContain('py-3');
    expect(html).toContain('min-h-[var(--settings-row-min-height)]');
    expect(html).toContain('text-base font-medium text-text-100');
    expect(html).toContain('text-sm leading-[18px] text-text-400');
    expect(html).toMatch(/<select[^>]*aria-labelledby="([^"]+)"[^>]*aria-describedby="([^"]+)"/);
  });

  it('holds a switch beside its labelled copy at narrow widths', () => {
    if (!SettingsRow) return;

    const html = renderToStaticMarkup(
      <SettingsRow title="High-contrast text" layout="horizontal">
        <sharedUi.Switch checked />
      </SettingsRow>
    );

    expect(html).toContain('flex items-center justify-between');
    expect(html).not.toContain('max-sm:flex-col');
    expect(html).toMatch(
      /<button[^>]*role="switch"[^>]*aria-checked="true"[^>]*aria-labelledby="([^"]+)"/
    );
  });

  it('uses an elevated neutral surface for the selected segment', () => {
    const html = renderToStaticMarkup(
      <sharedUi.SegmentedControl
        options={[
          { value: 'tasks', label: 'Tasks' },
          { value: 'templates', label: 'Templates' },
        ]}
        value="tasks"
        onChange={vi.fn()}
      />
    );

    expect(html).toContain('border-[var(--oria-border-subtle)]');
    expect(html).toMatch(
      /aria-checked="true"[^>]*bg-\[light-dark\([^\]]+\)\][^>]*font-medium text-text-100[^>]*var\(--oria-card-top-sheen\)/
    );
    expect(html).toMatch(/aria-checked="false"[^>]*text-text-400 hover:text-text-200/);
    expect(html).not.toContain('bg-accent');
  });

  it('keeps loading and error feedback in the same row geometry', () => {
    expect(SettingsStateRow).toBeTypeOf('function');
    if (!SettingsStateRow) return;

    const loading = renderToStaticMarkup(
      <SettingsStateRow state="loading" title="Loading settings…" />
    );
    expect(loading).toContain('role="status"');
    expect(loading).toContain('data-settings-row="compact"');
    expect(loading).toContain('animate-spin');

    const error = renderToStaticMarkup(
      <SettingsStateRow
        state="error"
        title="Could not load settings"
        action={<button>Retry</button>}
      />
    );
    expect(error).toContain('role="alert"');
    expect(error).toContain('text-danger');
    expect(error).toContain('Retry');
  });
});
