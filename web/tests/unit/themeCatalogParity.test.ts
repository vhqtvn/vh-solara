// @vitest-environment node
//
// Theme-catalog PARITY GUARD (mechanical — replaces hand-sync vigilance).
//
// Four surfaces are hand-synced around web/src/themeCatalog.ts (the shared
// single source of truth for BOTH SPAs' curated theme list):
//   1. the catalog itself (ids + light flags),
//   2. the `:root.theme-<id>` palette blocks in the SPA's own
//      web/src/styles/foundation/tokens.css (a catalog id without a block
//      there silently renders the default `dark` palette in the SPA),
//   3. the `.theme-<id>` palette blocks in host-web/src/styles/tokens.css,
//   4. the inline pre-paint `ids` / light-marker lists in
//      host-web/index.html (the no-flash head script — a catalog id missing
//      there costs a one-paint flash; a wrong light entry costs wrong
//      shadows/color-scheme).
// This test fs-reads the three CSS/HTML files and asserts set equality
// against the catalog, so editing any one surface without the others fails
// `npm run test:unit` instead of shipping silent drift.
//
// It guards TWO levels:
//   EXISTENCE — the id / light-flag set equality above;
//   VALUES — the catalog swatch the pickers PREVIEW must be the colour the
//   palette blocks APPLY, and the SPA and host palettes must agree with each
//   other. A block that exists but carries a stale colour used to pass the
//   id-level guard silently; the value level turns that into a failure that
//   names the pairing, theme and token.
//
// It lives in web/tests/unit even though two of the four surfaces are
// host-web files: host-web has NO unit lane — web's vitest is the repo's
// only unit lane — and the default node environment makes plain fs reads
// fine here.
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { THEMES, type ThemeDef } from "../../src/themeCatalog";

const here = path.dirname(fileURLToPath(import.meta.url)); // web/tests/unit
const repoRoot = path.resolve(here, "..", "..", "..");
const SPA_TOKENS_PATH = path.join(repoRoot, "web", "src", "styles", "foundation", "tokens.css");
const TOKENS_PATH = path.join(repoRoot, "host-web", "src", "styles", "tokens.css");
const INDEX_HTML_PATH = path.join(repoRoot, "host-web", "index.html");

// Deliberately absent from BOTH host-web surfaces (documented in the
// tokens.css file header and the index.html script itself):
//  - "custom": the SPA's user-built theme — applied via inline CSS vars, no
//    palette block, never offered in the host picker;
//  - "dark": dark IS the host's :root default palette (there is deliberately
//    no .theme-dark block), and the pre-paint script guards
//    `id !== "dark"` separately, so the inline ids list omits it too.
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
const indexHtml = fs.readFileSync(INDEX_HTML_PATH, "utf8");

// `:root.theme-<id> {` palette blocks — the file's only .theme-* selectors
// (the `:root.host-theme-light` marker block does not match this shape).
const cssThemeIds = [...tokens.matchAll(/:root\.theme-([a-z0-9-]+)\s*\{/g)].map((m) => m[1]);

// Same selector shape in the SPA's tokens.css — but that file also carries
// the generic light MARKER block `:root.theme-light-scoped { … }` (the class
// applyTheme toggles for every light theme; NOT a catalog id), which matches
// the pattern too, so it is excluded by name.
const SPA_MARKER_CLASSES = new Set(["light-scoped"]);
const spaCssThemeIds = [...spaTokens.matchAll(/:root\.theme-([a-z0-9-]+)\s*\{/g)]
  .map((m) => m[1])
  .filter((id) => !SPA_MARKER_CLASSES.has(id));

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
    expect([...expectedIds].sort()).toEqual([...new Set(cssThemeIds)].sort());
  });

  it("every catalog theme (except custom/dark) has a :root.theme-<id> palette block in the SPA's foundation/tokens.css — and no extras", () => {
    expect([...expectedIds].sort()).toEqual([...new Set(spaCssThemeIds)].sort());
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
    // The host mirrors the SPA's --fg-dim in every block it has (its :root
    // default is the host's own palette, not a mirror — not compared).
    if (t.id !== "dark") {
      check("spa→host", t.id, "--fg-dim", spa.get("--fg-dim"), "spa", host.get("--fg-dim"), "host");
    }
  }
  return report;
}

/**
 * Pre-existing VALUE drift between two surfaces, found the first time this
 * guard ran and deliberately NOT fixed inside a test slice (the fix is a
 * palette / catalog decision). Each entry pins BOTH sides exactly, so the
 * drift can neither grow nor hide:
 *   - the same key drifting to any OTHER value is new drift → fails;
 *   - the key no longer drifting (either side was fixed) makes the entry
 *     stale → fails until it is deleted.
 */
const KNOWN_DRIFT: Drift[] = [
  // Found the first time this guard ran. The host's :root default palette —
  // what "dark" resolves to on the host, since there is deliberately no
  // .theme-dark block — is the host shell's own pre-catalog ink: --fg
  // #e6edf3. The catalog's `dark` swatch (and the SPA's :root) carry #c9d1d9.
  // Effect: the "text" dot of the host picker's Dark swatch previews a
  // slightly darker grey than the host paints. Fixing it means editing the
  // catalog or the host dark palette (a palette decision, not a test edit) —
  // then delete this entry so the strict comparison applies again.
  { pairing: "catalog→host", theme: "dark", token: "--fg", expected: "#c9d1d9", actual: "#e6edf3" },
];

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
const unledgered = (r: Report, pairing: Pairing) =>
  r.drift.filter(
    (d) => d.pairing === pairing && !KNOWN_DRIFT.some((k) => sameKey(k, d) && k.expected === d.expected && k.actual === d.actual),
  );

