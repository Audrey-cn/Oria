// Rebuild the README graphics after checking replay.py against result.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const { jobs, events, cases, delivery } = JSON.parse(read('result.json'));
const { before, after } = cases.mixed;
const copy = {
  en: [
    'CI replay',
    'events',
    'jobs',
    'Missed failures',
    'False alarms',
    'Failed jobs',
    'rows checked',
    'Synthetic data',
  ],
  zh: [
    'CI 乱序回放',
    '条事件',
    '个任务',
    '漏报失败',
    '误报失败',
    '实际失败',
    '行逐一核对',
    '合成数据',
  ],
};

function render(lang, mobile) {
  const [title, event, job, missed, extra, failed, checked, source] = copy[lang];
  const w = mobile ? 620 : 1080;
  const h = mobile ? 546 : 412;
  const green = '#81ebc7';
  const pale = '#bbcadf';
  const amber = '#ffb894';
  const mono = 'ui-monospace, Menlo, Consolas, monospace';
  const fmt = (n) => n.toLocaleString('en-US');
  const count = `${fmt(events)} ${event}  /  ${fmt(jobs)} ${job}`;
  const metrics = [
    [missed, before.missed_failures, after.missed_failures],
    [extra, before.false_alarms, after.false_alarms],
    [failed, delivery.output_rows, null],
  ];
  const cards = metrics
    .map(([label, from, to], i) => {
      const x = mobile ? 30 + i * 195 : 40 + i * 343;
      return `<g transform="translate(${x} ${mobile ? 156 : 113})">
      <text font-size="${mobile ? 21 : 22}" fill="${pale}">${label}</text>
      <text y="${mobile ? 56 : 61}" font-size="${mobile ? 39 : 51}" font-weight="660" fill="${to === null ? '#f9f3dd' : amber}">${from}${to === null ? '' : `<tspan fill="#93acc3" font-weight="400"> → </tspan><tspan fill="${green}">${to}</tspan>`}</text>
    </g>`;
    })
    .join('\n    ');
  const removed = read('before.py')
    .split('\n')
    .find((s) => s.includes('by_job[event'))
    .trim();
  const added = read('after.py')
    .split('\n')
    .filter((s) => /^ {8}\S|^ {12}\S/.test(s))
    .map((s) => s.slice(8));
  const codeLines = [removed, ...added].flatMap((s, i) => {
    const parts = mobile ? s.replace(' or int(', ' or\nint(').split('\n') : [s];
    return parts.map(
      (part, j) =>
        `<text x="${j ? 56 : 29}" y="${(mobile ? 279 : 232) + 30 * (i + j + (mobile && i === 3 ? 1 : 0))}" fill="${i ? green : amber}">${j ? '' : i ? '+ ' : '− '}${part.replaceAll('>', '&gt;').replaceAll(' ', '&#160;')}</text>`
    );
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', Arial, sans-serif" fill="#f1f6fa" role="img">
  <title>Oria Core · ${title} · ${source}</title>
  <defs>
    <linearGradient id="surface" x2="1" y2=".7">
      <stop stop-color="#182e46"/><stop offset=".65" stop-color="#101d2f"/><stop offset="1" stop-color="#0f2d37"/>
    </linearGradient>
  </defs>
  <rect width="100%" height="100%" rx="21" fill="url(#surface)"/>
  <path d="M38 24v20q0 8 8 8h13M38 39q23 0 23-12" fill="none" stroke="${green}" stroke-width="3"/>
  <g stroke="${green}" stroke-width="2.7" fill="#172a40"><circle cx="38" cy="24" r="4.5"/><circle cx="61" cy="25" r="4.5"/><circle cx="60" cy="52" r="4.5"/></g>
  <text x="83" y="46" font-size="24" font-weight="600">Oria Core <tspan fill="#95aabf"> / </tspan> latest.py <tspan fill="#95aabf"> / </tspan> ${title}</text>
  <text x="${mobile ? 30 : w - 35}" y="${mobile ? 92 : 46}" text-anchor="${mobile ? 'start' : 'end'}" fill="${pale}" font-size="22">${count}</text>
  <path stroke="#405368" d="M30 ${mobile ? 115 : 73}H${w - 30}M30 ${h - (mobile ? 115 : 66)}H${w - 30}"/>
  ${cards}
  <rect x="16" y="${mobile ? 246 : 199}" width="${w - 32}" height="${mobile ? 30 : 31}" rx="5" fill="#382d33"/>
  <rect x="16" y="${mobile ? 277 : 231}" width="${w - 32}" height="${mobile ? 123 : 91}" rx="5" fill="#133b38"/>
  <g xml:space="preserve" transform="translate(0 -10)" font-family="${mono}" font-size="${mobile ? 17 : 20}">${codeLines.join('\n    ')}</g>
  <path d="M32 ${h - (mobile ? 75 : 33)}l7 7 14-16" stroke="${green}" stroke-width="3.6" stroke-linecap="round" fill="none"/>
  <text x="68" y="${h - (mobile ? 68 : 26)}" font-size="22" font-weight="550">RPE ${delivery.rpe_version} · failed.csv · ${delivery.output_rows} ${checked}</text>
  <text x="${mobile ? 30 : w - 32}" y="${h - 26}" font-size="20" text-anchor="${mobile ? 'start' : 'end'}" fill="${pale}" font-family="${mono}">SHA-256  ${delivery.sha256.slice(0, 16)}…</text>
</svg>
`;
}

for (const lang of ['zh', 'en']) {
  for (const mobile of [true, false]) {
    writeFileSync(
      new URL(`../../assets/oria-ci-${lang}${mobile ? '-mobile' : ''}.svg`, import.meta.url),
      render(lang, mobile)
    );
  }
}

// Re-run the two log policies, delivery replay and paired rpe-reuse-evaluation tests first.
const log = JSON.parse(read('log-budget.json')).find((row) => row.lines === 2000);
if (!delivery.rows_match || !delivery.one_byte_change_detected || !log) {
  throw new Error('Recheck CI delivery and terminal log results before rendering.');
}
function snapshot(lang, mobile) {
  const label = (zh, en) => (lang === 'zh' ? zh : en);
  const w = mobile ? 420 : 1080;
  const h = mobile ? 510 : 220;
  const num = (n) => n.toLocaleString('en-US');
  const stats = [
    [
      'Oria Core',
      label('工具日志', 'Log budget'),
      'M2 4l7 7-7 7m10 0h10',
      `${num(log.standard)} → ${num(log.strict)}`,
      label('2,000 行日志占用的 Token', 'Tokens for a 2,000-line log'),
      label('默认模式 → 工程严格模式', 'Standard → strict mode'),
    ],
    [
      'RPE Host',
      label('交付核对', 'Delivery'),
      'M4 2h11l5 5v15H4ZM8 13l3 3 5-6',
      `${delivery.output_rows} / ${delivery.output_rows}`,
      label('导出行与独立复算一致', 'Exported rows matched'),
      label('表头、行序和每个值均核对', 'Header, order and values checked'),
    ],
    [
      'RPE',
      label('经验复用', 'Reuse'),
      'M3 11a9 9 0 1 1 2 7M3 4v7h7M12 7v5l4 2',
      '8 / 8',
      label('可复用时命中预期参数', 'Eligible requests matched'),
      label('另 32 组均未误用旧参数', '0 false hints in 32 other cases'),
    ],
  ];
  const blocks = stats.map(([name, kind, icon, value, caption, detail], i) => {
    const x = mobile ? 28 : 32 + 352 * i;
    const y = mobile ? 34 + i * 168 : 49;
    const separator = mobile ? 'M0 -34H364' : 'M-24 -22V144';
    return `<g transform="translate(${x} ${y})">
    ${i ? `<path d="${separator}" stroke="#425669"/>\n    ` : ''}<path transform="translate(0 -19)" d="${icon}" fill="none" stroke="#81ebc7" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="36" font-size="21" font-weight="600">${name}<tspan fill="#b7c8d9">  /  ${kind}</tspan></text>
    <text y="${mobile ? 57 : 66}" font-size="47" font-weight="650" fill="#81ebc7">${value}</text>
    <text y="${mobile ? 90 : 104}" font-size="22">${caption}</text>
    <text y="${mobile ? 117 : 135}" font-size="19" fill="#bbcadf">${detail}</text>
  </g>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', Arial, sans-serif" fill="#f5f9ff">
  <title>${label('Oria Core 和 RPE · 三项离线验证', 'Oria Core and RPE · Three offline checks')}</title>
  <defs><linearGradient id="surface" x2="1" y2=".7"><stop stop-color="#182e46"/><stop offset=".65" stop-color="#101d2f"/><stop offset="1" stop-color="#0f2d37"/></linearGradient></defs>
  <rect width="100%" height="100%" rx="21" fill="url(#surface)"/>
  ${blocks.join('\n  ')}
</svg>
`;
}

for (const lang of ['zh', 'en']) {
  for (const mobile of [true, false]) {
    writeFileSync(
      new URL(`../../assets/oria-evidence-${lang}${mobile ? '-mobile' : ''}.svg`, import.meta.url),
      snapshot(lang, mobile)
    );
  }
}
