// @vitest-environment node
//
// STATUS-TEXT TOKEN GUARD (static, parse level) for every stylesheet under
// web/src.
//
// Status mid-tones (--ok, --warn, --danger, --info, --sel) are dots, badges,
// solid fills and borders. On the light themes they sit around 1.6–3.4:1
// against light surfaces, so TEXT painted with them reads faint. Text — and
// icons coloured through `color` (currentColor) — uses the text tokens:
//
//   --ok-fg / --warn-fg / --info-fg   base aliases of the mid-tones (dark
//                                     themes are unchanged), darkened defaults
//                                     in light scope;
//   --danger-text                     the danger TEXT token. It is NOT
//                                     --danger-fg: in dark themes --danger-fg
//                                     is the pink that sits ON danger fills,
//                                     while danger TEXT is the mid-tone — so
//                                     --danger-text aliases --danger in dark
//                                     and follows --danger-fg in light scope.
//
// This guard fails when any stylesheet except foundation/tokens.css (the file
// that mints the tokens) declares `color:` with a bare status mid-tone
// (`var(--warn)`, `var(--warn, #e8a838)`) or with a wider expression that
// embeds one (a color-mix of --warn). Fills, tints, borders, shadows, caret
// colour and custom-property aliases are not `color` declarations and are not
// in scope. A `background: var(--ok)` badge keeps its mid-tone.
//
// Every offender must be listed in LEDGER below with its justification, and a
// ledger entry whose site is gone fails too — migrate a site and delete its
// entry in the same change. Blind spots, by construction: colours routed
// through an intermediate custom property (`--status: var(--ok)`) or set from
// TypeScript (the agent chip) are not followed here.
//
// Browser-truth twins: the light-theme contrast matrices in
// web/tests/e2e/theme.spec.ts and the token floors in
// web/tests/unit/themeContrast.test.ts.
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)); // web/tests/unit
const SRC_ROOT = path.join(here, "..", "..", "src");
/** The one stylesheet that owns the tokens and may paint with any of them. */
const TOKENS_FILE = "styles/foundation/tokens.css";

const MID_TONES = new Set(["ok", "warn", "danger", "info", "sel"]);

type Kind = "bare" | "derived";
type Offender = { key: string; file: string; line: number; selector: string; value: string; kind: Kind };

/** Split on top-level separators, quote- and parenthesis-aware. Returns `{ text, offset }`. */
function splitTop(text: string): { text: string; offset: number }[] {
  const out: { text: string; offset: number }[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote !== "(") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === ";" && depth === 0) {
      out.push({ text: text.slice(start, i), offset: start });
      start = i + 1;
    }
  }
  out.push({ text: text.slice(start), offset: start });
  return out.map((p) => ({ text: p.text.trim(), offset: p.offset + (p.text.length - p.text.trimStart().length) })).filter((p) => p.text);
}

/**
 * `bare` — the whole value is one `var()` of a status mid-tone (any fallback);
 * `derived` — a wider expression (color-mix, …) embeds one;
 * null — not a status-mid-tone text colour.
 */
function classify(value: string): Kind | null {
  const v = value.replace(/\s*!important\s*$/i, "").trim();
  const single = /^var\(\s*(--[\w-]+)\s*(?:,[\s\S]*)?\)$/i.exec(v);
  if (single) return MID_TONES.has(single[1].slice(2).toLowerCase()) ? "bare" : null;
  return new RegExp(`var\\(\\s*--(?:${[...MID_TONES].join("|")})\\s*(?=[,)])`, "i").test(v) ? "derived" : null;
}

/** Every `color:` declaration in one stylesheet that paints with a status mid-tone. */
function scanStylesheet(relFile: string, css: string): Offender[] {
  // Comments become whitespace (newlines kept) so reported lines stay exact.
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const out: Offender[] = [];
  const rule = /([^{}]+)\{([^{}]*)\}/g; // innermost prelude + body; at-rule wrappers fall through
  let m: RegExpExecArray | null;
  while ((m = rule.exec(text))) {
    const selector = m[1].trim().replace(/\s+/g, " ");
    for (const decl of splitTop(m[2])) {
      const i = decl.text.indexOf(":");
      if (i < 0 || decl.text.slice(0, i).trim().toLowerCase() !== "color") continue;
      const value = decl.text.slice(i + 1).trim();
      const kind = classify(value);
      if (!kind) continue;
      const at = m.index + m[0].indexOf(m[2]) + decl.offset;
      const line = text.slice(0, at).split("\n").length;
      out.push({ key: `${relFile} :: ${selector}`, file: relFile, line, selector, value, kind });
    }
  }
  return out;
}

function stylesheets(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = `${rel}/${ent.name}`;
    if (ent.isDirectory()) out.push(...stylesheets(dir, r));
    else if (ent.name.endsWith(".css")) out.push(r);
  }
  return out;
}

/** The whole web/src tree, minus the token-owning stylesheet. */
function scanTree(): Offender[] {
  return stylesheets(SRC_ROOT)
    .filter((f) => f !== TOKENS_FILE)
    .flatMap((f) => scanStylesheet(f.slice(1), fs.readFileSync(path.join(SRC_ROOT, f), "utf8")));
}

