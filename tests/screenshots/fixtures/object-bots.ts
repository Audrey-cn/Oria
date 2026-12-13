import type { BotHistoryMessage, BotHostEvent } from '../../../src/modules/bot-shell/model/types';
import {
  objectCompanions,
  type ObjectCompanionId,
} from '../../../src/modules/bot-shell/model/objectCompanions';
import { writeEntityDrawerTab } from '../../../src/modules/bot-shell/model/botPanelState';
import { botShellVisiblePrompt } from '../../../src/modules/bot-shell/hooks/useBotShellPromptContext';
import { saveBotAppearance } from '../../../src/modules/bot-shell/model/botAppearance';
import { readState, saveState, STORAGE_KEY } from '../../../src/dev/mock-data/state';
import { botAppearanceStorageKey } from '../../../src/shared/lib/botAppearanceStorage';

// The real renderer reads this fixture's profiles and transcripts through its browser bridge.
const transcripts = {
  'paper-boat': [
    '周末沿河散步，从哪一段开始？',
    '从旧码头往东走吧。柳树后的石阶贴近水面，走到木桥时，正好能看见河湾。',
  ],
  'paper-plane': [
    '给远方的朋友写张明信片。',
    '今天有风，我把想说的话折在纸里。等它落在你手上，就算我们一起散过步了。',
  ],
  'paper-book': [
    '帮我给海边旅行手记起个名字。',
    '《潮水翻过的那一页》。第一页可以留给出发前随手画下的海岸线。',
  ],
  'sky-cloud': [
    '这一页画册的天空该留多少？',
    '让天空占画面的三分之二吧。把云放在右上角，下面的小屋就有了呼吸的空间。',
  ],
  'sky-moon': [
    '睡前想读两行安静的话。',
    '窗台接住了最后一点光。月亮慢慢升起来，房间也慢慢安静下来。',
  ],
  'sky-star': [
    '观星手记的第一页写什么？',
    '先画下今晚最先找到的那颗星。旁边留两行，记下时间，还有抬头时想到的事。',
  ],
  'desk-cup': [
    '下午茶还可以搭配什么？',
    '一片橙皮蛋糕就好。把茶倒进矮杯，橙香和热气刚好一起升起来。',
  ],
  'desk-bell': [
    '帮我设计读书会开场。',
    '轻轻摇一次铃，等大家坐好。请每个人读一句最近画了线的话，再说说为什么留下它。',
  ],
  'desk-letter': [
    '给寄书的包裹留句话。',
    '愿你翻到某一页时，正好读到自己想说的话。读完再告诉我，你在哪里停留最久。',
  ],
} satisfies Record<ObjectCompanionId, readonly [string, string]>;

if (Reflect.get(window, 'electronAPI')) throw new Error('此试用页仅支持独立浏览器预览。');

const settingsKey = 'new-cc-settings';
const reviewSidebar = new URLSearchParams(location.search).get('review') === 'sidebar';
if (!localStorage.getItem(settingsKey)) {
  localStorage.setItem(
    settingsKey,
    JSON.stringify({
      language: 'zh',
      theme: reviewSidebar ? 'light' : 'dark',
      defaultLandingMode: 'bots',
    })
  );
  localStorage.setItem('new-cc-language-default-migrated-v1', '1');
}

if (!localStorage.getItem(botAppearanceStorageKey)) {
  for (const { id, zh } of objectCompanions)
    saveBotAppearance(id, { persona: id, displayName: zh });
}

const orderKey = 'oria:bot-sidebar-order:v1';
if (!localStorage.getItem(orderKey)) {
  localStorage.setItem(
    orderKey,
    JSON.stringify({ groups: [], bots: objectCompanions.map(({ id }) => `profile:${id}`) })
  );
}
if (!sessionStorage.getItem('oria-bot-entity-drawer-tabs:v1')) {
  writeEntityDrawerTab('bot:default', null);
  for (const { id } of objectCompanions) writeEntityDrawerTab(`bot:profile:${id}`, null);
}
if (!localStorage.getItem(STORAGE_KEY)) saveState({ ...readState(), automations: [] });

const { installBrowserRuntimeMock } = await import('../../../src/dev/browserRuntimeMock');
installBrowserRuntimeMock();
const core = window.electronAPI.oriaCore;
const withChief = new URLSearchParams(location.search).has('chief');
const catalog = objectCompanions.map(({ id, zh: name }) => ({
  profile: withChief && id === 'paper-boat' ? 'default' : id,
  name,
  isDefault: withChief && id === 'paper-boat',
  path: `/browser-mock/${id}`,
  gatewayRunning: true,
  model: null,
  provider: null,
  skillCount: 0,
  description: '',
  descriptionAuto: false,
}));
core.listProfiles = async () => catalog.map((entry) => entry.profile);
core.getProfileCatalog = async () => ({ activeProfile: null, profiles: catalog });

