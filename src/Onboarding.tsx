import { ObjectCompanion } from './shared/ui/ObjectCompanion';
import { getBotAppearance, saveBotAppearance } from './modules/bot-shell/model/botAppearance';
import {
  objectCompanions,
  type ObjectCompanionId,
} from './modules/bot-shell/model/objectCompanions';
import {
  OnboardingWizard as Wizard,
  type OnboardingWizardProps,
} from './widgets/onboarding/OnboardingWizard';

const companion = {
  objects: objectCompanions,
  current() {
    const { persona, photoDataUrl } = getBotAppearance(null);
    return { id: persona, photoDataUrl };
  },
  select(id: ObjectCompanionId) {
    saveBotAppearance(null, { persona: id, photoDataUrl: undefined });
  },
  Portrait({ id, hero = false }: { id: ObjectCompanionId; hero?: boolean }) {
    return <ObjectCompanion appearance={id} interactive={hero} animated={hero} />;
  },
};

export function OnboardingWizard(props: OnboardingWizardProps) {
  return <Wizard {...props} companion={companion} />;
}
