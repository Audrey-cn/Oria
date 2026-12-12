import { app } from 'electron';
import { mkdirSync, readFileSync, writeFileSync, existsSync, unlinkSync, appendFileSync } from 'fs';
import { join } from 'path';

function memoryDir(): string {
  return join(app.getPath('userData'), 'automation-memory');
}

function memoryPath(automationId: string): string {
  return join(memoryDir(), `${automationId}.md`);
}

function ensureMemoryDir(): void {
  const dir = memoryDir();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

export function readAutomationMemory(automationId: string): string {
  const file = memoryPath(automationId);
  if (!existsSync(file)) return '';
  try {
    return readFileSync(file, 'utf-8');
    // Unreadable automation memory degrades to empty memory text.
  } catch {
    return '';
  }
}

export function writeAutomationMemory(automationId: string, content: string): void {
  ensureMemoryDir();
  writeFileSync(memoryPath(automationId), content, 'utf-8');
}

export function appendAutomationMemory(automationId: string, content: string): void {
  ensureMemoryDir();
  appendFileSync(memoryPath(automationId), content, 'utf-8');
}

export function clearAutomationMemory(automationId: string): void {
  const file = memoryPath(automationId);
  if (existsSync(file)) {
    unlinkSync(file);
  }
}
