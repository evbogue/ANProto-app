// Load the bundled symbols when UI is mounted, never at module import time.
const symbolFontURL = new URL('../../vendor/material-symbols/outlined-v382.ttf', import.meta.url).href;
export function ensureSymbolFont(doc) {
  if (!doc.fonts) return Promise.resolve();
  const existing = [...doc.fonts].find(face => face.family.replaceAll('"', '') === 'ANProto App Symbols');
  if (existing) return existing.loaded.catch(() => {});
  const Font = doc.defaultView?.FontFace;
  if (!Font) return Promise.resolve();
  const face = new Font('ANProto App Symbols', `url(${symbolFontURL})`);
  doc.fonts.add(face);
  return face.load().catch(() => { doc.fonts.delete(face); });
}
