export interface OriaStarterRoutine {
  id: string;
  zhTitle: string;
  enTitle: string;
  zhDesc: string;
  enDesc: string;
  zhPrompt: string;
  enPrompt: string;
}

export const oriaStarterRoutines: readonly OriaStarterRoutine[] = [
  {
    id: 'daily-brief',
    zhTitle: '每日早报巡检',
    enTitle: 'Daily Morning Brief',
    zhDesc: '每天 09:00 自动汇总今日重点与待办，推送交付卡片',
    enDesc: 'Summarize priorities every day at 09:00 with a delivery card',
    zhPrompt: '帮我创建一个每天早上 09:00 的「每日早报」定时巡检任务，汇总今日重点并推送简报。',
    enPrompt:
      'Create a daily 09:00 Morning Brief routine that summarizes my priorities and sends a delivery card.',
  },
  {
    id: 'deep-research',
    zhTitle: '周期主题追踪',
    enTitle: 'Weekly Topic Radar',
    zhDesc: '每周定时调研关注领域动态，自动沉淀结构化简报',
    enDesc: 'Track your focus topic weekly and compile a structured brief',
    zhPrompt: '帮我创建一个每周一早上 10:00 的「行业动态追踪」定时任务，先向我确认关注主题。',
    enPrompt:
      'Create a weekly Monday 10:00 Topic Radar routine and ask me which topic to track first.',
  },
  {
    id: 'overnight-check',
    zhTitle: '过夜托管自检',
    enTitle: 'Overnight Health Check',
    zhDesc: '夜间低峰自动执行长耗时巡检，次日晨间汇总交付',
    enDesc: 'Run long-running checks overnight and deliver results by morning',
    zhPrompt: '帮我配置一个过夜托管巡检示例，并检查当前团队成员是否全部在线待命。',
    enPrompt:
      'Set up an overnight autonomous check example and verify all team bots are online and ready.',
  },
];
