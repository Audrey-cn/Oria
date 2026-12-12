export type SkillInstallScope = 'global' | 'workspace' | 'session';

export interface SkillMarketplaceQuery {
  page?: number;
  pageSize?: number;
  keyword?: string;
  category?: string;
  sortBy?: 'score' | 'downloads' | 'stars' | 'updated_at';
  order?: 'asc' | 'desc';
}

export interface SkillMarketplaceSource {
  id: string;
  name: string;
  source: string;
  kind: 'skillhub';
  skillCount: number;
  canRemove: boolean;
  canInstall: boolean;
}

export interface SkillMarketplaceItem {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  source: string;
  author: string;
  version: string;
  downloads: number;
  installs: number;
  stars: number;
  score: number;
  requiresApiKey: boolean;
  iconUrl?: string | null;
  homepage?: string;
  updatedAt?: string;
  installed: boolean;
  installedVersion?: string;
  updateAvailable: boolean;
}

export interface SkillSecurityReport {
  vendor: string;
  status: string;
  statusText: string;
  reportUrl?: string;
}

export interface SkillMarketplaceDetail extends SkillMarketplaceItem {
  summary: string;
  ownerHandle?: string;
  latestVersion?: string;
  releaseNote?: string;
  securityReports: SkillSecurityReport[];
}

export interface InstalledSkillRecord {
  id: string;
  slug: string;
  name: string;
  version: string;
  sourceId: string;
  source: 'skillhub' | 'local';
  scope: SkillInstallScope;
  path: string;
  installedAt: string;
  updatedAt: string;
  fileCount: number;
  requiresApiKey: boolean;
  enabled: boolean;
  sourcePath?: string;
  securityStatus?: string;
  securityVerdict?: 'safe' | 'review' | 'block';
}

export interface SkillInstallRequest {
  slug: string;
  version?: string;
  scope?: SkillInstallScope;
}

export interface SkillLocalInstallRequest {
  path: string;
  scope?: SkillInstallScope;
}

export interface SkillInstallResult {
  ok: boolean;
  skill: InstalledSkillRecord;
  filesInstalled: number;
}
