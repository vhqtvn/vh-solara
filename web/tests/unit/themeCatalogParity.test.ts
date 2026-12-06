// @vitest-environment node
//
// Theme-catalog PARITY GUARD (mechanical — replaces hand-sync vigilance).
//
// The surfaces hand-synced around web/src/themeCatalog.ts (the shared
// single source of truth for BOTH SPAs' curated theme list):
//   1. the catalog itself (ids, light flags, and the swatch the pickers
//      PREVIEW),
//   2. the SPA's palette blocks, which live in TWO stylesheets:
//        - web/src/styles/foundation/tokens.css — the base `:root` (the stock
//          palette an unthemed document falls back to) plus ONE
//          `:root.theme-<id>` block per catalog theme except `custom`/`dark`
//          (a catalog id without a block there silently renders the base
//          palette in the SPA);
//        - web/src/styles/legacy/80-professional-pass.css — imported LAST
//          (styles/main.css) and carrying the ONLY `:root.theme-dark` palette
//          block: the refined default Dark the page actually paints. It beats
//          the base `:root` on specificity wherever it sits.
//   3. the `.theme-<id>` palette blocks in host-web/src/styles/tokens.css
//      (`dark` has no block there: the host `:root` default IS its dark
//      palette),
//   4. the inline pre-paint `ids` / light-marker lists in
//      host-web/index.html (the no-flash head script — a catalog id missing
//      there costs a one-paint flash; a wrong light entry costs wrong
//      shadows/color-scheme).
// This test fs-reads these files and asserts set equality against the
// catalog, so editing any one surface without the others fails
// `npm run test:unit` instead of shipping silent drift.
//
// It guards TWO levels:
//   EXISTENCE — the id / light-flag set equality above, plus WHERE the SPA's
//   palette blocks may live (one `dark` block, in the pass; none anywhere
//   else);
//   VALUES — the catalog swatch the pickers PREVIEW must be the colour the
//   palette blocks APPLY, and the SPA and host palettes must agree with each
//   other. A block that exists but carries a stale colour used to pass the
//   id-level guard silently; the value level turns that into a failure that
//   names the pairing, theme and token.
//
// It lives in web/tests/unit even though two of the surfaces are host-web
// files: host-web has NO unit lane — web's vitest is the repo's only unit
// lane — and the default node environment makes plain fs reads fine here.
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { THEMES, type ThemeDef } from "../../src/themeCatalog";

const here = path.dirname(fileURLToPath(import.meta.url)); // web/tests/unit
const repoRoot = path.resolve(here, "..", "..", "..");
const SPA_SRC = path.join(repoRoot, "web", "src");
const SPA_TOKENS_PATH = path.join(SPA_SRC, "styles", "foundation", "tokens.css");
const SPA_PASS_PATH = path.join(SPA_SRC, "styles", "legacy", "80-professional-pass.css");
const TOKENS_PATH = path.join(repoRoot, "host-web", "src", "styles", "tokens.css");
const INDEX_HTML_PATH = path.join(repoRoot, "host-web", "index.html");

// Deliberately absent from BOTH host-web surfaces (documented in the
// tokens.css file header and the index.html script itself):
//  - "custom": the SPA's user-built theme — applied via inline CSS vars, no
//    palette block, never offered in the host picker;
//  - "dark": dark IS the host's :root default palette (there is deliberately
//    no .theme-dark block), and the pre-paint script guards
//    `id !== "dark"` separately, so the inline ids list omits it too.
// On the SPA side `custom` is absent for the same reason, and `dark` has no
// block in foundation/tokens.css because its palette block is the
// professional pass's `:root.theme-dark` — asserted on its own below.
const EXEMPT = new Set(["custom", "dark"]);

const catalogIds = THEMES.map((t) => t.id);
const expectedIds = new Set(catalogIds.filter((id) => !EXEMPT.has(id)));
const expectedLightIds = new Set(THEMES.filter((t) => t.light).map((t) => t.id));

/** Comma-wrapped inline list (",dim,midnight,…,") → ["dim","midnight",…]. */
function parseInlineList(raw: string): string[] {
  const body = raw.replace(/^,/, "").replace(/,$/, "");
  return body === "" ? [] : body.split(",");
}

const tokens = fs.readFileSync(TOKENS_PATH, "utf8");
const spaTokens = fs.readFileSync(SPA_TOKENS_PATH, "utf8");
const spaPass = fs.readFileSync(SPA_PASS_PATH, "utf8");
const indexHtml = fs.readFileSync(INDEX_HTML_PATH, "utf8");

/** CSS with its comments removed — the shape every regex below consumes. */
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Ids of a stylesheet's `:root.theme-<id> {` palette blocks, in source order. */
const themeBlockIds = (css: string) => [...strip(css).matchAll(/:root\.theme-([a-z0-9-]+)\s*\{/g)].map((m) => m[1]);

/** Every `.css` file under `dir`, recursively. */
function cssFilesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...cssFilesUnder(p));
    else if (ent.isFile() && ent.name.endsWith(".css")) out.push(p);
  }
  return out;
}

