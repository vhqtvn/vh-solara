// @vitest-environment node
//
// THEME-COLOR FALLBACK PARITY GUARD (mechanical — pins the AUTHORED static
// fallback metas to the manifest).
//
// Both frontends' index.html ship ONE static <meta name="theme-color">: the
// pre-boot / splash value. A browser paints a standalone PWA's status bar from
// the main-frame meta BEFORE the entry bundle runs, and the installed app's
// splash screen takes its colour from the manifest — neither can follow a
// theme that has not been applied yet. At runtime the shared
// src/themeColorMeta.ts (SPA: index.tsx wiring; host: applyHostTheme)
// rewrites the meta to the ACTIVE theme's computed `--bg`.
//
// This file pins the STATIC, authored side only — the on-disk HTML and the
// manifest, read with fs (no browser, no build):
//   1. each index.html carries EXACTLY ONE theme-color meta. Zero leaves the
//      browser without a fallback; with two, which one the browser uses is
//      its own call, and the runtime sync (querySelector — first match) would
//      rewrite only one of them.
//   2. that meta's content equals the manifest's `theme_color`
//      (web/public/manifest.webmanifest — the ONE manifest served to both
//      frontends).
//   3. the manifest's `background_color` equals its `theme_color`.
//   4. that meta sits inside <head> — REPOSITORY CONVENTION, not something
//      the platform enforces: the HTML Standard makes a named <meta>
//      conforming only "where metadata content is expected", yet its
//      theme-color algorithm still takes as candidates every theme-color
//      meta in the document, in tree order, wherever it sits. A <body> meta
//      would be non-conforming without being ignored. The runtime sync
//      creates its own meta in <head> (src/themeColorMeta.ts); the authored
//      fallback lives where that one does.
//
// (3) is REPOSITORY POLICY, not a platform requirement: the platform is free
// to paint the splash from background_color and the status bar from
// theme_color in two different colours. This repo keeps them equal so the
// splash and the first status bar are one seamless colour. (2) and (3) say
// nothing about the RUNTIME meta value — that follows the active theme and is
// pinned in the browser: tests/e2e/pwa.spec.ts (the SPA) and
// host-web/tests/e2e/settings.spec.ts (the host).
//
// Equality is byte-for-byte on purpose (deterministic, the cheapest possible
// rule): a colour that differs only in case still trips.
//
// The parsing helpers are tiny and PURE so their failure modes are pinned
// too: every red verdict (missing / duplicate / outside <head> / mismatch)
// has a negative control built from a fixture string, not just a happy path
// over the real files. They tolerate exactly what a formatter may change —
// attribute order, quote style, line breaks inside the tag, attribute-name
// case — and nothing else. An UNQUOTED attribute value is deliberately NOT
// read (fail closed): every attribute in both authored files is
// double-quoted, and no HTML formatter is wired into either package.
//
// What the scanner skips — both blanks length-preserving, so an index into
// the scanned text is an index into the source:
//   - first, the whole of every <script …>…</script> and <style …>…</style>
//     element: a `<!--` or a <meta …> literal inside an inline script or a
//     style body is code, not markup, and must neither count as a meta nor
//     open a comment that swallows the rest of the file;
//   - then HTML comments — a commented-out <meta> is prose, not markup.
//
// Known limitations — a scanner, not an HTML tokenizer (none of these occurs
// in either authored file):
//   - a `>` inside an attribute value ends the tag early;
//   - a raw-text OPEN tag written inside a comment (e.g. a commented-out
//     `<script src=…>`) is not told apart from a real one: it blanks up to
//     the next matching close tag, or to the end of the file when there is
//     none;
//   - only script and style bodies are skipped — a theme-color-looking
//     literal in any other text container (e.g. <title>), or inside another
//     tag's attribute value, still counts as a meta.
//
// It lives in web/tests/unit even though one of the surfaces is a host-web
// file: host-web has NO unit lane (Playwright e2e only), so web's vitest is
// the repo's only JS unit lane — Go's co-located unit lane (lane 1 in
// AGENTS.md) pins web assets too, e.g. pkg/web/highlight_parity_test.go —
// and the default node environment makes plain fs reads fine here.
import { describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)); // web/tests/unit
// import.meta.url-anchored (NOT process.cwd) so the reads resolve from any
// invocation directory (vitest may be started with web/ as cwd) — same
// convention as themeCatalogParity.test.ts.
const repoRoot = path.resolve(here, "..", "..", "..");
const SPA_INDEX_PATH = path.join(repoRoot, "web", "index.html");
const HOST_INDEX_PATH = path.join(repoRoot, "host-web", "index.html");
// The ONE source manifest; it is served to BOTH frontends. (pkg/web/dist/
// copies are generated build output — never the thing to pin.)
const MANIFEST_PATH = path.join(repoRoot, "web", "public", "manifest.webmanifest");

