// @vitest-environment node
//
// Light-theme TEXT-CONTRAST GUARD (parse level).
//
// Status and dim text that paints on light surfaces went faint in the light
// themes: `.ocu-restart-result` (status text on --code-surface) measured
// ≈2.3:1 for its ok state in every inheriting light theme, and `.msg-inspect`
// (--fg-dim on --code-surface) measured 2.5–2.8:1 in four palettes. The fix
// lives in foundation/tokens.css (dedicated text tokens + four declared --fg-dim
// values — Solarized Light, Catppuccin Latte, One Light, Ayu Light); this test
// keeps those numbers from regressing silently, with NO exceptions.
//
// It fs-reads tokens.css and resolves each catalog theme's custom-property
// cascade the way the browser does — base `:root`, then every matching
// `:root.theme-<id>` / `:root.theme-light-scoped` block in SOURCE order (the
// marker blocks sit before and after the curated blocks on purpose) — and
// asserts, for every theme flagged `light` in the catalog, WCAG 2.x floors:
//
//   --fg        vs --bg            ≥ 4.5
//   --fg-dim    vs --code-surface  ≥ 3.0   (.msg-inspect paints on --code-surface)
//   --ok-fg / --warn-fg / --info-fg / --danger-fg / --danger-text
//                                       vs --code-surface ≥ 4.5
//                                       (status text paints on --code-surface)
//
// plus a structural floor for every catalog theme except `custom`, dark ones
// included: the guarded text tokens must resolve (a deleted base default
// fails here). `custom` has no stylesheet block — the e2e spec covers it.
//
// --danger-text is the danger TEXT token (it follows --danger-fg in light
// scope and aliases the --danger mid-tone in dark themes, where --danger-fg is
// the light pink of destructive-action text and of the label on solid danger
// fills — several flat consumers paint it there too — see
// statusTextTokens.test.ts). In dark themes it is invariance-checked against
// --danger like the other text tokens.
//
// --danger-fill is the SOLID fill behind a fixed white label (the Stop
// button, the notification badge, the danger confirm button, the update
// dialog's "may affect you" chip, the deleted-file status chip). The bright
// base mid-tone gives that label only 3.35:1, so light scope darkens the FILL
// (the label and --danger itself do not move). Guarded here:
//
//   #ffffff     vs --danger-fill    ≥ 4.5   in every light theme
//   --danger-fill === --danger              in every dark theme, and in every
//                                           light variant that declares its
//                                           own --danger (paper / e-ink)
//
// The second line is the fill's invariance check: dark themes must paint the
// fill they always painted, and the variants keep their own.
//
// The browser-truth twin of this guard is the "--code-surface text contrast: status text ≥ 4.5:1 in every light theme (custom light included), dim text ≥ 3:1 in every catalog light theme — no ledger, no exceptions"
// test in web/tests/e2e/theme.spec.ts, which measures the real
// consumers in headless Chromium after real theme-picker clicks. This file is
// the fast lane: it needs no browser and fails with the exact theme, token and
// ratio that regressed.
//
// Dark themes are deliberately NOT floor-checked here: several of their
// pre-existing --fg-dim values sit under 3:1 on --code-surface by design
// (see the slice report); changing dark palettes is out of this guard's scope.
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { THEMES } from "../../src/themeCatalog";

const here = path.dirname(fileURLToPath(import.meta.url)); // web/tests/unit
const SPA_TOKENS_PATH = path.join(here, "..", "..", "src", "styles", "foundation", "tokens.css");

// ---------------------------------------------------------------------------
// Resolver (tokens.css subset: hex colors, var() refs, two-color color-mix).
// Anything else throws, so a new value form fails LOUDLY instead of slipping
// past the guard unmeasured.
// ---------------------------------------------------------------------------

type Rgb = [number, number, number];

type RootBlock = { selectors: string[]; decls: [name: string, value: string][] };

/** Bare `:root` / `:root.theme-<id>` custom-property blocks, in source order. */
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
    // Only selector lists made purely of bare root selectors — `:root.theme-x
    // .consumer { … }` rules are not token blocks.
    if (!selectors.every((s) => /^:root(?:\.theme-[a-z0-9-]+)?$/.test(s))) continue;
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

