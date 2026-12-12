import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ClipboardCopy,
  Download,
  FileJson,
  FileSpreadsheet,
  Filter,
  FolderOpen,
  MessageCircle,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  SettingsActionGroup,
  SettingsCard,
  SettingsRowStack,
  SettingsSection,
  SettingsStateRow,
} from '../../../shared/ui';
import { buildDiagnosticReport } from '../lib/logSanitizer';
import type { LogEntry, LogLevel } from '../model/types';

interface LogsSectionProps {
  t: Record<string, string>;
  initialFollow?: boolean;
}

const LOG_LEVELS: LogLevel[] = ['DEBUG', 'INFO', 'WARN', 'ERROR'];
const FOLLOW_POLL_MS = 2000;
const ROW_HEIGHT = 24;
const OVERSCAN = 10;
const RECONNECT_BASE_MS = 2000;
const RECONNECT_MAX_MS = 30_000;
const CONSECUTIVE_FAILURES_THRESHOLD = 2;

const levelColorClass: Record<LogLevel, string> = {
  DEBUG: 'text-text-500',
  INFO: '',
  WARN: 'text-warning',
  ERROR: 'text-danger',
};

export function normalizeLogEntry(entry: unknown): LogEntry | null {
  if (!entry || typeof entry !== 'object') return null;
  const candidate = entry as Record<string, unknown>;
  if (
    typeof candidate.timestamp !== 'string' ||
    candidate.timestamp.length === 0 ||
    typeof candidate.level !== 'string' ||
    typeof candidate.message !== 'string'
  ) {
    return null;
  }
  const level = candidate.level.toUpperCase() as LogLevel;
  if (!LOG_LEVELS.includes(level)) return null;
  return {
    timestamp: candidate.timestamp,
    level,
    module:
      typeof candidate.module === 'string' && candidate.module.length > 0
        ? candidate.module
        : 'app',
    message: candidate.message,
    data: candidate.data,
  };
}

export function parseLogLine(line: string): LogEntry | null {
  // Format: [timestamp] [LEVEL] [module] message
  const match = line.match(/^\[([^\]]+)\]\s*\[([A-Za-z]+)\]\s*(?:\[([^\]]*)\])?\s*(.+)$/s);
  if (!match) {
    return null;
  }
  const [, timestamp, level, module, message] = match;
  return normalizeLogEntry({ timestamp, level, module, message });
}

function csvEscape(field: string): string {
  if (field.includes(',') || field.includes('"') || field.includes('\n')) {
    return `"${field.replace(/"/g, '""')}"`;
  }
  return field;
}

function LogEntryRow({ entry }: { entry: LogEntry }) {
  return (
    <div
      data-log-entry
      className="flex min-w-full w-max items-start gap-1 whitespace-nowrap py-0.5 text-xs font-mono leading-5"
    >
      <span className="shrink-0 text-text-500">[{entry.timestamp}]</span>
      <span className={`shrink-0 font-semibold ${levelColorClass[entry.level]}`}>
        [{entry.level.padEnd(5)}]
      </span>
      <span className="shrink-0 text-accent">[{entry.module}]</span>
      <span className="shrink-0 text-text-300">{entry.message}</span>
    </div>
  );
}