/** Every <script …>…</script> and <style …>…</style> element WHOLE — open
 *  tag, body, close tag — blanked length-preservingly. A raw-text element
 *  with no close tag runs to the end of the file, exactly as a browser's
 *  tokenizer reads it. Runs BEFORE comments are stripped (see the header). */
function stripRawTextBodies(html: string): string {
  return html.replace(
    /<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
    (element) => " ".repeat(element.length),
  );
}

/** Blank HTML comments, length-preserving. A commented-out <meta> is prose,
 *  not markup — it must not count. */
function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, (comment) => " ".repeat(comment.length));
}

/** The markup the scanner reads: raw-text bodies blanked FIRST (a `<!--` or
 *  a `<meta` inside an inline script / style body is code, not markup), then
 *  comments. */
function scannedMarkup(html: string): string {
  return stripHtmlComments(stripRawTextBodies(html));
}

/** `attr="value"` pairs of ONE tag, keys lower-cased. Tolerates attribute
 *  order, double / single quotes and line breaks inside the tag. An
 *  UNQUOTED value is NOT read (fail closed — see the header). */
function attrsOf(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attr = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (const m of tag.matchAll(attr)) {
    attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? "");
  }
  return attrs;
}

/** ONE theme-color meta as the scanner sees it: its `content` and the
 *  [from, to) span its tag occupies in the scanned markup. */
type ThemeColorTag = { content: string; from: number; to: number };

/** Every theme-color meta in document order, comments and raw-text bodies
 *  excluded. The COMPLETE list, so a duplicate cannot hide behind a match. */
function themeColorTags(html: string): ThemeColorTag[] {
  const markup = scannedMarkup(html);
  const found: ThemeColorTag[] = [];
  const tag = /<meta\b[^>]*>/gi; // case-insensitive tag name; a tag may span lines
  for (let m = tag.exec(markup); m !== null; m = tag.exec(markup)) {
    const attrs = attrsOf(m[0]);
    if ((attrs.get("name") ?? "").toLowerCase() === "theme-color") {
      found.push({ content: attrs.get("content") ?? "", from: m.index, to: m.index + m[0].length });
    }
  }
  return found;
}

/** `content` of every theme-color meta in document order, comments and
 *  raw-text bodies excluded. */
function themeColorContents(html: string): string[] {
  return themeColorTags(html).map((tag) => tag.content);
}

/** The span BETWEEN a document's <head> open tag and its </head> close tag
 *  (exclusive on both ends), as [from, to) indexes into the scanned markup;
 *  null when the document has no such closed span. */
function headSpan(html: string): [number, number] | null {
  const markup = scannedMarkup(html);
  const open = /<head\b[^>]*>/i.exec(markup);
  if (open === null) return null;
  const from = open.index + open[0].length;
  const close = /<\/head\s*>/i.exec(markup.slice(from));
  if (close === null) return null;
  return [from, from + close.index];
}

/** Verdicts on ONE document's authored fallback against the manifest colour.
 *  Empty = pass. At most one problem: missing, else duplicate, else outside
 *  <head>, else mismatch. */
function fallbackProblems(label: string, html: string, manifestThemeColor: string): string[] {
  const tags = themeColorTags(html);
  if (tags.length === 0) {
    return [`${label}: no <meta name="theme-color"> in the source — no pre-boot / splash fallback`];
  }
  if (tags.length > 1) {
    const listed = tags.map((tag) => `"${tag.content}"`).join(", ");
    return [`${label}: ${tags.length} theme-color metas (${listed}), exactly one required`];
  }
  const { content, from, to } = tags[0];
  const head = headSpan(html);
  if (head === null || from < head[0] || to > head[1]) {
    return [`${label}: its theme-color meta is not inside a <head>…</head> span — the authored fallback belongs in <head>`];
  }
  if (content !== manifestThemeColor) {
    return [`${label}: theme-color meta "${content}" != manifest theme_color "${manifestThemeColor}"`];
  }
  return [];
}

type ManifestColours = { theme_color: string; background_color: string };

/** The manifest's two colours from its JSON source. A missing or non-string
 *  value throws naming the field — a manifest without them is itself the
 *  defect. */
