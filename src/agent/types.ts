/**
 * Agent 前端类型定义 — Todo 部分
 */

export type ThreadTodoStatus = 'pending' | 'in_progress' | 'completed';

export type ThreadTodoSource = {
  kind: 'plan';
  planId: string;
  relativePath: string;
  ordinal: number;
  contentHash: string;
};

export type ThreadTodoItem = {
  id: string;
  content: string;
  status: ThreadTodoStatus;
  source?: ThreadTodoSource;
  createdAt: string;
  updatedAt: string;
};

export type ThreadTodoList = {
  threadId: string;
  items: ThreadTodoItem[];
  updatedAt: string;
};

export type ChatBlock = {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  kind: string;
  text?: string;
  [key: string]: unknown;
};
