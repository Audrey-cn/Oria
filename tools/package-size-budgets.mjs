// Electron 44 Frameworks + macOS Python + Oria Core 0.22.7 + Ponytail + Oria 3D sprites.
// See docs/packaging/macos.md for reproducible evidence.
// The measured Mac UDZO DMG is 337368038 bytes; 370MB adds ~10% headroom.
// Budgets use decimal MB: 1 MB = 1000000 bytes.
export const MAX_DMG_BYTES = 370_000_000;
export function assertDmgBudget(bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Invalid DMG byte count');
  if (bytes > MAX_DMG_BYTES)
    throw new Error(`Packaged macOS DMG exceeds ${MAX_DMG_BYTES} bytes: ${bytes} bytes`);
}
