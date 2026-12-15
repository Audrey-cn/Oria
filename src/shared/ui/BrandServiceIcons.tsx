import { Plug } from 'lucide-react';
import type { ReactNode } from 'react';
import { OriaLogo } from './OriaLogo';
import { channelBrandMarks, providerBrandMarks } from './ServiceVendorMarks';

interface BrandTile {
  art: ReactNode;
  background: string;
  scale: number;
  className: string;
}

function tile(background: string, scale: number, art: ReactNode, className = ''): BrandTile {
  return { art, background, scale, className };
}

const tiles = {
  github: tile(
    '#161b22',
    0.62,
    <g fill="#ffffff">
      <path d="M12 2C6.48 2 2 6.58 2 12.23c0 4.52 2.87 8.35 6.84 9.7.5.09.68-.22.68-.49 0-.24-.01-.88-.01-1.72-2.78.62-3.37-1.37-3.37-1.37-.45-1.18-1.11-1.49-1.11-1.49-.91-.64.07-.62.07-.62 1 .07 1.53 1.05 1.53 1.05.89 1.56 2.34 1.11 2.91.85.09-.66.35-1.11.63-1.37-2.22-.26-4.56-1.14-4.56-5.07 0-1.12.39-2.03 1.03-2.75-.1-.26-.45-1.3.1-2.71 0 0 .84-.27 2.75 1.05A9.38 9.38 0 0 1 12 6.84c.85 0 1.71.12 2.51.35 1.91-1.32 2.75-1.05 2.75-1.05.55 1.41.2 2.45.1 2.71.64.72 1.03 1.63 1.03 2.75 0 3.94-2.34 4.81-4.57 5.06.36.32.68.94.68 1.9 0 1.37-.01 2.48-.01 2.82 0 .27.18.59.69.49A10.24 10.24 0 0 0 22 12.23C22 6.58 17.52 2 12 2Z" />
    </g>
  ),
  'google-super': tile(
    '#ffffff',
    0.7,
    <>
      <rect x="2" y="2" width="9" height="9" rx="3" fill="#4285F4" />
      <rect x="13" y="2" width="9" height="9" rx="3" fill="#EA4335" />
      <rect x="2" y="13" width="9" height="9" rx="3" fill="#FBBC04" />
      <rect x="13" y="13" width="9" height="9" rx="3" fill="#34A853" />
    </>
  ),
  gmail: tile(
    '#ffffff',
    0.66,
    <>
      <path d="M3 7.5V18a1.5 1.5 0 0 0 1.5 1.5H7V11.2L3 7.5Z" fill="#4285F4" />
      <path d="M21 7.5V18a1.5 1.5 0 0 1-1.5 1.5H17V11.2l4-3.7Z" fill="#34A853" />
      <path d="M17 11.2V5.8l2.2-1.6A1.5 1.5 0 0 1 21 5.4v2.1l-4 3.7Z" fill="#FBBC04" />
      <path d="M7 11.2 12 15l5-3.8V5.8L12 9.6 7 5.8v5.4Z" fill="#EA4335" />
      <path d="M3 7.5V5.4a1.5 1.5 0 0 1 1.8-1.2L7 5.8v5.4L3 7.5Z" fill="#C5221F" />
    </>
  ),
  'google-drive': tile(
    '#ffffff',
    0.64,
    <>
      <path d="M8.5 3.5h7l6.5 11.2-3.5 6h-7L15 14.7 8.5 3.5Z" fill="#FBBC04" />
      <path d="M2 14.7 8.5 3.5l3.5 6-6.5 11.2-3.5-6Z" fill="#0F9D58" />
      <path d="M5.5 20.7 9 14.7h13l-3.5 6h-13Z" fill="#4285F4" />
    </>
  ),
  'google-calendar': tile(
    '#ffffff',
    0.68,
    <>
      <rect
        x="3"
        y="3"
        width="18"
        height="18"
        rx="3.5"
        fill="#ffffff"
        stroke="#4285F4"
        strokeWidth="2.2"
      />
      <path d="M16 21h2.5A2.5 2.5 0 0 0 21 18.5V16l-5 5Z" fill="#EA4335" />
      <path d="M3 16v2.5A2.5 2.5 0 0 0 5.5 21H16v-3H6v-2H3Z" fill="#34A853" />
      <path d="M18 3h.5A2.5 2.5 0 0 1 21 5.5V16h-3V3Z" fill="#FBBC04" />
      <path
        d="M7.8 9.4h3.8l-2 2.4h.7a1.65 1.65 0 0 1 0 3.3H7.8m6.1-4.6 1.5-1.1v5.7"
        stroke="#1A73E8"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  'google-docs': tile(
    '#1A73E8',
    0.58,
    <>
      <path
        d="M6 3h8l5 5v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z"
        fill="#ffffff"
        fillOpacity="0.95"
      />
      <path d="M14 3v5h5" fill="#A8C7FA" />
      <rect x="8" y="11" width="8" height="1.6" rx="0.8" fill="#1A73E8" />
      <rect x="8" y="14.2" width="8" height="1.6" rx="0.8" fill="#1A73E8" />
      <rect x="8" y="17.4" width="5.2" height="1.6" rx="0.8" fill="#1A73E8" />
    </>
  ),
  'google-sheets': tile(
    '#0F9D58',
    0.58,
    <>
      <rect x="4" y="4" width="16" height="16" rx="2" fill="#ffffff" fillOpacity="0.95" />
      <path d="M4 9.5h16M4 14.5h16M10.5 4v16" stroke="#0F9D58" strokeWidth="1.8" />
    </>
  ),
  notion: tile(
    '#191919',
    0.62,
    <>
      <path
        d="M4.5 5.2 15.6 4.4c.9-.07 1.2.2 1.8.65l2.5 1.8c.4.3.5.4.5.85v11.6c0 .8-.3 1.25-1.3 1.32l-11.8.7c-.75.05-1.12-.07-1.52-.57L3.8 18.2c-.43-.55-.6-.97-.6-1.52V6.35c0-.72.3-1.08 1.3-1.15Z"
        fill="#ffffff"
      />
      <path d="M8.8 9.4v7.6h1.7v-5l4.1 5.6h1.5V9.1h-1.6v4.6l-3.8-4.9-1.9.6Z" fill="#191919" />
    </>
  ),
  slack: tile(
    '#1E1624',
    0.64,
    <>
      <path d="M6.5 14.5a2 2 0 1 1-2-2h2v2Zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5Z" fill="#E01E5A" />
      <path d="M9.5 6.5a2 2 0 1 1 2-2v2h-2Zm0 1a2 2 0 1 1 0 4h-5a2 2 0 1 1 0-4h5Z" fill="#36C5F0" />
      <path
        d="M17.5 9.5a2 2 0 1 1 2 2h-2v-2Zm-1 0a2 2 0 1 1-4 0v-5a2 2 0 1 1 4 0v5Z"
        fill="#2EB67D"
      />
      <path
        d="M14.5 17.5a2 2 0 1 1-2 2v-2h2Zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5Z"
        fill="#ECB22E"
      />
    </>
  ),
  linear: tile(
    '#222326',
    0.62,
    <>
      <circle cx="12" cy="12" r="9.5" fill="#5E6AD2" />
      <path
        d="M4.2 14.2 9.8 19.8M3.3 10.7 13.3 20.7M5.1 7.6 16.4 18.9"
        stroke="#222326"
        strokeWidth="1.9"
        strokeLinecap="round"
      />
    </>
  ),
  chrome: tile(
    '#1E2229',
    0.66,
    <>
      <circle cx="12" cy="12" r="9.5" fill="#FBBC04" />
      <path
        d="M12 2.5A9.5 9.5 0 0 1 20.3 7.4H12A4.6 4.6 0 0 0 7.9 9.9L4.2 6.5A9.5 9.5 0 0 1 12 2.5Z"
        fill="#EA4335"
      />
      <path
        d="M4.2 6.5 7.9 9.9a4.6 4.6 0 0 0 3.7 6.7l-3.1 4.4A9.5 9.5 0 0 1 4.2 6.5Z"
        fill="#34A853"
      />
      <circle cx="12" cy="12" r="4.3" fill="#ffffff" />
      <circle cx="12" cy="12" r="3.1" fill="#4285F4" />
    </>
  ),
  outlook: tile(
    '#0078D4',
    0.62,
    <>
      <rect x="4" y="6" width="16" height="12" rx="2" fill="#ffffff" fillOpacity="0.92" />
      <path
        d="m4.5 7 7.5 5.5L19.5 7"
        stroke="#0078D4"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  'icloud-mail': tile(
    'linear-gradient(180deg, #38BDF8 0%, #2563EB 100%)',
    0.62,
    <>
      <rect x="3.5" y="6" width="17" height="12" rx="2.2" fill="#ffffff" />
      <path
        d="m4.5 7.2 7.5 5.6 7.5-5.6"
        stroke="#2563EB"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  feishu: tile(
    'linear-gradient(135deg, #00D6B9 0%, #3370FF 100%)',
    0.62,
    <>
      <path d="M4 7.5 18.5 4 12.5 12.5 4 7.5Z" fill="#ffffff" fillOpacity="0.96" />
      <path d="M12.5 12.5 20 14.5 8.5 20l4-7.5Z" fill="#ffffff" fillOpacity="0.78" />
    </>
  ),
  telegram: tile(
    'linear-gradient(180deg, #37AEE2 0%, #1E96C8 100%)',
    0.6,
    <>
      <path
        d="M20.5 4.8 3.6 11.4c-1.1.45-1.1 1.1-.2 1.38l4.3 1.35 1.65 5.15c.2.58.1.82.7.82.46 0 .66-.21.92-.46l2.2-2.14 4.58 3.38c.84.46 1.45.22 1.66-.78l3-14.15c.3-1.22-.47-1.78-1.3-1.15Z"
        fill="#ffffff"
      />
    </>
  ),
  obsidian: tile(
    'linear-gradient(135deg, #4C1D95 0%, #7C3AED 100%)',
    0.6,
    <>
      <path d="M14.5 3 6.5 9.2 9 20.5l7.5-3.2L19 9.5 14.5 3Z" fill="#C4B5FD" />
      <path d="M14.5 3 12 13l4.5 4.3L19 9.5 14.5 3Z" fill="#A78BFA" />
      <path d="M6.5 9.2 12 13l-3 7.5-2.5-11.3Z" fill="#6D28D9" />
    </>
  ),
  figma: tile(
    '#1E1E1E',
    0.56,
    <>
      <path d="M8.5 2h3.5v6.5H8.5a3.25 3.25 0 0 1 0-6.5Z" fill="#F24E1E" />
      <path d="M12 2h3.5a3.25 3.25 0 0 1 0 6.5H12V2Z" fill="#FF7262" />
      <path d="M8.5 8.5H12V15H8.5a3.25 3.25 0 0 1 0-6.5Z" fill="#A259FF" />
      <circle cx="15.25" cy="11.75" r="3.25" fill="#1ABCFE" />
      <path d="M8.5 15H12v3.25a3.25 3.25 0 1 1-3.5-3.25Z" fill="#0ACF83" />
    </>
  ),
  canva: tile(
    'linear-gradient(135deg, #00C4CC 0%, #7D2AE8 100%)',
    0.6,
    <>
      <path
        d="M16.5 15.2c-1.1 1.9-3.1 3.1-5.1 3.1-3.1 0-5.1-2.5-5.1-6.1 0-4.1 2.7-7.2 6.2-7.2 1.8 0 3.1.9 3.1 2.1 0 .9-.6 1.5-1.3 1.5-.8 0-1.1-.6-1.1-1.2 0-.4.2-.8.4-1-.4-.2-.9-.3-1.4-.3-2.2 0-3.8 2.3-3.8 5.8 0 2.7 1.3 4.5 3.4 4.5 1.5 0 2.9-.9 3.8-2.3l.9 1.1Z"
        fill="#ffffff"
      />
    </>
  ),
  supabase: tile(
    '#11181C',
    0.6,
    <>
      <path d="M13.5 21c-.5.6-1.5.25-1.5-.5v-7.5h7.6c.9 0 1.4 1 .85 1.7L13.5 21Z" fill="#3ECF8E" />
      <path
        d="M10.5 3c.5-.6 1.5-.25 1.5.5V11H4.4c-.9 0-1.4-1-.85-1.7L10.5 3Z"
        fill="#3ECF8E"
        fillOpacity="0.72"
      />
    </>
  ),
  cloudflare: tile(
    '#1F1610',
    0.68,
    <>
      <path
        d="M16.8 16.5H6.5a3.5 3.5 0 0 1-.4-6.97A5.2 5.2 0 0 1 16.1 8.5a3.8 3.8 0 0 1 .7 8Z"
        fill="#F38020"
      />
      <path d="M17.5 16.5h2.2a2.3 2.3 0 0 0 .2-4.58 3 3 0 0 0-2.9-1.92" fill="#FAAE40" />
    </>
  ),
  vercel: tile(
    '#0A0A0A',
    0.56,
    <g fill="#ffffff">
      <path d="M12 4 21.5 20h-19L12 4Z" />
    </g>,
    'border border-white/15'
  ),
  postgresql: tile(
    '#1E3A5F',
    0.62,
    <>
      <path
        d="M12 4.5c-4.2 0-7 2.5-7 6.2 0 2.7 1.4 4.8 3.5 5.6v3.2l2.3-1.5c.4.07.8.1 1.2.1 4.2 0 7-2.5 7-6.2 0-3.7-2.8-7.4-7-7.4Z"
        stroke="#93C5FD"
        strokeWidth="1.8"
        fill="#336791"
      />
      <circle cx="9.8" cy="10" r="1.1" fill="#ffffff" />
      <path
        d="M14.5 12.5c1.5.5 2.5 2 2.5 4.2"
        stroke="#ffffff"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
    </>
  ),
  stripe: tile(
    '#635BFF',
    0.56,
    <>
      <path
        d="M11.1 9.5c0-.7.6-1 1.6-1 1.4 0 3.2.4 4.6 1.2V5.8c-1.5-.6-3-.9-4.6-.9-3.8 0-6.3 2-6.3 5.2 0 5.1 7 4.3 7 6.5 0 .8-.7 1.1-1.7 1.1-1.5 0-3.5-.6-5-1.5v4c1.7.7 3.4 1.1 5 1.1 3.9 0 6.6-1.9 6.6-5.2 0-5.5-7.2-4.5-7.2-6.6Z"
        fill="#ffffff"
      />
    </>
  ),
  sentry: tile(
    '#2B193D',
    0.62,
    <>
      <path
        d="M12.9 4.5a1.1 1.1 0 0 0-1.8 0L4.2 16.4a1.1 1.1 0 0 0 .95 1.65h2.5a7.2 7.2 0 0 1 6.7-7.1v-2a9.2 9.2 0 0 0-8.7 9.1h13.2a1.1 1.1 0 0 0 .95-1.65L12.9 4.5Z"
        fill="#ffffff"
      />
    </>
  ),
  'rpe-harness': tile(
    'linear-gradient(135deg, #6366F1 0%, #8B5CF6 55%, #EC4899 100%)',
    0.62,
    <>
      <path
        d="M12 2.5 20 7.2v9.6L12 21.5 4 16.8V7.2L12 2.5Z"
        stroke="#ffffff"
        strokeWidth="1.9"
        strokeLinejoin="round"
      />
      <path
        d="M12 2.5v19M4 7.2l8 4.8 8-4.8"
        stroke="#ffffff"
        strokeWidth="1.5"
        strokeOpacity="0.85"
      />
      <circle cx="12" cy="12" r="2.2" fill="#ffffff" />
    </>
  ),
  'cua-driver': tile(
    'linear-gradient(135deg, #06B6D4 0%, #2563EB 100%)',
    0.62,
    <>
      <rect x="3" y="4.5" width="18" height="12.5" rx="2.2" stroke="#ffffff" strokeWidth="1.8" />
      <path d="m11.5 10 5.5 2.5-2.3.8-.8 2.3-2.4-5.6Z" fill="#ffffff" />
      <path d="M8.5 20h7" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
  superpowers: tile(
    'linear-gradient(135deg, #F59E0B 0%, #EF4444 100%)',
    0.6,
    <>
      <path d="M13.2 2.5 5 13.5h6.2L10.3 21.5 19 10.5h-6.2l.4-8Z" fill="#ffffff" />
    </>
  ),
  context7: tile(
    'linear-gradient(135deg, #10B981 0%, #0D9488 100%)',
    0.6,
    <>
      <path d="M12 4 4 8l8 4 8-4-8-4Z" fill="#ffffff" />
      <path
        d="m4 12 8 4 8-4M4 16l8 4 8-4"
        stroke="#ffffff"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  'proto-design': tile(
    'linear-gradient(135deg, #EC4899 0%, #8B5CF6 100%)',
    0.6,
    <>
      <rect x="4" y="4" width="7" height="7" rx="1.6" fill="#ffffff" />
      <rect x="13" y="4" width="7" height="7" rx="1.6" fill="#ffffff" fillOpacity="0.65" />
      <rect x="4" y="13" width="16" height="7" rx="1.6" fill="#ffffff" fillOpacity="0.85" />
    </>
  ),
  'brainstorm-review': tile(
    'linear-gradient(135deg, #3B82F6 0%, #6366F1 100%)',
    0.6,
    <>
      <path d="M12 3.5a6.2 6.2 0 0 0-3.5 11.3V17h7v-2.2A6.2 6.2 0 0 0 12 3.5Z" fill="#ffffff" />
      <path d="M9.5 19.5h5" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
    </>
  ),
};

const brandMarks = {
  x: (
    <path
      fill="currentColor"
      d="M14.234 10.162 22.977 0h-2.072l-7.591 8.824L7.251 0H.258l9.168 13.343L.258 24H2.33l8.016-9.318L16.749 24h6.993zm-2.837 3.299-.929-1.329L3.076 1.56h3.182l5.965 8.532.929 1.329 7.754 11.09h-3.182z"
    />
  ),
  // Blender path from Simple Icons v16.40.0.
  'adobe-express': (
    <>
      <rect width="24" height="24" rx="5" fill="#e92747" />
      <path fill="none" stroke="#fff" strokeWidth="2.5" d="M5 18 12 5 19 18h-6l-2-4" />
    </>
  ),
  blender: (
    <>
      <path
        fill="#E87D0D"
        d="M12.51 13.214c.046-.8.438-1.506 1.03-2.006a3.424 3.424 0 0 1 2.212-.79c.85 0 1.631.3 2.211.79.592.5.983 1.206 1.028 2.005.045.823-.285 1.586-.865 2.153a3.389 3.389 0 0 1-2.374.938 3.393 3.393 0 0 1-2.376-.938c-.58-.567-.91-1.33-.865-2.152M7.35 14.831c.006.314.106.922.256 1.398a7.372 7.372 0 0 0 1.593 2.757 8.227 8.227 0 0 0 2.787 2.001 8.947 8.947 0 0 0 3.66.76 8.964 8.964 0 0 0 3.657-.772 8.285 8.285 0 0 0 2.785-2.01 7.428 7.428 0 0 0 1.592-2.762 6.964 6.964 0 0 0 .25-3.074 7.123 7.123 0 0 0-1.016-2.779 7.764 7.764 0 0 0-1.852-2.043h.002L13.566 2.55l-.02-.015c-.492-.378-1.319-.376-1.86.002-.547.382-.609 1.015-.123 1.415l-.001.001 3.126 2.543-9.53.01h-.013c-.788.001-1.545.518-1.695 1.172-.154.665.38 1.217 1.2 1.22V8.9l4.83-.01-8.62 6.617-.034.025c-.813.622-1.075 1.658-.563 2.313.52.667 1.625.668 2.447.004L7.414 14s-.069.52-.063.831zm12.09 1.741c-.97.988-2.326 1.548-3.795 1.55-1.47.004-2.827-.552-3.797-1.538a4.51 4.51 0 0 1-1.036-1.622 4.282 4.282 0 0 1 .282-3.519 4.702 4.702 0 0 1 1.153-1.371c.942-.768 2.141-1.183 3.396-1.185 1.256-.002 2.455.41 3.398 1.175.48.391.87.854 1.152 1.367a4.28 4.28 0 0 1 .522 1.706 4.236 4.236 0 0 1-.239 1.811 4.54 4.54 0 0 1-1.035 1.626"
      />
    </>
  ),

  ...providerBrandMarks,
  ...channelBrandMarks,
  'oria-core': <OriaLogo width={24} height={24} />,
  ponytail: (
    <>
      <path
        d="M4 9.8C4 5.5 7.5 2.5 12.1 2.5c4.9 0 7.9 2.8 7.9 6.4 0 3.7-2.7 6.3-6.7 6.5l-2.9.1-.7-3.2 3.2-.1c2.2-.1 3.6-1.2 3.6-3.1 0-2-1.7-3.3-4.5-3.3-2.9 0-4.6 1.5-4.6 3.7 0 1.2.6 2.2 1.5 2.8l-1.8 2.7A6.1 6.1 0 0 1 4 9.8Z"
        fill="#9A69EE"
      />
      <path
        d="M8.4 10.7c2.4 1.1 3.1 3.1 2.1 5.5-.7 1.8-1.9 3.5-.5 5.3-3.6-.7-4.7-3.2-3.4-6.2.7-1.6 1.6-2.7 1.8-4.6Z"
        fill="#CF6B92"
      />
    </>
  ),
  'playwright-browser': (
    <>
      <path
        fill="#E05049"
        fillRule="evenodd"
        d="M2 7.7a17.6 17.6 0 0 0 8.8-2.8c.6-.4 1.1-.2 1.3.4 2 5.4 1.5 11.7-2.5 12.9-4.4 1.3-7.5-4-8.5-9.3-.1-.7.2-1.1.9-1.2Zm1.6 2.8c1.2 1 2.6.7 3.4-.9l-3.4.9Zm5-.8c1.2 1 2.6.7 3.3-.9l-3.3.9Zm-2.1 6 4.3-1.2c-1.2-1.4-3.5-.9-4.3 1.2Z"
      />
      <path
        fill="#2DA94F"
        fillRule="evenodd"
        d="M12 5a19.3 19.3 0 0 0 10 3.1c.7 0 1 .5.9 1.2-1 6-4.4 12.4-9.5 10.8-5-1.6-4.4-8.6-2.7-14.6.2-.6.8-.8 1.3-.5Zm-.4 5.3 3.6 1c-.5-1.7-2.3-2.2-3.6-1Zm5.7 1.6 3.6 1c-.5-1.7-2.3-2.2-3.6-1Zm-5.1 2.6c.4 2.9 3.6 4 5.7 1.6l-5.7-1.6Z"
      />
    </>
  ),
  visualize: (
    <>
      <path d="M3 18.4 12 3l9 15.4L12 22 3 18.4Z" fill="#407DD4" />
      <path d="M12 3v19l9-3.6L12 3Z" fill="#7C6EE8" />
      <path
        d="m5.5 16.9 4.1-3.1 3 2.1 4.4-4"
        stroke="#fff"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  excalidraw: (
    <>
      <path
        d="M11.8 2.8c2.3 1.9 6.5 5.8 8.9 8.3.5.5.5 1.1 0 1.6-2.7 2.8-5.8 5.7-8.7 8.3-.5.5-1.1.5-1.6 0-2.6-2.4-5.6-5.4-8-8.3-.4-.5-.4-1 0-1.5 2.6-3 5.7-5.7 8.2-8.4.4-.4.8-.4 1.2 0Z"
        fill="#6962DD"
      />
      <path
        d="m7.4 15.9 1-3.1 5.5-5.4c.4-.4 1-.4 1.4 0l1.3 1.2c.4.4.4 1 0 1.4l-5.5 5.5-3.7.4Zm5.1-7 2.5 2.4"
        stroke="#fff"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </>
  ),
  'github-code-review': (
    <g stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <path d="M6 7v10M18 7v2a5 5 0 0 1-5 5H6" />
      <circle cx="6" cy="5" r="2" />
      <circle cx="6" cy="19" r="2" />
      <circle cx="18" cy="5" r="2" />
      <path d="m13 18 2.1 2.1L20 15.2" stroke="#2EA664" strokeLinejoin="round" />
    </g>
  ),
  'skills-collection': (
    <>
      <path
        d="m3 10 1.4 8.6a2 2 0 0 0 2.3 1.6l9.1-1.5"
        stroke="#8770DC"
        strokeWidth="1.8"
        strokeLinecap="round"
      />
      <rect x="6.5" y="4.3" width="14.5" height="13" rx="2.4" fill="#8264DB" />
      <path
        d="M13.8 6.5c.6 2.4 1.8 3.6 4.2 4.3-2.4.6-3.6 1.8-4.2 4.2-.7-2.4-1.9-3.6-4.3-4.2 2.4-.7 3.6-1.9 4.3-4.3Z"
        fill="#fff"
      />
    </>
  ),
  browser: (
    <>
      <rect x="2.5" y="4" width="19" height="16" rx="3" stroke="#577FD3" strokeWidth="1.8" />
      <path d="M3 8.3h18" stroke="#577FD3" strokeWidth="1.6" />
      <circle cx="5.7" cy="6.2" r=".7" fill="#577FD3" />
      <circle cx="8" cy="6.2" r=".7" fill="#577FD3" />
      <path d="m15.9 10.6-2.2 5.5-5.6 2.1 2.2-5.4 5.6-2.2Z" fill="#8475E8" />
      <circle cx="12" cy="14.4" r=".8" fill="#fff" />
    </>
  ),
  filesystem: (
    <>
      <path
        d="M2.5 6.4a2 2 0 0 1 2-2h4.7l2.2 2.7h8.1a2 2 0 0 1 2 2v8.5a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V6.4Z"
        fill="#B97927"
      />
      <path
        d="M2.5 11a2 2 0 0 1 2-2h15a2 2 0 0 1 2 2v6.6a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V11Z"
        fill="#E3A23F"
      />
      <path d="M6.8 14.5h4.5" stroke="#603B19" strokeWidth="1.5" strokeLinecap="round" />
    </>
  ),
  wecom: (
    <>
      <path
        d="M12.5 18.4c-1 .4-2.1.5-3.2.5l-5 2.2 1-3.6C3.2 16 2 13.8 2 11.2 2 6.6 6.3 3 11.8 3c5.5 0 9.8 3.6 9.8 8.2 0 1.7-.6 3.2-1.7 4.4"
        stroke="#3479E5"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="7.9" cy="10.6" r="1" fill="#3479E5" />
      <circle cx="13.9" cy="10.6" r="1" fill="#3479E5" />
      <circle cx="16.3" cy="17.8" r="2" fill="#0EA680" />
      <circle cx="20.6" cy="19.8" r="1.6" fill="#E8962C" />
    </>
  ),
  email: (
    <g stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2.5" y="5" width="19" height="14" rx="3" />
      <path d="m3.5 7 7.2 5.9a2 2 0 0 0 2.6 0L20.5 7" />
    </g>
  ),
};

export type BrandIconKey = keyof typeof tiles | keyof typeof brandMarks;

const aliases = {
  'X (Twitter)': 'x',
  adobeexpress: 'adobe-express',
  oria: 'oria-core',
  光屿: 'oria-core',
  playwright: 'playwright-browser',
  'playwright-mcp': 'playwright-browser',
  'chrome-devtools': 'chrome',
  'chrome-devtools-mcp': 'chrome',
  'google-chrome': 'chrome',
  'in-app-browser': 'browser',
  'claude-code-skills': 'skills-collection',
  'github-mcp': 'github',
  'github-mcp-server': 'github',
  'linear-mcp': 'linear',
  'notion-mcp': 'notion',
  'notion-mcp-server': 'notion',
  'mcp-filesystem': 'filesystem',
  'server-filesystem': 'filesystem',
  '@modelcontextprotocol/server-filesystem': 'filesystem',
  postgres: 'postgresql',
  'microsoft-outlook': 'outlook',
  飞书: 'feishu',
  lark: 'feishu',
  '飞书 / Feishu': 'feishu',
  'Feishu / Lark': 'feishu',
  'slack-bot': 'slack',
  'telegram-bot': 'telegram',
  wechat: 'weixin',
  微信: 'weixin',
  'Weixin / WeChat (Personal)': 'weixin',
  wechatwork: 'wecom',
  企业微信: 'wecom',
  'wecom-callback': 'wecom',
  'WeCom (group bot)': 'wecom',
  'WeCom (app)': 'wecom',
  钉钉: 'dingtalk',
  'whatsapp-cloud': 'whatsapp',
  'WhatsApp Business': 'whatsapp',
  mail: 'email',
  qq: 'qqbot',
  'Tencent QQ': 'qqbot',
  'Microsoft Teams': 'teams',
  'MS Teams': 'teams',
  chatgpt: 'openai',
  'OpenAI API': 'openai',
  'OpenAI Codex': 'openai',
  codex: 'openai',
  'ChatGPT or Codex Subscription': 'openai',
  'OpenAI (ChatGPT)': 'openai',
  'ChatGPT (OAuth)': 'openai',
  claude: 'anthropic',
  'Anthropic (Claude)': 'anthropic',
  'Claude Code': 'anthropic',
  google: 'gemini',
  'Google Gemini': 'gemini',
  'Google AI Studio': 'gemini',
  'Google Vertex AI': 'gemini',
  vertex: 'gemini',
  'Gemini (Google AI Studio)': 'gemini',
  'deepseek-chat': 'deepseek',
  xiaomi: 'mimo',
  'Xiaomi MiMo': 'mimo',
  '小米 MiMo': 'mimo',
  'Xiaomi MiMo (Token Plan)': 'mimo',
  dashscope: 'qwen',
  alibaba: 'qwen',
  'Alibaba (Qwen)': 'qwen',
  'Alibaba Cloud': 'qwen',
  aliyun: 'qwen',
  'qwen-dashscope': 'qwen',
  'Alibaba Cloud DashScope': 'qwen',
  'Alibaba Cloud DashScope (China)': 'qwen',
  'alibaba-cn': 'qwen',
  'alibaba-coding-plan': 'qwen',
  'alibaba-coding-plan-cn': 'qwen',
  'alibaba-token-plan': 'qwen',
  'alibaba-token-plan-cn': 'qwen',
  'qwen-portal': 'qwen',
  'ollama-openai': 'ollama',
  'ollama-cloud': 'ollama',
  'Ollama (OpenAI mode)': 'ollama',
  kimi: 'moonshot',
  'Kimi Code': 'moonshot',
  'kimi-coding': 'moonshot',
  'kimi-coding-cn': 'moonshot',
  'kimi-for-coding': 'moonshot',
  'Moonshot (Kimi)': 'moonshot',
  'moonshot-cn': 'moonshot',
  'Moonshot AI': 'moonshot',
  glm: 'zhipu',
  zai: 'zhipu',
  'Zhipu (GLM)': 'zhipu',
  'Z.AI (GLM)': 'zhipu',
  'Zhipu AI': 'zhipu',
  grok: 'xai',
  'xAI (Grok)': 'xai',
  'xai-oauth': 'xai',
  'grok-oauth': 'xai',
  'xAI Grok OAuth (SuperGrok / Premium+)': 'xai',
  'Mistral AI': 'mistral',
  doubao: 'volcengine',
  火山引擎: 'volcengine',
  'Volcengine (Doubao)': 'volcengine',
  'Volcengine Ark': 'volcengine',
  'Together AI': 'together',
  'Fireworks AI': 'fireworks',
  'MiniMax (OAuth)': 'minimax',
  'minimax-cn': 'minimax',
} satisfies Record<string, BrandIconKey>;

function normalizeBrandName(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

const brandIconKeys = new Map<string, BrandIconKey>();
for (const key of Object.keys({ ...tiles, ...brandMarks }) as BrandIconKey[]) {
  brandIconKeys.set(normalizeBrandName(key), key);
}
for (const [alias, key] of Object.entries(aliases)) {
  brandIconKeys.set(normalizeBrandName(alias), key);
}

/** Resolves a service ID or display name without matching arbitrary substrings. */
export function resolveBrandIconKey(nameOrId: string): BrandIconKey | undefined {
  return brandIconKeys.get(normalizeBrandName(nameOrId));
}

interface BrandIconProps {
  id: string;
  name?: string;
  size?: number;
  className?: string;
  fallback?: ReactNode;
}

export function ConnectorBrandIcon({
  id,
  name,
  size = 36,
  className = '',
  fallback = (
    <Plug size={size} className={`shrink-0 text-text-400 ${className}`} aria-hidden="true" />
  ),
}: BrandIconProps): ReactNode {
  const key = resolveBrandIconKey(id) ?? (name ? resolveBrandIconKey(name) : undefined);
  if (!key) return fallback;

  const badge = Object.hasOwn(tiles, key) ? tiles[key as keyof typeof tiles] : undefined;
  const art = badge ? badge.art : brandMarks[key as keyof typeof brandMarks];
  const glyphSize = badge && size > 24 ? Math.round(size * badge.scale) : size;
  const glyph = (
    <svg
      aria-hidden="true"
      data-brand-icon={key}
      focusable="false"
      width={glyphSize}
      height={glyphSize}
      viewBox="0 0 24 24"
      fill="none"
      className={badge ? undefined : `shrink-0 text-text-100 ${className}`}
    >
      {art}
    </svg>
  );

  return badge ? (
    <span
      aria-hidden="true"
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${badge.className} ${className}`}
      style={{
        width: size,
        height: size,
        borderRadius: Math.round(size * 0.24),
        background: badge.background,
      }}
    >
      {glyph}
    </span>
  ) : (
    glyph
  );
}