function manifestColours(json: string): ManifestColours {
  const parsed = JSON.parse(json) as Record<string, unknown>;
  const colour = (field: string): string => {
    const value = parsed[field];
    if (typeof value !== "string" || value === "") {
      throw new Error(`manifest: "${field}" is missing or not a non-empty string`);
    }
    return value;
  };
  return { theme_color: colour("theme_color"), background_color: colour("background_color") };
}

/** Verdict on policy (3) above. Empty = pass. */
function manifestPolicyProblems(colours: ManifestColours): string[] {
  if (colours.background_color !== colours.theme_color) {
    const { theme_color, background_color } = colours;
    return [`manifest: background_color "${background_color}" != theme_color "${theme_color}" (repository policy keeps them equal)`];
  }
  return [];
}

function read(file: string): string {
  return fs.readFileSync(file, "utf8");
}

describe("the authored static theme-color fallback ↔ web/public/manifest.webmanifest", () => {
  const colours = manifestColours(read(MANIFEST_PATH));

  it("manifest: background_color === theme_color (REPOSITORY POLICY — one seamless splash → first status bar; not a platform requirement)", () => {
    expect(manifestPolicyProblems(colours)).toEqual([]);
  });

  it("web/index.html: exactly ONE theme-color meta, inside <head>, equal to the manifest theme_color", () => {
    expect(fallbackProblems("web/index.html", read(SPA_INDEX_PATH), colours.theme_color)).toEqual([]);
  });

  it("host-web/index.html: exactly ONE theme-color meta, inside <head>, equal to the manifest theme_color", () => {
    expect(fallbackProblems("host-web/index.html", read(HOST_INDEX_PATH), colours.theme_color)).toEqual([]);
  });
});

