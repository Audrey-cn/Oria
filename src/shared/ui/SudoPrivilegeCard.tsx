import { useId, useRef, useState } from 'react';
import { Check, LockKeyhole, ShieldAlert } from 'lucide-react';

import './VaultSecretCard.css';

export interface SudoPrivilegeCardProps {
  command: string;
  language: string;
  onRespond: (answer: string | false) => Promise<void>;
}

export function SudoPrivilegeCard(props: SudoPrivilegeCardProps) {
  return <PrivilegePrompt key={props.command} {...props} />;
}

function PrivilegePrompt({ command, language, onRespond }: SudoPrivilegeCardProps) {
  const zh = language.startsWith('zh');
  const id = useId();
  const field = useRef<HTMLInputElement>(null);
  const pending = useRef(false);
  const [hasPassword, setHasPassword] = useState(false);
  const [state, setState] = useState<'pending' | 'sending' | 'authorized' | 'declined'>('pending');
  const [error, setError] = useState(false);
  const busy = state === 'sending';

  async function respond(allow: boolean) {
    if (pending.current || !field.current) return;
    const answer = allow ? field.current.value : false;
    if (answer === '') return;
    pending.current = true;
    field.current.value = '';
    setHasPassword(false);
    setError(false);
    setState('sending');
    try {
      await onRespond(answer);
      setState(allow ? 'authorized' : 'declined');
    } catch {
      setError(true);
      setState('pending');
    } finally {
      pending.current = false;
    }
  }

  if (state === 'authorized' || state === 'declined') {
    const status =
      state === 'authorized'
        ? zh
          ? '已授权执行'
          : 'Execution authorized'
        : zh
          ? '已拒绝执行'
          : 'Execution declined';
    return (
      <p className="vault-receipt" role="status">
        <Check size={14} aria-hidden="true" />
        {status}
      </p>
    );
  }

  return (
    <section
      className="vault-card vault-privilege"
      data-sudo-privilege-card
      aria-labelledby={id + '-title'}
      aria-busy={busy}
    >
      <header className="vault-card-head">
        <span className="vault-icon">
          <ShieldAlert size={18} aria-hidden="true" />
        </span>
        <div className="vault-heading">
          <p>sudo</p>
          <h4 id={id + '-title'}>
            {zh ? '此命令需要管理员权限' : 'This command requires administrator access'}
          </h4>
        </div>
      </header>
      <form
        className="vault-form"
        onSubmit={(event) => {
          event.preventDefault();
          void respond(true);
        }}
      >
        <pre className="vault-command" tabIndex={0} aria-label={zh ? '命令' : 'Command'}>
          {command}
        </pre>
        <label className="vault-password-label" htmlFor={id + '-password'}>
          {zh ? '管理员密码' : 'Administrator password'}
        </label>
        <div className="vault-input-row">
          <input
            ref={field}
            id={id + '-password'}
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            disabled={busy}
            onChange={(event) => setHasPassword(Boolean(event.target.value))}
          />
        </div>
        <div className="vault-actions">
          <button type="submit" className="vault-primary" disabled={busy || !hasPassword}>
            {zh ? '授权执行' : 'Authorize execution'}
          </button>
          <button
            type="button"
            className="vault-secondary"
            disabled={busy}
            onClick={() => void respond(false)}
          >
            {zh ? '拒绝' : 'Decline'}
          </button>
        </div>
        {error && (
          <p className="vault-error" role="alert">
            {zh ? '提交失败，请重试。' : 'Could not submit. Try again.'}
          </p>
        )}
      </form>
      <footer className="vault-footer">
        <LockKeyhole size={12} aria-hidden="true" />
        {zh ? '一次性内存态授权 · 不落盘' : 'One-time authorization · Password held only in memory'}
      </footer>
    </section>
  );
}
