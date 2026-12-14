import '@testing-library/jest-dom/vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BotApprovalCard,
  BotDraftCard,
  BotTaskRecoveryCard,
  BotInteractiveCardsProvider,
  GroupDraftCard,
} from '../../src/modules/bot-shell/components/BotInteractiveCards';
import { BotAssistantContent } from '../../src/modules/bot-shell/components/BotConversationPane';
import type { BotGroupsController } from '../../src/modules/bot-shell/hooks/useBotGroups';
import type { BotShellController } from '../../src/modules/bot-shell/hooks/useBotShell';
import {
  emptyBotInteractiveRuntime,
  parseBotInteractiveCards,
  reduceBotInteractiveEvent,
} from '../../src/modules/bot-shell/model/botInteractiveCards';
import { defaultObjectCompanion } from '../../src/modules/bot-shell/model/botAppearance';
import type { BotApprovalRequest } from '../../src/modules/bot-shell/model/botInteractiveCards';
import {
  BOT_DRAFT_RECEIPTS_STORAGE_KEY,
  botDraftFingerprintKey,
} from '../../src/modules/bot-shell/model/botInteractiveCardReceipts';
import type { BotGroupRoom } from '../../src/modules/bot-shell/model/groupTypes';
import type { BotCardView, BotModelState } from '../../src/modules/bot-shell/model/types';

const card = (profile: string | null, displayName = profile ?? 'Chief'): BotCardView => ({
  id: profile ?? 'default',
  profile,
  displayName,
  subtitle: '',
  updatedAt: null,
  running: false,
  linkedSessionCount: 0,
  linkedRoutineCount: 0,
  kind: 'direct',
});
const cards = [card(null), card('writer', 'Writer'), card('research', 'Researcher')];
const modelState = (loaded = true): BotModelState => ({
  catalog: loaded
    ? {
        profile: null,
        current: { provider: 'local', model: 'default-model' },
        sessionCurrent: null,
        deferred: null,
        refreshedAt: '2026-11-28',
        providers: [
          {
            slug: 'local',
            name: 'Local',
            source: 'local',
            configured: true,
            authenticated: true,
            available: true,
            current: true,
            userDefined: false,
            authKind: 'local',
            warning: null,
            models: ['default-model', 'draft-model'].map((model) => ({
              provider: 'local',
              model,
              name: model,
              featured: false,
              supportsFast: false,
              supportsReasoning: false,
              contextWindow: null,
              inputPrice: null,
              outputPrice: null,
              warning: null,
            })),
          },
          {
            slug: 'offline',
            name: 'Offline',
            source: 'local',
            configured: false,
            authenticated: false,
            available: false,
            current: false,
            userDefined: false,
            authKind: 'local',
            warning: null,
            models: [
              {
                provider: 'offline',
                model: 'hidden-model',
                name: 'Hidden model',
                featured: false,
                supportsFast: false,
                supportsReasoning: false,
                contextWindow: null,
                inputPrice: null,
                outputPrice: null,
                warning: null,
              },
            ],
          },
        ],
      }
    : null,
  selection: null,
  loading: !loaded,
  saving: false,
  error: null,
  feedback: null,
  confirmation: null,
});
const botController = (patch: Partial<BotShellController> = {}) =>
  ({
    creating: false,
    canCreateBot: true,
    modelState: modelState(),
    error: null,
    createBot: vi.fn(async () => true),
    selectProfile: vi.fn(),
    ...patch,
  }) as unknown as BotShellController;
const groupController = (patch: Partial<BotGroupsController> = {}) =>
  ({
    available: true,
    creating: false,
    error: null,
    capabilities: { seatable_profiles: ['default', 'writer'] },
    createGroupRoom: vi.fn(async () => true),
    selectGroup: vi.fn(),
    ...patch,
  }) as unknown as BotGroupsController;
const fill = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } });
const clickCreate = (name = 'Create Bot') =>
  fireEvent.click(screen.getByRole('button', { name, exact: true }));
const approval: BotApprovalRequest = {
  id: 'approval-a',
  sessionId: 'session-a',
  toolName: 'terminal',
  summary: 'Run the command?',
};

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('interactive draft parsing', () => {
  it('uses the specified Chinese creation, approval and navigation labels', async () => {
    render(
      <BotDraftCard
        language="zh"
        draft={{ displayName: '研发助手' }}
        controller={botController()}
      />
    );
    clickCreate('确认创建');
    await screen.findByRole('button', { name: '前往对话' });
    cleanup();
    const groups = groupController({
      createGroupRoom: vi.fn(async (_input, options) => {
        options?.onCreated?.({ room_id: 'created-room' } as never);
        return true;
      }),
    });
    render(
      <GroupDraftCard
        language="zh"
        draft={{ name: '协作组', members: ['default', 'writer'] }}
        controller={groups}
        cards={cards}
      />
    );
    expect(screen.getByRole('radio', { name: 'A · 主管统筹路由' })).toBeTruthy();
    clickCreate('创建群聊');
    await screen.findByRole('button', { name: '进入群聊' });
    cleanup();
    render(<BotApprovalCard language="zh" approval={approval} />);
    for (const name of ['批准一次', '本次会话允许', '拒绝'])
      expect(screen.getByRole('button', { name })).toBeTruthy();
    cleanup();
    render(
      <BotTaskRecoveryCard
        language="zh"
        task={{ id: 't', sessionId: 's', target: 'writer', summary: 'Review', status: 'running' }}
        cards={cards}
        onOpenBot={vi.fn()}
      />
    );
    fireEvent.click(screen.getByText('正在协作 · 0/1 已完成'));
    expect(screen.getByText('执行中')).toBeTruthy();
    expect(screen.getByRole('button', { name: '前往对话' })).toBeTruthy();
  });

  it('keeps text around multiple valid bot and group fences in order', () => {
    expect(
      parseBotInteractiveCards(
        'Before\n```newcc-bot-draft\n{"displayName":"Writer","soul":"Be clear"}\n```\nBetween\n```newcc-group-draft\n{"name":"Studio","members":["@chief","writer"],"routing":"everyone"}\n```\nAfter'
      )
    ).toEqual([
      { type: 'text', text: 'Before\n' },
      { type: 'bot-draft', draft: { displayName: 'Writer', soul: 'Be clear' } },
      { type: 'text', text: '\nBetween\n' },
      {
        type: 'group-draft',
        draft: { name: 'Studio', members: ['@chief', 'writer'], routing: 'everyone' },
      },
      { type: 'text', text: '\nAfter' },
    ]);
  });
  it.each([
    '```newcc-bot-draft\n{"name":"writer"}',
    '```newcc-group-draft\n{"name":"team"}',
    '```newcc-bot-draft\n{broken}\n```',
    '```newcc-bot-draft\n{"name":12}\n```',
    '```newcc-group-draft\n{"members":"writer"}\n```',
    '```newcc-group-draft\n{"routing":"other"}\n```',
    '```newcc-bot-draft\n[]\n```',
    '````markdown\n```newcc-bot-draft\n{"name":"nested"}\n```\n````',
  ])('preserves malformed, streaming or nested source exactly: %s', (text) => {
    expect(parseBotInteractiveCards(text)).toEqual([{ type: 'text', text }]);
  });
  it('allows blank editable drafts and preserves ordinary code fences', () => {
    expect(
      parseBotInteractiveCards('```newcc-bot-draft\n{}\n```\n```newcc-group-draft\n{}\n```')
    ).toEqual([
      { type: 'bot-draft', draft: {} },
      { type: 'text', text: '\n' },
      { type: 'group-draft', draft: {} },
    ]);
    const source = '```json\n{"name":"plain"}\n```';
    expect(parseBotInteractiveCards(source)).toEqual([{ type: 'text', text: source }]);
  });
});

