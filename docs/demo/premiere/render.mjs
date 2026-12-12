// Run node docs/demo/premiere/render.mjs from any directory. No browser or network required.
import { readFileSync, writeFileSync } from 'node:fs';
import { URL } from 'node:url';

const root = new URL('../../../', import.meta.url);
const boat = readFileSync(new URL('src/resources/object-companions/paper-boat.svg', root), 'utf8')
  .replace(/^[^>]+>/, '')
  .replace(/<\/svg>\s*$/, '');

// All three views describe the same July invitation as the two screenshots in the README.
const copy = {
  en: {
    title: 'London premiere',
    fix: 'Export at 18:00 UTC for 7 pm in London.',
    date: '10 JUL   /   LONDON',
    labels: ['Paper Boat', 'Workbench', 'Review'],
    steps: ['Check the times', 'Review the change', 'Check both cities'],
    titles: ['The invite is an hour late.', 'Change one line.', 'Same show, two cities.'],
    poster: 'Poster',
    invite: 'Calendar invite',
    local: 'London time',
    london: 'London',
    ny: 'New York',
    hints: [
      'The poster and event page agree.',
      'London is one hour ahead of UTC in July.',
      'Preview only. No file has changed.',
    ],
    desc: 'An illustrated example. The calendar shows 20:00 in London. Changing the UTC time from 19:00 to 18:00 would make the event start at 19:00 in London and 14:00 in New York.',
  },
  zh: {
    title: '伦敦首映',
    fix: '导出时间改为 18:00 UTC，伦敦就是 19:00。',
    date: '7 月 10 日   /   伦敦',
    labels: ['纸船', '工作台', '核对结果'],
    steps: ['核对时间', '查看修改建议', '对照两地时间'],
    titles: ['日历邀请晚了一小时。', '只需要改这一行。', '同一场首映，两个时区。'],
    poster: '海报',
    invite: '日历邀请',
    local: '伦敦时间',
    london: '伦敦',
    ny: '纽约',
    hints: [
      '海报和发布页的时间一致。',
      '7 月，伦敦当地时间比 UTC 快一小时。',
      '这里只预览了修改效果，文件还没改。',
    ],
    desc: '微缩示意。日历上显示伦敦晚上 8 点。把导出的 UTC 时间从 19 点改到 18 点，伦敦就是晚上 7 点，纽约是下午 2 点。',
  },
};

function landmark() {
  // The hands on the tower point to seven. The wheel and its reflection use the same horizon.
  const spokes = Array.from(
    { length: 24 },
    (_, i) =>
      `<g transform="rotate(${15 * i})"><path d="M0 0V-76" stroke-width=".85"/><rect x="-4.5" y="-81" width="9" height="5" rx="2.5" fill="#a7c4bd"/></g>`
  ).join('');
  const windows = [0, 1, 2, 3, 4, 5]
    .map((i) => `<path d="M${i * 12} 0v12m5 0V0" stroke="#edcc92" stroke-width="2.2"/>`)
    .join('');
  return `<g id="london">
    <g stroke="#b9dbcf" opacity=".62" fill="none" transform="translate(108 121)">
      <circle r="75"/><circle r="71"/><circle r="65" opacity=".65"/>${spokes}
      <path d="M-38 95L0 0 34 95" stroke-width="5"/><circle r="6" fill="#f6d399"/>
    </g>
    <path fill="#326776" d="M-250 207v-18h42v-14h28v22h40v-30h37v9h44v-28h32v10h21v29h40v-16h30v12h37v-17h19v-14h20v16h16v-29h32v21h11v-12h21v-16l14-14 14 14v14h19v-8h932V207Z"/>
    <path fill="#173a50" d="M-250 207v-6h87v-10h40v8h30v-14h16v-8h4v8h12v14h32v-17h25v-14h19v14h9v-8h40v20h45v-6h22v-19h16v-19l5 9 7-13 8 13 6-10v19h8v-28l4 9 8-16 8 16 5-9v28h32v-12h49v-17h9l6-15 6 15h28v-8h832V207Z"/>
    <g opacity=".8" transform="translate(132 178)">${windows}</g>
    <g transform="translate(262 0)">
      <path fill="#102f44" d="M-25 214V100l-5-8 5-6V41l6-10v-7L-7 2l7-34L7 2l12 22v7l6 10v45l5 6-5 8v114Z"/>
      <path d="M0-30L-5 3l-11 20H0M-23 46h45M-22 88h44M-25 94h50M-21 106v98m42 0v-98" stroke="#cca676" stroke-width="2" fill="none"/>
      <path stroke="#ebc882" stroke-width="3" d="M-13 28v9m9 0v-9m8 0v9m9 0v-9M-12 110v55m8 0v-55m8 0v55m8 0v-55" opacity=".82"/>
      <circle cy="67" r="18.5" fill="#ffe6ac" stroke="#b8925c" stroke-width="2"/>
      <path d="M0 54v13l-5 9" stroke="#1c394a" stroke-width="2.6" stroke-linecap="round" fill="none"/>
    </g>
    <path stroke="#0b263b" stroke-width="7" d="M-510 207H1060"/>
    <path d="M-510 203H1060" stroke="#c7a573" stroke-width="2" stroke-dasharray="3 7"/>
    <g fill="none" stroke-linecap="round">
      <path stroke="#8cc2c3" opacity=".55" d="M-274 225h212m-98 12h152m29-17h97m-66 12h27m26-5h25m-13 23h25m127 3h95M-157 258h110m82 4h45m231-39h90"/>
      <path stroke="#ffd08a" opacity=".87" stroke-width="2" d="M246 217h34m-42 6h27m7 0h15m-29 7h24m-35 7h17m-6 9h9m-100-25h35m-19 6h10"/>
    </g>
  </g>`;
}

