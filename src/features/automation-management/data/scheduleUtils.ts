import type { ElementType } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Bug,
  CalendarClock,
  CheckCircle2,
  ClipboardCheck,
  FileText,
  Gamepad2,
  Gauge,
  GitPullRequest,
  Layers,
  ListChecks,
  Map,
  MessageSquare,
  Package,
  Pause,
  Radio,
  RefreshCw,
  ScrollText,
  TestTube2,
  Zap,
} from 'lucide-react';
import type { AutomationFormState, AutomationItem } from '../model';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type DraftSchedule = AutomationFormState['schedule'];

export type AutomationTemplate = {
  id: string;
  nameKey: string;
  nameFallback: string;
  promptKey: string;
  promptFallback: string;
  schedule: DraftSchedule;
  cronExpression?: string;
  rrule?: string;
  icon: ElementType;
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const weekdayPluralNames: Record<string, string> = {
  SU: 'Sundays',
  MO: 'Mondays',
  TU: 'Tuesdays',
  WE: 'Wednesdays',
  TH: 'Thursdays',
  FR: 'Fridays',
  SA: 'Saturdays',
};

export const everyDayCodes = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
export const weekdayCodes = ['MO', 'TU', 'WE', 'TH', 'FR'];

export const automationTemplates: AutomationTemplate[] = [
  {
    id: 'daily-bug-scan',
    nameKey: 'automationTemplateBugScan',
    nameFallback: 'Daily bug scan',
    promptKey: 'automationTemplateBugScanPrompt',
    promptFallback: 'Scan the current project for likely regressions and summarize anything risky.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=9;BYMINUTE=0',
    icon: Bug,
  },
  {
    id: 'weekly-release-notes',
    nameKey: 'automationTemplateReleaseNotes',
    nameFallback: 'Weekly release notes',
    promptKey: 'automationTemplateReleaseNotesPrompt',
    promptFallback: 'Prepare a concise weekly release notes draft from recent project changes.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=9;BYMINUTE=0',
    icon: FileText,
  },
  {
    id: 'daily-standup',
    nameKey: 'automationTemplateDailyStandup',
    nameFallback: 'Standup summary',
    promptKey: 'automationTemplateDailyStandupPrompt',
    promptFallback: "Summarize yesterday's repo activity into a concise standup update.",
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=0',
    icon: MessageSquare,
  },
  {
    id: 'nightly-ci-report',
    nameKey: 'automationTemplateNightlyCiReport',
    nameFallback: 'Nightly CI report',
    promptKey: 'automationTemplateNightlyCiReportPrompt',
    promptFallback: 'Summarize recent CI failures, flaky tests, and the most likely next fixes.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=21;BYMINUTE=0',
    icon: Activity,
  },
  {
    id: 'daily-classic-game',
    nameKey: 'automationTemplateDailyClassicGame',
    nameFallback: 'Daily classic game',
    promptKey: 'automationTemplateDailyClassicGamePrompt',
    promptFallback: 'Create a small classic game with tight scope using the current repo patterns.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=14;BYMINUTE=0',
    icon: Gamepad2,
  },
  {
    id: 'skill-progression-map',
    nameKey: 'automationTemplateSkillProgressionMap',
    nameFallback: 'Skill progression map',
    promptKey: 'automationTemplateSkillProgressionMapPrompt',
    promptFallback:
      'Suggest practical skills to deepen from recent PRs, reviews, and recurring issues.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=10;BYMINUTE=0',
    icon: Map,
  },
  {
    id: 'weekly-engineering-summary',
    nameKey: 'automationTemplateWeeklyEngineeringSummary',
    nameFallback: 'Weekly engineering summary',
    promptKey: 'automationTemplateWeeklyEngineeringSummaryPrompt',
    promptFallback:
      "Synthesize the week's PRs, incidents, rollouts, and review themes into an update.",
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=16;BYMINUTE=0',
    icon: BarChart3,
  },
  {
    id: 'performance-regression-watch',
    nameKey: 'automationTemplatePerformanceRegressionWatch',
    nameFallback: 'Performance regression watch',
    promptKey: 'automationTemplatePerformanceRegressionWatchPrompt',
    promptFallback:
      'Compare recent changes with measurable performance signals and flag regressions.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=9;BYMINUTE=0',
    icon: Gauge,
  },
  {
    id: 'dependency-sdk-drift',
    nameKey: 'automationTemplateDependencySdkDrift',
    nameFallback: 'Dependency and SDK drift',
    promptKey: 'automationTemplateDependencySdkDriftPrompt',
    promptFallback: 'Detect dependency and SDK drift, then propose a minimal alignment plan.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=11;BYMINUTE=0',
    icon: Package,
  },
  {
    id: 'test-gap-detection',
    nameKey: 'automationTemplateTestGapDetection',
    nameFallback: 'Test gap detection',
    promptKey: 'automationTemplateTestGapDetectionPrompt',
    promptFallback: 'Find untested paths from recent changes and suggest focused test coverage.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=SU,MO,TU,WE,TH,FR,SA;BYHOUR=15;BYMINUTE=0',
    icon: TestTube2,
  },
  {
    id: 'pre-release-check',
    nameKey: 'automationTemplatePreReleaseCheck',
    nameFallback: 'Pre-release check',
    promptKey: 'automationTemplatePreReleaseCheckPrompt',
    promptFallback: 'Verify release readiness across changelog, migrations, flags, and tests.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=TH;BYHOUR=13;BYMINUTE=0',
    icon: ClipboardCheck,
  },
  {
    id: 'agents-docs-sync',
    nameKey: 'automationTemplateAgentsDocsSync',
    nameFallback: 'Update AGENTS.md',
    promptKey: 'automationTemplateAgentsDocsSyncPrompt',
    promptFallback: 'Update AGENTS.md with newly discovered workflows and commands.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=11;BYMINUTE=0',
    icon: BookOpen,
  },
  {
    id: 'weekly-pr-summary',
    nameKey: 'automationTemplateWeeklyPrSummary',
    nameFallback: 'Weekly PR summary',
    promptKey: 'automationTemplateWeeklyPrSummaryPrompt',
    promptFallback: "Summarize last week's PRs by teammate, theme, and risk.",
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=9;BYMINUTE=0',
    icon: GitPullRequest,
  },
  {
    id: 'issue-triage',
    nameKey: 'automationTemplateIssueTriage',
    nameFallback: 'Issue triage',
    promptKey: 'automationTemplateIssueTriagePrompt',
    promptFallback: 'Triage new issues and suggest owner, priority, labels, and next action.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;BYHOUR=9;BYMINUTE=30',
    icon: ListChecks,
  },
  {
    id: 'ci-monitor',
    nameKey: 'automationTemplateCiMonitor',
    nameFallback: 'CI monitor',
    promptKey: 'automationTemplateCiMonitorPrompt',
    promptFallback: 'Check CI failures, group likely causes, and suggest minimal fixes.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=HOURLY;INTERVAL=2;BYMINUTE=0;BYDAY=MO,TU,WE,TH,FR',
    icon: Radio,
  },
  {
    id: 'dependency-sweep',
    nameKey: 'automationTemplateDependencySweep',
    nameFallback: 'Dependency sweep',
    promptKey: 'automationTemplateDependencySweepPrompt',
    promptFallback: 'Scan outdated dependencies and propose safe, minimal upgrades.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=HOURLY;INTERVAL=720;BYMINUTE=0;BYDAY=MO,TU,WE,TH,FR,SA,SU',
    icon: Layers,
  },
  {
    id: 'performance-audit',
    nameKey: 'automationTemplatePerformanceAudit',
    nameFallback: 'Performance audit',
    promptKey: 'automationTemplatePerformanceAuditPrompt',
    promptFallback: 'Audit performance regressions and propose the highest-leverage fixes.',
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=14;BYMINUTE=0',
    icon: Zap,
  },
  {
    id: 'changelog-update',
    nameKey: 'automationTemplateChangelogUpdate',
    nameFallback: 'Update changelog',
    promptKey: 'automationTemplateChangelogUpdatePrompt',
    promptFallback: "Update the changelog with this week's highlights and key PR links.",
    schedule: 'rrule' as DraftSchedule,
    rrule: 'FREQ=WEEKLY;BYDAY=FR;BYHOUR=16;BYMINUTE=0',
    icon: ScrollText,
  },
];

// ---------------------------------------------------------------------------
// Pure schedule / display helpers
// ---------------------------------------------------------------------------

export function interpolateLabel(template: string, values: Record<string, string>) {
  return Object.entries(values).reduce(
    (label, [key, value]) => label.replaceAll(`{${key}}`, value),
    template
  );
}

export function calendarDayDiff(date: Date, today: Date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  return Math.round((start.getTime() - end.getTime()) / 86_400_000);
}

export function relativeRunDate(t: Record<string, string>, value?: string) {
  if (!value) return null;
  const date = new Date(value);
  const diff = calendarDayDiff(date, new Date());
  const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  if (diff === 0) {
    return interpolateLabel(t.automationRelativeToday || 'Today at {time}', { time });
  }
  if (diff === -1) {
    return interpolateLabel(t.automationRelativeYesterday || 'Yesterday at {time}', { time });
  }
  if (diff < -1 && diff > -7) {
    const weekday = date.toLocaleDateString([], { weekday: 'long' });
    return interpolateLabel(t.automationRelativeWeekday || '{weekday} at {time}', {
      time,
      weekday,
    });
  }

  return date.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatTemplate(template: string, values: Record<string, string>) {
  return Object.entries(values).reduce(
    (label, [key, value]) => label.replaceAll(`{${key}}`, value),
    template
  );
}

export function formatRruleTime(hour = '9', minute = '0') {
  const date = new Date(2000, 0, 1, Number(hour), Number(minute));
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function sameDays(days: string[], expected: string[]) {
  return days.length === expected.length && expected.every((day) => days.includes(day));
}

export function formatDayList(days: string[]) {
  const labels = days.map((day) => weekdayPluralNames[day] || day);
  if (labels.length <= 2) return labels.join(' and ');
  return `${labels.slice(0, -1).join(', ')}, and ${labels.at(-1)}`;
}

export function rruleParts(rrule: string) {
  return Object.fromEntries(
    rrule
      .replace(/^RRULE:/, '')
      .split(';')
      .map((part) => {
        const [key, value = ''] = part.split('=');
        return [key, value];
      })
  );
}

export function readableRruleLabel(t: Record<string, string>, rrule?: string) {
  if (!rrule) return t.rruleSchedule || 'RRULE';

  const parts = rruleParts(rrule);
  const time = formatRruleTime(parts.BYHOUR, parts.BYMINUTE);
  const interval = parts.INTERVAL || '1';
  const days = parts.BYDAY?.split(',').filter(Boolean) ?? [];
  const isEveryDay = sameDays(days, everyDayCodes);
  const isWeekdays = sameDays(days, weekdayCodes);

  if (parts.FREQ === 'HOURLY') {
    return interval === '1' ? 'Hourly' : `Every ${interval}h`;
  }

  if (parts.FREQ === 'MINUTELY') {
    if (interval === '1') return 'Every minute';
    if (interval === '60') return 'Hourly';
    if (interval === '1440') return 'Daily';
    if (interval === '10080') return 'Weekly';
    return `Every ${interval}m`;
  }

  if (parts.FREQ === 'DAILY') {
    return formatTemplate(t.automationScheduleDailyAt || 'Daily at {time}', { time });
  }

  if (parts.FREQ === 'WEEKLY' && isWeekdays) {
    return formatTemplate(t.automationScheduleWeekdaysAt || 'Weekdays at {time}', { time });
  }

  if (parts.FREQ === 'WEEKLY' && isEveryDay) {
    return formatTemplate(t.automationScheduleDailyAt || 'Daily at {time}', { time });
  }

  if (parts.FREQ === 'WEEKLY' && days.length > 0) {
    return `${formatDayList(days)} at ${time}`;
  }

  return `${t.rruleSchedule || 'RRULE'} ${rrule}`;
}

export function scheduleLabel(
  t: Record<string, string>,
  item: AutomationItem | AutomationFormState
) {
  if (item.schedule === 'rrule') return readableRruleLabel(t, item.rrule);
  if (item.schedule === 'interval') {
    return formatTemplate(t.automationScheduleEveryMinutes || 'Every {count} minutes', {
      count: String(item.intervalMinutes || 5),
    });
  }
  if (item.schedule === 'cron' && item.cronExpression) {
    return cronScheduleLabel(t, item.cronExpression);
  }
  return t.automationScheduleCustomSummary || 'Custom schedule';
}

export function automationStateLabel(t: Record<string, string>, item: AutomationItem) {
  if (item.status === 'needs-review') {
    return t.automationStatusNeedsReview || 'Needs review';
  }
  return item.enabled ? t.automationStatusActive || 'Active' : t.automationStatusPaused || 'Paused';
}

export function automationIcon(item: AutomationItem) {
  if (!item.enabled) return Pause;
  if (item.status === 'running') return RefreshCw;
  if (item.status === 'success') return CheckCircle2;
  return CalendarClock;
}

// ---------------------------------------------------------------------------
// Cron schedule label (renderer-side, no Electron deps)
// ---------------------------------------------------------------------------

const DOW_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function parseCronParts(expression: string): string[] {
  return expression.trim().split(/\s+/);
}

function isFullCronRange(values: number[], min: number, max: number): boolean {
  if (values.length !== max - min + 1) return false;
  for (let i = min; i <= max; i++) {
    if (!values.includes(i)) return false;
  }
  return true;
}

function expandCronField(raw: string, min: number, max: number): number[] {
  const values = new Set<number>();
  for (const part of raw.split(',')) {
    const stepMatch = part.match(/^(.+)\/(\d+)$/);
    const step = stepMatch ? parseInt(stepMatch[2], 10) : 1;
    const rangePart = stepMatch ? stepMatch[1] : part;
    if (rangePart === '*') {
      for (let i = min; i <= max; i += step) values.add(i);
    } else if (rangePart.includes('-')) {
      const [s, e] = rangePart.split('-').map(Number);
      for (let i = s; i <= e; i += step) values.add(i);
    } else {
      const v = parseInt(rangePart, 10);
      if (!isNaN(v)) values.add(v);
    }
  }
  return [...values].sort((a, b) => a - b);
}

/**
 * Produce a human-readable label for a cron expression (renderer-safe).
 */
export function cronScheduleLabel(t: Record<string, string>, expression: string): string {
  const parts = parseCronParts(expression);
  if (parts.length !== 5) return `CRON ${expression}`;

  const minutes = expandCronField(parts[0], 0, 59);
  const hours = expandCronField(parts[1], 0, 23);
  const doms = expandCronField(parts[2], 1, 31);
  const months = expandCronField(parts[3], 1, 12);
  const dows = expandCronField(parts[4], 0, 7).map((d) => (d === 7 ? 0 : d));

  const isAllMin = isFullCronRange(minutes, 0, 59);
  const isAllHour = isFullCronRange(hours, 0, 23);
  const isAllDom = isFullCronRange(doms, 1, 31);
  const isAllMonth = isFullCronRange(months, 1, 12);
  const isAllDow = isFullCronRange(dows, 0, 6);
  const isWeekdays = dows.length === 5 && [1, 2, 3, 4, 5].every((d) => dows.includes(d));

  const singleMinute = minutes.length === 1;
  const singleHour = hours.length === 1;

  const time = `${String(hours[0]).padStart(2, '0')}:${String(minutes[0]).padStart(2, '0')}`;

  // Specific day + time (e.g. "0 9 * * *")
  if (singleMinute && singleHour && isAllMonth && isAllDom && isAllDow) {
    return formatTemplate(t.automationScheduleDailyAt || 'Daily at {time}', { time });
  }

  // Weekdays at time (e.g. "0 9 * * 1-5")
  if (singleMinute && singleHour && isAllMonth && isAllDom && isWeekdays) {
    return formatTemplate(t.automationScheduleWeekdaysAt || 'Weekdays at {time}', { time });
  }

  // Specific DOW at time (e.g. "0 9 * * 1")
  if (singleMinute && singleHour && isAllMonth && isAllDom && dows.length === 1) {
    return `${DOW_SHORT[dows[0]]}s at ${time}`;
  }

  // Every hour at :MM (e.g. "0 * * * *")
  if (singleMinute && isAllHour && isAllMonth && isAllDom && isAllDow) {
    return `Hourly at :${String(minutes[0]).padStart(2, '0')}`;
  }

  // Every N minutes (e.g. "*/15 * * * *")
  if (!isAllMin && isAllHour && isAllMonth && isAllDom && isAllDow) {
    const step = minutes.length > 1 ? minutes[1] - minutes[0] : 60;
    return `Every ${step} min`;
  }

  // Fallback: show expression
  return `CRON ${expression}`;
}