it('suppresses both creation cards for a sub-Bot and submits both through the Chief transcript', async () => {
  const c = botController({ selectedProfile: 'writer', allCards: cards });
  const groups = groupController();
  const text = [
    'I can help set up the studio.',
    '```newcc-bot-draft\n{"displayName":"Editor","description":"Edit the report"}\n```',
    '```newcc-group-draft\n{"name":"Studio","purpose":"Ship the report","members":["chief","writer"]}\n```',
  ].join('\n\n');
  const pane = (selectedProfile: string | null) => (
    <BotAssistantContent
      language="en"
      controller={{ ...c, selectedProfile }}
      groupsController={groups}
      message={{ id: 'drafts' }}
      text={text}
    />
  );
  const view = render(pane('writer'));
  expect(screen.getByText('I can help set up the studio.')).toBeTruthy();
  expect(view.container.querySelector('[data-interactive-card]')).toBeNull();
  expect(c.createBot).not.toHaveBeenCalled();
  expect(groups.createGroupRoom).not.toHaveBeenCalled();

  view.rerender(pane(null));
  expect(screen.getByRole('heading', { name: 'Editor' })).toBeTruthy();
  expect(screen.getByRole('radiogroup', { name: 'Routing' })).toBeTruthy();
  expect(screen.getByText('Ship the report')).toBeTruthy();
  clickCreate();
  await screen.findByText('Teammate created');
  expect(c.createBot).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'editor' }),
    expect.anything()
  );
  clickCreate('Create Group');
  await screen.findByText('Group created');
  const settled = view.container.querySelectorAll('[data-confirmed="true"].ncc-proposal-receipt');
  expect(settled).toHaveLength(2);
  for (const receipt of settled) {
    expect(receipt.querySelectorAll('button')).toHaveLength(1);
    expect(receipt.querySelector('form, header, h3')).toBeNull();
  }
  expect(groups.createGroupRoom).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'Studio', lead_member_id: 'default', routing: 'lead' }),
    expect.anything()
  );
});

describe('Bot draft card', () => {
  it('shows progress and receipts only on the drafts the user submits', async () => {
    const first = Promise.withResolvers<string>();
    const second = Promise.withResolvers<string>();
    const createBot = vi.fn<BotShellController['createBot']>();
    const selectProfile = vi.fn();
    function Drafts() {
      const [outstanding, setOutstanding] = useState(0);
      const controller = botController({
        creating: outstanding > 0,
        selectProfile,
        createBot: async (input, options) => {
          setOutstanding((count) => count + 1);
          try {
            return await createBot(input, options);
          } finally {
            setOutstanding((count) => count - 1);
          }
        },
      });
      return ['Writer', 'Researcher', 'Reviewer'].map((name) => (
        <div key={name} aria-label={name}>
          <BotDraftCard language="zh" draft={{ displayName: name }} controller={controller} />
        </div>
      ));
    }
    createBot
      .mockImplementationOnce(async (_input, options) => {
        options?.onCreated?.(await first.promise);
        return true;
      })
      .mockImplementationOnce(async (_input, options) => {
        options?.onCreated?.(await second.promise);
        return true;
      });
    render(<Drafts />);
    const writer = within(screen.getByLabelText('Writer'));
    const researcher = within(screen.getByLabelText('Researcher'));
    const reviewer = within(screen.getByLabelText('Reviewer'));
    const confirm = (draft: typeof writer) => draft.getByRole('button', { name: '确认创建' });
    const creating = (draft: typeof writer) => draft.getByRole('button', { name: '正在创建…' });

    fireEvent.click(confirm(writer));
    expect(creating(writer)).toBeDisabled();
    expect(confirm(researcher)).toBeEnabled();
    expect(confirm(reviewer)).toBeEnabled();
    fireEvent.click(confirm(researcher));
    expect(creating(researcher)).toBeDisabled();
    expect(createBot).toHaveBeenCalledTimes(2);

    await act(async () => first.resolve('writer-created'));
    expect(writer.getByText('已创建伙伴')).toBeVisible();
    expect(creating(researcher)).toBeDisabled();
    await act(async () => second.resolve('researcher-created'));
    expect(researcher.getByText('已创建伙伴')).toBeVisible();
    expect(confirm(reviewer)).toBeEnabled();
    fireEvent.click(writer.getByRole('button', { name: '前往对话' }));
    fireEvent.click(researcher.getByRole('button', { name: '前往对话' }));
    expect(selectProfile.mock.calls).toEqual([['writer-created'], ['researcher-created']]);
  });

  it('keeps the edited identity and derived handle when returning to a remounted draft', () => {
    const c = botController();
    const pane = (visible: boolean) => (
      <BotInteractiveCardsProvider>
        {visible ? (
          <BotDraftCard
            cardId="session:message:0"
            language="en"
            draft={{ displayName: 'Writer' }}
            controller={c}
          />
        ) : (
          <p>Another conversation</p>
        )}
      </BotInteractiveCardsProvider>
    );
    const view = render(pane(true));
    clickCreate('Edit name');
    fill('Display name', 'Edited writer');
    expect(screen.getByText('@edited-writer')).toBeTruthy();
    view.rerender(pane(false));
    view.rerender(pane(true));
    expect(screen.getByRole('heading', { name: 'Edited writer' })).toBeTruthy();
    expect(screen.getByText('@edited-writer')).toBeTruthy();
  });

  it('derives appearance and forwards the draft model after the catalog loads and opens the actual profile only after confirmation', async () => {
    const createBot = vi.fn<BotShellController['createBot']>(async (_input, options) => {
      options?.onCreated?.('actual-profile');
      return true;
    });
    const c = botController({ createBot, modelState: modelState(false) });
    const draft = {
      displayName: '研发助手',
      model: 'draft-model',
      provider: 'local',
      description: 'Research',
      soul: 'Cite sources',
      shape: 'sky-star',
      color: 'teal',
    };
    const view = render(<BotDraftCard language="en" draft={draft} controller={c} />);
    expect(screen.getByText(/^@bot-[a-z0-9]+$/)).toBeTruthy();
    expect(screen.getByText('Research')).toBeTruthy();
    expect(
      view.container.querySelector(
        '[data-bot-orb="emerald-teal"] [data-object-companion="sky-star"]'
      )
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create Bot' })).toBeDisabled();
    view.rerender(
      <BotDraftCard language="en" draft={draft} controller={{ ...c, modelState: modelState() }} />
    );
    expect(screen.queryByRole('combobox')).toBeNull();
    clickCreate('Edit name');
    fill('Display name', 'Research Partner');
    clickCreate();
    await screen.findByText('Teammate created');
    expect(createBot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'research-partner',
        displayName: 'Research Partner',
        provider: 'local',
        model: 'draft-model',
        description: 'Research',
        soul: 'Cite sources',
        appearance: { persona: 'sky-star', paletteName: 'emerald-teal' },
      }),
      expect.objectContaining({ select: false, onCreated: expect.any(Function) })
    );
    expect(c.selectProfile).not.toHaveBeenCalled();
    clickCreate('Open Chat');
    expect(c.selectProfile).toHaveBeenCalledWith('actual-profile');
    expect(screen.queryByRole('textbox', { name: 'Display name' })).toBeNull();
  });
  it('falls back to the available default model and normalizes a reserved draft handle', async () => {
    const c = botController({
      modelState: { ...modelState(), selection: { provider: 'offline', model: 'hidden-model' } },
    });
    const { container } = render(
      <BotDraftCard
        language="en"
        draft={{ name: 'default', displayName: 'Writer' }}
        controller={c}
      />
    );
    expect(screen.getByText('@default-bot')).toBeTruthy();
    expect(
      container.querySelector('[data-object-companion]')?.getAttribute('data-object-companion')
    ).toBe(defaultObjectCompanion('default-bot'));
    clickCreate();
    await screen.findByText('Teammate created');
    expect(c.createBot).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'default-bot',
        provider: 'local',
        model: 'default-model',
        appearance: {},
      }),
      expect.anything()
    );
  });
  it('validates identity, guards duplicate requests and retains editable failed drafts for retry', async () => {
    let finish!: (ok: boolean) => void;
    const c = botController({
      createBot: vi
        .fn<BotShellController['createBot']>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            })
        )
        .mockRejectedValueOnce(new Error('Gateway unavailable'))
        .mockResolvedValueOnce(true),
    });
    render(<BotDraftCard language="en" draft={{ soul: 'Keep draft' }} controller={c} />);
    clickCreate();
    expect(c.createBot).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/enter a display name/i);
    fill('Display name', 'Writer');
    const form = screen.getByRole('button', { name: 'Create Bot', exact: true }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(c.createBot).toHaveBeenCalledTimes(1);
    await act(async () => finish(false));
    expect(screen.getByRole('alert').textContent).toMatch(/could not create/i);
    fireEvent.submit(form);
    await screen.findByText('Gateway unavailable');
    expect(c.createBot).toHaveBeenLastCalledWith(
      expect.objectContaining({ soul: 'Keep draft' }),
      expect.anything()
    );
    fireEvent.submit(form);
    await screen.findByText('Teammate created');
  });
});

