import { useEffect, useReducer } from 'react';
import { BotOrb, subscribeBotAppearance, type BotLanguage } from '../../bot-shell';

export function WelcomeChiefBotHero({ language }: { language: BotLanguage }) {
  // BotOrb reads the saved Chief appearance on render. Studio edits and storage
  // changes invalidate the portrait without waiting for a conversation update.
  const [, refreshAppearance] = useReducer((revision: number) => revision + 1, 0);
  useEffect(() => subscribeBotAppearance(refreshAppearance), [refreshAppearance]);

  return (
    <BotOrb slug={null} size="hero" showOriaPlanet frameless interactive language={language} />
  );
}
