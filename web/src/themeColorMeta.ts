// <meta name="theme-color"> ↔ the active theme's canvas.
//
// Why: on Android Chrome a standalone PWA paints its status bar from the
// MAIN-FRAME document's theme-color meta. index.html ships a STATIC value
// (#0a0c10 — the Dark canvas) that must stay there: it is the pre-boot /
// splash fallback, and it is pinned in step with background_color /
// theme_color in public/manifest.webmanifest (a splash color cannot follow a
// theme — tests/e2e/pwa.spec.ts). This module makes the RUNTIME value follow
// the active theme instead, by writing the theme's `--bg` into that meta.
//
// How: read the COMPUTED `--bg` of <html> — the same resolve-from-computed-
// styles approach themeTokens.ts uses for embedded views. One read covers the
// built-in palettes (stylesheet cascade), the user-built `custom` theme
// (inline vars on <html>) and the e-ink EFFECTIVE theme, so no palette value
// or theme id is duplicated here and theme.ts stays untouched. The written
// value is the engine's SERIALIZED computed token, verbatim (Chromium
// shortens #ffffff to #fff — still a valid colour); it is not painted through
// a probe on purpose, so the meta is byte-identical to what
// getPropertyValue("--bg") returns, which is what the e2e specs pin. Every
// shipped palette defines `--bg` as a hex literal; one that defined it
// through a colour function would put that function's text in the meta.
//
// Wiring (index.tsx): registered through theme.ts's onThemeApplied registry,
// so EVERY apply route fans out here (local setThemeId/setCustomTheme, the
// cross-document `storage` sync, the visibility catch-up, the e-ink reactive
// apply) — plus ONE direct call at registration, because the boot
// applyTheme() runs before this listener exists. A leaf module on purpose:
// theme.ts must not depend on it. host-web/src/theme.ts carries its own copy
// of this sync for the folded posture (there the host shell is the main
// frame) — the two theme systems are independent, so the two metas are too.

/** The document's theme-color meta, created (in <head>) on demand. Searched
 *  document-wide so a meta placed outside <head> is reused, never duplicated. */
function themeColorMeta(): HTMLMetaElement | null {
  const existing = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (existing) return existing;
  const head = document.head;
  if (!head) return null;
  const meta = document.createElement("meta");
  meta.setAttribute("name", "theme-color");
  head.appendChild(meta);
  return meta;
}

/**
 * Write the active theme's computed `--bg` into <meta name="theme-color">.
 * Returns the content now in effect ("" when nothing was written).
 *
 * No-op when the token computes empty — a document whose stylesheets have not
 * applied yet keeps whatever the meta already holds (index.html's static
 * fallback) rather than being blanked. Skips the DOM write when the value is
 * unchanged: applyTheme() also re-runs on every visibilitychange thaw, and a
 * pointless attribute mutation would needlessly re-trigger the browser's
 * theme-color observer.
 */
export function syncThemeColorMeta(): string {
  const bg = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (!bg) return "";
  const meta = themeColorMeta();
  if (!meta) return "";
  if (meta.getAttribute("content") !== bg) meta.setAttribute("content", bg);
  return bg;
}