describe('Group draft card', () => {
  it('keeps a sibling draft enabled while another group is being created', async () => {
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    const createGroupRoom = vi
      .fn<BotGroupsController['createGroupRoom']>()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    function Drafts() {
      const [creating, setCreating] = useState(false);
      const controller = groupController({
        creating,
        createGroupRoom: (input, options) => {
          setCreating(true);
          return createGroupRoom(input, options);
        },
      });
      return ['Studio', 'Editorial'].map((name) => (
        <div key={name} aria-label={name}>
          <GroupDraftCard
            language="zh"
            draft={{ name, members: ['chief', 'writer'] }}
            controller={controller}
            cards={cards}
          />
        </div>
      ));
    }
    render(<Drafts />);
    const studio = within(screen.getByLabelText('Studio'));
    const editorial = within(screen.getByLabelText('Editorial'));

    fireEvent.click(studio.getByRole('button', { name: '创建群聊' }));
    expect(studio.getByRole('button', { name: '正在创建…' })).toBeDisabled();
    const createEditorial = editorial.getByRole('button', { name: '创建群聊' });
    expect(createEditorial).toBeEnabled();
    fireEvent.click(createEditorial);
    expect(editorial.getByRole('button', { name: '正在创建…' })).toBeDisabled();
    expect(createGroupRoom).toHaveBeenCalledTimes(2);

    await act(async () => first.resolve(true));
    expect(studio.getByText('已创建群聊')).toBeVisible();
    expect(editorial.getByRole('button', { name: '正在创建…' })).toBeDisabled();
    await act(async () => second.resolve(true));
    expect(editorial.getByText('已创建群聊')).toBeVisible();
  });

  it('keeps edited group fields, members, routing and lead after a pane remount', () => {
    const c = groupController();
    const pane = (visible: boolean) => (
      <BotInteractiveCardsProvider>
        {visible ? (
          <GroupDraftCard
            cardId="session:group:0"
            language="en"
            draft={{
              name: 'Original',
              purpose: 'Finish the research',
              members: ['chief', 'writer'],
            }}
            controller={c}
            cards={cards}
          />
        ) : (
          <p>Another conversation</p>
        )}
      </BotInteractiveCardsProvider>
    );
    const view = render(pane(true));
    fill('Group name', 'Edited studio');
    fireEvent.click(screen.getByRole('checkbox', { name: /Chief @chief/ }));
    fireEvent.click(screen.getByRole('checkbox', { name: /Researcher @research/ }));
    fireEvent.click(screen.getByRole('radio', { name: 'Researcher' }));
    fireEvent.click(screen.getByRole('radio', { name: 'B · Everyone can reply' }));
    view.rerender(pane(false));
    view.rerender(pane(true));
    expect((screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement).value).toBe(
      'Edited studio'
    );
    expect(screen.getByText('Finish the research')).toBeTruthy();
    expect(
      (screen.getByRole('checkbox', { name: /Chief @chief/ }) as HTMLInputElement).checked
    ).toBe(false);
    expect(
      (screen.getByRole('checkbox', { name: /Researcher @research/ }) as HTMLInputElement).checked
    ).toBe(true);
    expect(screen.getByRole('radio', { name: 'B · Everyone can reply' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'A · Lead routes' }));
    expect(screen.getByRole('radio', { name: 'Researcher' })).toBeChecked();
  });

  it('matches member names and handles, deduplicates profiles and opens the captured room', async () => {
    const c = groupController({
      createGroupRoom: vi.fn<BotGroupsController['createGroupRoom']>(async (_input, options) => {
        options?.onCreated?.({ room_id: 'actual-room' } as never);
        return true;
      }),
    });
    const onOpenGroup = vi.fn();
    render(
      <GroupDraftCard
        language="en"
        draft={{
          name: 'Studio',
          members: ['@CHIEF', 'writer', 'Writer'],
          purpose: 'Build',
          lead: '@WRITER',
        }}
        controller={c}
        cards={[
          ...cards,
          card('writer', 'Duplicate'),
          { ...card('session'), sessionId: 'session' },
          { ...card('group'), kind: 'group' },
        ]}
        onOpenGroup={onOpenGroup}
      />
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(
      (screen.getByRole('checkbox', { name: /Chief @chief/ }) as HTMLInputElement).checked
    ).toBe(true);
    expect(
      (screen.getByRole('checkbox', { name: /Writer @writer/ }) as HTMLInputElement).checked
    ).toBe(true);
    expect(screen.getByRole('checkbox', { name: /Researcher.*Not served/ })).toBeTruthy();
    clickCreate('Create Group');
    await screen.findByText('Group created');
    expect(c.createGroupRoom).toHaveBeenCalledWith(
      {
        name: 'Studio',
        members: [
          { member_id: 'default', profile: 'default', handle: 'chief', display_name: 'Chief' },
          { member_id: 'writer', profile: 'writer', handle: 'writer', display_name: 'Writer' },
        ],
        routing: 'lead',
        lead_member_id: 'writer',
        purpose: 'Build',
      },
      expect.objectContaining({ select: false, onCreated: expect.any(Function) })
    );
    expect(onOpenGroup).not.toHaveBeenCalled();
    clickCreate('Open Group');
    expect(onOpenGroup).toHaveBeenCalledWith('actual-room');
    expect(c.selectGroup).not.toHaveBeenCalled();
  });
  it('enforces 2–6 members, supports routing changes and leaves failed groups editable', async () => {
    const c = groupController({ createGroupRoom: vi.fn(async () => false) });
    const many = [card(null), ...Array.from({ length: 7 }, (_, i) => card(`member-${i}`))];
    render(
      <GroupDraftCard
        language="en"
        draft={{ name: 'Team', members: ['chief'] }}
        controller={c}
        cards={many}
      />
    );
    expect(
      (screen.getByRole('button', { name: 'Create Group' }) as HTMLButtonElement).disabled
    ).toBe(true);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    for (const box of boxes.slice(1, 6)) fireEvent.click(box);
    expect(boxes[6].disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'B · Everyone can reply' }));
    expect(screen.queryByRole('group', { name: 'Lead member' })).toBeNull();
    clickCreate('Create Group');
    await screen.findByRole('alert');
    expect(c.createGroupRoom).toHaveBeenCalledWith(
      expect.objectContaining({ routing: 'everyone', lead_member_id: '' }),
      expect.anything()
    );
    expect((screen.getByRole('textbox', { name: 'Group name' }) as HTMLInputElement).value).toBe(
      'Team'
    );
  });
  it('does not guess a room ID when the host returns success without its creation callback', async () => {
    const c = groupController();
    render(
      <GroupDraftCard
        language="en"
        draft={{ name: 'Team', members: ['chief', 'writer'] }}
        controller={c}
        cards={cards}
      />
    );
    clickCreate('Create Group');
    await screen.findByText('Group created');
    expect((screen.getByRole('button', { name: 'Open Group' }) as HTMLButtonElement).disabled).toBe(
      true
    );
  });
  it('prevents duplicate group creation and uses controller navigation when no override is supplied', async () => {
    let finish!: (success: boolean) => void;
    const c = groupController({
      createGroupRoom: vi.fn<BotGroupsController['createGroupRoom']>(async (_input, options) => {
        options?.onCreated?.({ room_id: 'returned-room' } as never);
        return new Promise((resolve) => {
          finish = resolve;
        });
      }),
    });
    render(
      <GroupDraftCard
        language="en"
        draft={{ name: 'Team', members: ['chief', 'writer'] }}
        controller={c}
        cards={cards}
      />
    );
    const form = screen.getByRole('button', { name: 'Create Group' }).closest('form')!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(c.createGroupRoom).toHaveBeenCalledTimes(1);
    await act(async () => finish(true));
    clickCreate('Open Group');
    expect(c.selectGroup).toHaveBeenCalledWith('returned-room');
  });
});

