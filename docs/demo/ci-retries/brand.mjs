// Oria's faceted island and its wake. Standalone SVG, no network or browser needed.
import { writeFileSync } from 'node:fs';
import { URL } from 'node:url';

function tide(depth) {
  const t = depth / 30;
  const y = 146 + 79 * t * t;
  const a = 212 - t * 104;
  const b = 19 + t * 191;
  return `M-20 ${a} C215 ${238 - 138 * t} 350 ${68 + 184 * t} 534 ${y - 12} S765 ${y + 5} 875 ${y} S1052 ${b} 1240 ${b + 64 * t}`;
}

function banner(compact) {
  const view = compact ? '302 0 760 220' : '0 0 1200 220';
  let seed = 923;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const stars = Array.from({ length: 105 }, () => {
    const x = Math.floor(random() * 1200),
      y = Math.floor(random() * 155);
    return `<circle cx="${x}" cy="${y}" r="${random() > 0.92 ? 1.4 : 0.7}" opacity="${(0.12 + random() * 0.54).toFixed(2)}"/>`;
  });
  const mesh = Array.from(
    { length: 31 },
    (_, i) => `<path d="${tide(i)}" opacity="${(0.66 - i * 0.012).toFixed(2)}"/>`
  );
  const glints = Array.from({ length: 40 }, (_, i) => {
    const y = 153 + i * 1.7,
      x = 877 + (random() - 0.5) * (95 + i * 2);
    return `<path d="M${Math.round(x)} ${y.toFixed(1)}h${Math.ceil(4 + random() * 32)}" opacity="${(random() * (1 - i / 42)).toFixed(2)}"/>`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${compact ? 760 : 1200}" height="220" viewBox="${view}">
  <title>Oria · 光屿</title>
  <style>
    @media (prefers-reduced-motion: no-preference) {
      .pulse { animation: sail 8s linear infinite }
      .reflection { animation: shine 4s ease-in-out infinite alternate }
      @keyframes sail { to { stroke-dashoffset:-1500 } }
      @keyframes shine { from { opacity:.48 } to { opacity:1 } }
    }
  </style>
  <defs>
    <radialGradient id="sky" cx="74%" cy="65%" r="70%">
      <stop stop-color="#377e81"/><stop offset=".29" stop-color="#143449"/><stop offset=".72" stop-color="#0a1929"/><stop offset="1" stop-color="#0a101c"/>
    </radialGradient>
    <linearGradient id="foam"><stop stop-color="#7497cc"/><stop offset=".29" stop-color="#425986"/><stop offset=".5" stop-color="#61c7d8"/><stop offset=".76" stop-color="#97f7de"/><stop offset="1" stop-color="#769fe0"/></linearGradient>
    <radialGradient id="glow"><stop stop-color="#fff6c3"/><stop offset=".16" stop-color="#ffd996" stop-opacity=".64"/><stop offset="1" stop-color="#ffdfb0" stop-opacity="0"/></radialGradient>
    <radialGradient id="shade"><stop stop-color="#08121f" stop-opacity=".9"/><stop offset="1" stop-color="#08121f" stop-opacity="0"/></radialGradient>
    <linearGradient id="edge"><stop stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#ffffff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
    <linearGradient id="rock" x2=".25" y2="1"><stop stop-color="#fffef7"/><stop offset=".65" stop-color="#ece1ce"/><stop offset="1" stop-color="#ad9a88"/></linearGradient>
    <linearGradient id="shadow" x2="1" y2=".2"><stop stop-color="#a69787"/><stop offset="1" stop-color="#514d4b"/></linearGradient>
    <linearGradient id="base" x2="0" y2="1"><stop stop-color="#ffebc2"/><stop offset="1" stop-color="#69665e"/></linearGradient>
  </defs>
  <rect x="-20" width="1240" height="220" fill="url(#sky)"/>
  <g fill="#a1e4fb">${stars.join('')}</g>
  <g fill="none" stroke="#9ce4ed" stroke-width=".8" opacity=".32">
    <circle cx="889" cy="148" r="117" stroke-dasharray="1 6"/>
    <path d="M807 148a82 82 0 0 1 164 0M889 13v13M752 148h274"/>
  </g>
  <g fill="none" stroke="url(#foam)" stroke-width=".9">
    ${mesh.join('\n    ')}
    <g class="pulse" stroke="#c2fff3" stroke-width="2" stroke-dasharray="1 36 28 1435" stroke-linecap="round">
      <path d="${tide(3)}" stroke-dashoffset="-600"/><path d="${tide(20)}" stroke-dashoffset="-162"/>
    </g>
  </g>
  <g class="reflection" fill="none" stroke="#ffe5a9" stroke-linecap="round">${glints.join('')}</g>
  <g transform="translate(889 148)">
    <ellipse rx="174" ry="50" fill="url(#glow)" opacity=".75"/>
    <path d="M-57 -24L-38 -79L-4 -105Q0 -108 4 -105L31 -88L54 -25L42 0H-43Z" fill="url(#rock)"/>
    <path d="M-1 -106L22 -37L-29 -13Z" fill="#fffef3"/>
    <path d="M-38 -79L-57 -24L-29 -13L-1 -106Z" fill="#fff" opacity=".29"/>
    <path d="M-57 -24L-29 -13L-21 0H-43Z" fill="#a5917b"/>
    <path d="M1 -106L31 -88L22 -37Z" fill="#d8cdbc"/>
    <path d="M31 -88L54 -25L22 -37Z" fill="url(#shadow)"/>
    <path d="M22 -37L54 -25L42 0H-21L-29 -13Z" fill="url(#base)"/>
    <path d="M-43 0H42L12 16L-8 21L-27 14Z" fill="#ffebcb" opacity=".3"/>
    <ellipse rx="115" ry="17" fill="url(#glow)"/>
    <path d="M-98 0H96" stroke="#ffe8ac" stroke-width="6" stroke-linecap="round"/>
    <path d="M-234 0H236" stroke="url(#edge)" stroke-width="2"/>
  </g>
  <ellipse cx="${compact ? 554 : 275}" cy="103" rx="330" ry="126" fill="url(#shade)"/>
  <g transform="translate(${compact ? 345 : 84} 144)" fill="#f5f3e9">
    <text font-family="Georgia, 'Times New Roman', serif" font-size="131" font-weight="bold" letter-spacing="-6" textLength="282" lengthAdjust="spacingAndGlyphs">Oria</text>
    <text x="315" y="-6" font-size="37" font-family="'Songti SC','Noto Serif CJK SC',serif" letter-spacing="7" fill="#fbe2b1">光屿</text>
  </g>
</svg>
`;
}

// A schematic of two independent worktrees. The join is a review, not an automatic merge.
function branches(lang, mobile) {
  const t = (cn, en) => (lang === 'zh' ? cn : en);
  const w = mobile ? 460 : 1100,
    h = mobile ? 366 : 242;
  const start = mobile ? 'M52 54V209' : 'M68 121H202';
  const tracks = mobile
    ? [
        'M52 54V116Q52 145 81 145H390Q420 145 420 175V280Q420 310 390 310H52',
        'M52 54V209Q52 238 81 238H390Q420 238 420 268V280Q420 310 390 310H52',
      ]
    : [
        'M202 121C273 121 250 63 337 63H682C788 63 738 121 847 121H1032',
        'M202 121C273 121 250 181 337 181H682C788 181 738 121 847 121H1032',
      ];
  const row = (x, y, name, desc, color, side = false) => `<g transform="translate(${x} ${y})">
    <circle r="12" fill="${color}" opacity=".14"/><circle r="5.8" fill="#101c2b" stroke="${color}" stroke-width="3"/>
    <g transform="translate(${mobile && side ? 27 : 23} 0)">
      <text y="-14" fill="${color}" font-size="${mobile ? 18 : 20}" font-family="ui-monospace,Menlo,Consolas,monospace">${name}</text>
      <text y="32" font-weight="580" font-size="${mobile ? 21 : 24}">${desc}</text>
    </g>
  </g>`;
  const colors = ['#83e4d1', '#92bdff'];
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" fill="#f4f5f8" font-family="-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Microsoft YaHei',Arial,sans-serif">
  <title>${t('两棵工作树，各自开发，集中审查', 'Two worktrees, one review')}</title>
  <defs>
    <pattern id="dots" width="20" height="20" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="1" fill="#879fca" opacity=".16"/></pattern>
    <linearGradient id="night" x2="1" y2=".65"><stop stop-color="#0c1626"/><stop offset=".62" stop-color="#152941"/><stop offset="1" stop-color="#0e2031"/></linearGradient>
  </defs>
  <style>@media (prefers-reduced-motion: no-preference) {
    .run { animation: flow 5s ease-in-out infinite }
    .later { animation-delay: .44s }
    @keyframes flow { 0%,12% {stroke-dashoffset:80;opacity:0} 25%,70% {opacity:1} 86%,100% {stroke-dashoffset:-990;opacity:0} }
  }</style>
  <rect width="100%" height="100%" rx="20" fill="url(#night)"/>
  <rect width="100%" height="100%" rx="20" fill="url(#dots)"/>
  <g fill="none" stroke-width="2" stroke-linecap="round">
    <path d="${start}" stroke="#8ca3bc" opacity=".8"/>
    ${tracks
      .map(
        (d, i) => `<path d="${d}" stroke="${colors[i]}" opacity=".62"/>
    <path class="run${i ? ' later' : ''}" d="${d}" stroke="${colors[i]}" stroke-width="4" pathLength="1000" stroke-dasharray="22 1070" opacity="0"/>`
      )
      .join('\n    ')}
  </g>
  ${row(...(mobile ? [52, 54] : [68, 121]), 'main', 'ReleaseKit', '#f5d99a', true)}
  ${row(...(mobile ? [94, 145] : [354, 63]), 'fix/ci-replay', t('修复构建汇总', 'Fix the CI report'), colors[0])}
  ${row(...(mobile ? [94, 238] : [354, 181]), 'test/late-events', t('补写乱序回归测试', 'Test late events'), colors[1])}
  ${row(...(mobile ? [52, 310] : [851, 121]), 'Git diff', t('由你审查', 'Your review'), '#f5d99a', true)}
</svg>
`;
}

// Use picture sources as well as CSS. Embedded SVGs can inherit different motion settings.
function writePair(name, svg) {
  const asset = (suffix) => new URL(`../../assets/oria-${name}${suffix}.svg`, import.meta.url);
  writeFileSync(asset(''), svg);
  writeFileSync(asset('-still'), svg.replace(/<style>[\s\S]*?<\/style>\n/, ''));
}
for (const mobile of [false, true]) {
  const suffix = mobile ? '-mobile' : '';
  writePair('island' + suffix, banner(mobile));
  for (const lang of ['zh', 'en']) writePair(`branches-${lang}${suffix}`, branches(lang, mobile));
}
