import {
  isSelectableOriaCoreModelIdentity,
  type OriaCoreModelCatalog,
  type OriaCoreModelIdentity,
} from '../model/oriaCoreModelCatalog';

/** Preserve explicit draft choices, but replace unavailable historical identities with the default. */
export function oriaCoreComposerDisplayedModel(
  catalog: OriaCoreModelCatalog | null,
  draftOverride: OriaCoreModelIdentity | null
): OriaCoreModelIdentity | null {
  if (draftOverride) return draftOverride;
  if (!catalog) return null;
  const candidates = [catalog.deferred, catalog.sessionCurrent, catalog.current];
  return (
    candidates.find(
      (identity) => identity && isSelectableOriaCoreModelIdentity(catalog, identity)
    ) ??
    candidates.find((identity) => identity !== null) ??
    null
  );
}