export function LogsSection({ t, initialFollow = false }: LogsSectionProps) {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [levelFilter, setLevelFilter] = useState<LogLevel[]>([]);
  const [moduleFilter, setModuleFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [autoScroll, setAutoScroll] = useState(true);
  const [follow, setFollow] = useState(initialFollow);
  const [waitingForSnapshot, setWaitingForSnapshot] = useState(initialFollow);
  const [modules, setModules] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [connectionStatus, setConnectionStatus] = useState<
    'connected' | 'disconnected' | 'reconnecting'
  >('connected');
  const consecutiveFailures = useRef(0);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fetchLogsRef = useRef<(() => void) | null>(null);
  const lastFollowTimestamp = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const requestAuthorityRef = useRef(0);
  const followGenerationRef = useRef(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(480);
  const [diagnoseHint, setDiagnoseHint] = useState<'copied' | null>(null);
  const [openLogError, setOpenLogError] = useState(false);

  const translate = useCallback((key: string, fallback: string) => t[key] ?? fallback, [t]);

  const scheduleReconnect = useCallback(() => {
    if (!mountedRef.current) return;
    consecutiveFailures.current += 1;
    if (consecutiveFailures.current >= CONSECUTIVE_FAILURES_THRESHOLD) {
      setConnectionStatus('disconnected');
    }
    const delay = Math.min(
      RECONNECT_BASE_MS * 2 ** (consecutiveFailures.current - 1),
      RECONNECT_MAX_MS
    );
    setConnectionStatus((prev) => (prev === 'connected' ? 'reconnecting' : prev));
    reconnectTimer.current = setTimeout(() => {
      if (mountedRef.current) fetchLogsRef.current?.();
    }, delay);
  }, []);

  const fetchLogs = useCallback(async () => {
    const authority = ++requestAuthorityRef.current;
    const logger = (window as unknown as { electronAPI?: { logger?: Record<string, unknown> } })
      .electronAPI?.logger;
    if (!logger || typeof logger.getRecentLogs !== 'function') {
      if (mountedRef.current && requestAuthorityRef.current === authority) {
        setLoaded(false);
        setLoading(false);
        setLoadError('');
      }
      return;
    }
    setLoading(true);
    setLoadError('');
    try {
      const raw = (await logger.getRecentLogs(500)) as string;
      if (!mountedRef.current || requestAuthorityRef.current !== authority) return;
      const lines = raw.split('\n').filter((line: string) => line.trim());
      const parsed = lines
        .map((line: string) => parseLogLine(line))
        .filter((e): e is LogEntry => e !== null);
      const uniqueModules = [...new Set(parsed.map((e) => e.module))].sort();
      setEntries(parsed);
      setModules(uniqueModules);
      setLoaded(true);
      consecutiveFailures.current = 0;
      setConnectionStatus('connected');
      if (parsed.length > 0) {
        lastFollowTimestamp.current = parsed[parsed.length - 1].timestamp;
      }
    } catch (cause) {
      if (!mountedRef.current || requestAuthorityRef.current !== authority) return;
      const msg =
        cause instanceof Error
          ? cause.message
          : translate('logs.loadError', 'Application logs could not be loaded.');
      setLoadError(msg);
      scheduleReconnect();
    } finally {
      if (mountedRef.current && requestAuthorityRef.current === authority) setLoading(false);
    }
  }, [translate, scheduleReconnect]);

  fetchLogsRef.current = fetchLogs;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestAuthorityRef.current += 1;
      followGenerationRef.current += 1;
      if (reconnectTimer.current) clearTimeout(reconnectTimer.current);
    };
  }, []);

  useEffect(() => {
    // An initially live view needs its recent history and cursor before the
    // first incremental poll. A StrictMode remount can replace this request.
    let current = true;
    void fetchLogs().finally(() => {
      if (current) setWaitingForSnapshot(false);
    });
    return () => {
      current = false;
    };
  }, [fetchLogs]);

  const filteredEntries = useMemo(() => {
    let filtered = entries;
    if (levelFilter.length > 0) {
      filtered = filtered.filter((e) => levelFilter.includes(e.level));
    }
    if (moduleFilter) {
      filtered = filtered.filter((e) => e.module === moduleFilter);
    }
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      filtered = filtered.filter(
        (e) => e.message.toLowerCase().includes(q) || e.module.toLowerCase().includes(q)
      );
    }
    return filtered;
  }, [entries, levelFilter, moduleFilter, searchQuery]);

  const totalHeight = filteredEntries.length * ROW_HEIGHT;

  const visibleRange = useMemo(() => {
    const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
    const visibleCount = Math.ceil(containerHeight / ROW_HEIGHT);
    const end = Math.min(filteredEntries.length, start + visibleCount + OVERSCAN * 2);
    return { start, end };
  }, [scrollTop, containerHeight, filteredEntries.length]);

  const visibleEntries = useMemo(
    () => filteredEntries.slice(visibleRange.start, visibleRange.end),
    [filteredEntries, visibleRange]
  );

  // Auto-scroll to bottom
  useEffect(() => {
    if (autoScroll && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [filteredEntries.length, autoScroll]);

  // Track container height
  useEffect(() => {
    if (!scrollRef.current) return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry) setContainerHeight(entry.contentRect.height);
    });
    ro.observe(scrollRef.current);
    return () => ro.disconnect();
  }, []);

  // Follow mode: incremental tail polling
  useEffect(() => {
    if (!follow || waitingForSnapshot) return;
    const logger = (window as unknown as { electronAPI?: { logger?: Record<string, unknown> } })
      .electronAPI?.logger;
    if (!logger || typeof logger.getEntriesAfter !== 'function') return;
    const generation = ++followGenerationRef.current;
    const authorityAtStart = requestAuthorityRef.current;
    const id = setInterval(async () => {
      try {
        const since = lastFollowTimestamp.current ?? '1970-01-01T00:00:00.000Z';
        const rawEntries = await (
          logger.getEntriesAfter as (since: string, limit?: number) => Promise<unknown[]>
        )(since, 200);
        if (!mountedRef.current || followGenerationRef.current !== generation) return;
        const newEntries = rawEntries
          .map((entry) => normalizeLogEntry(entry))
          .filter((entry): entry is LogEntry => entry !== null);
        // An empty poll cannot supersede a pending full read or clear its error.
        if (newEntries.length === 0) return;
        requestAuthorityRef.current += 1;
        setLoading(false);
        setLoadError('');
        setLoaded(true);
        consecutiveFailures.current = 0;
        setConnectionStatus('connected');
        setEntries((prev) => {
          const existing = new Set(
            prev.map((entry) =>
              [entry.timestamp, entry.level, entry.module, entry.message].join('|')
            )
          );
          const fresh = newEntries.filter(
            (entry) =>
              !existing.has([entry.timestamp, entry.level, entry.module, entry.message].join('|'))
          );
          if (fresh.length === 0) return prev;
          const combined = [...prev, ...fresh];
          const uniqueModules = [...new Set(combined.map((e) => e.module))].sort();
          setModules(uniqueModules);
          lastFollowTimestamp.current = fresh[fresh.length - 1].timestamp;
          return combined;
        });
      } catch {
        if (mountedRef.current && followGenerationRef.current === generation) {
          scheduleReconnect();
        }
      }
    }, FOLLOW_POLL_MS);
    return () => {
      clearInterval(id);
      if (followGenerationRef.current === generation) followGenerationRef.current += 1;
      // Revoke follow retries, but leave an earlier snapshot owned by the view.
      if (requestAuthorityRef.current !== authorityAtStart) {
        requestAuthorityRef.current += 1;
        if (mountedRef.current) setLoading(false);
      }
    };
  }, [follow, waitingForSnapshot, fetchLogs, scheduleReconnect]);

  const toggleLevel = useCallback((level: LogLevel) => {
    setLevelFilter((prev) =>
      prev.includes(level) ? prev.filter((l) => l !== level) : [...prev, level]
    );
  }, []);

  const handleCopy = useCallback(async () => {
    const text = filteredEntries
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.module}] ${e.message}`)
      .join('\n');
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // Clipboard API unavailable
    }
  }, [filteredEntries]);

  const handleExport = useCallback(() => {
    const text = filteredEntries
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.module}] ${e.message}`)
      .join('\n');
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `logs-${new Date().toISOString().slice(0, 10)}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }, [filteredEntries]);

  const handleExportJson = useCallback(() => {
    const json = JSON.stringify(filteredEntries, null, 2);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `logs-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [filteredEntries]);

  const handleExportCsv = useCallback(() => {
    const header = 'timestamp,level,module,message';
    const rows = filteredEntries.map((e) =>
      [csvEscape(e.timestamp), csvEscape(e.level), csvEscape(e.module), csvEscape(e.message)].join(
        ','
      )
    );
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [filteredEntries]);

  const canOpenLogFile = Boolean(
    window.electronAPI?.logger?.getLogFilePath && window.electronAPI.openFilePath
  );
  const canOpenLogFolder = Boolean(window.electronAPI?.logger?.openLogFile);

  const handleOpenLogFile = useCallback(async () => {
    setOpenLogError(false);
    const api = window.electronAPI;
    try {
      if (api?.logger?.getLogFilePath && api.openFilePath) {
        const result = await api.openFilePath(await api.logger.getLogFilePath());
        setOpenLogError(!result.ok);
      } else {
        await api?.logger?.openLogFile?.();
      }
    } catch {
      setOpenLogError(true);
    }
  }, []);

  const handleClear = useCallback(() => {
    setEntries([]);
    setModules([]);
    setLevelFilter([]);
    setModuleFilter('');
    setSearchQuery('');
    setLoaded(true);
    setLoadError('');
    lastFollowTimestamp.current = null;
  }, []);

  const handleScroll = useCallback(() => {
    if (!scrollRef.current) return;
    setScrollTop(scrollRef.current.scrollTop);
    // Check if near bottom for auto-scroll
    const { scrollTop: st, scrollHeight, clientHeight } = scrollRef.current;
    setAutoScroll(scrollHeight - st - clientHeight < ROW_HEIGHT * 2);
  }, []);

  const handleDiagnoseWithAi = useCallback(async () => {
    // Gather recent warn/error logs (up to 50 lines)
    const diagnosticLogText = filteredEntries
      .filter((e) => e.level === 'WARN' || e.level === 'ERROR')
      .slice(-50)
      .map((e) => `[${e.timestamp}] [${e.level}] [${e.module}] ${e.message}`)
      .join('\n');

    // Get app version and platform
    const appVersion = (window as unknown as { APP_VERSION?: string }).APP_VERSION || 'unknown';
    const platform = typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown';

    // Build sanitized diagnostic report
    const report = buildDiagnosticReport(diagnosticLogText, appVersion, platform);

    // Dispatch custom event for AI diagnosis
    window.dispatchEvent(
      new CustomEvent('oria:diagnose-logs', {
        detail: { prompt: report },
      })
    );

    // Show brief hint
    setDiagnoseHint('copied');
    setTimeout(() => setDiagnoseHint(null), 2000);
  }, [filteredEntries]);

  return (
    <section data-settings-editor="logs" className="min-w-0 space-y-4">
      <SettingsSection title={translate('logs.filters', 'Filters and sources')}>
        <SettingsCard variant="secondary" className="p-3">
          <div className="flex min-w-0 flex-col gap-3">
            <SettingsActionGroup className="flex-wrap">
              <Filter aria-hidden="true" className="icon-xs text-text-400" />
              {LOG_LEVELS.map((level) => {
                const active = levelFilter.includes(level);
                return (
                  <button
                    key={level}
                    type="button"
                    onClick={() => toggleLevel(level)}
                    aria-pressed={active}
                    className={`rounded-md px-2 py-1 text-xs transition-colors ${
                      active ? 'bg-accent/20 text-accent' : 'text-text-400 hover:bg-control-hover'
                    }`}
                  >
                    {level}
                  </button>
                );
              })}
              {modules.length > 0 && (
                <select
                  value={moduleFilter}
                  onChange={(e) => setModuleFilter(e.target.value)}
                  aria-label={translate('logs.moduleFilter', 'Log source')}
                  className="h-7 rounded-md border border-border bg-panel px-2 text-xs text-text-300 outline-none focus:border-accent/50"
                >
                  <option value="">{translate('logs.allModules', 'All modules')}</option>
                  {modules.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              )}
              <div className="relative ml-auto min-w-[12rem] max-sm:ml-0 max-sm:w-full">
                <Search
                  size={12}
                  className="absolute left-1.5 top-1/2 -translate-y-1/2 text-text-500"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder={translate('logs.searchPlaceholder', 'Search logs...')}
                  aria-label={translate('logs.searchPlaceholder', 'Search logs...')}
                  className="h-7 w-full rounded-md border border-border bg-panel pl-6 pr-7 text-xs outline-none focus:border-accent/50 focus:ring-1 focus:ring-accent/20"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label={translate('logs.clearSearch', 'Clear log search')}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-500 hover:text-text-300"
                  >
                    <X size={12} />
                  </button>
                )}
              </div>
            </SettingsActionGroup>

            <SettingsActionGroup className="flex-wrap">
              <button
                type="button"
                onClick={() => void fetchLogs()}
                disabled={loading}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover disabled:opacity-50"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={`icon-xs ${loading ? 'animate-spin' : ''}`}
                />
                {translate('logs.refresh', 'Refresh')}
              </button>
              <button
                type="button"
                onClick={handleCopy}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
              >
                <ClipboardCopy size={12} />
                {translate('logs.copy', 'Copy')}
              </button>
              <button
                type="button"
                onClick={handleExport}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
              >
                <Download size={12} />
                {translate('logs.export', 'Export .txt')}
              </button>
              <button
                type="button"
                onClick={handleExportJson}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
              >
                <FileJson size={12} />
                {translate('logs.exportJson', 'Export .json')}
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
              >
                <FileSpreadsheet size={12} />
                {translate('logs.exportCsv', 'Export .csv')}
              </button>
              {(canOpenLogFile || canOpenLogFolder) && (
                <button
                  type="button"
                  onClick={handleOpenLogFile}
                  className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
                >
                  <FolderOpen size={12} />
                  {canOpenLogFile
                    ? translate('logs.openFile', 'Open log file')
                    : translate('logs.openFolder', 'Open log folder')}
                </button>
              )}
              {openLogError && (
                <p role="status" className="text-xs text-danger">
                  {translate('logs.openFailed', 'Could not open the application log.')}
                </p>
              )}
              <button
                type="button"
                onClick={handleClear}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover"
              >
                <Trash2 size={12} />
                {translate('logs.clear', 'Clear')}
              </button>
              <button
                type="button"
                onClick={handleDiagnoseWithAi}
                disabled={filteredEntries.length === 0}
                className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-text-400 hover:bg-control-hover disabled:opacity-50"
              >
                <MessageCircle size={12} />
                {translate('logs.diagnoseWithAi', 'Diagnose with AI')}
              </button>
              {diagnoseHint === 'copied' && (
                <div className="text-xs text-accent">
                  {translate('logs.diagnoseCopied', 'Diagnostic information copied to clipboard')}
                </div>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-3 max-sm:ml-0 max-sm:w-full">
                <label className="flex items-center gap-1.5 text-xs text-text-400">
                  <input
                    type="checkbox"
                    checked={autoScroll}
                    onChange={(e) => setAutoScroll(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-border accent-accent"
                  />
                  {translate('logs.autoScroll', 'Auto-scroll')}
                </label>
                <label className="flex items-center gap-1.5 text-xs text-text-400">
                  <input
                    type="checkbox"
                    checked={follow}
                    onChange={(e) => {
                      const on = e.target.checked;
                      setFollow(on);
                      if (on) setAutoScroll(true);
                    }}
                    className="h-3.5 w-3.5 rounded border-border accent-accent"
                  />
                  <ArrowDown size={12} />
                  {translate('logs.follow', 'Follow')}
                </label>
              </div>
            </SettingsActionGroup>
          </div>
        </SettingsCard>
      </SettingsSection>

      {connectionStatus === 'disconnected' && (
        <div className="flex items-center gap-2 rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          <span className="inline-block h-2 w-2 rounded-full bg-danger animate-pulse" />
          {translate(
            'logs.disconnected',
            'Backend connection lost. Reconnecting automatically\u2026'
          )}
          <button
            type="button"
            onClick={() => {
              consecutiveFailures.current = 0;
              setConnectionStatus('reconnecting');
              void fetchLogs();
            }}
            className="ml-auto shrink-0 rounded-md border border-border px-2 py-0.5 text-text-300 hover:bg-control-hover"
          >
            {translate('logs.retryNow', 'Retry now')}
          </button>
        </div>
      )}

      {connectionStatus === 'reconnecting' && (
        <div className="flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning">
          <span className="inline-block h-2 w-2 rounded-full bg-warning animate-pulse" />
          {translate('logs.reconnecting', 'Reconnecting to backend\u2026')}
        </div>
      )}

      {/* Virtual-scroll log list */}
      <SettingsCard>
        {loading ? (
          <SettingsRowStack>
            <SettingsStateRow
              state="loading"
              title={translate('logs.loading', 'Loading logs...')}
            />
          </SettingsRowStack>
        ) : loadError ? (
          <SettingsRowStack>
            <SettingsStateRow
              state="error"
              title={translate('logs.loadError', 'Application logs could not be loaded.')}
              description={loadError}
              action={
                <button
                  type="button"
                  onClick={() => void fetchLogs()}
                  className="h-7 rounded-md border border-border px-2 text-xs text-text-300 hover:bg-control-hover"
                >
                  {translate('logs.retry', 'Retry')}
                </button>
              }
            />
          </SettingsRowStack>
        ) : !loaded ? (
          <SettingsRowStack>
            <SettingsStateRow
              state="empty"
              title={translate('logs.unavailable', 'Logs are only available in the desktop app.')}
            />
          </SettingsRowStack>
        ) : filteredEntries.length === 0 ? (
          <SettingsRowStack>
            <SettingsStateRow
              state="empty"
              title={translate('logs.empty', 'No log entries match the current filters.')}
            />
          </SettingsRowStack>
        ) : (
          <div
            ref={scrollRef}
            onScroll={handleScroll}
            data-settings-log-viewport
            className="h-[min(480px,55vh)] min-h-[240px] overflow-auto p-3 font-mono text-xs"
          >
            <div className="relative min-w-full" style={{ height: totalHeight }}>
              <div
                className="absolute left-0 min-w-full"
                style={{ top: visibleRange.start * ROW_HEIGHT }}
              >
                {visibleEntries.map((entry, i) => (
                  <LogEntryRow key={`${entry.timestamp}-${visibleRange.start + i}`} entry={entry} />
                ))}
              </div>
            </div>
          </div>
        )}
      </SettingsCard>
    </section>
  );
}
