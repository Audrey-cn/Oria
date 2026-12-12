import type { OutcomeArtifact } from './turnOutcomeIndex';

const GENERATED_URL_CONTEXT_PATTERN =
  /(?:(?:generated|created|published|deployed|preview|live)(?:\s+(?:url|link|script|file|artifact))?(?:\s+at)?|(?:已)?(?:生成|创建|发布|部署)(?:的)?(?:链接|地址|脚本|文件|产物)?|预览(?:地址|链接)?|访问地址)\s*[:：-]/i;
const REMOTE_FILE_CONTEXT_PATTERN = /(?:script|file|artifact|脚本|文件|产物)/i;
const REMOTE_FILE_EXT_PATTERN =
  /\.(?:sh|bash|zsh|fish|ps1|bat|cmd|py|rb|pl|js|mjs|cjs|ts|json|md|txt|log|pdf|docx?|xlsx?|pptx?|csv|ya?ml|toml|sql|svg|png|jpe?g|gif|webp)(?:[?#].*)?$/i;

export function extractLegacyOutcomeArtifacts(content: string): OutcomeArtifact[] {
  return [...generatedFileArtifacts(content), ...generatedUrlArtifacts(content)];
}

function generatedFileArtifacts(content: string): OutcomeArtifact[] {
  const outputs: OutcomeArtifact[] = [];
  const fileRegex =
    /(?:Created|生成(?:文件)?|Wrote|Saved|输出|文件位置)\s*[:：]?\s*(?:\*\*)?\s*`?([^\s,，`]+\.(?:html?|css|jsx?|tsx?|json|md|txt|log|pdf|docx?|xlsx?|pptx?|py|sh|bash|zsh|fish|ps1|bat|cmd|svg|png|jpe?g|gif|csv))/gi;
  let match: RegExpExecArray | null;
  while ((match = fileRegex.exec(content)) !== null) {
    const value = match[1]?.trim();
    if (!value || !isAbsoluteOutputPath(value)) continue;
    outputs.push({
      id: `legacy-file:${value}`,
      kind: isImagePath(value) ? 'image' : 'file',
      value,
      title: fileName(value),
      source: 'legacy-text',
    });
  }
  return outputs;
}

function generatedUrlArtifacts(content: string): OutcomeArtifact[] {
  const outputs: OutcomeArtifact[] = [];
  const urlRegex = /https?:\/\/[^\s<>"{}|\\^`[\]]+/g;
  for (const line of content.split(/\r?\n/)) {
    if (!GENERATED_URL_CONTEXT_PATTERN.test(line)) continue;
    let match: RegExpExecArray | null;
    urlRegex.lastIndex = 0;
    while ((match = urlRegex.exec(line)) !== null) {
      const value = match[0].replace(/[.,;:!?)]*$/, '');
      const remoteFile =
        REMOTE_FILE_EXT_PATTERN.test(value) || REMOTE_FILE_CONTEXT_PATTERN.test(line);
      outputs.push({
        id: `${remoteFile ? 'legacy-remote-file' : 'legacy-url'}:${value}`,
        kind: remoteFile ? 'remote-file' : 'url',
        value,
        title: remoteFile ? remoteFileName(value) : value,
        source: 'legacy-text',
      });
    }
  }
  return outputs;
}

function isAbsoluteOutputPath(value: string): boolean {
  return /^(?:\/|[a-z]:[\\/]|file:\/\/)/i.test(value.trim());
}

function isImagePath(value: string): boolean {
  return /\.(?:png|jpe?g|gif|svg|webp)$/i.test(value);
}

function fileName(value: string): string {
  return value.replaceAll('\\', '/').split('/').at(-1) || value;
}

function remoteFileName(value: string): string {
  try {
    const parsed = new URL(value);
    const name = parsed.pathname.split('/').filter(Boolean).at(-1);
    return name ? decodeURIComponent(name) : parsed.hostname;
  } catch {
    return value;
  }
}
