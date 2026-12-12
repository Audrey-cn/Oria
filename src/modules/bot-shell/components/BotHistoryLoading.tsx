import { useEffect, useState } from 'react';

export function BotHistoryLoading({ label }: { label: string }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 400);
    return () => window.clearTimeout(timer);
  }, []);
  return visible ? (
    <p role="status" className="bot-list-note bot-history-loading">
      {label}
    </p>
  ) : null;
}