/** The custom-property environment the browser would compute for a theme. */
function envFor(css: string, theme: { id: string; light: boolean }): Map<string, string> {
  const env = new Map<string, string>();
  for (const b of rootBlocks(css)) {
    const applies = b.selectors.some(
      (s) => s === ":root" || s === `:root.theme-${theme.id}` || (theme.light && s === ":root.theme-light-scoped"),
    );
    if (!applies) continue;
    for (const [name, value] of b.decls) env.set(name, value);
  }
  return env;
}

function hexToRgb(hex: string): Rgb {
  const h = hex.length === 4 ? hex.slice(1).split("").map((c) => c + c).join("") : hex.slice(1);
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Split on top-level commas (parenthesis depth 0). */
function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) {
      out.push(cur);
      cur = "";
    } else cur += ch;
  }
  out.push(cur);
  return out.map((p) => p.trim()).filter(Boolean);
}

function evalColor(value: string, env: Map<string, string>, stack: string[] = []): Rgb {
  const v = value.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(v)) return hexToRgb(v);
  const varRef = /^var\(\s*(--[a-zA-Z0-9-]+)\s*\)$/.exec(v);
  if (varRef) {
    const name = varRef[1];
    if (stack.includes(name)) throw new Error(`cyclic var(${name})`);
    const next = env.get(name);
    if (next === undefined) throw new Error(`undefined token ${name}`);
    return evalColor(next, env, [...stack, name]);
  }
  const mix = /^color-mix\(in srgb,\s*(.+)\)$/.exec(v);
  if (mix) {
    const parts = splitTop(mix[1]).map((p) => {
      const pm = /^(.*?)\s+([\d.]+)%$/.exec(p);
      return { color: pm ? pm[1] : p, pct: pm ? Number(pm[2]) : null };
    });
    if (parts.length !== 2) throw new Error(`unsupported color-mix arity: ${v}`);
    const p1 = parts[0].pct ?? (parts[1].pct === null ? 50 : 100 - parts[1].pct);
    const p2 = parts[1].pct ?? 100 - p1;
    const c1 = evalColor(parts[0].color, env, stack);
    const c2 = evalColor(parts[1].color, env, stack);
    const total = p1 + p2;
    return [0, 1, 2].map((i) => (c1[i] * p1 + c2[i] * p2) / total) as Rgb;
  }
  if (v === "white") return [255, 255, 255];
  if (v === "black") return [0, 0, 0];
  throw new Error(`unsupported color value "${v}"`);
}

