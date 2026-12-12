import { readFileSync } from 'node:fs';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

function stylesheet() {
  const { container } = render(
    <style>{readFileSync('src/modules/bot-shell/components/bot-shell.css', 'utf8')}</style>
  );
  const rules = Array.from(container.querySelector('style')!.sheet!.cssRules);
  const narrow = rules.find(
    (rule) =>
      'conditionText' in rule && rule.conditionText === 'bot-conversation (max-width: 400px)'
  ) as CSSGroupingRule | undefined;
  function styles(selector: string, scope: readonly CSSRule[] = rules) {
    const rule = scope.find(
      (entry) => (entry as CSSStyleRule).selectorText?.replace(/\s+/g, ' ') === selector
    ) as CSSStyleRule | undefined;
    expect(rule, selector).toBeTruthy();
    return rule!.style;
  }
  return { rules, narrow, styles };
}

describe('Bot header responsive policy', () => {
  it('centers the identity in the remaining conversation canvas with a reduced-motion-safe shift', () => {
    const { rules, styles } = stylesheet();
    expect(styles('.bot-conversation').getPropertyValue('--bot-drawer-width')).toBe('316px');
    expect(
      styles('.bot-conversation[data-drawer-open="true"]').getPropertyValue('--bot-drawer-space')
    ).toBe('calc(var(--bot-drawer-width) + 12px)');
    const docked = rules.find(
      (rule) =>
        'conditionText' in rule && rule.conditionText === 'bot-conversation (min-width: 720px)'
    ) as CSSGroupingRule;
    expect(docked).toBeTruthy();
    const dockedRules = Array.from(docked.cssRules);
    expect(styles('.bot-header-center', dockedRules).getPropertyValue('margin-right')).toBe(
      'var(--bot-drawer-space)'
    );
    expect(styles('.bot-header-center').getPropertyValue('transition')).toContain(
      'margin-right 220ms cubic-bezier(0.2, 0.8, 0.2, 1)'
    );
    // Overlay drawers leave the canvas width unchanged on small windows.
    expect(styles('.bot-header-center').getPropertyValue('margin-right')).toMatch(/^0(?:px)?$/);
    const reduced = rules.find(
      (rule) => 'conditionText' in rule && rule.conditionText === '(prefers-reduced-motion: reduce)'
    ) as CSSGroupingRule;
    expect(
      styles(
        '.bot-shell *, .bot-shell ::before, .bot-shell ::after',
        Array.from(reduced.cssRules)
      ).getPropertyValue('transition')
    ).toBe('none');
  });

  it('hides drawer scrollbars without disabling wheel scrolling and keeps avatar hover transparent', () => {
    const { styles } = stylesheet();
    expect(styles('.bot-drawer-scroll').getPropertyValue('overflow-y')).toBe('auto');
    expect(styles('.bot-drawer-scroll').getPropertyValue('scrollbar-width')).toBe('none');
    expect(styles('.bot-drawer-scroll::-webkit-scrollbar').getPropertyValue('display')).toBe(
      'none'
    );
    expect(
      styles('.shell-dock-user-button, .shell-avatar-button').getPropertyValue('background-color')
    ).toBe('transparent');
    expect(
      styles('.shell-dock-user-button:hover, .shell-avatar-button:hover').getPropertyValue(
        'background'
      )
    ).toBe('');
    expect(styles('.bot-drawer').getPropertyValue('background')).toBe(
      'color-mix(in srgb, var(--oria-surface-canvas) 62%, var(--oria-surface-floating) 38%)'
    );
    expect(styles('.bot-drawer').getPropertyValue('border-radius')).toBe('16px');
  });

  it('uses conversation width to switch below 400px while preserving the desktop grid', () => {
    const { rules, narrow, styles } = stylesheet();
    const conversation = styles('.bot-conversation');
    expect(conversation.getPropertyValue('container-type')).toBe('inline-size');
    expect(conversation.getPropertyValue('container-name')).toBe('bot-conversation');
    expect(styles('.bot-header').getPropertyValue('height')).toBe('var(--oria-header-h, 52px)');
    expect(styles('.bot-header').getPropertyValue('grid-template-columns')).toBe(
      'minmax(104px, 1fr) minmax(0px, 2fr) minmax(104px, 1fr)'
    );
    expect(narrow).toBeTruthy();
    const viewportRule = rules.find(
      (rule) => 'conditionText' in rule && rule.conditionText === '(max-width: 520px)'
    );
    expect(rules.indexOf(narrow!)).toBeGreaterThan(rules.indexOf(viewportRule!));
  });

  it('puts the identity above every action and fits the 204px canvas with an expanded rail', () => {
    const { narrow, styles } = stylesheet();
    expect(narrow).toBeTruthy();
    const rules = Array.from(narrow!.cssRules);
    const header = styles('.bot-header', rules);
    expect(header.getPropertyValue('grid-template-columns')).toBe('minmax(0px, 1fr) auto');
    expect(header.getPropertyValue('grid-template-rows')).toBe('40px var(--oria-icon-btn, 32px)');
    expect(header.getPropertyValue('height')).toBe('auto');
    expect(header.getPropertyValue('min-height')).toMatch(/^0(?:px)?$/);
    expect(header.getPropertyValue('padding')).toBe('6px 28px');
    expect(header.getPropertyValue('gap')).toBe('2px 8px');
    const identity = styles('.bot-header-identity', rules);
    expect(identity.getPropertyValue('grid-column')).toBe('1 / -1');
    expect(identity.getPropertyValue('grid-row')).toBe('1');
    expect(identity.getPropertyValue('box-sizing')).toBe('border-box');
    expect(styles('.bot-header-identity').getPropertyValue('justify-self')).toBe('center');
    const expand = styles('.bot-header-expand', rules);
    const actions = styles('.bot-header-actions', rules);
    expect(expand.getPropertyValue('grid-column')).toBe('1');
    expect(expand.getPropertyValue('grid-row')).toBe('2');
    expect(actions.getPropertyValue('grid-column')).toBe('2');
    expect(actions.getPropertyValue('grid-row')).toBe('2');
    expect(styles('.bot-header-actions').getPropertyValue('justify-self')).toBe('end');

    // Three 32px actions, their two 4px gaps, an expand button, and an 8px column
    // gap fit inside a 480px window after its 276px rail and header padding.
    const iconWidth = Number(
      styles('.bot-icon-button')
        .getPropertyValue('width')
        .match(/,\s*(\d+)px\)/)![1]
    );
    const actionGap = Number.parseFloat(styles('.bot-header-actions').getPropertyValue('gap'));
    const inlinePadding = Number.parseFloat(header.getPropertyValue('padding').split(' ')[1]);
    const columnGap = Number.parseFloat(header.getPropertyValue('gap').split(' ')[1]);
    expect(4 * iconWidth + 2 * actionGap + columnGap).toBeLessThanOrEqual(
      480 - 276 - 2 * inlinePadding
    );
  });

  it('keeps empty headers on one row without reserving space for a missing identity', () => {
    const { narrow, styles } = stylesheet();
    expect(narrow).toBeTruthy();
    const rules = Array.from(narrow!.cssRules);
    const empty = styles('.bot-header:not(:has(.bot-header-identity))', rules);
    expect(empty.getPropertyValue('grid-template-rows')).toBe('var(--oria-icon-btn, 32px)');
    expect(empty.getPropertyValue('align-content')).toBe('center');
    expect(empty.getPropertyValue('height')).toBe('var(--oria-header-h, 52px)');
    expect(empty.getPropertyValue('min-height')).toBe('var(--oria-header-h, 52px)');
    expect(
      styles(
        '.bot-header:not(:has(.bot-header-identity)) :is(.bot-header-expand, .bot-header-actions)',
        rules
      ).getPropertyValue('grid-row')
    ).toBe('1');
  });
});
