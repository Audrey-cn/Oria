/** @type {import('tailwindcss').Config} */
import tailwindcssAnimate from 'tailwindcss-animate';

export default {
  content: ['./src/**/*.{js,ts,jsx,tsx}'],
  darkMode: [
    'variant',
    ['@media (prefers-color-scheme: dark) { [data-mode="auto"] & }', '[data-mode="dark"] &'],
  ],
  theme: {
    extend: {
      colors: {
        bg: {
          100: 'hsl(var(--z0))',
          200: 'hsl(var(--z1))',
          300: 'hsl(var(--z2))',
          400: 'hsl(var(--z3))',
          500: 'hsl(var(--z4))',
          600: 'hsl(var(--z5))',
          700: 'hsl(var(--z6))',
        },
        text: {
          100: 'hsl(var(--t9))',
          200: 'hsl(var(--t8))',
          300: 'hsl(var(--t7))',
          400: 'hsl(var(--t6))',
          500: 'hsl(var(--t5))',
          muted: 'hsl(var(--t5))',
        },
        accent: {
          DEFAULT: 'hsl(var(--accent))',
          hover: 'hsl(var(--accent-hover))',
          brand: 'hsl(var(--accent-brand))',
          fg: 'hsl(var(--accent-fg))',
        },
        app: 'hsl(var(--app-bg))',
        panel: {
          DEFAULT: 'hsl(var(--panel-bg))',
          elevated: 'hsl(var(--panel-bg-elevated))',
          surface: 'hsl(var(--surface))',
        },
        control: {
          DEFAULT: 'hsl(var(--control-bg))',
          hover: 'hsl(var(--control-bg-hover))',
          active: 'hsl(var(--control-bg-active))',
        },
        /* B2：列表选中 5% white（Codex rowActive），与 button-secondary active 12%
           分离（--control-bg-active 保持 12% 按钮语义）。 */
        'list-active': 'hsl(var(--list-active))',
        surface: 'hsl(var(--surface))',
        'summary-panel': 'hsl(var(--surface-summary-panel))',
        border: {
          DEFAULT: 'hsl(var(--border))',
          /* 对齐 Codex --color-border（dark = #ffffff14）：右栏分割线三层机制的
             真实边框 token（契约 2026-08-24-right-sidebar-contract.md §2.3/§4）。
             --border-default 在 light/dark 均定义为 foreground 7.8%。 */
          default: 'var(--border-default)',
          subtle: 'hsl(var(--border-subtle))',
          strong: 'hsl(var(--border-strong))',
          /* B8 顶行 ① 0.5px 发丝线：Codex MainContentFrame 用
             var(--color-border-strong)（light 12% fg / dark 16% white）。
             NC --border-strong 暗色值 0.38 是 focus 语义、不可复用 → 独立 token。 */
          hairline: 'hsl(var(--border-hairline))',
        },
        user: 'hsl(var(--accent-brand))',
        error: 'hsl(var(--danger))',
        danger: 'hsl(var(--danger))',
        success: 'hsl(var(--success))',
        warning: 'hsl(var(--warning))',
        skill: 'hsl(var(--skill))',
        status: {
          success: 'hsl(var(--success))',
          warning: 'hsl(var(--warning))',
          error: 'hsl(var(--danger))',
        },
        'accent-primary': 'hsl(var(--accent))',
        'accent-secondary': 'hsl(var(--accent-brand))',
        'text-primary': 'hsl(var(--t9))',
        'text-secondary': 'hsl(var(--t7))',
        'text-muted': 'hsl(var(--t5))',
        primary: {
          DEFAULT: 'hsl(var(--z0))',
          secondary: 'hsl(var(--z1))',
          tertiary: 'hsl(var(--z2))',
          hover: 'hsl(var(--z2))',
        },
      },
      /* Codex --height-toolbar = 46px（契约 b2 §3）：标签条/线程头共用工具条高，
         替换散落字面量 h-[46px] / pt-[46px]。 */
      height: {
        toolbar: 'var(--height-toolbar)',
      },
      padding: {
        toolbar: 'var(--height-toolbar)',
      },
      borderRadius: {
        xs: '4px',
        sm: '6px',
        DEFAULT: '8px',
        md: '8px',
        lg: '10px',
        /* Codex 圆角标尺（契约 §2.3）：xl 12 / 2xl 16 / 3xl 20 / 4xl 24。
           原 xl 14 / 2xl 18 为 tailwind 默认值，未对齐。 */
        xl: '12px',
        '2xl': '16px',
        '3xl': '20px',
        '4xl': '24px',
      },
      fontSize: {
        prose: ['var(--markdown-font-size)', { lineHeight: 'var(--markdown-line-height)' }],
        xs: ['11px', { lineHeight: '16px' }],
        sm: ['12px', { lineHeight: '18px' }],
        base: ['14px', { lineHeight: '21px' }],
        lg: ['16px', { lineHeight: '24px' }],
        xl: ['20px', { lineHeight: '28px' }],
        '2xl': ['24px', { lineHeight: '32px' }],
      },
      boxShadow: {
        control: 'var(--shadow-control)',
        popover: 'var(--shadow-popover)',
        'summary-panel': 'var(--shadow-summary-panel)',
        modal: 'var(--shadow-modal)',
        workspace: 'var(--shadow-workspace)',
        menu: 'var(--shadow-menu)',
      },
      zIndex: {
        'shell-base': '7',
        'preview-effect': '9',
        panel: '10',
        'resize-shield': '15',
        overlay: '20',
        floating: '30',
        sticky: '40',
        'header-controls': '45',
        popover: '50',
        command: '60',
        'resize-handle': '60',
        menu: '70',
        toast: '75',
        submenu: '80',
        /* Title tooltips replace native title="" globally, so they must stack
           above every modal/popover layer (Bots modal 1000, Popover 9998). */
        tooltip: '10050',
        'top-layer': '200',
        modal: '300',
      },
      keyframes: {
        'zoom-in-95': {
          from: { opacity: '0', transform: 'scale(0.95)' },
          to: { opacity: '1', transform: 'scale(1)' },
        },
        'slide-in-from-right-2': {
          from: { opacity: '0', transform: 'translateX(0.5rem)' },
          to: { opacity: '1', transform: 'translateX(0)' },
        },
        'slide-in-right': {
          from: { opacity: '0', transform: 'translateX(8px)' },
          to: { opacity: '1', transform: 'translateX(0)' },
        },
      },
      animation: {
        'fade-in': 'fade-in 200ms ease-out',
        'zoom-in-95': 'zoom-in-95 200ms ease-out',
        'slide-in-from-right-2': 'slide-in-from-right-2 200ms ease-out',
        'slide-in-right': 'slide-in-right 200ms ease-out',
      },
    },
  },
  plugins: [tailwindcssAnimate],
};