function artwork(c, mobile) {
  const stars = Array.from(
    { length: 36 },
    (_, i) =>
      `<circle cx="${(i * 197) % 521}" cy="${10 + ((i * 67) % 155)}" r="${i % 3 === 0 ? 1.55 : 0.85}" fill="#fff5cc" opacity="${[0.4, 0.75, 0.93][i % 3]}"/>`
  ).join('');
  return `<rect width="100%" height="100%" fill="#112939"/>
    <rect width="100%" height="${mobile ? 238 : 428}" fill="url(#sky)"/>
    ${stars}
    <g transform="translate(${mobile ? '260 69) scale(.68' : '7 143) scale(1'})">${landmark()}</g>
    <g transform="translate(${mobile ? '470 47' : '317 68'})">
      <circle r="57" fill="url(#halo)"/><circle r="22" fill="#ffe5ac"/>
    </g>
    <g transform="translate(${mobile ? '34 49' : '40 52'})" fill="#ffefcc">
      <text font-size="${mobile ? 20 : 17}" letter-spacing="2.5" font-weight="600" xml:space="preserve">${c.date}</text>
      <text y="${mobile ? 84 : 82}" font-family="Georgia,serif" font-size="${mobile ? 76 : 84}" letter-spacing="-3">19:00</text>
    </g>
    <g transform="translate(${mobile ? '134 102' : '68 247'}) scale(${mobile ? 0.69 : 0.9})">
      <g class="boat">${boat}</g>
    </g>`;
}

