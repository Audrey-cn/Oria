// Only bundled metadata can supply the destination of a credential dashboard link.
export interface SecretProvider {
  name: string;
  dashboard: `https://${string}`;
  prefixes?: readonly string[];
}

const google: SecretProvider = {
  name: 'Google AI Studio',
  dashboard: 'https://aistudio.google.com/app/apikey',
  prefixes: ['AIza', 'AQ.'],
};
const brave: SecretProvider = {
  name: 'Brave Search',
  dashboard: 'https://api-dashboard.search.brave.com/app/keys',
};
const providers: Readonly<Record<string, SecretProvider>> = {
  OPENAI_API_KEY: {
    name: 'OpenAI',
    dashboard: 'https://platform.openai.com/api-keys',
    prefixes: ['sk-'],
  },
  ANTHROPIC_API_KEY: {
    name: 'Anthropic',
    dashboard: 'https://console.anthropic.com/settings/keys',
    prefixes: ['sk-ant-'],
  },
  GITHUB_TOKEN: {
    name: 'GitHub',
    dashboard: 'https://github.com/settings/tokens',
    prefixes: ['ghp_', 'github_pat_', 'gho_', 'ghu_', 'ghs_', 'ghr_'],
  },
  STRIPE_SECRET_KEY: {
    name: 'Stripe',
    dashboard: 'https://dashboard.stripe.com/apikeys',
    prefixes: ['sk_live_', 'sk_test_', 'rk_live_', 'rk_test_'],
  },
  BRAVE_API_KEY: brave,
  BRAVE_SEARCH_API_KEY: brave,
  TAVILY_API_KEY: { name: 'Tavily', dashboard: 'https://app.tavily.com/home', prefixes: ['tvly-'] },
  NOTION_API_KEY: {
    name: 'Notion',
    dashboard: 'https://www.notion.so/my-integrations',
    prefixes: ['ntn_', 'secret_'],
  },
  FIRECRAWL_API_KEY: {
    name: 'Firecrawl',
    dashboard: 'https://www.firecrawl.dev/app/api-keys',
    prefixes: ['fc-'],
  },
  ELEVENLABS_API_KEY: {
    name: 'ElevenLabs',
    dashboard: 'https://elevenlabs.io/app/settings/api-keys',
  },
  CLOUDFLARE_API_TOKEN: {
    name: 'Cloudflare',
    dashboard: 'https://dash.cloudflare.com/profile/api-tokens',
  },
  SUPABASE_SERVICE_ROLE_KEY: {
    name: 'Supabase',
    dashboard: 'https://supabase.com/dashboard/projects',
    prefixes: ['eyJ', 'sb_secret_'],
  },
  TELEGRAM_BOT_TOKEN: { name: 'Telegram', dashboard: 'https://t.me/BotFather' },
  SLACK_BOT_TOKEN: {
    name: 'Slack',
    dashboard: 'https://api.slack.com/apps',
    prefixes: ['xoxb-', 'xoxe.xoxb-'],
  },
  FEISHU_APP_SECRET: { name: 'Feishu', dashboard: 'https://open.feishu.cn/app' },
  GOOGLE_API_KEY: google,
  GEMINI_API_KEY: google,
  OPENROUTER_API_KEY: {
    name: 'OpenRouter',
    dashboard: 'https://openrouter.ai/keys',
    prefixes: ['sk-or-'],
  },
  GROQ_API_KEY: { name: 'Groq', dashboard: 'https://console.groq.com/keys', prefixes: ['gsk_'] },
  DEEPSEEK_API_KEY: {
    name: 'DeepSeek',
    dashboard: 'https://platform.deepseek.com/api_keys',
    prefixes: ['sk-'],
  },
  MISTRAL_API_KEY: { name: 'Mistral AI', dashboard: 'https://console.mistral.ai/api-keys/' },
  HF_TOKEN: {
    name: 'Hugging Face',
    dashboard: 'https://huggingface.co/settings/tokens',
    prefixes: ['hf_'],
  },
  LINEAR_API_KEY: {
    name: 'Linear',
    dashboard: 'https://linear.app/settings/account/security',
    prefixes: ['lin_api_'],
  },
  AIRTABLE_API_KEY: {
    name: 'Airtable',
    dashboard: 'https://airtable.com/create/tokens',
    prefixes: ['pat'],
  },
  FAL_KEY: { name: 'fal.ai', dashboard: 'https://fal.ai/dashboard/keys' },
  DEEPINFRA_API_KEY: { name: 'DeepInfra', dashboard: 'https://deepinfra.com/dash/api_keys' },
  XAI_API_KEY: { name: 'xAI', dashboard: 'https://console.x.ai/', prefixes: ['xai-'] },
  KREA_API_KEY: { name: 'Krea', dashboard: 'https://www.krea.ai/settings/api-tokens' },
};

export function getSecretProvider(envVar: string): SecretProvider | undefined {
  return Object.hasOwn(providers, envVar) ? providers[envVar] : undefined;
}