describe('draft card persistence and live roster reconciliation', () => {
  const makeGroupRoom = (patch: Partial<BotGroupRoom> = {}): BotGroupRoom => ({
    room_id: 'room-content',
    name: '内容团队',
    members: [
      { member_id: 'default', profile: 'default', handle: 'chief', display_name: 'Oria' },
      { member_id: 'scout', profile: 'scout', handle: 'scout', display_name: '侦察员' },
      { member_id: 'scribe', profile: 'scribe', handle: 'scribe', display_name: '主笔' },
    ],
    authority_gateway_id: 'gw-1',
    authority_epoch: 1,
    revision: 1,
    created_at: 1000,
    updated_at: 1000,
    ...patch,
  });

  it('persists BotDraftCard confirmation across full shell restart even when streaming cardId changes after SQLite reload', async () => {
    const draft = { name: 'scout', displayName: '侦察员', description: '资料检索' };
    const createBot = vi.fn<BotShellController['createBot']>(async (_input, options) => {
      options?.onCreated?.('scout');
      return true;
    });
    const first = render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="stored-session-chief"
          cardId="stored-session-chief:turn:1:0:0"
          draft={draft}
          controller={botController({ createBot })}
        />
      </BotInteractiveCardsProvider>
    );
    clickCreate('确认创建');
    await screen.findByText('已创建伙伴');
    expect(window.localStorage.getItem(BOT_DRAFT_RECEIPTS_STORAGE_KEY)).toContain('scout');
    first.unmount();

    // Simulate app restart: new provider, empty loading roster on frame 1, and SQLite reload message UID.
    const selectProfile = vi.fn();
    const restarted = render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="stored-session-chief"
          cardId="stored-session-chief:sqlite-uid-42:0"
          draft={draft}
          controller={botController({
            loading: true,
            allCards: [],
            selectProfile,
          })}
        />
      </BotInteractiveCardsProvider>
    );
    expect(screen.getByText('已创建伙伴')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '确认创建' })).toBeNull();
    clickCreate('前往对话');
    expect(selectProfile).toHaveBeenCalledWith('scout');
    restarted.unmount();
  });

  it('reconciles pre-fix historical BotDraftCards immediately from live roster with zero stored receipts', () => {
    const selectProfile = vi.fn();
    const liveRoster = [
      card(null, 'Oria'),
      card('scout', '侦察员'),
      card('scribe', '主笔'),
      card('forge', '工程师'),
    ];
    const controller = botController({
      selectedProfile: null,
      activeSessionId: 'chief-session',
      allCards: liveRoster,
      loading: false,
      selectProfile,
    });
    const transcript = [
      '```oria-bot-draft\n{"name":"scout","displayName":"侦察员","description":"资料检索"}\n```',
      '```oria-bot-draft\n{"name":"scribe","displayName":"主笔","description":"文章草稿"}\n```',
      '```oria-bot-draft\n{"name":"forge","displayName":"工程师","description":"代码开发"}\n```',
    ].join('\n\n');

    const { container } = render(
      <BotInteractiveCardsProvider>
        <BotAssistantContent
          language="zh"
          controller={controller}
          message={{ id: 'historical-msg' }}
          text={transcript}
        />
      </BotInteractiveCardsProvider>
    );

    expect(screen.queryByRole('button', { name: '确认创建' })).toBeNull();
    const receipts = container.querySelectorAll(
      '[data-interactive-card="bot-draft"][data-confirmed="true"]'
    );
    expect(receipts).toHaveLength(3);
    expect(screen.getByText('侦察员')).toBeTruthy();
    expect(screen.getByText('主笔')).toBeTruthy();
    expect(screen.getByText('工程师')).toBeTruthy();
    const openButtons = screen.getAllByRole('button', { name: '前往对话' });
    fireEvent.click(openButtons[0]);
    fireEvent.click(openButtons[2]);
    expect(selectProfile.mock.calls).toEqual([['scout'], ['forge']]);
  });

  it('shows honest removed state without broken navigation when a previously confirmed Bot was deleted', async () => {
    const draft = { name: 'scout', displayName: '侦察员' };
    const createBot = vi.fn<BotShellController['createBot']>(async (_input, options) => {
      options?.onCreated?.('scout');
      return true;
    });
    const first = render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="session-del-bot"
          cardId="session-del-bot:msg-1:0"
          draft={draft}
          controller={botController({ createBot })}
        />
      </BotInteractiveCardsProvider>
    );
    clickCreate('确认创建');
    await screen.findByText('已创建伙伴');
    first.unmount();

    // After restart, roster has hydrated with Chief only — 'scout' was deleted.
    render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="session-del-bot"
          cardId="session-del-bot:msg-1:0"
          draft={draft}
          controller={botController({
            loading: false,
            allCards: [card(null, 'Oria')],
          })}
        />
      </BotInteractiveCardsProvider>
    );
    const receipt = screen.getByText('已创建伙伴').closest('section');
    expect(receipt).toHaveAttribute('data-confirmed', 'true');
    expect(receipt).toHaveAttribute('data-removed', 'true');
    expect(screen.getByText('已移除')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '前往对话' })).toBeNull();
    expect(screen.queryByRole('button', { name: '确认创建' })).toBeNull();
  });

  it('keeps edited custom names editable on collision and self-heals unedited concurrent duplicates via refresh', async () => {
    const refresh = vi.fn(async () => {});
    const createBot = vi
      .fn<BotShellController['createBot']>()
      .mockRejectedValueOnce(new Error('此 Bot ID 已被使用，请更换名称或 ID。'));
    render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="session-collision"
          cardId="session-collision:msg-1:0"
          draft={{ name: 'analyst', displayName: '分析师' }}
          controller={botController({
            loading: false,
            allCards: [card(null, 'Oria'), card('scout', '侦察员')],
            createBot,
            refresh,
          })}
        />
      </BotInteractiveCardsProvider>
    );
    clickCreate('微调名称');
    fill('显示名称', 'scout');
    clickCreate('确认创建');
    await screen.findByRole('alert');
    expect(screen.getByRole('alert').textContent).toContain('此 Bot ID 已被使用');
    // User edited the name to collide — must NOT auto-collapse or refresh-override.
    expect(refresh).not.toHaveBeenCalled();

    cleanup();
    const uneditedRefresh = vi.fn(async () => {});
    const concurrentCreate = vi
      .fn<BotShellController['createBot']>()
      .mockRejectedValueOnce(new Error("Profile 'scout' already exists"));
    const concurrentView = render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="session-concurrent"
          cardId="session-concurrent:msg-2:0"
          draft={{ name: 'scout', displayName: '侦察员' }}
          controller={botController({
            loading: false,
            allCards: [card(null, 'Oria')],
            createBot: concurrentCreate,
            refresh: uneditedRefresh,
          })}
        />
      </BotInteractiveCardsProvider>
    );
    clickCreate('确认创建');
    await waitFor(() => expect(uneditedRefresh).toHaveBeenCalledWith({ silent: true }));
    // Once roster refreshes and includes scout, the unedited card settles automatically.
    concurrentView.rerender(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="session-concurrent"
          cardId="session-concurrent:msg-2:0"
          draft={{ name: 'scout', displayName: '侦察员' }}
          controller={botController({
            loading: false,
            allCards: [card(null, 'Oria'), card('scout', '侦察员')],
            createBot: concurrentCreate,
            refresh: uneditedRefresh,
          })}
        />
      </BotInteractiveCardsProvider>
    );
    expect(screen.getByText('已创建伙伴')).toBeTruthy();
  });

  it('disables pending BotDraftCard submit while initial roster is still loading', () => {
    render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="session-boot"
          cardId="session-boot:msg-1:0"
          draft={{ name: 'scout', displayName: '侦察员' }}
          controller={botController({ loading: true, allCards: [] })}
        />
      </BotInteractiveCardsProvider>
    );
    expect(screen.getByRole('button', { name: '确认创建' })).toBeDisabled();
  });

  it('persists GroupDraftCard confirmation across restart, reconciles pre-fix groups, and marks disbanded groups honestly', async () => {
    const draft = { name: '内容团队', members: ['chief', 'scout', 'scribe'] };
    const rosterCards = [card(null, 'Oria'), card('scout', '侦察员'), card('scribe', '主笔')];

    // 1. Pre-fix historical reconciliation with zero stored receipt.
    const onOpenGroup = vi.fn();
    const historical = render(
      <BotInteractiveCardsProvider>
        <GroupDraftCard
          language="zh"
          sessionId="session-group-hist"
          cardId="session-group-hist:msg-1:0"
          draft={draft}
          cards={rosterCards}
          onOpenGroup={onOpenGroup}
          controller={groupController({
            loading: false,
            groups: [makeGroupRoom()],
          })}
        />
      </BotInteractiveCardsProvider>
    );
    expect(screen.getByText('已创建群聊')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '创建群聊' })).toBeNull();
    clickCreate('进入群聊');
    expect(onOpenGroup).toHaveBeenCalledWith('room-content');
    historical.unmount();

    // 2. Fresh creation persisted across restart even when cardId shifts after SQLite reload.
    const createGroupRoom = vi.fn<BotGroupsController['createGroupRoom']>(
      async (_input, options) => {
        options?.onCreated?.(makeGroupRoom({ room_id: 'room-new', name: '新品发布组' }));
        return true;
      }
    );
    const createdView = render(
      <BotInteractiveCardsProvider>
        <GroupDraftCard
          language="zh"
          sessionId="session-group-persist"
          cardId="session-group-persist:turn:2:0:1"
          draft={{ name: '新品发布组', members: ['chief', 'scout'] }}
          cards={rosterCards}
          controller={groupController({ loading: false, groups: [], createGroupRoom })}
        />
      </BotInteractiveCardsProvider>
    );
    clickCreate('创建群聊');
    await screen.findByText('已创建群聊');
    createdView.unmount();

    // Restart while room is still active, with a different SQLite message UID.
    const activeAfterRestart = render(
      <BotInteractiveCardsProvider>
        <GroupDraftCard
          language="zh"
          sessionId="session-group-persist"
          cardId="session-group-persist:sqlite-uid-99:1"
          draft={{ name: '新品发布组', members: ['chief', 'scout'] }}
          cards={rosterCards}
          controller={groupController({
            loading: false,
            groups: [makeGroupRoom({ room_id: 'room-new', name: '新品发布组·二期' })],
          })}
        />
      </BotInteractiveCardsProvider>
    );
    expect(screen.getByText('新品发布组·二期')).toBeTruthy();
    expect(screen.getByRole('button', { name: '进入群聊' })).toBeEnabled();
    activeAfterRestart.unmount();

    // Restart after room has been disbanded.
    render(
      <BotInteractiveCardsProvider>
        <GroupDraftCard
          language="zh"
          sessionId="session-group-persist"
          cardId="session-group-persist:sqlite-uid-99:1"
          draft={{ name: '新品发布组', members: ['chief', 'scout'] }}
          cards={rosterCards}
          controller={groupController({
            loading: false,
            groups: [],
          })}
        />
      </BotInteractiveCardsProvider>
    );
    const disbandedReceipt = screen.getByText('已创建群聊').closest('section');
    expect(disbandedReceipt).toHaveAttribute('data-confirmed', 'true');
    expect(disbandedReceipt).toHaveAttribute('data-removed', 'true');
    expect(screen.getByText('已解散')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '进入群聊' })).toBeNull();
    expect(screen.queryByRole('button', { name: '创建群聊' })).toBeNull();
  });

  it('syncs receipts across windows via storage events and keeps unscoped cards out of localStorage', async () => {
    const unscoped = render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          draft={{ name: 'ephemeral', displayName: '临时伙伴' }}
          controller={botController()}
        />
      </BotInteractiveCardsProvider>
    );
    clickCreate('确认创建');
    await screen.findByText('已创建伙伴');
    expect(window.localStorage.getItem(BOT_DRAFT_RECEIPTS_STORAGE_KEY)).toBeNull();
    unscoped.unmount();

    // Window B starts pending; Window A writes a receipt to localStorage and fires a storage event.
    const sharedDraft = { name: 'forge', displayName: '工程师' };
    render(
      <BotInteractiveCardsProvider>
        <BotDraftCard
          language="zh"
          sessionId="shared-session"
          cardId="shared-session:msg-8:0"
          draft={sharedDraft}
          controller={botController({ loading: false, allCards: [card(null, 'Oria')] })}
        />
      </BotInteractiveCardsProvider>
    );
    expect(screen.getByRole('button', { name: '确认创建' })).toBeEnabled();

    const sharedKey = botDraftFingerprintKey('shared-session', sharedDraft)!;
    window.localStorage.setItem(
      BOT_DRAFT_RECEIPTS_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        entries: {
          [sharedKey]: {
            kind: 'bot',
            profile: 'forge',
            name: '工程师',
            confirmedAt: Date.now(),
          },
        },
      })
    );
    await act(async () => {
      window.dispatchEvent(new StorageEvent('storage', { key: BOT_DRAFT_RECEIPTS_STORAGE_KEY }));
    });
    expect(screen.getByText('已创建伙伴')).toBeTruthy();
  });
});

