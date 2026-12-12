import type { RouteObject } from 'react-router';
import { lazy } from 'react';

const loadChatShell = () =>
  import('./modules/chat-shell').then((module) => ({ default: module.ChatShell }));
const ChatShell = lazy(loadChatShell);

// Prime both lazy boundaries without mounting their IPC consumers.
export async function prepareWorkspace() {
  await Promise.allSettled([
    loadChatShell(),
    import('./modules/oria-shell').then((m) => m.loadOriaCoreChatShell()),
    import('./modules/oria-shell/model/appWarmup').then((m) => m.prepareWorkspaceCode()),
  ]);
}

export const routes: RouteObject[] = [
  {
    path: '/',
    element: <ChatShell />,
  },
  {
    path: '*',
    element: <ChatShell />,
  },
];
