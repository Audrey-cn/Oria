import fs from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BotIdentityPicker } from '../../src/modules/bot-shell/components/BotIdentityPicker';
import { parseBotDmEnvelope } from '../../src/modules/bot-shell/components/BotConversationPane';
import { preserveProfileSessionIdentity } from '../../src/modules/oria-shell/hooks/useOriaCoreChatAuthority';
import { BotOrb } from '../../src/modules/bot-shell/components/BotOrb';
import type { BotCardView, BotModelState } from '../../src/modules/bot-shell/model/types';

const mockBot: BotCardView = {
  id: 'profile:daily-brief',
  kind: 'direct',
  profile: 'daily-brief',
  displayName: 'daily-brief',
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 1,
  linkedRoutineCount: 0,
};

const mockModelState: BotModelState = {
  catalog: null,
  selection: null,
  loading: false,
  saving: false,
  error: null,
};

afterEach(() => {
  cleanup();
});

describe('Wave 24: Minimalist Character Studio & Zero-Halo-Clutter', () => {
  it('provides inline state previews and nine object choices in BotIdentityPicker', () => {
    const onUpdateAppearance = vi.fn();
    const onPreviewStateChange = vi.fn();
    const { rerender } = render(
      <BotIdentityPicker
        language="zh"
        previewState="idle"
        onPreviewStateChange={onPreviewStateChange}
        bot={mockBot}
        modelState={mockModelState}
        onUpdateAppearance={onUpdateAppearance}
        onSetModel={vi.fn(async () => true)}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: '形象' }));
    const previewGroup = within(screen.getByRole('group', { name: '预览状态' }));
    const stateButtons = previewGroup.getAllByRole('button');
    expect(stateButtons.map((b) => b.textContent)).toEqual([
      '待机',
      '聆听',
      '思考',
      '检索',
      '执行',
      '协同',
      '审批',
      '交付',
    ]);

    fireEvent.click(previewGroup.getByRole('button', { name: '思考' }));
    expect(onPreviewStateChange).toHaveBeenCalledExactlyOnceWith('thinking');
    rerender(
      <BotIdentityPicker
        language="zh"
        bot={mockBot}
        modelState={mockModelState}
        previewState="thinking"
        onPreviewStateChange={onPreviewStateChange}
        onUpdateAppearance={onUpdateAppearance}
        onSetModel={vi.fn(async () => true)}
      />
    );
    expect(
      document.querySelector('.bot-identity-preview')?.getAttribute('data-preview-state')
    ).toBe('thinking');

    const identityGroup = within(screen.getByRole('radiogroup', { name: '形象' }));
    expect(identityGroup.getAllByRole('radio')).toHaveLength(9);
    expect(screen.queryByRole('group', { name: '配色' })).toBeNull();
  });

  it('renders the assigned object directly in a frameless hero', () => {
    const { container } = render(<BotOrb slug={null} size="hero" frameless language="en" />);
    const hero = container.querySelector('.bot-orb--hero.bot-orb--frameless');
    expect(hero?.querySelector('[data-object-companion="paper-boat"]')).toBeTruthy();
    expect(hero?.querySelector('.bot-orb-halo, .bot-orb-orbits')).toBeNull();
  });

  it('deduplicates identical profile sessions in preserveProfileSessionIdentity instead of double-prefixing', () => {
    const dup = {
      sessionId: 'oria-core-profile:daily-brief:local-123',
      storedSessionId: 'local-123',
      profile: 'daily-brief',
      title: 'Bot Chat',
      updatedAt: '2026-11-30T10:00:00Z',
    } as Parameters<typeof preserveProfileSessionIdentity>[0][number];
    const deduped = preserveProfileSessionIdentity([dup, { ...dup }]);
    expect(deduped).toHaveLength(1);
    expect(deduped[0]?.sessionId).toBe('oria-core-profile:daily-brief:local-123');
  });
});

describe('Wave 24: Scheme 1 Timestamps & Teammate DM Sender Badge', () => {
  it('parses inter-Bot DM envelope into clean 来自 Chief badge and body', () => {
    const parsedZh = parseBotDmEnvelope(
      'Message from 🤖 oriaCore (@oriaCore): Chief 测试消息，请回复确认。',
      'zh'
    );
    expect(parsedZh).toEqual({
      senderLabel: '来自 Chief',
      senderSlug: null,
      body: 'Chief 测试消息，请回复确认。',
    });

    const parsedTeammate = parseBotDmEnvelope(
      'Message from daily-brief (@daily-brief): 日报已整理好。',
      'zh'
    );
    expect(parsedTeammate).toEqual({
      senderLabel: '来自 daily-brief',
      senderSlug: 'daily-brief',
      body: '日报已整理好。',
    });

    expect(parseBotDmEnvelope('普通用户消息', 'zh')).toBeNull();
  });

  it('reveals group timestamps on hover or focus and styles the direct-message sender badge', () => {
    const styles = path.resolve(process.cwd(), 'src/modules/bot-shell/components');
    const groupCss = fs.readFileSync(path.join(styles, 'bot-groups.css'), 'utf8');
    const shellCss = fs.readFileSync(path.join(styles, 'bot-shell.css'), 'utf8');
    expect(groupCss).toMatch(/\.bot-group-message \.bot-message-time\s*\{\s*opacity: 0;/);
    expect(groupCss).toMatch(
      /\.bot-group-message:hover \.bot-message-time,\s*\.bot-group-message:focus-within \.bot-message-time\s*\{\s*opacity: 0\.56;/
    );
    expect(shellCss).toContain('.bot-dm-sender-badge');
  });
});