/** WCAG 2.x relative luminance + contrast ratio. */
function luminance([r, g, b]: Rgb): number {
  const f = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// ---------------------------------------------------------------------------
// The guard
// ---------------------------------------------------------------------------

/** Tokens every catalog theme except `custom` must RESOLVE (dark themes inherit the base defaults): the text tokens and the solid danger fill. */
const MUST_RESOLVE = ["--fg", "--fg-dim", "--code-surface", "--ok-fg", "--warn-fg", "--info-fg", "--danger-fg", "--danger-text", "--danger-fill"];

const FLOORS = [
  { token: "--fg", against: "--bg", min: 4.5 },
  { token: "--fg-dim", against: "--code-surface", min: 3.0 },
  { token: "--ok-fg", against: "--code-surface", min: 4.5 },
  { token: "--warn-fg", against: "--code-surface", min: 4.5 },
  { token: "--info-fg", against: "--code-surface", min: 4.5 },
  { token: "--danger-fg", against: "--code-surface", min: 4.5 },
  { token: "--danger-text", against: "--code-surface", min: 4.5 },
];

// Light scope paints a fixed WHITE label on the solid danger fill (the light
// fill-text rules in tokens.css), so the fill itself must clear 4.5:1 against
// white. `label` is a color expression the resolver evaluates, so the floor
// reads as "this label on that fill".
const LIGHT_FILL_FLOORS = [{ fill: "--danger-fill", label: "#ffffff", min: 4.5 }];

type Violation = {
  kind: "unresolved" | "below";
  theme: string;
  token: string;
  against?: string;
  ratio?: number;
  min?: number;
  detail?: string;
};

function violations(css: string): Violation[] {
  const out: Violation[] = [];
  const pushed = new Set<string>();
  const unresolved = (theme: string, token: string, detail: string) => {
    const key = `${theme} ${token}`;
    if (pushed.has(key)) return;
    pushed.add(key);
    out.push({ kind: "unresolved", theme, token, detail });
  };
  for (const t of THEMES) {
    if (t.id === "custom") continue; // user-built inline vars, no block: the e2e spec covers it
    const light = Boolean(t.light);
    const env = envFor(css, { id: t.id, light });
    const color = (name: string): Rgb | null => {
      if (!env.has(name)) {
        unresolved(t.id, name, "no declaration reaches this theme");
        return null;
      }
      try {
        return evalColor(env.get(name)!, env);
      } catch (e) {
        unresolved(t.id, name, e instanceof Error ? e.message : String(e));
        return null;
      }
    };
    for (const name of MUST_RESOLVE) color(name);
    if (!light) continue;
    for (const f of FLOORS) {
      const a = color(f.token);
      const b = color(f.against);
      if (!a || !b) continue;
      const ratio = contrast(a, b);
      if (ratio + 1e-9 < f.min) {
        out.push({ kind: "below", theme: t.id, token: f.token, against: f.against, ratio, min: f.min });
      }
    }
    for (const f of LIGHT_FILL_FLOORS) {
      const fill = color(f.fill);
      if (!fill) continue;
      const ratio = contrast(fill, evalColor(f.label, env));
      if (ratio + 1e-9 < f.min) {
        out.push({ kind: "below", theme: t.id, token: f.fill, against: f.label, ratio, min: f.min });
      }
    }
  }
  return out;
}

const fmt = (v: Violation) =>
  v.kind === "unresolved"
    ? `${v.theme} ${v.token}: ${v.detail}`
    : `${v.theme} ${v.token} on ${v.against} = ${(v.ratio ?? 0).toFixed(2)}:1 (floor ${v.min})`;

/**
 * DARK themes are not floor-checked (above) but they are INVARIANCE-checked:
 * the status text tokens were introduced as `var(--ok)` / `var(--warn)` /
 * `var(--info)` aliases, so in every dark theme they must resolve to the exact
 * color the mid-tone resolves to — the color that text painted before the
 * tokens existed. A light hue leaking into the base default, or a dark block
 * overriding a text token, would recolor dark status text. Returns the
 * offenders; empty = dark rendering is unchanged.
 */
const DARK_TEXT_ALIASES: [text: string, mid: string][] = [
  ["--ok-fg", "--ok"],
  ["--warn-fg", "--warn"],
  ["--info-fg", "--info"],
  // The danger TEXT token aliases the mid-tone in dark (NOT --danger-fg, the
  // light pink of destructive-action text and the fill label there).
  ["--danger-text", "--danger"],
];

type Theme = (typeof THEMES)[number];

/**
 * `aliases`: [derived, source] token pairs. Returns one string per catalog
 * theme `pick` selects where the derived token does NOT resolve to the exact
 * color its source does; empty = the derived tokens are pure aliases there.
 */
function aliasDrift(css: string, aliases: [derived: string, source: string][], pick: (t: Theme) => boolean): string[] {
  const out: string[] = [];
  for (const t of THEMES) {
    if (!pick(t)) continue;
    const env = envFor(css, { id: t.id, light: Boolean(t.light) });
    for (const [derived, source] of aliases) {
      const same =
        env.has(derived) &&
        env.has(source) &&
        JSON.stringify(evalColor(env.get(derived)!, env)) === JSON.stringify(evalColor(env.get(source)!, env));
      if (!same) out.push(`${t.id} ${derived} ≠ ${source}`);
    }
  }
  return out;
}

// Custom is neither light nor a dark theme: no block, no palette to compare (the e2e spec covers it).
const isCatalogDark = (t: Theme) => !t.light && t.id !== "custom";

const darkTextDrift = (css: string) => aliasDrift(css, DARK_TEXT_ALIASES, isCatalogDark);

/**
 * --danger-fill is a pure alias of --danger everywhere but the inheriting
 * light themes: every dark theme takes the base default (a light hue leaking
 * into it would recolor dark fills), and the paper / e-ink variants — which
 * carry the light marker and so DO take the light default — re-pin it to the
 * --danger they declare. The variant list is DERIVED from the stylesheet (the
 * light themes whose own block declares --danger), never hand-copied.
 */
const declaresDanger = (css: string) => {
  const ids = new Set<string>();
  for (const b of rootBlocks(css)) {
    if (!b.decls.some(([name]) => name === "--danger")) continue;
    for (const s of b.selectors) {
      const m = /^:root\.theme-([a-z0-9-]+)$/.exec(s);
      if (m) ids.add(m[1]);
    }
  }
  return ids;
};

const fillDrift = (css: string) => {
  const own = declaresDanger(css);
  return aliasDrift(css, [["--danger-fill", "--danger"]], (t) => isCatalogDark(t) || (Boolean(t.light) && own.has(t.id)));
};

describe("light-theme text contrast guard (foundation/tokens.css)", () => {
  const css = fs.readFileSync(SPA_TOKENS_PATH, "utf8");
  const below = (src: string) => violations(src).filter((v) => v.kind === "below");

  it("the guard reads a tokens.css it can actually resolve (every catalog light theme has a block)", () => {
    const ids = new Set(THEMES.filter((t) => t.light).map((t) => t.id));
    const blocks = rootBlocks(css).flatMap((b) => b.selectors);
    for (const id of ids) expect(blocks, `:root.theme-${id} block`).toContain(`:root.theme-${id}`);
    expect(ids.size).toBeGreaterThan(0);
  });

  it("every catalog theme except custom resolves the guarded text tokens and the solid danger fill", () => {
    const unresolved = violations(css).filter((v) => v.kind === "unresolved").map(fmt);
    expect(unresolved).toEqual([]);
  });

  it("every light theme meets the text contrast floors, and its solid danger fill clears 4.5:1 under the white label — no exceptions, no ledger", () => {
    // Formatted so a failure names every offending theme, token and ratio in
    // ONE report instead of stopping at the first.
    expect(below(css).map(fmt)).toEqual([]);
  });

  it("bites: lightening the light-scoped --danger-fg back to #cf222e drops Kanagawa Lotus (the darkest light paper) under 4.5:1", () => {
    const mutated = css.replace("--danger-fg: #b62333;", "--danger-fg: #cf222e;");
    expect(mutated, "mutation target present").not.toBe(css);
    expect(below(mutated)).toContainEqual(
      expect.objectContaining({ kind: "below", theme: "kanagawa-lotus", token: "--danger-fg", against: "--code-surface" }),
    );
  });

  it("bites: restoring a faint declared --fg-dim fails that theme on the 3:1 floor", () => {
    const solarized = css.replace("--fg: #586e75; --fg-dim: #657b83;", "--fg: #586e75; --fg-dim: #93a1a1;");
    expect(solarized, "mutation target present").not.toBe(css);
    expect(below(solarized)).toContainEqual(expect.objectContaining({ theme: "solarized-light", token: "--fg-dim" }));

    const latte = css.replace("--fg: #4c4f69; --fg-dim: #5c5f77;", "--fg: #4c4f69; --fg-dim: #8c8fa1;");
    expect(latte, "mutation target present").not.toBe(css);
    expect(below(latte)).toContainEqual(expect.objectContaining({ theme: "catppuccin-latte", token: "--fg-dim" }));

    const oneLight = css.replace("--fg: #383a42; --fg-dim: #696c77;", "--fg: #383a42; --fg-dim: #9da0a6;");
    expect(oneLight, "mutation target present").not.toBe(css);
    expect(below(oneLight)).toContainEqual(expect.objectContaining({ theme: "one-light", token: "--fg-dim" }));

    const ayu = css.replace("--fg: #5b6773; --fg-dim: #828e9f;", "--fg: #5b6773; --fg-dim: #97989e;");
    expect(ayu, "mutation target present").not.toBe(css);
    expect(below(ayu)).toContainEqual(expect.objectContaining({ theme: "ayu-light", token: "--fg-dim" }));
  });

  it("bites: deleting a light-scoped text-token default falls back to the saturated mid-tone in every inheriting light theme", () => {
    const mutated = css.replace("--ok-fg: #116329;", "");
    expect(mutated, "mutation target present").not.toBe(css);
    const hit = below(mutated).filter((v) => v.token === "--ok-fg").map((v) => v.theme);
    expect(hit).toEqual(expect.arrayContaining(["light", "shire-light", "solarized-light", "catppuccin-latte", "rose-pine-dawn", "kanagawa-lotus"]));
  });

  it("bites: removing a base text-token default leaves DARK themes unresolved", () => {
    const mutated = css.replace("--ok-fg: var(--ok);", "");
    expect(mutated, "mutation target present").not.toBe(css);
    const unresolved = violations(mutated).filter((v) => v.kind === "unresolved" && v.token === "--ok-fg").map((v) => v.theme);
    expect(unresolved).toEqual(expect.arrayContaining(["dark", "oled", "ayu", "tokyonight", "hc"]));
  });

  it("every dark theme resolves the status text tokens to the mid-tones they replaced (dark rendering unchanged)", () => {
    expect(darkTextDrift(css)).toEqual([]);
  });

  it("bites: moving a light text hue into the base default recolors every dark theme", () => {
    const mutated = css.replace("--ok-fg: var(--ok);", "--ok-fg: #116329;");
    expect(mutated, "mutation target present").not.toBe(css);
    expect(darkTextDrift(mutated)).toEqual(expect.arrayContaining(["dark --ok-fg ≠ --ok", "oled --ok-fg ≠ --ok", "hc --ok-fg ≠ --ok"]));
  });

  it("bites: routing dark danger text through --danger-fg (the on-fill pink) drifts every dark theme", () => {
    const mutated = css.replace("--danger-text: var(--danger);", "--danger-text: var(--danger-fg);");
    expect(mutated, "mutation target present").not.toBe(css);
    expect(darkTextDrift(mutated)).toEqual(expect.arrayContaining(["dark --danger-text ≠ --danger", "oled --danger-text ≠ --danger", "hc --danger-text ≠ --danger"]));
  });

  it("bites: dropping the light-scoped --danger-text alias falls back to the saturated --danger fill colour in every inheriting light theme", () => {
    const mutated = css.replace("--danger-text: var(--danger-fg);", "");
    expect(mutated, "mutation target present").not.toBe(css);
    const hit = below(mutated).filter((v) => v.token === "--danger-text").map((v) => v.theme);
    expect(hit).toEqual(expect.arrayContaining(["light", "shire-light", "solarized-light", "catppuccin-latte", "rose-pine-dawn", "kanagawa-lotus"]));
  });

  it("--danger-fill is the --danger a theme already painted in every dark theme, and in every light variant with a --danger of its own (fill rendering unchanged)", () => {
    expect(fillDrift(css)).toEqual([]);
  });

  it("bites: without the light-scoped --danger-fill default every inheriting light theme falls back to the base mid-tone — 3.35:1 under the white label", () => {
    const mutated = css.replace("--danger-fill: #b62333;", "");
    expect(mutated, "mutation target present").not.toBe(css);
    const hit = below(mutated).filter((v) => v.token === "--danger-fill");
    expect(hit.map((v) => v.theme)).toEqual(
      expect.arrayContaining(["light", "shire-light", "solarized-light", "catppuccin-latte", "rose-pine-dawn", "kanagawa-lotus"]),
    );
    // The variants never take the default: their own fill stays and clears.
    for (const variant of ["paper", "paper-color", "eink", "eink-color"]) {
      expect(hit.map((v) => v.theme), `${variant} keeps its own fill`).not.toContain(variant);
    }
    expect(fmt(hit.find((v) => v.theme === "light")!)).toBe("light --danger-fill on #ffffff = 3.35:1 (floor 4.5)");
  });

  it("bites: a light fill hue in the base default recolors every dark theme's solid danger fills", () => {
    const mutated = css.replace("--danger-fill: var(--danger);", "--danger-fill: #b62333;");
    expect(mutated, "mutation target present").not.toBe(css);
    expect(fillDrift(mutated)).toEqual(
      expect.arrayContaining(["dark --danger-fill ≠ --danger", "oled --danger-fill ≠ --danger", "hc --danger-fill ≠ --danger"]),
    );
  });

  it("bites: dropping a variant's --danger-fill re-pin repaints that variant's fills with the light default", () => {
    // One variant at a time: the offender list must name exactly the variant
    // whose re-pin was removed, so a dropped pin can never hide behind another.
    const pins: [variant: string, pinned: string, dropped: string][] = [
      ["paper", "--danger-fg: #161616; --danger-fill: var(--danger);", "--danger-fg: #161616;"],
      ["paper-color", "--danger) 70%, #000000); --danger-fill: var(--danger);", "--danger) 70%, #000000);"],
      ["eink", "--danger: #000000; --danger-fg: #000000; --danger-fill: var(--danger);", "--danger: #000000; --danger-fg: #000000;"],
      ["eink-color", "--danger-fg: var(--danger); --danger-fill: var(--danger);", "--danger-fg: var(--danger);"],
    ];
    for (const [variant, pinned, dropped] of pins) {
      const mutated = css.replace(pinned, dropped);
      expect(mutated, `${variant}: re-pin present to drop`).not.toBe(css);
      expect(fillDrift(mutated), `${variant} without its re-pin`).toEqual([`${variant} --danger-fill ≠ --danger`]);
    }
  });
});
