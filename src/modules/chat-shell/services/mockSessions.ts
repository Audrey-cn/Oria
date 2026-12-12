import type { ChatSession } from '../../../entities/session';

const now = new Date();

export const initialSessions: ChatSession[] = [
  {
    id: 'session-1',
    title: 'Oria 初始化',
    description: 'Claude-style desktop shell',
    updatedAt: now,
    workspaceKind: 'projectless',
    mode: 'auto',
    messages: [
      {
        id: 'welcome-1',
        role: 'assistant',
        content:
          'Oria 1.0 初始化版已经准备好。当前界面以 Claude 桌面应用的工作流为基准：左侧管理会话，右侧保持聊天内容干净，底部输入框承载模型、模式和发送动作。',
        timestamp: now,
      },
    ],
  },
  {
    id: 'session-2',
    title: 'Agent 接入计划',
    description: 'Oria Core / MCP / 权限模型',
    updatedAt: new Date(now.getTime() - 1000 * 60 * 38),
    workspaceKind: 'projectless',
    mode: 'plan',
    messages: [
      {
        id: 'plan-1',
        role: 'assistant',
        content:
          'AgentBridge 建议拆成 IPC、流式事件、工具审批和持久化四层。界面层只订阅状态，不直接接触 SDK 内部对象。',
        timestamp: new Date(now.getTime() - 1000 * 60 * 38),
        planSteps: [
          {
            id: 'step-1',
            description: '完成 AgentBridge IPC、流式事件和工具审批基础闭环',
            completed: true,
          },
          {
            id: 'step-2',
            description: '把运行进度、工具调用和 diff 摘要合并进主消息流',
            completed: true,
          },
          {
            id: 'step-3',
            description: '用右侧详情面板承载进度、变更、终端、预览和文件详情',
            completed: true,
          },
          {
            id: 'step-4',
            description: '继续补齐结构化 Agent 事件协议和文件级接受/回退操作',
            completed: false,
          },
        ],
      },
    ],
  },
];
