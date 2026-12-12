import { type ReactNode } from 'react';

function safeLink(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch {
    // Keep malformed links as text.
  }
}

function inline(text: string): ReactNode[] {
  const tokens = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*]+)\*|\[([^\]]+)\]\(([^\s)]+)\)/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  for (const match of text.matchAll(tokens)) {
    const index = match.index;
    if (index > cursor) nodes.push(text.slice(cursor, index));
    const [source, code, bold, italic, label, target] = match;
    if (code) nodes.push(<code key={index}>{code}</code>);
    else if (bold) nodes.push(<strong key={index}>{bold}</strong>);
    else if (italic) nodes.push(<em key={index}>{italic}</em>);
    else {
      const href = safeLink(target);
      nodes.push(
        href ? (
          <a key={index} href={href} target="_blank" rel="noopener noreferrer">
            {label}
          </a>
        ) : (
          source
        )
      );
    }
    cursor = index + source.length;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

const fencePattern = /^ {0,3}(`{3,}|~{3,}).*$/;
const listPattern = /^ {0,3}(?:([-*])|(\d{1,9})\.)[ \t]+(.*)$/;

export function CompanionMarkdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const blocks: ReactNode[] = [];
  let index = 0;
  while (index < lines.length) {
    const key = index;
    const line = lines[index++];
    if (!line.trim()) continue;

    const fence = fencePattern.exec(line)?.[1];
    if (fence) {
      const end = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`);
      const start = index;
      while (index < lines.length && !end.test(lines[index])) index++;
      blocks.push(
        <pre key={key}>
          <code>{lines.slice(start, index).join('\n')}</code>
        </pre>
      );
      if (index < lines.length) index++;
      continue;
    }

    let item = listPattern.exec(line);
    if (item) {
      const start = item[2] ? Number(item[2]) : undefined;
      const items: ReactNode[] = [];
      while (item && (item[2] !== undefined) === (start !== undefined)) {
        items.push(<li key={items.length}>{inline(item[3])}</li>);
        item = listPattern.exec(lines[index] ?? '');
        if (!item || (item[2] !== undefined) !== (start !== undefined)) break;
        index++;
      }
      blocks.push(
        start === undefined ? (
          <ul key={key}>{items}</ul>
        ) : (
          <ol key={key} start={start}>
            {items}
          </ol>
        )
      );
      continue;
    }

    const paragraph = [line];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !fencePattern.test(lines[index]) &&
      !listPattern.test(lines[index])
    ) {
      paragraph.push(lines[index++]);
    }
    blocks.push(
      <p key={key}>
        {paragraph.map((part, i) => (
          <span key={i}>
            {i > 0 && <br />}
            {inline(part)}
          </span>
        ))}
      </p>
    );
  }
  return <div className="companion-markdown">{blocks}</div>;
}