const history = new Map<string, BotHistoryMessage[]>();
const sessions = objectCompanions.map(({ id: profile }, index) => {
  const [question, answer] = transcripts[profile];
  const sessionId = `preview-${profile}`;
  const lastMessage = Date.now() - (index + 1) * 60000;
  const updatedAt = new Date(lastMessage).toISOString();
  const seeded: BotHistoryMessage[] = [
    { role: 'user', content: question, timestamp: new Date(lastMessage - 8000).toISOString() },
    { role: 'assistant', content: answer, timestamp: updatedAt },
  ];
  if (profile === 'paper-boat')
    seeded.push(
      {
        role: 'user',
        content: '到木桥以后，哪里适合坐下来画一会儿？',
        timestamp: new Date(lastMessage + 12000).toISOString(),
      },
      {
        role: 'assistant',
        content:
          '过桥向左，靠水的第二张长椅视野最好。坐在那儿，桥拱和倒影刚好合成一个圆，适合从这一笔开始。',
        timestamp: new Date(lastMessage + 17000).toISOString(),
      }
    );
  const stored = sessionStorage.getItem(sessionId);
  history.set(sessionId, stored ? JSON.parse(stored) : seeded);
  return {
    profile: withChief && profile === 'paper-boat' ? null : profile,
    sessionId,
    storedSessionId: sessionId,
    title: 'Bot Chat',
    updatedAt,
    parentSessionId: null,
    workspaceKind: 'projectless' as const,
    projectId: null,
    cwd: null,
    pinned: false,
    source: 'desktop',
    archived: false,
    semanticArchive: null,
  };
});
// An actual workbench-owned session exercises the async recommendation path
// on both a cold return and a return after the Chief has already landed.
const welcomeSession = 'workbench-flight-preview';
const welcomeDelay = new URLSearchParams(location.search).get('lateRecommendations');
if (welcomeDelay) {
  const updatedAt = new Date().toISOString();
  sessions.unshift({
    ...sessions[0],
    sessionId: welcomeSession,
    storedSessionId: welcomeSession,
    title: '侧栏布局检查',
    profile: null,
    updatedAt,
  });
  history.set(welcomeSession, [
    { role: 'user', content: '保留侧栏头像的留白', timestamp: updatedAt },
    { role: 'assistant', content: '已调整侧栏的头像间距。', timestamp: updatedAt },
  ]);
}
core.listSessions = async (options) =>
  options?.archived === 'only'
    ? []
    : sessions.filter(
        (session) => options?.profile === undefined || session.profile === options.profile
      );
core.getHistory = async (id) => [...(history.get(id) ?? [])];
core.prefetchHistoryWindow = async ({ sessionId }) => {
  if (sessionId === welcomeSession) {
    const delay = welcomeDelay === 'during' ? 155 : 510;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  return { messages: await core.getHistory(sessionId), previousCursor: null };
};

// Exercise the production stream reducer and composer without connecting to a model.
const listeners = new Set<(event: BotHostEvent) => void>();
const subscribe = core.onEvent;
core.onEvent = (listener) => {
  const unsubscribe = subscribe(listener);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    unsubscribe();
  };
};
const active = new Map<string, () => void>();
const emit = (id: string, type: string, payload: Record<string, unknown>) => {
  for (const listener of listeners)
    listener({ ownerId: 0, receivedAt: Date.now(), session_id: id, type, payload });
};
window.addEventListener('fixture:approval', () => {
  emit('preview-paper-boat', 'approval.request', {
    approval_id: 'fixture-review',
    tool_name: 'terminal',
    command: Array.from({ length: 50 }, (_, index) => `# 示例 · 第 ${index + 1} 行`).join('\n'),
    choices: ['once', 'deny'],
  });
});
core.submitPrompt = async ({ sessionId, text }) => {
  const messages = history.get(sessionId);
  const example = objectCompanions.find(({ id }) => `preview-${id}` === sessionId);
  if (!messages || !example || active.has(sessionId))
    throw new Error('这段试用会话暂时不能发送消息。');
  messages.push({
    role: 'user',
    content: botShellVisiblePrompt(text),
    timestamp: new Date().toISOString(),
  });
  const reply = `这是${example.zh}的示例回复。\n\n${transcripts[example.id][1]}`;
  sessionStorage.setItem(sessionId, JSON.stringify(messages));
  const tool = { tool_id: crypto.randomUUID(), name: 'search', context: '查找会话笔记' };
  let timer: number;
  let offset = 0;
  const finish = (status: 'complete' | 'interrupted') => {
    clearTimeout(timer);
    active.delete(sessionId);
    const received = reply.slice(0, offset);
    if (received)
      messages.push({ role: 'assistant', content: received, timestamp: new Date().toISOString() });
    sessionStorage.setItem(sessionId, JSON.stringify(messages));
    emit(sessionId, 'message.complete', { text: received, status });
  };
  function nextChunk() {
    const chunk = reply.slice(offset, offset + 3);
    emit(sessionId, 'message.delta', { text: chunk, offset });
    offset += chunk.length;
    if (offset === reply.length) finish('complete');
    else timer = window.setTimeout(nextChunk, 280);
  }
  active.set(sessionId, () => finish('interrupted'));
  emit(sessionId, 'message.start', {});
  if (new URLSearchParams(location.search).get('review') === 'timeline') {
    window.addEventListener(
      'fixture:clarify',
      () => {
        emit(sessionId, 'clarify.request', {
          request_id: 'fixture-review',
          question: '需要哪一种日程？',
          choices: ['周末', '工作日'],
        });
      },
      { once: true }
    );
    return { accepted: true };
  }
  emit(sessionId, 'tool.start', tool);
  timer = window.setTimeout(() => {
    emit(sessionId, 'tool.progress', { ...tool, progress: '正在核对示例笔记' });
    timer = window.setTimeout(() => {
      emit(sessionId, 'tool.complete', { ...tool, result: '已找到会话笔记' });
      nextChunk();
    }, 1200);
  }, 800);
  return { accepted: true };
};
core.interrupt = async (id) => {
  active.get(id)?.();
  return { accepted: true, status: 'interrupted' };
};
core.steer = async () => ({
  accepted: false,
  status: 'rejected',
  reason: 'Queued until the current preview finishes.',
});

if (reviewSidebar) {
  const { installSidebarStudy } = await import('./object-sidebar-study');
  installSidebarStudy();
}

await import('../../../src/main');