// `:root.theme-<id> {` palette blocks — each file's only .theme-* selectors
// shaped like a palette block (the `:root.host-theme-light` marker block does
// not match this shape).
const cssThemeIds = themeBlockIds(tokens);

// The SPA's foundation file also carries the generic light MARKER block
// `:root.theme-light-scoped { … }` (the class applyTheme toggles for every
// light theme; NOT a catalog id), which matches the pattern too, so it is
// excluded by name.
const SPA_MARKER_CLASSES = new Set(["light-scoped"]);
const spaCssThemeIds = themeBlockIds(spaTokens).filter((id) => !SPA_MARKER_CLASSES.has(id));
const spaPassThemeIds = themeBlockIds(spaPass).filter((id) => !SPA_MARKER_CLASSES.has(id));

// The inline comma-wrapped lists: `var ids = ",…,";` for the full id set, and
// the `",…,".indexOf(` literal inside the light-marker branch for lightIds.
const idsLiteral = indexHtml.match(/var ids\s*=\s*"([^"]*)"/)?.[1];
const lightLiteral = indexHtml.match(/"(,[a-z0-9-]+(?:,[a-z0-9-]+)*,?)"\.indexOf\(/)?.[1];

describe("theme catalog ↔ host-web parity guard (existence)", () => {
  it("catalog ids are unique and the exemptions are real catalog entries", () => {
    expect(new Set(catalogIds).size, "no duplicate catalog ids").toBe(catalogIds.length);
    for (const id of EXEMPT) {
      expect(catalogIds, `"${id}" is still a catalog id (exemption is valid)`).toContain(id);
    }
  });

  it("every catalog theme (except custom/dark) has a :root.theme-<id> palette block — and no extras", () => {
    expect([...new Set(cssThemeIds)].sort()).toEqual([...expectedIds].sort());
  });

  it("every catalog theme (except custom/dark) has a :root.theme-<id> palette block in the SPA's foundation/tokens.css — and no extras", () => {
    expect([...new Set(spaCssThemeIds)].sort()).toEqual([...expectedIds].sort());
  });

  it("the SPA's dark palette is defined in ONE place: exactly one :root.theme-dark block, in the professional pass — and none in foundation", () => {
    // A second definition anywhere is exactly the drift this guard exists
    // for: the file the VALUE model reads last would win silently.
    expect(spaPassThemeIds, "palette blocks in legacy/80-professional-pass.css").toEqual(["dark"]);
    expect(spaCssThemeIds, "foundation/tokens.css declares dark again").not.toContain("dark");
  });

  it("no other stylesheet under web/src declares a palette-shaped :root.theme-<id> block", () => {
    // "Palette-shaped" = the selector is exactly `:root.theme-<id>` (a CSS
    // module's `:global(:root.theme-<id>)` wrapper included) with no
    // descendant part, so consumer rules such as
    // `:root.theme-light-scoped .md pre { … }` do not match. Such a block
    // anywhere else would be a palette definition the VALUE guard's
    // two-file model below cannot see. (A text scan of the .css files only:
    // it does not see other selector shapes or JS-injected CSS — the
    // real-browser twin, web/tests/e2e/theme-palette.spec.ts, backstops
    // those.)
    const PALETTE_BLOCK = /:root\.theme-([a-z0-9-]+)\)?\s*\{/g;
    const paletteFiles = new Set([SPA_TOKENS_PATH, SPA_PASS_PATH]);
    const offenders: string[] = [];
    for (const file of cssFilesUnder(SPA_SRC)) {
      if (paletteFiles.has(file)) continue;
      const ids = [...new Set([...strip(fs.readFileSync(file, "utf8")).matchAll(PALETTE_BLOCK)].map((m) => m[1]))];
      if (ids.length > 0) offenders.push(`${path.relative(repoRoot, file)}: ${ids.join(", ")}`);
    }
    expect(offenders, "palette blocks outside foundation/tokens.css and the professional pass").toEqual([]);
  });

  it("the inline pre-paint ids list equals the catalog (except custom/dark) — no extras either way", () => {
    expect(idsLiteral, "host-web/index.html still declares `var ids = …`").toBeDefined();
    expect(parseInlineList(idsLiteral!).sort()).toEqual([...expectedIds].sort());
  });

  it("the inline lightIds list equals exactly the catalog ids flagged light", () => {
    expect(
      lightLiteral,
      "host-web/index.html still carries the `,light,…`.indexOf( lightIds literal",
    ).toBeDefined();
    expect(parseInlineList(lightLiteral!).sort()).toEqual([...expectedLightIds].sort());
  });
});

// ---------------------------------------------------------------------------
// VALUE parity
// ---------------------------------------------------------------------------

/** Which pair of surfaces a compared value sits between. */
type Pairing = "catalog→spa" | "catalog→host" | "spa→host";
type Surface = "catalog" | "spa" | "host";

/** A compared value that disagrees between two surfaces (normalised hex). */
interface Drift {
  pairing: Pairing;
  theme: string;
  token: string;
  /** The previewed / expected side: the catalog swatch, or the SPA's --fg-dim. */
  expected: string;
  /** The applied / other side: the palette block's value. */
  actual: string;
}

/** A comparison the guard could not make because a side is not a hex literal. */
interface Skipped {
  surface: Surface;
  theme: string;
  token: string;
  value: string;
}

interface Report {
  compared: number;
  drift: Drift[];
  /** Tokens no declaration resolves to — a theme that lost its palette. */
  unresolved: string[];
  skipped: Skipped[];
}

const SWATCH_KEYS = ["bg", "fg", "accent", "accent2"] as const;
const HOST_KEYS = ["bg", "fg", "accent"] as const;

/** Swatch key → the custom property that carries that colour on a surface. */
const SPA_TOKEN: Record<(typeof SWATCH_KEYS)[number], string> = {
  bg: "--bg",
  fg: "--fg",
  accent: "--accent",
  accent2: "--accent-2",
};
const HOST_TOKEN: Record<(typeof HOST_KEYS)[number], string> = { bg: "--bg", fg: "--fg", accent: "--accent" };

type RootBlock = { selectors: string[]; decls: [name: string, value: string][] };

/**
 * Bare-root custom-property blocks (`:root`, `:root.theme-<id>`, the light
 * marker blocks), in source order. Only selector lists made purely of such
 * selectors count: `:root.theme-x .consumer { … }` rules are not token blocks.
 */
function rootBlocks(css: string): RootBlock[] {
  const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: RootBlock[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    const selectors = m[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!selectors.every((s) => /^:root(?:\.[A-Za-z0-9_-]+)?$/.test(s))) continue;
    const decls: RootBlock["decls"] = [];
    for (const d of m[2].split(";")) {
      const i = d.indexOf(":");
      if (i < 0 || !d.slice(0, i).trim().startsWith("--")) continue;
      decls.push([d.slice(0, i).trim(), d.slice(i + 1).trim()]);
    }
    out.push({ selectors, decls });
  }
  return out;
}

/**
 * Every BLOCK at-rule header of comment-stripped CSS, counted by a method
 * that shares no code with atRuleBodies(): an at-keyword opening a prelude —
 * at the start of the file or right after `{`, `}` or `;` — followed by a
 * block. The brace is LOOKED BEHIND, never consumed: a consuming `[{};]`
 * swallowed the `{` that opens an at-rule nested directly inside another
 * block, so that header — which follows it — went uncounted, and the "not
 * vacuous" comparison below would have raised a false alarm on the pass's
 * first nested at-rule. (String-blind: a string literal that itself contains
 * `@media … {` over-counts and fails the comparison — loudly, the right
 * direction.)
 */
const atRuleHeaders = (css: string) => [...css.matchAll(/(?:^|(?<=[{};]))\s*(@[-a-zA-Z]+)[^{};]*\{/g)].map((m) => m[1]);

/**
 * The body text of every block at-rule (`@media { … }`, `@keyframes { … }`,
 * nested ones included) in comment-stripped CSS: the text between the braces
 * of a block whose prelude starts with `@`. A block is classified by its OWN
 * prelude — the text since the last `{`, `}` or `;` — so an at-rule opened
 * inside another block (an at-rule or a plain rule) is collected on its own,
 * and its text is part of the enclosing at-rule's body as well: a `:root`
 * nested at any depth lands in at least one collected body. String literals
 * are skipped — closing quote INCLUDED — so a brace inside `content: "{"`
 * cannot change the nesting. (The closing quote used to be left under the
 * loop cursor and re-entered as an OPENING one, which swallowed every
 * at-rule after the file's first string literal; the "not vacuous" test
 * below keeps that from coming back unnoticed.)
 */
function atRuleBodies(css: string): string[] {
  const out: string[] = [];
  const stack: { atRule: boolean; bodyFrom: number }[] = [];
  let preludeFrom = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      i++;
      while (i < css.length && css[i] !== c) i += css[i] === "\\" ? 2 : 1;
      continue; // `i` is ON the closing quote; the loop's i++ steps past it
    }
    if (c === "{") {
      // Classified by its OWN prelude: an at-rule nested in any block (an
      // at-rule or a plain rule) is an at-rule frame of its own, so its body
      // is collected too.
      stack.push({ atRule: css.slice(preludeFrom, i).trim().startsWith("@"), bodyFrom: i + 1 });
      preludeFrom = i + 1;
    } else if (c === "}") {
      const frame = stack.pop();
      if (frame?.atRule) out.push(css.slice(frame.bodyFrom, i));
      preludeFrom = i + 1;
    } else if (c === ";") {
      preludeFrom = i + 1;
    }
  }
  return out;
}

