import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const MAX_RENDERER_JS_CHUNK_BYTES = 2_500_000;
const MAX_RENDERER_ASSET_BYTES = 21_500_000; // UX-4: pdfjs Quick Look (~+1MB)
const rendererAssets = path.join(process.cwd(), 'out', 'renderer', 'assets');
const katexFontSource = path.join(process.cwd(), 'node_modules', 'katex', 'dist', 'fonts');
if (!existsSync(rendererAssets)) {
  throw new Error(`Renderer assets directory does not exist: ${rendererAssets}`);
}

const assetEntries = readdirSync(rendererAssets);
const rendererAssetBytes = assetEntries.reduce(
  (total, entry) => total + statSync(path.join(rendererAssets, entry)).size,
  0
);
if (rendererAssetBytes > MAX_RENDERER_ASSET_BYTES) {
  throw new Error(
    `Renderer asset budget exceeds 21500000 bytes: ${rendererAssetBytes} bytes`
  );
}
console.log(`RENDERER_ASSET_BUDGET_OK ${rendererAssetBytes}`);

for (const entry of assetEntries.filter((fileName) => fileName.endsWith('.js'))) {
  const bytes = statSync(path.join(rendererAssets, entry)).size;
  if (bytes > MAX_RENDERER_JS_CHUNK_BYTES) {
    throw new Error(`Renderer JavaScript chunk exceeds 2500000 bytes: ${entry} is ${bytes} bytes`);
  }
}

const cssFiles = assetEntries
  .filter((entry) => entry.endsWith('.css'))
  .map((entry) => path.join(rendererAssets, entry));
const referencedFonts = new Set();

for (const cssFile of cssFiles) {
  const css = readFileSync(cssFile, 'utf8');
  for (const match of css.matchAll(/url\(["']?([^)"']*(KaTeX_[^)"']+\.woff2))["']?\)/g)) {
    const relativeUrl = match[1].split(/[?#]/u)[0];
    const fontName = match[2].split(/[?#]/u)[0];
    const fontPath = path.resolve(path.dirname(cssFile), decodeURIComponent(relativeUrl));
    referencedFonts.add(fontName);
    if (!existsSync(fontPath)) {
      throw new Error(`Missing renderer font asset ${fontName}: ${fontPath}`);
    }
  }
}

if (referencedFonts.size === 0) {
  throw new Error('Built renderer CSS does not reference any KaTeX woff2 font assets.');
}

const expectedFontCount = readdirSync(katexFontSource).filter((entry) =>
  /^KaTeX_.+\.woff2$/u.test(entry)
).length;
if (referencedFonts.size !== expectedFontCount) {
  throw new Error(
    `KaTeX woff2 asset count mismatch: expected ${expectedFontCount}, found ${referencedFonts.size}`
  );
}

console.log(`KATEX_FONT_ASSETS_OK ${referencedFonts.size}`);
