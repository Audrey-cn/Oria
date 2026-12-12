import { isAbsolute } from 'node:path';

const routinesByProfile = {
  default: [
    {
      id: 'show-default-r1',
      name: '每日工作区变更摘要',
      expr: '0 9 * * *',
      task: '根据当前工作区内可见的项目文件和变更日志，简要总结近期改动并注明来源。',
    },
    {
      id: 'show-default-r2',
      name: '本地文档健康检查',
      expr: '0 18 * * *',
      task: '检查 README 和本地 Markdown 文档，列出空文档和引用目标缺失的本地链接。',
    },
  ],
  'showcase-media': [
    {
      id: 'show-media-r1',
      name: '本地素材盘点',
      expr: '30 9 * * 1-5',
      task: '按类型整理工作区已收集的素材文件名，指出容易混淆的命名。',
    },
    {
      id: 'show-media-r2',
      name: '待审草稿摘要',
      expr: '0 19 * * *',
      task: '读取工作区里的草稿，简要列出仍标记为待审的条目。',
    },
    {
      id: 'show-media-r3',
      name: '发布清单核对',
      expr: '0 20 * * *',
      task: '查看工作区里的发布清单，仅列出未勾选的条目。',
    },
    {
      id: 'show-media-r4',
      name: '每周选题笔记摘要',
      expr: '0 21 * * 0',
      task: '根据工作区现有选题笔记，总结值得继续探索的三项主题。',
    },
  ],
  'showcase-ops': [
    {
      id: 'show-ops-r1',
      name: '本地运维手册检查',
      expr: '0 21 * * *',
      task: '阅读工作区里的运维手册，指出空白章节和待补齐的步骤。',
    },
    {
      id: 'show-ops-r2',
      name: '本地故障演练清单摘要',
      expr: '0 22 * * *',
      task: '查看工作区已有的故障演练清单，列出尚未记录结果的条目。',
    },
  ],
};

export const showcaseCronProfiles = Object.keys(routinesByProfile) as Array<
  keyof typeof routinesByProfile
>;

/** Build fixtures for a showcase workspace. The caller owns any storage or rendering. */
export function buildShowcaseCronJobs(profile: keyof typeof routinesByProfile, workdir: string) {
  if (!isAbsolute(workdir))
    throw new Error('Showcase cron jobs require an absolute workspace path');
  return routinesByProfile[profile].map(({ id, name, expr, task }) => ({
    id,
    name,
    prompt: `只读检查当前配置的本地工作区 ${JSON.stringify(workdir)}。${task}仅在最终回复中报告结果。目录不可用或资料缺失时直接说明，不要离开工作区、访问网络、打开应用、运行命令或修改文件。`,
    schedule: { kind: 'cron', expr, display: expr },
    repeat: { times: null, completed: 0 },
    enabled: false,
    state: 'paused',
    next_run_at: null,
    deliver: 'local',
    terminal_backend: 'local',
    enabled_toolsets: ['file_read', 'no_mcp'],
    workdir,
  }));
}