/**
 * The custom-property environment the browser computes for one theme: the
 * bare `:root` blocks first (specificity 0,1,0 — they lose to any class block
 * wherever they sit), then every matching class block in source order (equal
 * specificity decides by source order, exactly as in the cascade).
 */
function envFor(css: string, applies: (selector: string) => boolean): Map<string, string> {
  const env = new Map<string, string>();
  const matching = rootBlocks(css).filter((b) => b.selectors.some(applies));
  for (const barePass of [true, false]) {
    for (const b of matching) {
      if (b.selectors.every((s) => s === ":root") !== barePass) continue;
      for (const [name, value] of b.decls) env.set(name, value);
    }
  }
  return env;
}

// The marker class each runtime sets alongside the theme class for light
// themes (web/src/theme.ts → `theme-light-scoped`; host-web/src/theme.ts →
// `host-theme-light`). Dark themes never carry it.
const spaEnv = (css: string, t: ThemeDef) =>
  envFor(
    css,
    (s) => s === ":root" || s === `:root.theme-${t.id}` || (Boolean(t.light) && s === ":root.theme-light-scoped"),
  );
const hostEnv = (css: string, t: ThemeDef) =>
  envFor(
    css,
    (s) => s === ":root" || s === `:root.theme-${t.id}` || (Boolean(t.light) && s === ":root.host-theme-light"),
  );

