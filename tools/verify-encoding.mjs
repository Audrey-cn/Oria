import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const ignoredDirs = new Set([
  '.git',
  '.agent-briefs',
  '.pytest_cache',
  'coverage',
  'out',
  'playwright-report',
  'test-results',
  '.husky',
  '.vite',
  'dist',
  'node_modules',
  'node_modules_fresh',
  'release',
]);
const checkedExtensions = new Set(['.css', '.html', '.js', '.json', '.md', '.mjs', '.ts', '.tsx']);

const suspiciousTokens = [
  '\uFFFD',
  '\u9369',
  '\u8F70',
  '\u7C2C',
  '\u690B',
  '\u5EA2\u6963',
  '\u7258',
  '\u9428\u52EB',
  '\u7D11\u5A67',
  '\u5C83\u6F70',
  '\u65D7\u657E',
  '\u5A11',
  '\u64C3',
  '\u53BD',
  '\u93CB',
  '\u5A34\u5FDD',
  '\u9363\uFF68',
  '\u7F03',
  '\u59DB\u944D',
  '\u7B09\u9359',
  '\u9359\uE208',
  '\u9358\u62BD',
  '\u68F4\u7481',
  '\u93C8\uE044',
  '\u6FB6\u6751',
  '\u6D93',
  '\u9F13',
  '\u8E47\uE128',
  '\u942E',
  '\u8E47\uE044',
  '\u7481',
  '\u9477\uE041',
  '\u95C2',
  '\u95B8\u5FDD',
  '\u62CB',
  '\u67C2',
  '\u59AB\u78E1',
  '\u59AB\u5BF8',
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const mojibakePattern = new RegExp(
  `[\\uE000-\\uF8FF]|${suspiciousTokens.map(escapeRegExp).join('|')}`
);

async function walk(dir, files = []) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (!ignoredDirs.has(entry.name)) {
        await walk(path.join(dir, entry.name), files);
      }
      continue;
    }
    if (checkedExtensions.has(path.extname(entry.name))) {
      files.push(path.join(dir, entry.name));
    }
  }
  return files;
}

function findMatches(file, content) {
  const matches = [];
  const lines = content.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    // These are ordinary words, not isolated mojibake indicators.
    const candidate = line.replaceAll('轰炸', '').replaceAll('鼓励', '');
    if (mojibakePattern.test(candidate)) {
      matches.push({
        file: path.relative(root, file),
        line: index + 1,
        text: line.trim().slice(0, 180),
      });
    }
  }
  return matches;
}

const files = await walk(root);
const findings = [];
for (const file of files) {
  const content = await readFile(file, 'utf8');
  findings.push(...findMatches(file, content));
}

if (findings.length > 0) {
  console.error('Encoding verification failed. Suspected mojibake text was found:');
  for (const finding of findings) {
    console.error(`- ${finding.file}:${finding.line} ${finding.text}`);
  }
  process.exit(1);
}

console.log(`Encoding verification passed. Checked ${files.length} text files.`);
