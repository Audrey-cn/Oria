export interface KnowledgeSource {
  id: string;
  root: string;
  canCreate: boolean;
}

export interface KnowledgePreview {
  token: string;
  root: string;
  count: number;
  partial: boolean;
}

export interface KnowledgeSearch {
  paths: string[];
  partial: boolean;
}

export interface KnowledgeNote {
  path: string;
  text: string;
  links: string[];
}

type Profile = string | null;
export interface KnowledgeSourcesApi {
  list(profile: Profile): Promise<KnowledgeSource[]>;
  preview(profile: Profile): Promise<KnowledgePreview | null>;
  discard(token: string): Promise<void>;
  attach(profile: Profile, token: string, canCreate: boolean): Promise<KnowledgeSource>;
  detach(profile: Profile, id: string): Promise<void>;
  search(profile: Profile, id: string, query: string): Promise<KnowledgeSearch>;
  read(profile: Profile, id: string, path: string): Promise<KnowledgeNote>;
  create(profile: Profile, id: string, title: string, text: string): Promise<string>;
  onChanged(listener: (profile: Profile) => void): () => void;
}

declare global {
  interface ElectronAPI {
    knowledgeSources?: KnowledgeSourcesApi;
  }
}
