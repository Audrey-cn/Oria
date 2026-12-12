import type { SelfCheckItem } from '../types';
import { passItem, warnItem, skipItem, elapsed } from '../check-utils';

export async function checkMemoryUsage(): Promise<SelfCheckItem> {
  const start = performance.now();
  const mem = (
    performance as unknown as { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }
  ).memory;
  if (!mem) {
    return skipItem(
      'memory-usage',
      'performance',
      'Memory usage',
      'Checks JS heap usage',
      'performance.memory API not available (not Chrome or restricted)'
    );
  }
  const usedMB = Math.round(mem.usedJSHeapSize / 1024 / 1024);
  const limitMB = Math.round(mem.jsHeapSizeLimit / 1024 / 1024);
  const pct = Math.round((usedMB / limitMB) * 100);
  if (pct > 80) {
    return warnItem(
      'memory-usage',
      'performance',
      'Memory usage',
      'Checks JS heap usage',
      `Heap: ${usedMB}MB / ${limitMB}MB (${pct}%)`,
      'Consider restarting the app to free memory.',
      elapsed(start)
    );
  }
  return passItem(
    'memory-usage',
    'performance',
    'Memory usage',
    'Checks JS heap usage',
    `Heap: ${usedMB}MB / ${limitMB}MB (${pct}%)`,
    elapsed(start)
  );
}

export async function checkPerformanceTiming(): Promise<SelfCheckItem> {
  const start = performance.now();
  const nav = performance.getEntriesByType('navigation')[0] as
    PerformanceNavigationTiming | undefined;
  if (!nav) {
    return skipItem(
      'perf-timing',
      'performance',
      'Navigation timing',
      'Checks page load performance',
      'Navigation timing API unavailable'
    );
  }
  const loadTime = Math.round(nav.loadEventEnd - nav.startTime);
  const domTime = Math.round(nav.domContentLoadedEventEnd - nav.startTime);
  if (loadTime > 5000) {
    return warnItem(
      'perf-timing',
      'performance',
      'Navigation timing',
      'Checks page load performance',
      `Load: ${loadTime}ms | DOM: ${domTime}ms`,
      'Page load is slow; check for heavy initialization.',
      elapsed(start)
    );
  }
  return passItem(
    'perf-timing',
    'performance',
    'Navigation timing',
    'Checks page load performance',
    `Load: ${loadTime}ms | DOM: ${domTime}ms`,
    elapsed(start)
  );
}
