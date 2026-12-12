import { Store } from 'lucide-react';
import { EmptyPanel } from '../shared';
import { SkillhubCard } from '../SkillCard';
import type { SkillMarketplaceItem, SkillsPageCopy } from '../skill-card-utils';

interface SkillsMarketplaceTabProps {
  copy: SkillsPageCopy;
  marketplaceSkills: SkillMarketplaceItem[];
  installingSlug: string | null;
  hasQuery: boolean;
  onInstall: (skill: SkillMarketplaceItem) => void;
  onUpdate: (skill: SkillMarketplaceItem) => void;
}

export function SkillsMarketplaceTab({
  copy,
  marketplaceSkills,
  installingSlug,
  hasQuery,
  onInstall,
  onUpdate,
}: SkillsMarketplaceTabProps) {
  if (marketplaceSkills.length === 0) {
    return (
      <EmptyPanel
        icon={<Store size={28} />}
        title={hasQuery ? copy.noSkillHubResults : copy.skillHubEmpty}
        description={hasQuery ? copy.tryDifferentKeyword : copy.marketplaceSkillsAppear}
      />
    );
  }

  return (
    <div className="grid gap-3 md:grid-cols-2">
      {marketplaceSkills.map((skill) => (
        <SkillhubCard
          key={skill.slug}
          skill={skill}
          installing={installingSlug === skill.slug}
          onInstall={() => onInstall(skill)}
          onUpdate={() => onUpdate(skill)}
          copy={copy}
        />
      ))}
    </div>
  );
}
