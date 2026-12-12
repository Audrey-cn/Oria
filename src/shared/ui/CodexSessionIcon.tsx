import type { ImgHTMLAttributes } from 'react';
import { useTheme } from '@/shared/hooks/useTheme';
import { cn } from '@/shared/utils/cn';

// 镜像自 Codex v26.818.41509 · R1 算法逐字 / 主题 svg 值级资产
// bundle app-initial-DwVrCWuo.js：mRa（~6,890,161）确定性会话图标组件；
// vRa = 28 对主题 svg（13 文件对 new URL 加载 + 15 inline data:image/svg+xml 对），
// 以 hRa(seed) % 28 选取 dark/light 值（随主题切换），渲染 <img class="size-3.5 shrink-0">。
// seed 语义：Codex 为 conversationId；NC 落点 = agent profileId（提及菜单）/
// subagentId（后台代理行）；tab strip 无对应语义 → 不绑定（B4 简报缺口）。

const themeImages = import.meta.glob('/src/assets/codex-session-themes/*.svg', {
  eager: true,
  query: '?url',
  import: 'default',
}) as Record<string, string>;

function buildThemeRegistry(): { dark: string; light: string }[] {
  const pairIndex = new Map<number, Partial<{ dark: string; light: string }>>();
  for (const [path, url] of Object.entries(themeImages)) {
    const match = path.match(/codex-session-themes\/(\d+)-(dark|light)-/);
    if (!match) continue;
    const index = Number(match[1]);
    const pair = pairIndex.get(index) ?? {};
    pair[match[2] as 'dark' | 'light'] = url;
    pairIndex.set(index, pair);
  }
  return [...pairIndex.keys()]
    .sort((a, b) => a - b)
    .map((index) => {
      const pair = pairIndex.get(index)!;
      return { dark: pair.dark ?? '', light: pair.light ?? '' };
    });
}

const THEME_REGISTRY = buildThemeRegistry();

/** hRa 逐字（Codex bundle）：t = (t*31 + charCode) % 2147483647，再 % 注册表长度。 */
export function sessionThemeIndex(seed: string): number {
  let t = 0;
  for (let n = 0; n < seed.length; n += 1) t = (t * 31 + seed.charCodeAt(n)) % 2147483647;
  return t % THEME_REGISTRY.length;
}

interface CodexSessionIconProps extends ImgHTMLAttributes<HTMLImageElement> {
  seed: string;
}

export function CodexSessionIcon({ seed, className, ...rest }: CodexSessionIconProps) {
  const isDarkTheme = useTheme().resolved === 'dark';
  const theme = THEME_REGISTRY[sessionThemeIndex(seed)];
  const src = isDarkTheme ? theme.dark : theme.light;
  if (!src) return null;
  // Codex 槽位尺寸类（icon-2xs/xs/sm）由调用方覆盖；cn 为纯拼接，避免同出 base 与覆盖两个 size 类。
  const sizeClass =
    className && /\bsize-[\d.]+/.test(className) ? className : cn('size-3.5', className);
  return <img className={cn('shrink-0', sizeClass)} alt="" draggable={false} src={src} {...rest} />;
}