describe("negative controls — the helpers' red paths (pure; fixture strings only)", () => {
  const META = `<meta name="theme-color" content="#0a0c10" />`;
  const doc = (head: string): string =>
    `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n${head}\n  </head>\n  <body></body>\n</html>\n`;
  const MISSING = `fixture: no <meta name="theme-color"> in the source — no pre-boot / splash fallback`;
  const OUTSIDE_HEAD = `fixture: its theme-color meta is not inside a <head>…</head> span — the authored fallback belongs in <head>`;

  // Raw-text decoys. Each carries a literal that would be the RIGHT answer if
  // it were read as markup, so "ignored" can never be mistaken for "found".
  const SCRIPT_DECOY = `<script>
      // a 1990s script-hiding opener, never closed inside the script: <!--
      var stale = '<meta name="theme-color" content="#0a0c10" />';
    </script>`;
  const STYLE_DECOY = `<style>
      /* <meta name="theme-color" content="#0a0c10" /> */
    </style>`;

  it("one meta equal to the manifest colour passes", () => {
    expect(fallbackProblems("fixture", doc(META), "#0a0c10")).toEqual([]);
  });

  it("MISMATCH — the content differs from the manifest colour", () => {
    expect(fallbackProblems("fixture", doc(META), "#112233")).toEqual([
      `fixture: theme-color meta "#0a0c10" != manifest theme_color "#112233"`,
    ]);
  });

  it("MISSING — no theme-color meta at all (a similarly named meta does not count)", () => {
    const html = doc(`<meta name="viewport" content="width=device-width" />\n    <meta name="theme" content="#0a0c10" />`);
    expect(themeColorContents(html)).toEqual([]);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([MISSING]);
  });

  it("DUPLICATE — two theme-color metas", () => {
    const html = doc(`${META}\n    <meta name="theme-color" content="#ffffff" />`);
    expect(themeColorContents(html)).toEqual(["#0a0c10", "#ffffff"]);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([
      `fixture: 2 theme-color metas ("#0a0c10", "#ffffff"), exactly one required`,
    ]);
  });

  it("a commented-out meta is prose, not markup", () => {
    // Only a commented-out meta → still MISSING.
    expect(fallbackProblems("fixture", doc(`<!-- ${META} -->`), "#0a0c10")).toEqual([MISSING]);
    // A commented-out STALE meta beside the real one → neither duplicate nor mismatch.
    const html = doc(`<!-- <meta name="theme-color" content="#ffffff" /> -->\n${META}`);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([]);
  });

  it("tolerates what a formatter may change: attribute order, quote style, line breaks, attribute-name case", () => {
    const html = doc(`<meta\n      content='#0a0c10'\n      NAME="Theme-Color"\n    />`);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([]);
  });

  it("NOT tolerated — an unquoted attribute value is not read (fail closed)", () => {
    // The quoted name still names the meta, but its unquoted content is not
    // read: an EMPTY content, which can never equal the manifest colour.
    const halfQuoted = doc(`<meta name="theme-color" content=#0a0c10 />`);
    expect(themeColorContents(halfQuoted)).toEqual([""]);
    expect(fallbackProblems("fixture", halfQuoted, "#0a0c10")).toEqual([
      `fixture: theme-color meta "" != manifest theme_color "#0a0c10"`,
    ]);
    // Nothing quoted at all: nothing is read, so it is not a theme-color meta.
    const unquoted = doc(`<meta name=theme-color content=#0a0c10 />`);
    expect(themeColorContents(unquoted)).toEqual([]);
    expect(fallbackProblems("fixture", unquoted, "#0a0c10")).toEqual([MISSING]);
  });

  it("raw-text bodies are code, not markup: a theme-color decoy inside <script> and <style> is ignored", () => {
    const decoys = doc(`${SCRIPT_DECOY}\n${STYLE_DECOY}`);
    // Alone they are no fallback at all — even carrying the right value.
    expect(themeColorContents(decoys)).toEqual([]);
    expect(fallbackProblems("fixture", decoys, "#0a0c10")).toEqual([MISSING]);
    // Beside the real meta they are neither a duplicate nor a mismatch…
    expect(fallbackProblems("fixture", doc(`${SCRIPT_DECOY}\n${STYLE_DECOY}\n${META}`), "#0a0c10")).toEqual([]);
    // …while a REAL duplicate around them is still reported, and only the two
    // genuine metas are listed: skipping raw text swallows no real markup.
    const html = doc(`${META}\n${SCRIPT_DECOY}\n${STYLE_DECOY}\n<meta name="theme-color" content="#ffffff" />`);
    expect(themeColorContents(html)).toEqual(["#0a0c10", "#ffffff"]);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([
      `fixture: 2 theme-color metas ("#0a0c10", "#ffffff"), exactly one required`,
    ]);
  });

  it("a `<!--` inside an inline script is code: it must not open a comment over what follows", () => {
    // Raw text is skipped BEFORE comments. The other order would blank the
    // script's `<!--` through the next real `-->` — taking the meta with it.
    const html = doc(`${SCRIPT_DECOY}\n${META}\n<!-- a real comment, after the meta -->`);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([]);
  });

  it("a raw-text element with no close tag runs to the end of the file, as a browser reads it", () => {
    // Everything after an unterminated <style> is style data, not markup.
    const html = doc(`<style>\n      body { color: red; }\n${META}`);
    expect(themeColorContents(html)).toEqual([]);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([MISSING]);
  });

  it("OUTSIDE <head> — the one meta sits after </head>: right count, right value, still red", () => {
    const html = `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n  </head>\n  <body>\n    ${META}\n  </body>\n</html>\n`;
    expect(themeColorContents(html)).toEqual(["#0a0c10"]);
    expect(fallbackProblems("fixture", html, "#0a0c10")).toEqual([OUTSIDE_HEAD]);
  });

  it("OUTSIDE <head> — a document with no closed <head>…</head> cannot vouch for where its meta is", () => {
    // No <head> at all…
    expect(fallbackProblems("fixture", `<html>${META}</html>`, "#0a0c10")).toEqual([OUTSIDE_HEAD]);
    // …and a <head> that never closes.
    expect(fallbackProblems("fixture", `<html><head>${META}</html>`, "#0a0c10")).toEqual([OUTSIDE_HEAD]);
  });

  it("manifest: background_color != theme_color is red; equal passes", () => {
    expect(manifestPolicyProblems({ theme_color: "#0a0c10", background_color: "#112233" })).toEqual([
      `manifest: background_color "#112233" != theme_color "#0a0c10" (repository policy keeps them equal)`,
    ]);
    expect(manifestPolicyProblems({ theme_color: "#0a0c10", background_color: "#0a0c10" })).toEqual([]);
  });

  it("manifest: a missing or non-string colour is refused, naming the field", () => {
    expect(() => manifestColours(`{"name": "x"}`)).toThrow(/"theme_color"/);
    expect(() => manifestColours(`{"theme_color": "#0a0c10"}`)).toThrow(/"background_color"/);
    expect(() => manifestColours(`{"theme_color": 10, "background_color": "#0a0c10"}`)).toThrow(/"theme_color"/);
  });
});