/** Everything wrong with the drift set relative to the ledger: new drift, drifted-again drift, stale entries. */
function driftProblems(r: Report): string[] {
  const out: string[] = [];
  for (const d of r.drift) {
    if (!KNOWN_DRIFT.some((k) => sameKey(k, d) && k.expected === d.expected && k.actual === d.actual)) {
      out.push(`DRIFT ${fmtDrift(d)}`);
    }
  }
  for (const k of KNOWN_DRIFT) {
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

// Nord is the mutation subject of the "bites" tests below. Its real palette
// values are read back from the surfaces themselves — never hand-copied here,
// so the tests keep working when the palette is retuned.
const NORD = THEMES.find((t) => t.id === "nord")!;
const hex = (v: string | undefined) => {
  if (v === undefined) throw new Error("expected a value");
  const n = normaliseHex(v);
  if (n === null) throw new Error(`expected a hex literal, got "${v}"`);
  return n;
};
const realAccent = () => hex(NORD.swatch.accent);
const realHostDim = () => hex(hostEnv(tokens, NORD).get("--fg-dim"));

/** `run` with one LATE declaration appended to the file of a pairing's applied side —
 *  an override the real cascade would honour (later, equal-specificity block). */
function withLate(pairing: Pairing, theme: string, decl: string): Report {
  const onHost = pairing !== "catalog→spa";
  // `dark` has no host block — it resolves the host :root, so that is where
  // an override of its host value has to go.
  const selector = onHost && theme === "dark" ? ":root" : `:root.theme-${theme}`;
  const css = `\n${selector} { ${decl} }\n`;
  return onHost ? parity(THEMES, spaTokens, tokens + css) : parity(THEMES, spaTokens + css, tokens);
}

describe("theme catalog ↔ palette VALUE parity guard", () => {
  const run = (themes: ThemeDef[] = THEMES, spaCss: string = spaTokens, hostCss: string = tokens) =>
    parity(themes, spaCss, hostCss);

  it("both palette files keep every root token block unconditional (the guard models no at-rule cascade)", () => {
    const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
    const atRule = /@(media|supports|layer|container)\b/;
    expect(strip(spaTokens)).not.toMatch(atRule);
    expect(strip(tokens)).not.toMatch(atRule);
  });

  it("every guarded value resolves on every surface — no theme lost a palette declaration", () => {
    const r = run();
    expect(r.unresolved, `compared ${r.compared} values`).toEqual([]);
  });

  it("catalog swatch == the SPA's foundation/tokens.css palette (bg, fg, accent, accent-2) for every theme with a palette", () => {
    // `dark` has no block here: it resolves the base :root — which is the
    // dark palette this file declares. (A LATE `:root.theme-dark` refinement
    // lives in legacy/80-professional-pass.css, outside this file: what the
    // page finally paints is web/tests/e2e/theme-palette.spec.ts's question.)
    expect(unledgered(run(), "catalog→spa").map(fmtDrift)).toEqual([]);
  });

  it("catalog swatch == the host-web palette (bg, fg, accent) for every theme with a palette; dark compares against the host :root defaults", () => {
    expect(unledgered(run(), "catalog→host").map(fmtDrift)).toEqual([]);
  });

  it("SPA --fg-dim == host --fg-dim for every theme that has a host block", () => {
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

  it("bites: ONE changed SPA value turns red (a late block overriding the palette, exactly as the cascade would)", () => {
    expect(spaTokens, "mutation target present").toContain(":root.theme-nord {");
    const late = (decl: string) => spaTokens + `\n:root.theme-nord { ${decl} }\n`;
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
  });

  it("bites: ONE changed host value turns red", () => {
    expect(tokens, "mutation target present").toContain(":root.theme-nord {");
    const late = tokens + "\n:root.theme-nord { --accent: #ABCDEF; }\n";
    expect(run(THEMES, spaTokens, late).drift).toContainEqual({
      pairing: "catalog→host",
      theme: "nord",
      token: "--accent",
      expected: realAccent(),
      actual: "#abcdef",
    });
  });

  it("bites: a non-literal palette value (var()) is skipped LOUDLY — counted, and red until ledgered", () => {
    const late = spaTokens + "\n:root.theme-nord { --accent: var(--accent-2); }\n";
    const r = run(THEMES, late, tokens);
    expect(r.skipped).toContainEqual({ surface: "spa", theme: "nord", token: "--accent", value: "var(--accent-2)" });
    expect(skipProblems(r)).toEqual(["UNLEDGERED non-literal value: spa nord --accent = var(--accent-2)"]);
  });

  it("bites: fixing a ledgered drift without deleting its entry turns the ratchet red (stale entry)", () => {
    expect(KNOWN_DRIFT.length, "the ledger pins at least one real drift").toBeGreaterThan(0);
    for (const k of KNOWN_DRIFT) {
      // Heal the applied side so it equals the previewed side again.
      const healed = withLate(k.pairing, k.theme, `${k.token}: ${k.expected};`);
      expect(driftProblems(healed)).toContain(
        `stale ledger entry: ${k.pairing} ${k.theme} ${k.token} no longer drifts — delete it from KNOWN_DRIFT`,
      );
    }
  });

  it("bites: a ledgered key drifting FURTHER is new drift, not the known one", () => {
    for (const k of KNOWN_DRIFT) {
      const worse = withLate(k.pairing, k.theme, `${k.token}: #010203;`);
      const entry = worse.drift.find((d) => sameKey(k, d));
      expect(entry, `${k.pairing} ${k.theme} ${k.token} still drifts`).toBeDefined();
      expect(entry!.actual).toBe("#010203");
      expect(driftProblems(worse)).toContain(`DRIFT ${fmtDrift(entry!)}`);
    }
  });
});
