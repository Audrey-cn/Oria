// Composer hints 契约测试（docs/codex-alignment/2026-08-29-composer-hints-contract.md）
// I 组：源码静态锚（CB-1 提示行改造 / CB-2 ghost 建议行）
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = join(__dirname, '../..');
const readSrc = (relPath: string) => readFileSync(join(REPO_ROOT, relPath), 'utf8');

describe('CB-1 I 组：Kbd 徽章与提示行改造', () => {
  it('Kbd 组件为 Codex D2 逐字样式 + 原生 kbd aria-hidden', () => {
    const tsx = readSrc('src/widgets/composer/ui/Kbd.tsx');
    expect(tsx).toContain('inline-flex h-4 min-w-4 items-center justify-center rounded-md');
    expect(tsx).toContain('bg-current/10 px-1.5 py-0 font-sans text-xs leading-4 text-current');
    expect(tsx).toContain('<kbd');
    expect(tsx).toContain('aria-hidden="true"');
  });

  it('InputToolbar 持久提示行已删除（无 runningHint 渲染分支）', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputToolbar.tsx');
    expect(tsx).not.toContain('runningHint');
    expect(tsx).not.toContain('composer-turn-control-hint');
  });

  it('queue 按钮挂 ⏎ 徽章、steer 按钮挂平台徽章并修正 aria-keyshortcuts', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputToolbar.tsx');
    expect(tsx).toContain('<Kbd>⏎</Kbd>');
    expect(tsx).toContain('<Kbd>{steerShortcutBadge}</Kbd>');
    expect(tsx).toContain('aria-keyshortcuts="Meta+Enter Control+Enter"');
    expect(tsx).toContain('/Mac|iPod|iPhone|iPad/.test(navigator.platform)');
  });

  it('queue/steer 按钮 title 键位文案退役（徽章承载），send tooltip 保留', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputToolbar.tsx');
    expect(tsx).not.toContain('queueHintLabel');
    expect(tsx).not.toContain('steerHintLabel');
    expect(tsx).toContain('sendHintLabel');
  });

  it('InputArea 退役 labels 键与 aria-describedby 关联已清理', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputArea.tsx');
    expect(tsx).not.toMatch(/runningHint|queueHint|steerHint|steerRunningHint/);
    expect(tsx).not.toContain('turnControlHintId');
    expect(tsx).not.toContain('aria-describedby');
    expect(tsx).toContain('aria-keyshortcuts="Enter Shift+Enter Meta+Enter Control+Enter"');
  });

  it('i18n 死键 composer.inputtoolbar.stopTitle 已删除（zh+en）', () => {
    expect(readSrc('src/shared/i18n/locales/zh.ts')).not.toContain('stopTitle');
    expect(readSrc('src/shared/i18n/locales/en.ts')).not.toContain('stopTitle');
  });
});

describe('CB-2 I 组：ghost 建议行（Tab 填入）', () => {
  it('Tab explicitly requests an LLM rewrite without accepting reverse/modifier navigation', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputArea.tsx');
    expect(tsx).toMatch(/ghostVisible &&\s+event.key === 'Tab'/);
    expect(tsx).toContain('composerRewrite.request()');
    expect(tsx).toContain('!event.shiftKey');
    expect(tsx).not.toContain('deriveGhostPrompt');
    expect(tsx).not.toContain('先给大纲再成稿');
  });

  it('rewrite defaults off and uses an immediate cancellable request instead of local templates', () => {
    const store = readSrc('src/stores/useAppStore.ts');
    const hook = readSrc('src/widgets/composer/hooks/useComposerRewrite.ts');
    expect(store).toMatch(/composerTabRewriteEnabled:\s*false/);
    expect(hook).toContain('rewriteComposerPrompt');
    expect(hook).toContain('cancelComposerRewrite');
    expect(hook).not.toMatch(/setTimeout[^\n]*180/);
  });

  it('ghost 行渲染锚：data 属性 + aria-live + Tab 徽章 + 点击同 Tab 语义', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputArea.tsx');
    expect(tsx).toContain('data-composer-ghost-suggestion="true"');
    expect(tsx).toContain('aria-live="polite"');
    expect(tsx).toContain('<Kbd>Tab</Kbd>');
    const block = tsx.match(/data-composer-ghost-suggestion[\s\S]*?\/>/)?.[0] ?? '';
    expect(block).toContain('composerRewrite.request()');
  });

  it('填入后焦点回 textarea 且光标置尾（fill-composer 只填不发）', () => {
    const tsx = readSrc('src/widgets/composer/ui/InputArea.tsx');
    const apply = tsx.slice(
      tsx.indexOf('const applyRewrite'),
      tsx.indexOf('const composerRewrite')
    );
    expect(apply).toContain('onInputChange(text)');
    expect(apply).toContain('element.focus()');
    expect(apply).toContain('setSelectionRange(text.length, text.length)');
    expect(apply).not.toContain('onSend');
    expect(apply).not.toContain('submitComposer');
  });
});

it('registers rewrite discovery and shortcut labels in both languages', () => {
  const feedback = readSrc('src/widgets/composer/ui/ComposerRewriteFeedback.tsx');
  expect(feedback).toContain('oria:tab-rewrite-hint-seen:v1');
  expect(feedback).toContain('composerTabRewriteEnabled: true');
  expect(feedback).toContain('Press Tab to polish draft');
  expect(feedback).toContain('按 Tab 智能润色当前草稿');
  const shortcuts = readSrc('src/features/settings-maintenance/model/keybindings.ts');
  expect(shortcuts).toMatch(
    /composer.smart-rewrite[\s\S]*?keys: 'Tab'[\s\S]*?智能改写.*Smart Rewrite/
  );
  expect(shortcuts).toMatch(
    /composer.undo-rewrite[\s\S]*?keys: '⌘Z'[\s\S]*?撤销改写.*Undo Rewrite/
  );
});
