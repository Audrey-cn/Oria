import { localFilePath } from '../../../shared/lib/localArtifacts';

export interface WorkspaceFileLink {
  path: string;
  lineStart?: number;
  lineEnd?: number;
  fragment: string;
}

/** Keep source locations out of filesystem reads, but retain them for navigation. */
export function parseWorkspaceFileLink(value: string): WorkspaceFileLink {
  const source = value.trim().replace(/^filePathLink:/i, '');
  const match = /#L(\d+)(?:-L?(\d+))?$/i.exec(source);
  const rawPath = match ? source.slice(0, match.index) : source;
  const path = localFilePath(rawPath) ?? rawPath;
  const start = match ? Number(match[1]) : 0;
  const end = match ? Number(match[2] ?? match[1]) : 0;
  if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(end) || end < start) {
    return { path, fragment: '' };
  }
  return { path, lineStart: start, lineEnd: end, fragment: match![0] };
}

/** A suffix alone is not evidence: Node.js and Vue.js are usually technology names. */
export function hasWorkspaceFileEvidence(value: string): boolean {
  const source = value.trim().replace(/^filePathLink:/i, '');
  if (/^file:\/\//i.test(source)) return true;
  if (/^[a-z][a-z\d+.-]*:/i.test(source) && !/^[a-z]:[\\/]/i.test(source)) return false;
  return /[\\/]/.test(source) && !/[\r\n\0：]/.test(source);
}

/** Text/code goes to the workspace reader only after a path has been identified. */
export function isWorkspaceTextFile(value: string): boolean {
  if (!hasWorkspaceFileEvidence(value)) return false;
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^(?:file(?:PathLink)?:|[a-z]:[\\/])/i.test(value))
    return false;
  const { path } = parseWorkspaceFileLink(value);
  return /(?:\.(?:[cm]?[jt]sx?|pyw?|json[cl]?|css|s[ac]ss|less|html?|mdx?|ya?ml|toml|sh|bash|zsh|fish|rs|go|java|kts?|swift|[cmh]|[ch]pp|cc|hh|sql|env|txt|log|csv|tsv|xml|ini|cfg|conf|graphql|gql|vue|svelte|astro|rb|php|pl|r|lua|exs?|erl|hs|dart|ps1|bat|cmd|properties|gradle|lock)|(?:^|[\\/])(?:\.env(?:\.[\w.-]+)?|Dockerfile|Makefile|Gemfile|\.gitignore|\.npmrc))$/i.test(
    path
  );
}
