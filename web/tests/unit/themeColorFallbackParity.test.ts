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
// too: every red verdict (missing / duplicate / mismatch) has a negative
// control built from a fixture string, not just a happy path over the real
// files. They tolerate exactly what a formatter may change — attribute order,
// quote style, line breaks inside the tag, attribute-name case — and nothing
// else. Known limitation: a `>` inside an attribute value ends the tag early;
// no real <meta> carries one.
//
// It lives in web/tests/unit even though one of the surfaces is a host-web
// file: host-web has NO unit lane — web's vitest is the repo's only unit lane
// — and the default node environment makes plain fs reads fine here.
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

/** Blank HTML comments, length-preserving. A commented-out <meta> is prose,
 *  not markup — it must not count. */
function stripHtmlComments(html: string): string {
  return html.replace(/<!--[\s\S]*?-->/g, (comment) => " ".repeat(comment.length));
}

/** Source text of every <meta …> tag (case-insensitive tag name; a tag may
 *  span lines). */
function metaTags(markup: string): string[] {
  return markup.match(/<meta\b[^>]*>/gi) ?? [];
}

/** `attr="value"` pairs of ONE tag, keys lower-cased. Tolerates attribute
 *  order, double / single / no quotes and line breaks inside the tag. */
function attrsOf(tag: string): Map<string, string> {
  const attrs = new Map<string, string>();
  const attr = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  for (const m of tag.matchAll(attr)) {
    attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  }
  return attrs;
}

/** `content` of every <meta name="theme-color"> in document order, comments
 *  excluded. The COMPLETE list, so a duplicate cannot hide behind a match. */
function themeColorContents(html: string): string[] {
  const contents: string[] = [];
  for (const tag of metaTags(stripHtmlComments(html))) {
    const attrs = attrsOf(tag);
    if ((attrs.get("name") ?? "").toLowerCase() === "theme-color") {
      contents.push(attrs.get("content") ?? "");
    }
  }
  return contents;
}

/** Verdicts on ONE document's authored fallback against the manifest colour.
 *  Empty = pass. At most one problem: missing, else duplicate, else mismatch. */
function fallbackProblems(label: string, html: string, manifestThemeColor: string): string[] {
  const contents = themeColorContents(html);
  if (contents.length === 0) {
    return [`${label}: no <meta name="theme-color"> in the source — no pre-boot / splash fallback`];
  }
  if (contents.length > 1) {
    const listed = contents.map((content) => `"${content}"`).join(", ");
    return [`${label}: ${contents.length} theme-color metas (${listed}), exactly one required`];
  }
  const content = contents[0];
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

  it("web/index.html: exactly ONE theme-color meta, equal to the manifest theme_color", () => {
    expect(fallbackProblems("web/index.html", read(SPA_INDEX_PATH), colours.theme_color)).toEqual([]);
  });

  it("host-web/index.html: exactly ONE theme-color meta, equal to the manifest theme_color", () => {
    expect(fallbackProblems("host-web/index.html", read(HOST_INDEX_PATH), colours.theme_color)).toEqual([]);
  });
});

describe("negative controls — the helpers' red paths (pure; fixture strings only)", () => {
  const META = `<meta name="theme-color" content="#0a0c10" />`;
  const doc = (head: string): string =>
    `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n${head}\n  </head>\n  <body></body>\n</html>\n`;
  const MISSING = `fixture: no <meta name="theme-color"> in the source — no pre-boot / splash fallback`;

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
