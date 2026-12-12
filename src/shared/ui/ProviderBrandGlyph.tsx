import { providerFamily } from '../lib/modelDiscoveryFilter';

const marks: Record<string, React.ReactNode> = {
  openai: Array.from({ length: 6 }, (_, index) => (
    <path
      key={index}
      transform={`rotate(${index * 60} 8 8)`}
      d="M8 2.35a3 3 0 0 1 4.35 2.68v2.11L8 9.65"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.12"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  )),
  anthropic: (
    <path d="M1.1 13 5.15 3h1.9l4.05 10H9.05l-.87-2.3H3.97L3.1 13Zm3.48-3.95h2.99L6.08 5.1ZM10.15 3h1.91l3.91 10h-2Z" />
  ),
  deepseek: (
    <path
      d="M1 7.05c1.74 1.02 2.3.8 3.24.43C5.58 5.46 8.66 5.11 11 6.67c1.56 1.07 2.4.53 3.56-.75.53 1.7-.03 3.1-1.8 3.57a5.3 5.3 0 0 1-2.75 2.95c-.26.5-1.01 1.14-2.18 1.44l.38-1.23c-2.97.34-5.76-.85-6.62-3.22L1 7.05Zm5.38 2.08a.61.61 0 1 0 0-1.22.61.61 0 0 0 0 1.22Z"
      fillRule="evenodd"
    />
  ),
  xiaomi: (
    <path
      d="M3.5 2.1h9a1.4 1.4 0 0 1 1.4 1.4v9a1.4 1.4 0 0 1-1.4 1.4h-9a1.4 1.4 0 0 1-1.4-1.4v-9a1.4 1.4 0 0 1 1.4-1.4ZM4 5v6h1.25V6.3h2.41c.64 0 1.02.34 1.02 1V11h1.25V7.2A2.13 2.13 0 0 0 7.7 5Zm2.32 2.18V11h1.22V7.18ZM11 5v6h1.25V5Z"
      fillRule="evenodd"
    />
  ),
  minimax: (
    <path
      d="M1 9h2.1l1.48-4.8L6.5 12l2.05-8 1.91 7.1 1.37-3.35H15"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  qwen: (
    <path
      d="m8 1.2 2.15 3.73 4.3.02-2.15 3.72 2.15 3.72-4.3.02L8 16.1l-2.15-3.69-4.3-.02L3.7 8.67 1.55 4.95l4.3-.02Zm0 4.6L6.4 8.67 8 11.4l1.6-2.73Z"
      fillRule="evenodd"
      transform="translate(.65 -.1) scale(.92)"
    />
  ),
  google: (
    <path d="M8 .7c.65 4.24 3.06 6.65 7.3 7.3-4.24.65-6.65 3.06-7.3 7.3C7.35 11.06 4.94 8.65.7 8 4.94 7.35 7.35 4.94 8 .7Z" />
  ),
};

export function ProviderBrandGlyph({
  provider,
  name = provider,
  className = '',
}: {
  provider: string;
  name?: string;
  className?: string;
}) {
  const family = providerFamily(provider) ?? providerFamily(name);
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`}
      data-provider-brand-glyph={family ?? 'custom'}
    >
      {family ? (
        marks[family]
      ) : (
        <>
          <rect x="1" y="1" width="14" height="14" rx="3" fill="none" stroke="currentColor" />
          <path
            d="m4 6 4-2 4 2v4l-4 2-4-2z"
            fill="none"
            stroke="currentColor"
            strokeLinejoin="round"
          />
          <path d="m4 6 4 2 4-2M8 8v4" fill="none" stroke="currentColor" />
        </>
      )}
    </svg>
  );
}
