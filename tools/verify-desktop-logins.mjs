// Check the same public client allowlist used by Electron. Never print an
// environment value: an operator may have pasted a credential by mistake.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfigFromFile } from 'electron-vite';

const providers = ['GOOGLE', 'MICROSOFT', 'GITHUB', 'X'];
const built = process.argv.includes('--built');
const { config } = await loadConfigFromFile(
  { command: 'build', mode: 'production' },
  fileURLToPath(new URL('../electron.vite.config.ts', import.meta.url))
);
const key = '__ORIA_DESKTOP_CLIENT_IDS__';
const selected = JSON.parse(config.main.define[key]);
if ([config.renderer, config.preload].some((target) => target?.define?.[key] !== undefined)) {
  throw new Error('Desktop login configuration must be restricted to the main process');
}

const secretName = 'ORIA_GOOGLE_DESKTOP_CLIENT_SECRET';
const keys = new Set([...providers.map((name) => `ORIA_${name}_DESKTOP_CLIENT_ID`), secretName]);
if (Object.keys(selected).some((name) => !keys.has(name))) {
  throw new Error('Unexpected desktop login build input');
}
const enabled = [];
const fallback = [];
for (const provider of providers) {
  const name = `ORIA_${provider}_DESKTOP_CLIENT_ID`;
  if (!process.env[name]) {
    if (Object.hasOwn(selected, name)) throw new Error(`Unexpected built-in login for ${provider}`);
    fallback.push(provider);
  } else {
    if (!selected[name])
      throw new Error(`Invalid ${name}. Supply only a public app ID or leave it unset.`);
    enabled.push(provider);
  }
}

if (built) {
  for (const target of ['main', 'preload', 'renderer']) {
    const dir = resolve('out', target);
    const files = readdirSync(dir, { recursive: true }).filter((file) => /\.[cm]?js$/.test(file));
    if (!files.length) throw new Error(`Missing ${target} bundle`);
    const found = new Set();
    for (const file of files) {
      const body = readFileSync(resolve(dir, file), 'utf8');
      // The compiled allowlist is an object literal. Also check for a stale
      // assignment when the current build deliberately omits that provider.
      const assignments =
        /\b(ORIA_[A-Z]+_DESKTOP_CLIENT_(?:ID|SECRET))\b["']?\s*:\s*["']([^"']+)["']/g;
      for (const [, name, value] of body.matchAll(assignments)) {
        if (target !== 'main' || selected[name] !== value)
          throw new Error(`Unexpected desktop login assignment in ${target}`);
        found.add(name);
      }
      if (target !== 'main' && Object.values(selected).some((id) => body.includes(id))) {
        throw new Error(`Unexpected desktop login ID or secret in ${target}`);
      }
    }
    if (target === 'main' && found.size !== enabled.length + (selected[secretName] ? 1 : 0)) {
      throw new Error(`Desktop login ID placement check failed in ${target}`);
    }
  }
}
// Optional Google installed-app secret: absent is fine, malformed stops the release.
if (!process.env[secretName]) {
  if (Object.hasOwn(selected, secretName)) throw new Error('Unexpected built-in Google secret');
} else if (!selected[secretName]) {
  throw new Error(
    `Invalid ${secretName}. Supply the installed-app value together with a valid Google client ID, or leave it unset.`
  );
}

console.log(
  `Desktop sign-in ${built ? 'bundle' : 'inputs'} checked. Configured: ${enabled.join(', ') || 'none'}. Fallback: ${fallback.join(', ') || 'none'}.`
);