function panel(c, index, still) {
  const diff = index === 1;
  const heading = diff ? 'calendar.ts' : index === 0 ? c.local : 'premiere.ics';
  const names = index === 0 ? [c.poster, c.invite] : [c.london, c.ny];
  const values = index === 0 ? ['19:00', '20:00'] : ['19:00', '14:00'];
  const rows = [0, 1]
    .map((i) => {
      const alert = index === 0 && i === 1;
      const shade = alert || (diff && i === 0) ? '#9d442c' : '#13645b';
      return `<g transform="translate(0 ${i * 58})">
    <rect width="506" height="53" rx="10" fill="${alert || (diff && i === 0) ? '#fae7dc' : diff || index === 2 ? '#dceee5' : '#e8eceb'}"/>
    ${
      diff
        ? `<text x="17" y="35" font-family="ui-monospace,Consolas,monospace" font-size="23" fill="${shade}">${i ? '+' : '−'} const start = "20260710T<tspan font-weight="bold">${i ? '18' : '19'}</tspan>0000Z"</text>`
        : `<text x="18" y="35" font-size="24">${names[i]}</text>
     <text x="485" y="36" text-anchor="end" font-size="28" font-weight="650" fill="${shade}">${values[i]}</text>`
    }
    </g>`;
    })
    .join('');
  return `<g class="frame f${index}" opacity="${index === 0 ? 1 : 0}">
     <text x="34" y="55" font-size="23" font-weight="600" fill="#236556">${c.labels[index]}</text>
     <text x="541" y="55" text-anchor="end" font-size="19" fill="#51646b">${still ? c.title : `0${index + 1}&#x3000;${c.steps[index]}`}</text>
     <text x="34" y="111" font-size="33" font-weight="650" letter-spacing="-.65">${c.titles[index]}</text>
     <text x="34" y="155" font-size="20" fill="#526169">${heading}</text>
     <g transform="translate(34 170)">${rows}</g>
     <text x="34" y="325" font-size="21" fill="#3a4f54">${still ? c.fix : c.hints[index]}</text>
  </g>`;
}
const motion = `
  <style>
    @media (prefers-reduced-motion: no-preference) {
      .timer { animation: tick 5s linear infinite; }
      @keyframes tick { to { stroke-dashoffset: 0; } }
      .frame { animation: scene 15s linear infinite; }
      .f1 { animation-delay: -10s; }
      .f2 { animation-delay: -5s; }
      .boat { animation: float 4s ease-in-out infinite; transform-origin: 120px 145px; }
      @keyframes scene {
        0%,30% { opacity: 1; }
        32.6%,97.4% { opacity: 0; }
        100% { opacity: 1; }
      }
      @keyframes float {
        0%,100% { transform: translateY(1px) rotate(-2deg); }
        50% { transform: translateY(-5px) rotate(2deg); }
      }
    }
  </style>`;

// A browser may apply a different motion preference inside an embedded SVG.
// The README also selects a separate static image at the page level.
function render(language, mobile, still) {
  const c = copy[language];
  const width = mobile ? 600 : 1040;
  const height = mobile ? 610 : 428;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="title desc" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', Arial, sans-serif">
  <!-- Generated by docs/demo/premiere/render.mjs -->
  <title id="title">${c.title}</title><desc id="desc">${c.desc}</desc>${still ? '' : motion}
  <defs>
    <clipPath id="corners"><rect width="100%" height="100%" rx="24"/></clipPath>
    <linearGradient id="sky" x2="0" y2="1">
      <stop stop-color="#0d243d"/><stop offset=".56" stop-color="#216479"/>
      <stop offset="${mobile ? 0.87 : 0.82}" stop-color="#96bcac"/><stop offset="${mobile ? 0.88 : 0.83}" stop-color="#16435a"/>
      <stop offset="1" stop-color="#0d253b"/>
    </linearGradient>
    <radialGradient id="halo"><stop stop-color="#f5c68d" stop-opacity=".5"/><stop offset="1" stop-color="#f5c68d" stop-opacity="0"/></radialGradient>
  </defs>
  <g clip-path="url(#corners)">
    ${artwork(c, mobile)}
    <g transform="translate(${mobile ? '13 231' : '432 33'})" fill="#192f3c">
      <rect width="574" height="362" rx="20" fill="#fffaf1"/>
      <path stroke="#d7d9d3" d="M34 70H540"/>
      <path class="timer" stroke="#328878" stroke-width="2" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100" d="M34 70H540"/>
      ${(still ? [0] : [0, 1, 2]).map((i) => panel(c, i, still)).join('\n')}
    </g>
  </g>
</svg>
`;
}

for (const language of ['en', 'zh']) {
  for (const mobile of [false, true]) {
    for (const still of [false, true]) {
      const file = `docs/assets/oria-premiere-${language}${mobile ? '-mobile' : ''}${still ? '-still' : ''}.svg`;
      writeFileSync(new URL(file, root), render(language, mobile, still));
    }
  }
}
