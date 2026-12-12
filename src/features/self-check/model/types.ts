/** 自检项目分类 */
export type SelfCheckCategory =
  | 'system' // 系统环境
  | 'electron' // Electron API
  | 'ipc' // IPC 通信
  | 'database' // 数据库
  | 'provider' // 模型服务商
  | 'filesystem' // 文件系统
  | 'performance' // 性能
  | 'security' // 安全
  | 'agent' // Agent 内核
  | 'connections'; // 外部连接 (MCP, SSH 等)

/** 自检结果状态 */
export type SelfCheckStatus = 'pass' | 'fail' | 'warn' | 'skip';

/** 单项自检结果 */
export interface SelfCheckItem {
  /** 唯一标识 */
  id: string;
  /** 分类 */
  category: SelfCheckCategory;
  /** 检查项名称 */
  name: string;
  /** 检查项说明 */
  description: string;
  /** 状态 */
  status: SelfCheckStatus;
  /** 详情信息 */
  detail: string;
  /** 耗时（毫秒） */
  durationMs?: number;
  /** 建议操作 */
  suggestion?: string;
  /** 是否可重试 */
  retryable?: boolean;
  /** 自动修复函数 */
  fixFn?: () => Promise<{ success: boolean; message: string }>;
  /** 相关日志条目 */
  relatedLogs?: string[];
}

/** 自检报告 */
export interface SelfCheckReport {
  /** 检查时间 */
  timestamp: string;
  /** 所有检查项 */
  items: SelfCheckItem[];
  /** 汇总 */
  summary: {
    total: number;
    passed: number;
    failed: number;
    warnings: number;
    skipped: number;
  };
  /** 整体是否通过 */
  ok: boolean;
}

/** 自检运行状态 */
export type SelfCheckRunState = 'idle' | 'running' | 'completed' | 'error';

/** 筛选选项 */
export interface SelfCheckFilter {
  status: SelfCheckStatus | 'all' | 'attention';
  category: SelfCheckCategory | 'all';
  search: string;
}

/** 自检查看模式 */
export type SelfCheckViewMode = 'grouped' | 'flat' | 'summary';
