export const MISSING_CATALOG_IDENTITY_WARNING = 'Unavailable in the current catalog';

/** Identify synthesized missing routes without coupling UI slices to the shell. */
export function isUnavailableCatalogStandIn(value: { warning?: string | null }): boolean {
  return value.warning === MISSING_CATALOG_IDENTITY_WARNING;
}