/**
 * The SPA surface the VALUE guard models: foundation/tokens.css FIRST, the
 * professional pass LAST — exactly the @import order of styles/main.css
 * (tokens.css is the first import, 80-professional-pass.css the last). Over
 * that concatenation `envFor` IS the cascade for custom properties on <html>:
 * the bare `:root` blocks (the stock base, then the pass's own layout tokens)
 * lose to any class block, and a theme's class blocks apply in source order.
 * So `dark` — the one theme with no foundation block — resolves the base
 * `:root` refined by the pass's `:root.theme-dark`, which is what the page
 * paints. (The model is exact only while every root block it reads is
 * unconditional: the two token files carry no at-rule at all, and the pass
 * is asserted to keep every `:root` selector out of its at-rule bodies.)
 */
const spaSurface = `${spaTokens}\n${spaPass}`;

/**
 * Normalise a colour for comparison: hex case, 3-digit shorthand and
 * surrounding whitespace collapse to one lowercase `#rrggbb` form. Returns
 * null for anything that is not a plain hex literal (var(), color-mix(),
 * named colours, rgb()…) — those are skipped and counted, never compared.
 */
function normaliseHex(value: string): string | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((c) => c + c).join("") : m[1];
  return "#" + h.toLowerCase();
}

/**
 * Compare every guarded value across the three pairings. `themes`, `spaCss`
 * and `hostCss` are parameters so the "bites" tests below can feed in-memory
 * mutations of each surface — the real files are never touched.
 */
function parity(themes: ThemeDef[], spaCss: string, hostCss: string): Report {
  const report: Report = { compared: 0, drift: [], unresolved: [], skipped: [] };
  const check = (
    pairing: Pairing,
    theme: string,
    token: string,
    expectedRaw: string | undefined,
    expectedSurface: Surface,
    actualRaw: string | undefined,
    actualSurface: Surface,
  ) => {
    if (expectedRaw === undefined || actualRaw === undefined) {
      const missing = [expectedRaw === undefined ? expectedSurface : "", actualRaw === undefined ? actualSurface : ""]
        .filter(Boolean)
        .join(" + ");
      report.unresolved.push(`${pairing} ${theme} ${token}: no declaration resolves on ${missing}`);
      return;
    }
    const expected = normaliseHex(expectedRaw);
    const actual = normaliseHex(actualRaw);
    // A non-literal colour cannot be compared as hex. It is skipped — but
    // COUNTED: every skip must be ledgered in EXPECTED_NON_LITERAL or the
    // guard fails, so a var()/color-mix() can never slip past unmeasured.
    if (expected === null) {
      report.skipped.push({ surface: expectedSurface, theme, token, value: expectedRaw });
      return;
    }
    if (actual === null) {
      report.skipped.push({ surface: actualSurface, theme, token, value: actualRaw });
      return;
    }
    report.compared++;
    if (expected !== actual) report.drift.push({ pairing, theme, token, expected, actual });
  };

  // `custom` is exempt from VALUE parity: its catalog swatch is a placeholder
  // (the picker previews the user's live customTheme() instead) and it has no
  // palette block on any surface — it applies inline CSS vars.
  for (const t of themes) {
    if (t.id === "custom") continue;
    const spa = spaEnv(spaCss, t);
    const host = hostEnv(hostCss, t);
    for (const key of SWATCH_KEYS) {
      check("catalog→spa", t.id, SPA_TOKEN[key], t.swatch[key], "catalog", spa.get(SPA_TOKEN[key]), "spa");
    }
    // `dark` has no block on the host: it resolves the :root default, which
    // IS the host's dark palette.
    for (const key of HOST_KEYS) {
      check("catalog→host", t.id, HOST_TOKEN[key], t.swatch[key], "catalog", host.get(HOST_TOKEN[key]), "host");
    }
    // The host mirrors the SPA's --fg-dim in every theme — for `dark`, the
    // pass's value against the host :root default.
    check("spa→host", t.id, "--fg-dim", spa.get("--fg-dim"), "spa", host.get("--fg-dim"), "host");
  }
  return report;
}

