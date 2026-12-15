import { useState } from 'react';

import { bindSshHostToBot, type BotHostTarget } from '../../../shared/lib/bindSshHostToBot';

interface BotChoice {
  profile: string | null;
  name: string;
  isDefault: boolean;
}

const actionClass =
  'inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 text-xs text-text-300 hover:bg-control-hover disabled:opacity-50';

async function loadBots(): Promise<BotChoice[]> {
  const api = window.electronAPI?.oriaCoreRuntime;
  if (!api) return [];
  try {
    const catalog = await api.getProfileCatalog?.();
    if (catalog?.profiles?.length)
      return catalog.profiles.map((p) => ({
        profile: p.isDefault ? null : p.profile,
        name: p.name,
        isDefault: p.isDefault,
      }));
  } catch {
    /* fall back to the plain roster below */
  }
  const slugs = (await api.listProfiles?.().catch(() => undefined)) ?? [];
  return [
    { profile: null, name: 'default', isDefault: true },
    ...slugs
      .filter((slug) => slug.toLowerCase() !== 'default')
      .map((slug) => ({ profile: slug, name: slug, isDefault: false })),
  ];
}

/** Picks from the live Bot roster and binds the given host to that Bot's terminal. */
export function UseHostForBot({
  target,
  hostName,
  labels: t,
}: {
  target: BotHostTarget;
  hostName: string;
  labels: Record<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const [bots, setBots] = useState<BotChoice[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function toggle() {
    const next = !open;
    setOpen(next);
    setMessage(null);
    if (next && bots === null) setBots(await loadBots());
  }

  async function bind(bot: BotChoice) {
    const key = bot.profile ?? 'default';
    setBusy(key);
    setMessage(null);
    const result = await bindSshHostToBot(bot.profile, target).catch(
      () => ({ ok: false, reason: 'save' }) as const
    );
    setBusy(null);
    setMessage(
      result.ok
        ? { ok: true, text: `${t.sshUseForBotDone}: ${bot.name} → ${hostName}` }
        : {
            ok: false,
            text:
              result.reason === 'host-key'
                ? t.sshUseForBotNeedsTrust
                : result.reason === 'unavailable'
                  ? t.sshUseForBotUnavailable
                  : result.reason === 'route'
                    ? t.sshUseForBotRouteFailed
                    : t.sshUseForBotFailed,
          }
    );
  }

  return (
    <div className="flex shrink-0 flex-col items-end gap-1">
      <button
        type="button"
        className={actionClass}
        aria-label={`${t.sshUseForBot}: ${hostName}`}
        aria-expanded={open}
        onClick={() => void toggle()}
      >
        {t.sshUseForBot}
      </button>
      {open && (
        <div
          role="group"
          aria-label={`${t.sshUseForBotPick}: ${hostName}`}
          className="flex w-full min-w-48 flex-col gap-1 rounded-md border border-border p-1.5"
        >
          {bots === null && (
            <p role="status" className="px-1 text-xs text-text-400">
              {t.sshUseForBotLoading}
            </p>
          )}
          {bots?.length === 0 && <p className="px-1 text-xs text-text-400">{t.sshUseForBotNone}</p>}
          {bots?.map((bot) => (
            <button
              key={bot.profile ?? 'default'}
              type="button"
              className={`${actionClass} justify-start`}
              disabled={busy !== null}
              title={bot.isDefault ? t.sshUseForBotDefaultNote : undefined}
              onClick={() => void bind(bot)}
            >
              {busy === (bot.profile ?? 'default') ? t.sshUseForBotBinding : bot.name}
            </button>
          ))}
          {message && (
            <p
              role={message.ok ? 'status' : 'alert'}
              className={`px-1 text-xs ${message.ok ? 'text-success' : 'text-warning'}`}
            >
              {message.text}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