describe('approval card', () => {
  it('lets the keyboard scroll the full command separately from the decision buttons', () => {
    const summary = Array.from({ length: 50 }, (_, index) => `Line ${index + 1}`).join('\n');
    const respondApproval = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const { container } = render(
      <BotApprovalCard language="en" approval={{ ...approval, summary }} />
    );
    const toggle = screen.getByRole('button', { name: 'Show full command' });
    fireEvent.click(toggle);
    const command = screen.getByRole('region', { name: 'Command' });
    expect(command.id).toBe(toggle.getAttribute('aria-controls'));
    expect(command).toHaveClass('max-h-[min(32vh,280px)]', 'overflow-y-auto');
    expect(command.textContent).toBe(summary);
    expect(command.tabIndex).toBe(0);
    command.focus();
    expect(command).toHaveFocus();
    expect(fireEvent.keyDown(command, { key: 'End' })).toBe(true);
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled();
    command.scrollTop = 500;
    fireEvent.click(toggle);
    expect(container.querySelector('[data-approval-command]')).toHaveClass('max-h-14');
    expect(container.querySelector('[data-approval-command]')?.scrollTop).toBe(0);
    expect(respondApproval).not.toHaveBeenCalled();
  });

  it.each([
    ['Allow once', 'once'],
    ['Allow for session', 'session'],
    ['Deny', 'deny'],
  ] as const)('resolves the exact approval with %s', async (label, choice) => {
    const respondApproval = vi.fn(async () => ({ resolved: 1, approvalId: approval.id, choice }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const onResolved = vi.fn();
    render(<BotApprovalCard language="en" approval={approval} onResolved={onResolved} />);
    expect(screen.getByRole('heading', { name: /terminal/ })).toBeTruthy();
    clickCreate(label);
    await screen.findByText(
      choice === 'deny' ? 'Denied' : choice === 'once' ? 'Allowed once' : 'Allowed for session'
    );
    expect(respondApproval).toHaveBeenCalledWith({
      sessionId: 'session-a',
      approvalId: 'approval-a',
      choice,
    });
    expect(onResolved).toHaveBeenCalledWith('approval-a');
    expect(screen.queryByRole('button', { name: /always/i })).toBeNull();
  });
  it('submits Always allow once for the exact request and waits for its receipt', async () => {
    const respondApproval = vi.fn(async () => ({ resolved: 1, approvalId: approval.id }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const onDecisionResolved = vi.fn();
    render(
      <BotApprovalCard language="en" approval={approval} onDecisionResolved={onDecisionResolved} />
    );
    const always = screen.getByRole('button', { name: 'Always allow' });
    expect(respondApproval).not.toHaveBeenCalled();
    fireEvent.click(always);
    expect(always).toBeDisabled();
    expect(onDecisionResolved).not.toHaveBeenCalled();
    fireEvent.click(always);
    expect(respondApproval).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'session-a',
      approvalId: 'approval-a',
      choice: 'always',
    });
    expect(await screen.findByRole('status')).toHaveTextContent('Always allowed');
    expect(onDecisionResolved).toHaveBeenCalledExactlyOnceWith(approval.id, 'always');
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
  });
  it.each(['Allow once', 'Deny'] as const)('answers %s in a single click', async (label) => {
    const respondApproval = vi.fn(async () => ({ resolved: 1, approvalId: approval.id }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    render(<BotApprovalCard language="en" approval={approval} />);
    fireEvent.click(screen.getByRole('button', { name: label }));
    await waitFor(() =>
      expect(respondApproval).toHaveBeenCalledWith(
        expect.objectContaining({ choice: label === 'Deny' ? 'deny' : 'once' })
      )
    );
    expect(screen.queryByRole('group', { name: 'Confirm always allow' })).toBeNull();
  });
  it('never promotes a keyboard shortcut to Always allow when Allow once is unavailable', async () => {
    const respondApproval = vi.fn(async () => ({ resolved: 1, approvalId: approval.id }));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    render(
      <BotApprovalCard language="zh" approval={{ ...approval, choices: ['always', 'deny'] }} />
    );
    const card = screen.getByRole('region');
    expect(within(card).getByRole('button', { name: '始终允许' })).not.toHaveAttribute(
      'aria-keyshortcuts'
    );
    card.focus();
    fireEvent.keyDown(card, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(card, { key: 'Enter', metaKey: true });
    expect(respondApproval).not.toHaveBeenCalled();
    fireEvent.keyDown(card, { key: 'Escape' });
    expect(respondApproval).toHaveBeenCalledExactlyOnceWith({
      sessionId: approval.sessionId,
      approvalId: approval.id,
      choice: 'deny',
    });
    expect(await screen.findByRole('status')).toHaveTextContent('已拒绝');
  });
  it('retains no-op and mismatched responses, reports errors and prevents concurrent responses', async () => {
    let finish!: (value: { resolved: number; approvalId: string; choice: 'once' }) => void;
    const respondApproval = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          })
      )
      .mockResolvedValueOnce({ resolved: 1, approvalId: 'other', choice: 'once' })
      .mockRejectedValueOnce(new Error('Offline'));
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const onResolved = vi.fn();
    render(<BotApprovalCard language="en" approval={approval} onResolved={onResolved} />);
    clickCreate('Allow once');
    clickCreate('Allow for session');
    expect(respondApproval).toHaveBeenCalledTimes(1);
    await act(async () => finish({ resolved: 0, approvalId: approval.id, choice: 'once' }));
    expect(screen.getByRole('alert')).toBeTruthy();
    clickCreate('Allow once');
    await screen.findByRole('alert');
    expect(respondApproval).toHaveBeenCalledTimes(2);
    expect(onResolved).not.toHaveBeenCalled();
    clickCreate('Allow once');
    await screen.findByText('Offline');
    expect(onResolved).not.toHaveBeenCalled();
  });
  it('only offers supported choices and blocks expired requests', async () => {
    const respondApproval = vi.fn();
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const view = render(
      <BotApprovalCard language="en" approval={{ ...approval, choices: ['deny', 'always'] }} />
    );
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow for session' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeTruthy();
    view.rerender(
      <BotApprovalCard language="en" approval={{ ...approval, expiresAt: Date.now() - 1 }} />
    );
    expect(screen.getByText('Expired without consent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(respondApproval).not.toHaveBeenCalled();
  });
  it('expires while displayed and ignores an old response after the request changes', async () => {
    vi.useFakeTimers();
    let finish!: (value: { resolved: number; approvalId: string; choice: 'once' }) => void;
    const respondApproval = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    vi.stubGlobal('electronAPI', { oriaCoreRuntime: { respondApproval } });
    const onResolved = vi.fn();
    const view = render(
      <BotApprovalCard language="en" approval={approval} onResolved={onResolved} />
    );
    clickCreate('Allow once');
    view.rerender(
      <BotApprovalCard
        language="en"
        approval={{ ...approval, id: 'approval-b', expiresAt: Date.now() + 100 }}
        onResolved={onResolved}
      />
    );
    await act(async () => finish({ resolved: 1, approvalId: approval.id, choice: 'once' }));
    expect(onResolved).not.toHaveBeenCalled();
    expect(screen.queryByText('Approved')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(101);
    });
    expect(screen.getByText('Expired without consent')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
  });
});

describe('delegation progress projection', () => {
  const event = (
    state: ReturnType<typeof emptyBotInteractiveRuntime>,
    type: string,
    payload: unknown
  ) => reduceBotInteractiveEvent(state, 'session-a', type, payload);
  const dispatch = () =>
    event(emptyBotInteractiveRuntime(), 'tool.complete', {
      tool_id: 'dispatch',
      name: 'delegate_task',
      args: { goals: ['Draft report', 'Check sources'] },
      result: JSON.stringify({
        delegation_id: 'batch',
        status: 'dispatched',
        goals: ['Draft report', 'Check sources'],
        subagent_ids: ['writer-job', 'research-job'],
      }),
    });

  it.each(['list', 'status'])(
    'uses %s polls only to update existing children in place',
    (action) => {
      let state = dispatch();
      const id = state.tasks[0].value.id;
      state = event(state, 'tool.start', {
        tool_id: 'poll',
        name: 'delegate_task',
        args: { action },
      });
      expect(state.tasks).toHaveLength(1);
      state = event(state, 'tool.complete', {
        tool_id: 'poll',
        name: 'delegate_task',
        result: JSON.stringify({
          action,
          subagents: [
            { subagent_id: 'writer-job', status: 'completed', response: '**Report ready**' },
            { subagent_id: 'research-job', status: 'running' },
            { subagent_id: 'unrelated', status: 'running', goal: 'Do not create this task' },
          ],
        }),
      });
      expect(state.tasks).toHaveLength(1);
      expect(state.tasks[0].value).toMatchObject({
        id,
        status: 'running',
        items: [
          {
            id: 'writer-job',
            title: 'Draft report',
            status: 'recovered',
            result: '**Report ready**',
          },
          { id: 'research-job', title: 'Check sources', status: 'running' },
        ],
      });
      state = event(state, 'tool.complete', {
        tool_id: 'read',
        name: 'task_read',
        args: { task_id: 'research-job' },
        result: { status: 'completed', output: 'Sources checked' },
      });
      expect(state.tasks).toHaveLength(1);
      expect(state.tasks[0].value.status).toBe('recovered');
      // A stale poll cannot reopen a recovered child or replace its result with metadata.
      state = event(state, 'tool.complete', {
        tool_id: 'late-poll',
        name: 'delegate_task',
        args: { action },
        result: { subagents: [{ subagent_id: 'writer-job', status: 'running' }] },
      });
      expect(state.tasks[0].value.status).toBe('recovered');
      expect(state.tasks[0].value.items?.[0].result).toBe('**Report ready**');
    }
  );

  it('never creates cards from standalone polling calls, including completions without args', () => {
    let state = emptyBotInteractiveRuntime();
    for (const name of ['delegate_task', 'task_read']) {
      state = event(state, 'tool.start', { tool_id: name, name, args: { action: 'list' } });
      state = event(state, 'tool.complete', {
        tool_id: name,
        name,
        result: {
          subagents: [{ subagent_id: 'unknown', status: 'completed', output: 'Other work' }],
        },
      });
    }
    expect(state.tasks).toEqual([]);
  });

  it('aggregates goals and sibling lifecycle events into one stable record', () => {
    let state = dispatch();
    const id = state.tasks[0].value.id;
    state = event(state, 'subagent.start', {
      delegation_id: 'batch',
      subagent_id: 'writer-job',
      task_index: 0,
      task_count: 2,
      target: 'writer',
      goal: 'Draft report',
    });
    state = event(state, 'subagent.complete', {
      delegation_id: 'batch',
      subagent_id: 'research-job',
      task_index: 1,
      task_count: 2,
      target: 'research',
      goal: 'Check sources',
      status: 'completed',
      summary: 'Verified',
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value).toMatchObject({
      id,
      status: 'running',
      items: [
        { id: 'writer-job', title: 'Draft report', target: 'writer', status: 'running' },
        {
          id: 'research-job',
          title: 'Check sources',
          target: 'research',
          status: 'recovered',
          result: 'Verified',
        },
      ],
    });
    render(
      <BotTaskRecoveryCard
        language="en"
        task={state.tasks[0].value}
        cards={cards}
        onOpenBot={vi.fn()}
      />
    );
    expect(screen.getByText('Collaborating · 1/2 done')).toBeTruthy();
    expect(document.querySelectorAll('[data-interactive-card="task-recovery"]')).toHaveLength(1);
  });

  it('keeps child results and running states when dispatch acknowledgements arrive late', () => {
    let state = event(emptyBotInteractiveRuntime(), 'tool.start', {
      tool_id: 'dispatch',
      name: 'delegate_task',
      args: { goals: ['Draft', 'Review'] },
    });
    state = event(state, 'subagent.start', {
      subagent_id: 'one',
      delegation_id: 'batch',
      task_index: 0,
      task_count: 2,
      goal: 'Draft',
    });
    state = event(state, 'subagent.start', {
      subagent_id: 'two',
      delegation_id: 'batch',
      task_index: 1,
      task_count: 2,
      goal: 'Review',
    });
    state = event(state, 'subagent.complete', {
      subagent_id: 'one',
      delegation_id: 'batch',
      task_index: 0,
      summary: 'Done',
    });
    state = event(state, 'tool.complete', {
      tool_id: 'dispatch',
      name: 'delegate_task',
      result: {
        delegation_id: 'batch',
        status: 'dispatched',
        goals: ['Draft', 'Review'],
        subagent_ids: ['one', 'two'],
      },
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value.items).toMatchObject([
      { id: 'one', title: 'Draft', status: 'recovered', result: 'Done' },
      { id: 'two', title: 'Review', status: 'running' },
    ]);
  });

  it('recovers plain-text task_read output without creating a polling card', () => {
    let state = event(emptyBotInteractiveRuntime(), 'tool.complete', {
      tool_id: 'start',
      name: 'task_start',
      args: { goal: 'Check report' },
      result: { task_id: 'task', status: 'running' },
    });
    state = event(state, 'tool.complete', {
      tool_id: 'read',
      name: 'task_read',
      args: { task_id: 'task' },
      result: '**Checked**',
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value).toMatchObject({
      summary: 'Check report',
      status: 'recovered',
      result: '**Checked**',
    });
  });

  it('adds sibling dispatches sharing a delegation ID without overwriting earlier children', () => {
    let state = emptyBotInteractiveRuntime();
    for (const [id, goal] of [
      ['one', 'Draft'],
      ['two', 'Review'],
    ]) {
      state = event(state, 'tool.complete', {
        tool_id: id,
        name: 'delegate_task',
        args: { goal },
        result: { delegation_id: 'batch', subagent_id: id, status: 'dispatched' },
      });
    }
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value.items).toMatchObject([
      { id: 'one', title: 'Draft' },
      { id: 'two', title: 'Review' },
    ]);
  });

  it('keeps repeated goals as separate child slots before their IDs arrive', () => {
    const state = event(emptyBotInteractiveRuntime(), 'tool.start', {
      tool_id: 'dispatch',
      name: 'delegate_task',
      args: { goals: ['Review', 'Review'] },
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value.items).toHaveLength(2);
  });

  it('updates an unambiguous existing goal from a poll before child IDs are known', () => {
    let state = event(emptyBotInteractiveRuntime(), 'tool.complete', {
      tool_id: 'dispatch',
      name: 'delegate_task',
      result: { delegation_id: 'batch', status: 'dispatched', goals: ['Draft', 'Review'] },
    });
    state = event(state, 'tool.complete', {
      tool_id: 'poll',
      name: 'delegate_task',
      args: { action: 'list' },
      result: {
        subagents: [{ subagent_id: 'one', goal: 'Draft', status: 'completed', output: 'Done' }],
      },
    });
    expect(state.tasks).toHaveLength(1);
    expect(state.tasks[0].value.items).toMatchObject([
      { title: 'Draft', status: 'recovered', result: 'Done' },
      { title: 'Review', status: 'dispatched' },
    ]);
  });

  it('extracts readable text from nested JSON and suppresses metadata-only blobs', () => {
    let state = event(emptyBotInteractiveRuntime(), 'tool.start', {
      tool_id: 'nested',
      name: 'delegate_task',
      args: { goal: JSON.stringify({ goal: 'Write a report' }) },
    });
    state = event(state, 'tool.complete', {
      tool_id: 'nested',
      name: 'delegate_task',
      result: JSON.stringify({
        status: 'completed',
        output: JSON.stringify({ response: '# Report\n\n**Done**' }),
      }),
    });
    expect(state.tasks[0].value).toMatchObject({
      summary: 'Write a report',
      result: '# Report\n\n**Done**',
    });
    state = event(state, 'tool.complete', {
      tool_id: 'nested',
      name: 'delegate_task',
      result: JSON.stringify({ action: 'list', subagents: [] }),
    });
    expect(state.tasks[0].value.summary).toBe('Write a report');
    expect(state.tasks[0].value.result).toBe('# Report\n\n**Done**');
  });

  it('unwraps escaped multiline JSON instead of displaying its envelope', () => {
    const encoded = JSON.stringify(
      JSON.stringify({ status: 'completed', response: '# Result\n\n**Ready**' })
    ).slice(1, -1);
    const state = event(emptyBotInteractiveRuntime(), 'tool.complete', {
      tool_id: 'escaped',
      name: 'delegate_task',
      args: { goal: 'Prepare result' },
      result: encoded,
    });
    expect(state.tasks[0].value).toMatchObject({
      summary: 'Prepare result',
      status: 'recovered',
      result: '# Result\n\n**Ready**',
    });
  });
});

describe('task recovery card', () => {
  it('renders handoff, running, recovered and failure states and navigates to the matched Bot', () => {
    const onOpenBot = vi.fn();
    const task = {
      id: 'task-a',
      sessionId: 'session-a',
      target: '@WRITER',
      summary: 'Draft a report',
    };
    const view = render(
      <BotTaskRecoveryCard
        language="en"
        task={{ ...task, status: 'dispatched' }}
        cards={cards}
        onOpenBot={onOpenBot}
      />
    );
    fireEvent.click(screen.getByText('Collaborating · 0/1 done'));
    expect(screen.getByText('Dispatched')).toBeTruthy();
    expect(view.container.querySelector('[data-bot-orb]')).toBeTruthy();
    view.rerender(
      <BotTaskRecoveryCard
        language="en"
        task={{ ...task, status: 'running' }}
        cards={cards}
        onOpenBot={onOpenBot}
      />
    );
    expect(screen.getByText('Running')).toBeTruthy();
    clickCreate('Open Bot');
    expect(onOpenBot).toHaveBeenCalledWith(cards[1]);
    view.rerender(
      <BotTaskRecoveryCard
        language="en"
        task={{ ...task, status: 'recovered', result: 'The report is ready.' }}
        cards={cards}
        onOpenBot={onOpenBot}
      />
    );
    expect(screen.getByText('Recovered')).toBeTruthy();
    expect(screen.getByText('The report is ready.').closest('.bot-markdown')).toBeTruthy();
    view.rerender(
      <BotTaskRecoveryCard
        language="zh"
        task={{ ...task, status: 'failed', result: 'Request failed' }}
        cards={cards}
        onOpenBot={onOpenBot}
      />
    );
    expect(screen.getByText('失败')).toBeTruthy();
  });
  it('matches Chief/default and does not offer navigation for an unknown or session-backed target', () => {
    const onOpenBot = vi.fn();
    const task = { id: 'task', sessionId: 'session', summary: 'Work', status: 'running' as const };
    const view = render(
      <BotTaskRecoveryCard
        language="en"
        task={{ ...task, target: 'default' }}
        cards={cards}
        onOpenBot={onOpenBot}
      />
    );
    fireEvent.click(screen.getByText('Collaborating · 0/1 done'));
    clickCreate('Open Bot');
    expect(onOpenBot).toHaveBeenCalledWith(cards[0]);
    view.rerender(
      <BotTaskRecoveryCard
        language="en"
        task={{ ...task, target: 'unknown' }}
        cards={[...cards, { ...card('unknown'), sessionId: 'other' }]}
        onOpenBot={onOpenBot}
      />
    );
    expect(screen.queryByRole('button', { name: 'Open Bot' })).toBeNull();
  });

  it('keeps settled receipts collapsed and renders expanded results as Markdown', () => {
    const view = render(
      <BotTaskRecoveryCard
        language="en"
        cards={cards}
        onOpenBot={vi.fn()}
        task={{
          id: 'batch',
          sessionId: 'session-a',
          status: 'recovered',
          summary: 'Review',
          items: [
            {
              id: 'a',
              title: 'Review report',
              target: 'writer',
              status: 'recovered',
              result: '# Findings\n\n**Ready**\n\n- Checked\n\n```ts\nconst ok = true;\n```',
            },
            { id: 'b', title: 'Check sources', status: 'failed', result: 'Source unavailable' },
          ],
        }}
      />
    );
    expect(screen.getByText('Recovered 2 delegated results · Details')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Findings' })).toBeNull();
    fireEvent.click(screen.getByText('Recovered 2 delegated results · Details'));
    expect(screen.getByRole('heading', { name: 'Findings' })).toBeTruthy();
    expect(view.container.querySelector('.bot-markdown strong')?.textContent).toBe('Ready');
    expect(view.container.querySelector('.bot-markdown ul li')?.textContent).toBe('Checked');
    expect(
      view.container
        .querySelector('.bot-markdown [data-markdown-copy-text]')
        ?.getAttribute('data-markdown-copy-text')
    ).toBe('const ok = true;');
    expect(screen.getByRole('button', { name: 'Open Bot' })).toBeTruthy();
    expect(screen.getByText('Failed')).toBeTruthy();
  });
});