/**
 * Pre-existing VALUE drift between two surfaces, pinned on BOTH sides so the
 * drift can neither grow nor hide:
 *   - the same key drifting to any OTHER value is new drift → fails;
 *   - the key no longer drifting (either side was fixed) makes the entry
 *   - stale → fails until it is deleted.
 * EMPTY: the catalog `dark` swatch and the host dark default both follow the
 * palette the SPA paints (the professional pass's `:root.theme-dark`), so
 * every guarded value agrees on all three surfaces. A drift may be parked
 * here only with exactly its two colours — copy them from the
 * `DRIFT <pairing> <theme> <token>: <expected> ≠ <actual>` line the failure
 * prints — and only while it is a known, deliberate palette decision.
 */
const KNOWN_DRIFT: Drift[] = [];

/**
 * Non-literal colour values (var(), color-mix(), named colours…) whose
 * comparison the guard skips. EMPTY today: every guarded value on every
 * surface is a hex literal. The list is asserted exactly, so introducing a
 * non-literal into a palette block fails until the entry is added here with
 * a reason — a skip is always counted, never silent.
 */
const EXPECTED_NON_LITERAL: Skipped[] = [];

const fmtDrift = (d: Drift) => `${d.pairing} ${d.theme} ${d.token}: ${d.expected} ≠ ${d.actual}`;
const sameKey = (a: Drift, b: Drift) => a.pairing === b.pairing && a.theme === b.theme && a.token === b.token;
const sameSkip = (a: Skipped, b: Skipped) =>
  a.surface === b.surface && a.theme === b.theme && a.token === b.token && a.value === b.value;

/** Drift on one pairing that the ledger does not pin exactly. */
const unledgered = (r: Report, pairing: Pairing, ledger: Drift[] = KNOWN_DRIFT) =>
  r.drift.filter(
    (d) => d.pairing === pairing && !ledger.some((k) => sameKey(k, d) && k.expected === d.expected && k.actual === d.actual),
  );

/** Everything wrong with the drift set relative to the ledger: new drift, drifted-again drift, stale entries. */
function driftProblems(r: Report, ledger: Drift[] = KNOWN_DRIFT): string[] {
  const out: string[] = [];
  for (const d of r.drift) {
    if (!ledger.some((k) => sameKey(k, d) && k.expected === d.expected && k.actual === d.actual)) {
      out.push(`DRIFT ${fmtDrift(d)}`);
    }
  }
  for (const k of ledger) {
    if (!r.drift.some((d) => sameKey(k, d))) {
      out.push(`stale ledger entry: ${k.pairing} ${k.theme} ${k.token} no longer drifts — delete it from KNOWN_DRIFT`);
    }
  }
  return out;
}

/** Everything wrong with the skip set relative to its ledger. */
function skipProblems(r: Report): string[] {
  const out: string[] = [];
  for (const s of r.skipped) {
    if (!EXPECTED_NON_LITERAL.some((e) => sameSkip(e, s))) {
      out.push(`UNLEDGERED non-literal value: ${s.surface} ${s.theme} ${s.token} = ${s.value}`);
    }
  }
  for (const e of EXPECTED_NON_LITERAL) {
    if (!r.skipped.some((s) => sameSkip(e, s))) {
      out.push(`stale non-literal ledger entry: ${e.surface} ${e.theme} ${e.token} = ${e.value} — delete it`);
    }
  }
  return out;
}

// Nord is the mutation subject of the "bites" tests below, and `dark` joins
// it wherever the two surfaces resolve a theme differently (the pass's block
// on the SPA side, the :root default on the host). Their real palette values
// are read back from the surfaces themselves — never hand-copied here, so the
// tests keep working when a palette is retuned.
const NORD = THEMES.find((t) => t.id === "nord")!;
const DARK = THEMES.find((t) => t.id === "dark")!;
const hex = (v: string | undefined) => {
  if (v === undefined) throw new Error("expected a value");
  const n = normaliseHex(v);
  if (n === null) throw new Error(`expected a hex literal, got "${v}"`);
  return n;
};
const realAccent = () => hex(NORD.swatch.accent);
const realHostDim = () => hex(hostEnv(tokens, NORD).get("--fg-dim"));
const realDarkAccent = () => hex(DARK.swatch.accent);
const realSpaDarkDim = () => hex(spaEnv(spaSurface, DARK).get("--fg-dim"));

/** `run` with one LATE declaration appended to the file of a pairing's applied side —
 *  an override the real cascade would honour (later, equal-specificity block).
 *  On the SPA side "late" means after the pass: still the last word. */
function withLate(pairing: Pairing, theme: string, decl: string): Report {
  const onHost = pairing !== "catalog→spa";
  // `dark` has no host block — it resolves the host :root, so that is where
  // an override of its host value has to go.
  const selector = onHost && theme === "dark" ? ":root" : `:root.theme-${theme}`;
  const css = `\n${selector} { ${decl} }\n`;
  return onHost ? parity(THEMES, spaSurface, tokens + css) : parity(THEMES, spaSurface + css, tokens);
}

