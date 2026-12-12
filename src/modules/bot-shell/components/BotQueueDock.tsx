import { X } from 'lucide-react';
import type { BotLanguage } from '../model/types';
import type { BotQueuedMessage } from '../model/botQueueState';

export interface BotQueueDockProps {
  language: BotLanguage;
  items: readonly BotQueuedMessage[];
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
}

export function BotQueueDock({ language, items, onEdit, onRemove, onClear }: BotQueueDockProps) {
  if (!items.length) return null;
  const zh = language === 'zh';
  const label = zh ? '待发队列' : 'Queued';
  const edit = zh ? '编辑' : 'Edit';
  const remove = zh ? '移除' : 'Remove';
  return (
    <section className="bot-queued-pill-bar" data-bot-queue-dock aria-label={label}>
      <header>
        <span aria-live="polite">
          {label} · {items.length}
        </span>
        <button type="button" onClick={onClear}>
          {zh ? '清空' : 'Clear'}
        </button>
      </header>
      <ul>
        {items.map((item) => (
          <li key={item.id} data-bot-queue-item>
            <span className="bot-queue-dot" aria-hidden="true" />
            <span
              className="bot-queue-text"
              title={item.text || item.attachments?.map((file) => file.name).join(', ')}
            >
              {item.text || item.attachments?.map((file) => file.name).join(', ')}
            </span>
            <span className="bot-queue-hint">
              {zh ? '等待本轮完成后发送' : 'Queued for next turn'}
            </span>
            <button
              type="button"
              aria-label={`${edit}: ${item.text}`}
              onClick={() => onEdit(item.id)}
            >
              {edit}
            </button>
            <button
              type="button"
              aria-label={`${remove}: ${item.text}`}
              onClick={() => onRemove(item.id)}
            >
              <X aria-hidden="true" size={14} strokeWidth={1.5} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
