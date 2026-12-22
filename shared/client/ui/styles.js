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

const css = `
:host { display:block; color:inherit; font:inherit; }
.identity-panel { margin:1rem 0; padding:1rem 0; border-block:1px solid var(--anproto-app-control-border,#ddd); }
.identity-panel label { display:block; margin:.75rem 0; }
.identity-panel input { max-width:100%; box-sizing:border-box; }
.identity-panel code { overflow-wrap:anywhere; }
.identity-panel button { margin:.5rem .5rem .5rem 0; }
:host([appearance="publication"]) .widget-nav { flex-wrap:wrap; }
:host([appearance="publication"]) { --anproto-app-surface:transparent; --anproto-app-border:#ddd; --anproto-app-control:#fff; --anproto-app-text:#202124; --anproto-app-muted:#606770; --anproto-app-control-border:#d5d8dc; --anproto-app-control-hover:#f1f3f5; --anproto-app-radius:0; color:#202124; }
:host([appearance="publication"]) .message { border:0; border-bottom:1px solid #ddd; background:transparent; padding:1rem 0; margin:0; }
:host([appearance="publication"]) .message:hover { border:0; border-bottom:1px solid #ddd; }
.controls { align-items:center; display:flex; flex-wrap:wrap; gap:.5rem; }
.status { color:var(--anproto-app-muted, #777); font-size:.875rem; min-height:1.2em; }
.message-actions { margin-top:.25rem; }
.reply-action { border:0; background:transparent; color:var(--anproto-app-muted, #777); cursor:pointer; font:inherit; padding:0; }
.reply-action:hover { color:inherit; text-decoration:underline; }
`;
const appStyleURL = new URL("../../style.css", import.meta.url).href;
export const applyAppStyles = (root) => {
  void ensureSymbolFont(root.ownerDocument);
  const stylesheet = document.createElement("link");
  stylesheet.rel = "stylesheet";
  stylesheet.href = appStyleURL;
  const local = document.createElement("style");
  local.textContent = css;
  root.append(stylesheet, local);
};


// Compatibility export for older consumers.
export { applyAppStyles as applyWiredoveStyles };
