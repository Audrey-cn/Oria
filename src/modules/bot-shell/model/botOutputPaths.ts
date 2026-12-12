import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { visit } from 'unist-util-visit';
import { resolveArtifactPath } from '../../../shared/lib/localArtifacts';
import type { BotMessage } from './types';

const markdown = unified().use(remarkParse);

function markdownFiles(text: string): string[] {
  if (!text || (!text.includes('[') && !text.includes('<'))) return [];
  const tree = markdown.parse(text);
  const definitions = new Map<string, string>();
  visit(tree, 'definition', ({ identifier, url }) => {
    if (!definitions.has(identifier)) definitions.set(identifier, url);
  });
  const files: string[] = [];
  visit(tree, (node) => {
    let url: string | undefined;
    if (node.type === 'link' || node.type === 'image') url = node.url;
    if (node.type === 'linkReference' || node.type === 'imageReference')
      url = definitions.get(node.identifier);
    if (!url) return;
    // URLs encode spaces and reserve anchors for in-document navigation.
    try {
      const target = url.split(/[?#]/, 1)[0];
      // A scheme-relative Markdown link points to a web host.
      if (!target || /^[\\/]{2}/.test(target)) return;
      files.push(/^file:\/\//i.test(target) ? target : decodeURIComponent(target));
    } catch {
      // Malformed link encoding has no filesystem destination.
    }
  });
  return files;
}

function outputPath(value: string, workspace?: string | null) {
  let path = value.trim();
  if (/^file:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      const host = url.hostname && url.hostname !== 'localhost' ? '//' + url.hostname : '';
      path = host + decodeURIComponent(url.pathname).replace(/^\/(?=[a-z]:\/)/i, '');
    } catch {
      return null;
    }
  }
  if (!path || /(?:^|[\\/])\.{0,2}$/.test(path) || /[\r\n\0]/.test(path)) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return null;
  return resolveArtifactPath(path, workspace);
}

export function collectBotOutputPaths(
  messages: readonly BotMessage[],
  workspace?: string | null
): string[] {
  const unique = new Map<string, string>();
  function add(value: string) {
    const path = outputPath(value, workspace);
    if (!path) return;
    const key = /^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)
      ? path.replaceAll('\\', '/').toLowerCase()
      : path;
    if (!unique.has(key)) unique.set(key, path);
  }
  // The thread orders messages by turn, including live messages without timestamps.
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    for (const path of message.artifactPaths ?? []) add(path);
    for (const path of markdownFiles(message.text)) add(path);
  }
  return [...unique.values()];
}