// ---------------------------------------------------------------------------
// Ledger — every entry is a status-mid-tone text colour that stays, and why.
// Key: "<path under web/src> :: <selector>".
// ---------------------------------------------------------------------------
const LEDGER: Record<string, string> = {
  // Derived DARK text: the base rule keeps its color-mix for the dark themes
  // and the light-scoped twin right after it sets `var(--warn-fg)`.
  "styles/legacy/50-chat-overlays.css :: .msg-never": "dark rule (color-mix of --warn); the :root.theme-light-scoped twin carries --warn-fg",

  // E Ink Colour only (a light theme): a deliberate darker danger ink over the
  // flat danger tint, pinned by eink-surfaces.spec.ts. Already dark text.
  "components/SettingsDialog.module.css :: :global(:root.theme-eink-color) .pwa-diag-chip[data-status=\"bad\"]":
    "eink-color-only darkened danger ink over the tint (pinned by eink-surfaces.spec)",
  "styles/legacy/65-sessions-notes-servers.css :: :root.theme-eink-color .ctxm-pinerr":
    "eink-color-only darkened danger ink over the tint (pinned by eink-surfaces.spec)",
};

const fmt = (o: Offender) => `${o.file}:${o.line} ${o.selector} → color: ${o.value} (${o.kind})`;
const unlistedOf = (offenders: Offender[], ledger: Record<string, string>): Offender[] =>
  offenders.filter((o) => !(o.key in ledger));

describe("status text uses the text tokens, not the status mid-tones (web/src stylesheets)", () => {
  it("no stylesheet outside foundation/tokens.css paints `color` with a bare status mid-tone — or the site is on the ledger", () => {
    const unlisted = unlistedOf(scanTree(), LEDGER);
    expect(unlisted.map(fmt), `${unlisted.length} unlisted status-mid-tone text site(s)`).toEqual([]);
  });

  it("every ledger entry still matches a live site (migrate a site, delete its entry)", () => {
    const live = new Set(scanTree().map((o) => o.key));
    const stale = Object.keys(LEDGER).filter((k) => !live.has(k));
    expect(stale).toEqual([]);
  });

  it("bites: the ledger is the only thing keeping the residual sites green", () => {
    // Same tree, empty ledger → exactly the ledgered sites come back unlisted.
    const residual = unlistedOf(scanTree(), {});
    expect(residual.map((o) => o.key).sort()).toEqual(Object.keys(LEDGER).sort());
  });

  it("the scanner flags exactly the mid-tone text forms and nothing else", () => {
    const css = [
      "/* header */",
      ".a { color: var(--ok); }", // bare
      ".b { background: var(--ok); }", // fill — not text
      ".c { color: var(--ok-fg); }", // text token
      ".d { border-color: var(--danger); }", // border — not text
      ".e { color: var(--warn, #e8a838) !important; }", // bare, with fallback
      ".f { color: color-mix(in srgb, var(--danger) 40%, var(--fg)); }", // derived
      "@media (hover: hover) { .g:hover { color: var(--sel) } }", // bare, nested
      ".h { --chip: var(--ok); color: var(--chip); }", // alias — not followed
      ".i { caret-color: var(--warn); }", // caret — not text
      ".j { color: var(--agent-color-fg, var(--agent-color, var(--accent))); }", // alias with nested fallback
      ".k { COLOR: var(--info); }", // bare, case-insensitive property
      ".l { color: var(--sel-fg, var(--accent)); }", // a non-status var that merely starts like one
    ].join("\n");
    const got = scanStylesheet("x.css", css);
    expect(got.map((o) => [o.key, o.line, o.kind])).toEqual([
      ["x.css :: .a", 2, "bare"],
      ["x.css :: .e", 6, "bare"],
      ["x.css :: .f", 7, "derived"],
      ["x.css :: .g:hover", 8, "bare"],
      ["x.css :: .k", 12, "bare"],
    ]);
  });

  it("bites: reverting one migrated site to its mid-tone puts it on the unlisted list", () => {
    const file = "styles/legacy/70-composer-diff-git.css";
    const src = fs.readFileSync(path.join(SRC_ROOT, file), "utf8");
    const target = ".ocu-ok";
    const rule = new RegExp(`(${target.replace(".", "\\.")}\\s*\\{[^}]*?color:\\s*)var\\(--ok-fg\\)`);
    expect(rule.test(src), "mutation target present (the .ocu-ok text token)").toBe(true);
    const mutated = src.replace(rule, "$1var(--ok)");
    const offenders = scanStylesheet(file, mutated).filter((o) => !(o.key in LEDGER));
    expect(offenders.map(fmt)).toEqual([expect.stringMatching(new RegExp(`${file}:\\d+ ${target} → color: var\\(--ok\\) \\(bare\\)`))]);
  });

  it("bites: a derived mid-tone text colour (a color-mix of --warn) is flagged too", () => {
    const css = ".pace { color: color-mix(in srgb, var(--warn) 70%, var(--fg)); }";
    expect(scanStylesheet("x.css", css).map((o) => [o.key, o.kind])).toEqual([["x.css :: .pace", "derived"]]);
  });
});
