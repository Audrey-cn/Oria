import type { BotDelegationStatus } from './botInteractiveCards';
import type { BotLanguage } from './types';

export interface TeamBlueprintRole {
  id: string;
  zhName: string;
  enName: string;
  zhResponsibility: string;
  enResponsibility: string;
  permissionTier: 'read-only' | 'workspace-write' | 'approval-gated';
}

export interface TeamBlueprint {
  id: string;
  zhTitle: string;
  enTitle: string;
  zhSubtitle: string;
  enSubtitle: string;
  roles: readonly TeamBlueprintRole[];
  zhPrompt: string;
  enPrompt: string;
}

export const CURATED_TEAM_BLUEPRINTS: readonly TeamBlueprint[] = [
  {
    id: 'pr-review-squad',
    zhTitle: 'PR 深度审查团队',
    enTitle: 'PR Deep Review Squad',
    zhSubtitle: '规范审查 + 安全审计 + 测试补齐并行执行',
    enSubtitle: 'Standards review, security audit, and test verification in parallel',
    roles: [
      {
        id: 'standards-reviewer',
        zhName: '代码规范审查员',
        enName: 'Standards Reviewer',
        zhResponsibility: '核对项目架构边界、命名规范与可读性',
        enResponsibility: 'Audit module boundaries, conventions, and readability',
        permissionTier: 'read-only',
      },
      {
        id: 'security-auditor',
        zhName: '安全边界审计员',
        enName: 'Security Auditor',
        zhResponsibility: '检查 IPC 鉴权、敏感信息泄露与依赖风险',
        enResponsibility: 'Inspect IPC auth, secret leakage, and dependency risks',
        permissionTier: 'read-only',
      },
      {
        id: 'test-verifier',
        zhName: '测试验证专员',
        enName: 'Test Verifier',
        zhResponsibility: '运行回归测试并补齐缺失的边界用例',
        enResponsibility: 'Run regression suites and add missing edge-case tests',
        permissionTier: 'workspace-write',
      },
    ],
    zhPrompt:
      '请按「PR 深度审查团队」蓝图协同工作：并行委派「代码规范审查员（只读）」「安全边界审计员（只读）」与「测试验证专员（工作区写入）」审查当前分支变更，最后由你汇总问题清单、优先级与修复建议。',
    enPrompt:
      'Run the "PR Deep Review Squad" blueprint: delegate in parallel to a read-only Standards Reviewer, a read-only Security Auditor, and a workspace-write Test Verifier to audit the current branch changes, then synthesize prioritized findings and fixes.',
  },
  {
    id: 'deep-research-squad',
    zhTitle: '多源技术调研团队',
    enTitle: 'Multi-Source Research Squad',
    zhSubtitle: '并行检索、交叉核验与可执行方案输出',
    enSubtitle: 'Parallel source gathering, cross-verification, and actionable synthesis',
    roles: [
      {
        id: 'source-scout',
        zhName: '资料检索专员',
        enName: 'Source Scout',
        zhResponsibility: '收集官方文档、开源实现与真实基准数据',
        enResponsibility: 'Collect primary docs, open-source references, and benchmarks',
        permissionTier: 'read-only',
      },
      {
        id: 'fact-checker',
        zhName: '交叉核验专员',
        enName: 'Fact Checker',
        zhResponsibility: '核对版本差异、限制条件与潜在陷阱',
        enResponsibility: 'Verify version caveats, constraints, and edge cases',
        permissionTier: 'read-only',
      },
      {
        id: 'architect-writer',
        zhName: '方案起草专员',
        enName: 'Architecture Drafter',
        zhResponsibility: '将结论整理为对比表与分阶段实施计划',
        enResponsibility: 'Compile comparison tables and a phased execution plan',
        permissionTier: 'workspace-write',
      },
    ],
    zhPrompt:
      '请按「多源技术调研团队」蓝图启动调研：先向我确认调研主题与约束，再并行委派「资料检索专员」「交叉核验专员」与「方案起草专员」完成取证并输出结构化对比方案。',
    enPrompt:
      'Start the "Multi-Source Research Squad" blueprint: clarify the topic and constraints with me first, then coordinate a Source Scout, Fact Checker, and Architecture Drafter to deliver a verified comparison and phased plan.',
  },
  {
    id: 'weekly-digest-squad',
    zhTitle: '周度进展复盘团队',
    enTitle: 'Weekly Progress Digest Squad',
    zhSubtitle: '梳理提交记录、未闭环任务与下周重点',
    enSubtitle: 'Summarize commits, open tasks, and next-week priorities',
    roles: [
      {
        id: 'git-chronicler',
        zhName: '变更梳理专员',
        enName: 'Change Chronicler',
        zhResponsibility: '归纳本周关键提交、发版状态与线上修复',
        enResponsibility: 'Summarize key commits, releases, and fixes from this week',
        permissionTier: 'read-only',
      },
      {
        id: 'risk-tracker',
        zhName: '风险与待办专员',
        enName: 'Risk & Todo Tracker',
        zhResponsibility: '盘点未闭环问题、依赖阻塞与下周建议优先级',
        enResponsibility: 'Inventory open blockers, risks, and next-week priorities',
        permissionTier: 'read-only',
      },
    ],
    zhPrompt:
      '请按「周度进展复盘团队」蓝图工作：委派「变更梳理专员」与「风险与待办专员」并行检查当前工作区本周提交和待办，汇总成一份简洁的周报和下周行动清单。',
    enPrompt:
      'Run the "Weekly Progress Digest Squad" blueprint: delegate to a Change Chronicler and a Risk & Todo Tracker to review this week’s workspace commits and open items, then compile a concise weekly digest and next-week action list.',
  },
];

export interface TopologyBlueprintBranch {
  target: string;
  title: string;
  status: BotDelegationStatus;
}

function yamlEscape(value: string): string {
  return JSON.stringify(value.replace(/\r?\n/g, ' ').trim());
}

/** Serialize a live collaboration topology into a reusable Team Blueprint YAML snippet. */
export function serializeTopologyBlueprintYaml(
  coordinatorName: string,
  branches: readonly TopologyBlueprintBranch[],
  language: BotLanguage = 'zh'
): string {
  const header =
    language === 'zh'
      ? '# Oria Team Blueprint — 可复用多 Bot 协作模板'
      : '# Oria Team Blueprint — Reusable multi-Bot workflow';
  const lines = [
    header,
    'schemaVersion: 1',
    `coordinator: ${yamlEscape(coordinatorName)}`,
    'branches:',
  ];
  branches.forEach((branch, index) => {
    lines.push(`  - id: branch-${index + 1}`);
    lines.push(`    target: ${yamlEscape(branch.target)}`);
    lines.push(`    task: ${yamlEscape(branch.title)}`);
    lines.push(`    lastStatus: ${branch.status}`);
  });
  return `${lines.join('\n')}\n`;
}