describe("theme catalog ↔ palette VALUE parity guard", () => {
  const run = (themes: ThemeDef[] = THEMES, spaCss: string = spaSurface, hostCss: string = tokens) =>
    parity(themes, spaCss, hostCss);

  it("foundation/tokens.css and the host tokens keep every root token block unconditional (no at-rule at all)", () => {
    const atRule = /@(media|supports|layer|container)\b/;
    expect(strip(spaTokens)).not.toMatch(atRule);
    expect(strip(tokens)).not.toMatch(atRule);
  });

  it("the professional pass keeps every :root block unconditional: no at-rule body contains a :root selector (the guard models no at-rule cascade)", () => {
    // The pass DOES carry @media blocks (reduced-motion, narrow layouts) —
    // harmless only while none of them nests a :root selector. The moment
    // one does, the block parser would read it as unconditional and the
    // model below would be silently wrong, so this fails first, loudly.
    // (It says something only if atRuleBodies really collects those bodies
    // — asserted by the "not vacuous" test right below.)
    const nested = atRuleBodies(strip(spaPass)).filter((body) => body.includes(":root"));
    expect(nested, "a :root selector inside an at-rule of legacy/80-professional-pass.css").toEqual([]);
  });

  it("bites: a :root block nested in an at-rule is exactly what the pass precondition catches", () => {
    const conditional = ":root { --a: 1; }\n@media (prefers-color-scheme: dark) {\n  :root.theme-dark { --a: 2; }\n}\n";
    // The precondition sees it …
    expect(atRuleBodies(conditional).filter((body) => body.includes(":root"))).toHaveLength(1);
    // … which matters, because the block parser cannot: it would resolve --a
    // to 2 for every user, unconditionally.
    expect(envFor(conditional, (s) => s === ":root.theme-dark").get("--a")).toBe("2");
  });

  it("the pass precondition is not vacuous: atRuleBodies accounts for every at-rule in the real pass", () => {
    // The precondition above can only catch a nested :root if the tokeniser
    // actually reaches the at-rules. It used not to: it stopped one character
    // short of a closing quote, the loop re-entered that quote as an OPENING
    // one and swallowed everything up to the next quote as string content —
    // so on the real pass (its first string literal, [role="button"], sits
    // above the first at-rule) it collected ZERO at-rule bodies and the
    // precondition passed on nothing. This counts the at-rule headers by a
    // method that shares no code with the tokeniser (atRuleHeaders, above)
    // and expects one collected body per header. (String-blind on purpose:
    // a string literal that itself contains `@media … {` over-counts and
    // fails here — loudly, which is the right direction.)
    const stripped = strip(spaPass);
    const headers = atRuleHeaders(stripped);
    expect(headers.length, "the pass still carries block at-rules").toBeGreaterThan(0);
    expect(atRuleBodies(stripped), `${headers.length} at-rule headers: ${headers.join(", ")}`).toHaveLength(headers.length);
  });

  it("bites: a string literal BEFORE an at-rule does not hide that at-rule's :root selector", () => {
    // The shape of the real pass: a string literal in an ordinary rule,
    // then an at-rule nesting a root block. The precondition must report it.
    const quoted = [
      ':where(a, input, [role="button"]):focus-visible { outline: 2px solid var(--accent); }',
      "@media (prefers-color-scheme: dark) {",
      "  :root.theme-dark { --a: 2; }",
      "}",
    ].join("\n");
    expect(atRuleBodies(quoted), "the at-rule body is collected").toHaveLength(1);
    expect(atRuleBodies(quoted).filter((body) => body.includes(":root"))).toHaveLength(1);
  });

  it("atRuleBodies reads every block at-rule — nesting included — and nothing a string literal contains", () => {
    const css = [
      ":root { --a: 1; }", // no at-rule here
      '.x[role="button"] { content: "{"; }', // double-quoted, a brace inside
      ".y::after { content: '}'; }", // single-quoted
      '.z::after { content: "a\\\"}"; }', // an escaped quote inside the literal
      "@media (max-width: 760px) { .a { color: red } }", // one level
      "@supports (display: grid) { @media print { .b { color: blue } } }", // an at-rule nested in an at-rule, no :root inside: two bodies
      "@supports (hover: hover) { @media print { :root { --c: 3 } } }", // nested again, AROUND a root block: two bodies, each carrying :root
      '@import url("x.css");', // blockless: no body
    ].join("\n");
    // One body per BLOCK at-rule, pushed as its block closes (so a nested
    // at-rule's body precedes its parent's — the consumers only filter; the
    // list is sorted here anyway). Plain rules contribute no body, and an
    // outer at-rule's body is the whole text it encloses.
    expect(atRuleBodies(css).map((body) => body.trim()).sort()).toEqual([
      ".a { color: red }", // the @media (max-width) body is its only child
      ".b { color: blue }", // @media print
      ":root { --c: 3 }", // the nested @media print body
      "@media print { .b { color: blue } }", // the @supports (display) body is the inner @media
      "@media print { :root { --c: 3 } }", // the @supports (hover) body likewise
    ]);
    // What the precondition consumes: a :root nested TWO at-rules deep is
    // reported — twice over, in the nested at-rule's own body and in the
    // enclosing one. (The top-level :root above sits in no at-rule body.)
    expect(atRuleBodies(css).filter((body) => body.includes(":root"))).toHaveLength(2);
  });

  it("the header count and atRuleBodies agree on a nested at-rule too — the pass growing one is no false alarm", () => {
    // The "not vacuous" test equates two independent counts on the real pass.
    // They must stay equal once an at-rule sits inside another block: the
    // counter reads its header (an at-keyword right after `{`, `}` or `;`),
    // and the tokeniser collects its body on its own, by its own prelude —
    // one header, one body. Same shape as the pass: a string literal above
    // the at-rules, plain rules and a keyframes block between them.
    const css = strip(
      [
        ':where(a, input, [role="button"]):focus-visible { outline: 2px solid var(--accent); }',
        "@media (prefers-reduced-motion: no-preference) { @supports (display: grid) { .a { color: red } } }",
        "@keyframes spin { from { transform: none } to { transform: rotate(1turn) } }",
        ".b { @media print { color: blue } }", // CSS nesting: an at-rule inside a plain rule
        "@media (max-width: 760px) { .c { color: green } }",
      ].join("\n"),
    );
    const headers = atRuleHeaders(css);
    expect(headers).toEqual(["@media", "@supports", "@keyframes", "@media", "@media"]);
    expect(atRuleBodies(css)).toHaveLength(headers.length);
    // And the precondition's filter still reports a :root at any depth: in
    // the inner @supports body and in the @media body that encloses it.
    const withRoot = css.replace(".a { color: red }", ":root { --a: 2 }");
    expect(atRuleBodies(withRoot).filter((body) => body.includes(":root"))).toHaveLength(2);
  });

  it("every guarded value resolves on every surface — no theme lost a palette declaration", () => {
    const r = run();
    expect(r.unresolved, `compared ${r.compared} values`).toEqual([]);
  });

  it("catalog swatch == the SPA's painted palette (bg, fg, accent, accent-2) for every theme: its foundation block, or for `dark` the professional pass's block over the base :root", () => {
    expect(unledgered(run(), "catalog→spa").map(fmtDrift)).toEqual([]);
  });

  it("catalog swatch == the host-web palette (bg, fg, accent) for every theme with a palette; dark compares against the host :root defaults", () => {
    expect(unledgered(run(), "catalog→host").map(fmtDrift)).toEqual([]);
  });

  it("SPA --fg-dim == host --fg-dim for every theme; dark compares the pass's value against the host :root default", () => {
    expect(unledgered(run(), "spa→host").map(fmtDrift)).toEqual([]);
  });

  it("no comparison is skipped silently: every non-literal value is counted and must be ledgered", () => {
    const r = run();
    expect(skipProblems(r), `compared ${r.compared} values, skipped ${r.skipped.length}`).toEqual([]);
  });

  it("the drift ledger is exact: every real drift is pinned on both sides, and no entry is stale", () => {
    expect(driftProblems(run())).toEqual([]);
  });

  it("bites: ONE changed catalog swatch value turns red on both palette surfaces", () => {
    const mutated: ThemeDef[] = THEMES.map((t) =>
      t.id === "nord" ? { ...t, swatch: { ...t.swatch, accent: "#ABCDEF" } } : t,
    );
    expect(mutated, "mutation applied").not.toBe(THEMES);
    const real = hex(NORD.swatch.accent);
    expect(run(mutated).drift).toEqual(
      expect.arrayContaining([
        { pairing: "catalog→spa", theme: "nord", token: "--accent", expected: "#abcdef", actual: real },
        { pairing: "catalog→host", theme: "nord", token: "--accent", expected: "#abcdef", actual: real },
      ]),
    );
    // … and the ledger does not cover it.
    expect(driftProblems(run(mutated))).toEqual(
      expect.arrayContaining([
        `DRIFT catalog→spa nord --accent: #abcdef ≠ ${real}`,
        `DRIFT catalog→host nord --accent: #abcdef ≠ ${real}`,
      ]),
    );
  });

  it("bites: ONE changed `dark` swatch value turns red on both palette surfaces (the pass's block, and the host :root default)", () => {
    const mutated: ThemeDef[] = THEMES.map((t) =>
      t.id === "dark" ? { ...t, swatch: { ...t.swatch, accent: "#ABCDEF" } } : t,
    );
    const real = realDarkAccent();
    expect(driftProblems(run(mutated))).toEqual(
      expect.arrayContaining([
        `DRIFT catalog→spa dark --accent: #abcdef ≠ ${real}`,
        `DRIFT catalog→host dark --accent: #abcdef ≠ ${real}`,
      ]),
    );
  });

  it("bites: ONE changed SPA value turns red (a late block overriding the palette, exactly as the cascade would)", () => {
    expect(spaTokens, "mutation target present").toContain(":root.theme-nord {");
    const late = (decl: string) => spaSurface + `\n:root.theme-nord { ${decl} }\n`;
    // --accent is compared against the catalog …
    expect(run(THEMES, late("--accent: #ABCDEF;"), tokens).drift).toContainEqual({
      pairing: "catalog→spa",
      theme: "nord",
      token: "--accent",
      expected: realAccent(),
      actual: "#abcdef",
    });
    // … --fg-dim against the host mirror.
    expect(run(THEMES, late("--fg-dim: #ABCDEF;"), tokens).drift).toContainEqual({
      pairing: "spa→host",
      theme: "nord",
      token: "--fg-dim",
      expected: "#abcdef",
      actual: realHostDim(),
    });
    // `dark` is compared against the professional pass's block, so a late
    // refinement of it is red too …
    expect(run(THEMES, spaSurface + "\n:root.theme-dark { --accent: #ABCDEF; }\n", tokens).drift).toContainEqual({
      pairing: "catalog→spa",
      theme: "dark",
      token: "--accent",
      expected: realDarkAccent(),
      actual: "#abcdef",
    });
    // … and so is an edit INSIDE that block — the declaration the model reads
    // as dark's definition (looked up from the catalog, not hand-copied).
    const decl = `--accent: ${DARK.swatch.accent};`;
    expect(spaPass, "mutation target present in the pass").toContain(decl);
    expect(run(THEMES, `${spaTokens}\n${spaPass.replace(decl, "--accent: #ABCDEF;")}`, tokens).drift).toContainEqual({
      pairing: "catalog→spa",
      theme: "dark",
      token: "--accent",
      expected: realDarkAccent(),
      actual: "#abcdef",
    });
  });

  it("bites: ONE changed host value turns red", () => {
    expect(tokens, "mutation target present").toContain(":root.theme-nord {");
    const late = tokens + "\n:root.theme-nord { --accent: #ABCDEF; }\n";
    expect(run(THEMES, spaSurface, late).drift).toContainEqual({
      pairing: "catalog→host",
      theme: "nord",
      token: "--accent",
      expected: realAccent(),
      actual: "#abcdef",
    });
    // `dark` resolves the host :root default — on both pairings that read it.
    expect(withLate("catalog→host", "dark", "--accent: #ABCDEF;").drift).toContainEqual({
      pairing: "catalog→host",
      theme: "dark",
      token: "--accent",
      expected: realDarkAccent(),
      actual: "#abcdef",
    });
    expect(withLate("spa→host", "dark", "--fg-dim: #ABCDEF;").drift).toContainEqual({
      pairing: "spa→host",
      theme: "dark",
      token: "--fg-dim",
      expected: realSpaDarkDim(),
      actual: "#abcdef",
    });
  });

  it("bites: a non-literal palette value (var()) is skipped LOUDLY — counted, and red until ledgered", () => {
    const late = spaSurface + "\n:root.theme-nord { --accent: var(--accent-2); }\n";
    const r = run(THEMES, late, tokens);
    expect(r.skipped).toContainEqual({ surface: "spa", theme: "nord", token: "--accent", value: "var(--accent-2)" });
    expect(skipProblems(r)).toEqual(["UNLEDGERED non-literal value: spa nord --accent = var(--accent-2)"]);
  });

  // The three ratchet tests below drive the ledger with a SYNTHETIC drift,
  // in memory: the real ledger is empty, so there is nothing real to pin,
  // heal or worsen. A late host override of Nord's --accent is the drift; a
  // one-entry ledger holding exactly that drift is "the known one".
  const NORD_PIN: Drift = { pairing: "catalog→host", theme: "nord", token: "--accent", expected: realAccent(), actual: "#abcdef" };
  const nordHost = (decl: string) => run(THEMES, spaSurface, tokens + `\n:root.theme-nord { ${decl} }\n`);

  it("bites: a ledgered drift is accepted only with exactly its two colours", () => {
    const drifted = nordHost("--accent: #ABCDEF;");
    expect(drifted.drift, "the pinned drift is real in this run").toContainEqual(NORD_PIN);
    // Pinned on both sides → clean …
    expect(driftProblems(drifted, [NORD_PIN])).toEqual([]);
    // … but a ledger entry naming any other colour does not cover it.
    expect(driftProblems(drifted, [{ ...NORD_PIN, actual: "#000000" }])).toEqual([`DRIFT ${fmtDrift(NORD_PIN)}`]);
  });

  it("bites: fixing a ledgered drift without deleting its entry turns the ratchet red (stale entry)", () => {
    const healed = nordHost(`--accent: ${NORD.swatch.accent};`);
    expect(healed.drift.some((d) => sameKey(d, NORD_PIN)), "healed: the key no longer drifts").toBe(false);
    expect(driftProblems(healed, [NORD_PIN])).toEqual([
      "stale ledger entry: catalog→host nord --accent no longer drifts — delete it from KNOWN_DRIFT",
    ]);
  });

  it("bites: a ledgered key drifting FURTHER is new drift, not the known one", () => {
    const worse = nordHost("--accent: #010203;");
    const entry = worse.drift.find((d) => sameKey(d, NORD_PIN));
    expect(entry, "the key still drifts").toBeDefined();
    expect(entry!.actual).toBe("#010203");
    expect(driftProblems(worse, [NORD_PIN])).toEqual([`DRIFT ${fmtDrift(entry!)}`]);
  });
});
