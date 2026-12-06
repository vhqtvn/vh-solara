// @vitest-environment node
//
// STATUS-TEXT TOKEN GUARD (static, parse level) for every stylesheet under
// web/src AND every stylesheet under host-web/src (the host shell). The two
// trees share the classification below but nothing else: each has its own
// ledger and its own token-owning exemption, so one tree's ledger can never
// hide the other tree's sites.
//
//   web/src       ledger LEDGER (residual justified sites), exempt styles/foundation/tokens.css
//   host-web/src  ledger HOST_LEDGER (empty), exempt styles/tokens.css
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
//                                     is the light pink of destructive-action
//                                     text and of the label on solid danger
//                                     fills (several flat consumers paint it
//                                     too), while danger STATUS text is the
//                                     mid-tone — so --danger-text aliases
//                                     --danger in dark and follows --danger-fg
//                                     in light scope.
//
// This guard fails when any stylesheet except foundation/tokens.css (the file
// that mints the tokens) declares `color:` with a bare status mid-tone
// (`var(--warn)`, `var(--warn, #e8a838)`) or with a wider expression that
// embeds one (a color-mix of --warn, or a var() whose FALLBACK is one:
// `var(--x, var(--warn))`). Fills, tints, borders, shadows, caret colour and
// custom-property aliases are not `color` declarations and are not in scope.
// A `background: var(--ok)` badge keeps its mid-tone. Declarations are
// visited wherever they sit in a rule — inside a natively nested one, or
// ahead of / after one.
//
// Every offender must be listed in its tree's ledger below (LEDGER for
// web/src, HOST_LEDGER for host-web/src) with its justification, and a
// ledger entry whose site is gone fails too — migrate a site and delete its
// entry in the same change. Each tree's token-file exemption is pinned, not
// assumed: a test injects a flaggable declaration into that file in memory
// and checks it is the one stylesheet that goes unreported. Blind spots, by
// construction: colours routed through an intermediate custom property
// (`--status: var(--ok)`) or set from TypeScript (the agent chip) are not
// followed here.
//
// Browser-truth twins for web/src: the light-theme contrast matrices in
// web/tests/e2e/theme.spec.ts and the token floors in
// web/tests/unit/themeContrast.test.ts. host-web/src has no browser-truth
// twin in this suite yet (a host e2e contrast pin for status text is a
// recorded follow-up); its numbers were measured once, per theme, in headless
// Chromium against the production host build when its sites were migrated.
import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)); // web/tests/unit
const SRC_ROOT = path.join(here, "..", "..", "src");
/** The one stylesheet that owns the tokens and may paint with any of them. */
const TOKENS_FILE = "styles/foundation/tokens.css";

const HOST_SRC_ROOT = path.join(here, "..", "..", "..", "host-web", "src");
/** The host shell's token-owning stylesheet (its own file, not the SPA's). */
const HOST_TOKENS_FILE = "styles/tokens.css";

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
 * `derived` — a wider expression embeds one: a color-mix, or a `var()` whose
 * FALLBACK is a mid-tone (`var(--x, var(--warn))`);
 * null — not a status-mid-tone text colour.
 */
function classify(value: string): Kind | null {
  const v = value.replace(/\s*!important\s*$/i, "").trim();
  const single = /^var\(\s*(--[\w-]+)\s*(?:,[\s\S]*)?\)$/i.exec(v);
  // A lone var() of a mid-tone is `bare` whatever its fallback. Every other
  // value — a lone var() of something ELSE included — goes on to the derived
  // test, which is what catches a mid-tone hiding in that fallback. (That
  // case used to return null from here, unflagged.)
  if (single && MID_TONES.has(single[1].slice(2).toLowerCase())) return "bare";
  return new RegExp(`var\\(\\s*--(?:${[...MID_TONES].join("|")})\\s*(?=[,)])`, "i").test(v) ? "derived" : null;
}

/**
 * Every `color:` declaration in one stylesheet that paints with a status
 * mid-tone. A brace walker, not one innermost-block regex: the regex took the
 * text before a natively nested rule (`.p { color: …; & .q { … } }`) for that
 * rule's prelude, so a declaration placed AHEAD of — or after — a nested rule
 * was never visited. Each block's own declarations are visited under its own
 * selector, nested rules under theirs.
 */
function scanStylesheet(relFile: string, css: string): Offender[] {
  // Comments become whitespace (newlines kept) so reported lines stay exact.
  const text = css.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  const out: Offender[] = [];
  // Visit the `;`-separated declarations of one stretch of block body on
  // behalf of its rule's selector; `at` is the stretch's offset in `text`.
  const visit = (selector: string, body: string, at: number) => {
    for (const decl of splitTop(body)) {
      const i = decl.text.indexOf(":");
      if (i < 0 || decl.text.slice(0, i).trim().toLowerCase() !== "color") continue;
      const value = decl.text.slice(i + 1).trim();
      const kind = classify(value);
      if (!kind) continue;
      const line = text.slice(0, at + decl.offset).split("\n").length;
      out.push({ key: `${relFile} :: ${selector}`, file: relFile, line, selector, value, kind });
    }
  };
  const stack: string[] = []; // the selector (prelude) of every open block
  let from = 0; // where the current block's not-yet-visited text starts
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    // String literals are opaque, closing quote included: a `;`, `{`, `}` or
    // quote inside `content: "…"` is never structural.
    if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c) i += text[i] === "\\" ? 2 : 1;
    } else if (c === "{") {
      // [from, i) is the parent's declarations so far, then this block's prelude.
      const parts = splitTop(text.slice(from, i));
      const parent = stack[stack.length - 1];
      if (parent !== undefined) for (const d of parts.slice(0, -1)) visit(parent, d.text, from + d.offset);
      stack.push((parts[parts.length - 1]?.text ?? "").replace(/\s+/g, " "));
      from = i + 1;
    } else if (c === "}") {
      const selector = stack.pop();
      if (selector !== undefined) visit(selector, text.slice(from, i), from);
      from = i + 1;
    } else if (c === ";" && stack.length === 0) {
      from = i + 1; // a blockless at-rule (`@import …;`): nothing to visit
    }
  }
  return out;
}

/**
 * Every `.css` file under `dir`, recursively, as paths relative to it with NO
 * leading slash (`styles/main.css`) — the form the ledger keys and TOKENS_FILE
 * use. (They used to carry a leading slash, which is how the token file
 * stopped matching its own exclusion.)
 */
function stylesheets(dir: string, rel = ""): string[] {
  const out: string[] = [];
  for (const ent of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const r = rel === "" ? ent.name : `${rel}/${ent.name}`;
    if (ent.isDirectory()) out.push(...stylesheets(dir, r));
    else if (ent.name.endsWith(".css")) out.push(r);
  }
  return out;
}

/** One stylesheet tree, minus its token-owning stylesheet. `read` feeds the file contents, so the tests can inject in-memory ones. */
function scanRoot(root: string, tokensFile: string, read: (rel: string) => string): Offender[] {
  // Both sides without a leading slash: the exclusion is matched on the
  // normalized path, never on whichever form the walker happens to produce.
  const relative = (f: string) => f.replace(/^\/+/, "");
  const tokens = relative(tokensFile);
  return stylesheets(root)
    .filter((f) => relative(f) !== tokens)
    .flatMap((f) => scanStylesheet(relative(f), read(relative(f))));
}

/** The whole web/src tree, minus the token-owning stylesheet. */
function scanTree(read: (rel: string) => string = (f) => fs.readFileSync(path.join(SRC_ROOT, f), "utf8")): Offender[] {
  return scanRoot(SRC_ROOT, TOKENS_FILE, read);
}

/** The whole host-web/src tree, minus ITS token-owning stylesheet. */
function scanHostTree(read: (rel: string) => string = (f) => fs.readFileSync(path.join(HOST_SRC_ROOT, f), "utf8")): Offender[] {
  return scanRoot(HOST_SRC_ROOT, HOST_TOKENS_FILE, read);
}

// ---------------------------------------------------------------------------
// Ledger — every entry is a status-mid-tone text colour that stays, and why.
// Key: "<path under web/src> :: <selector>".
// ---------------------------------------------------------------------------
const LEDGER: Record<string, string> = {
  // Derived text in an UNSCOPED base rule, not a dark-only one: every dark
  // theme keeps this color-mix of --warn, and so — by design — do Paper,
  // E Ink and E Ink Color, three LIGHT themes (their --warn-fg aliases their
  // own muted mid-tone, which reads worse than this darker mix there — the
  // rule's own comment says so and gives the numbers). The light-scoped
  // twin right after it, which excludes those three, sets `var(--warn-fg)`.
  // The .msg-never test in web/tests/e2e/theme.spec.ts pins both sides:
  // every light theme and custom light at >= 4.5:1 on the notice's own tint,
  // and five dark themes keeping the base color-mix — a colour-equality
  // pin there, no contrast ratio.
  "styles/legacy/50-chat-overlays.css :: .msg-never":
    "unscoped base rule (color-mix of --warn) kept by the dark themes and, by design, by the light paper / eink / eink-color themes; the :root.theme-light-scoped twin (those three excluded) carries --warn-fg",

  // E Ink Colour only (a light theme): a deliberate darker danger ink over the
  // flat danger tint, pinned by eink-surfaces.spec.ts. Already dark text.
  "components/SettingsDialog.module.css :: :global(:root.theme-eink-color) .pwa-diag-chip[data-status=\"bad\"]":
    "eink-color-only darkened danger ink over the tint (pinned by eink-surfaces.spec)",
  "styles/legacy/65-sessions-notes-servers.css :: :root.theme-eink-color .ctxm-pinerr":
    "eink-color-only darkened danger ink over the tint (pinned by eink-surfaces.spec)",
};

// ---------------------------------------------------------------------------
// Host ledger — the same contract for host-web/src: every status-mid-tone
// text colour that stays needs an entry here and a reason. Key:
// "<path under host-web/src> :: <selector>".
//
// EMPTY, on purpose: the host shell reads only --warn, and all ten of its
// status-TEXT sites paint with --warn-fg (minted in host-web/src/styles/
// tokens.css: an alias of --warn in dark themes, a darker default under the
// light marker, re-pinned only in the variant blocks whose own ink should
// win). The host's fills, borders and tints stay on --warn / --warn-fill and
// are not `color` declarations, so they never reach this ledger.
// ---------------------------------------------------------------------------
const HOST_LEDGER: Record<string, string> = {};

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
      ".m { color: var(--x, var(--warn)); }", // derived: a status mid-tone only inside a var() FALLBACK
      ".n { color: var(--x, var(--warn-fg)); }", // a text token in the fallback — not flagged
      ".o { color: var(--x, #e8a838); }", // a literal fallback — not flagged
      ".p { color: var(--ok);", // native nesting: a declaration AHEAD of the nested rule …
      "  & .q { color: var(--info); }", // … the nested rule's own …
      "  color: var(--sel); }", // … and one AFTER it, all visited, each under its own rule
    ].join("\n");
    const got = scanStylesheet("x.css", css);
    expect(got.map((o) => [o.key, o.line, o.kind])).toEqual([
      ["x.css :: .a", 2, "bare"],
      ["x.css :: .e", 6, "bare"],
      ["x.css :: .f", 7, "derived"],
      ["x.css :: .g:hover", 8, "bare"],
      ["x.css :: .k", 12, "bare"],
      ["x.css :: .m", 14, "derived"],
      ["x.css :: .p", 17, "bare"],
      ["x.css :: & .q", 18, "bare"],
      ["x.css :: .p", 19, "bare"],
    ]);
  });

  it("bites: foundation/tokens.css is really excluded — a mid-tone `color` there is never reported, the very same text in any other stylesheet is", () => {
    // The walker's paths used to carry a leading slash ("/styles/…") that
    // TOKENS_FILE never had, so the exclusion filter matched nothing and the
    // token file WAS scanned — green only because it happened to hold no
    // flaggable `color` declaration. The exemption the docblock promises is
    // pinned on its own: with a flaggable declaration injected into the token
    // file's source (in memory — the real file is never touched) …
    const injected = `${fs.readFileSync(path.join(SRC_ROOT, TOKENS_FILE), "utf8")}\n.probe { color: var(--warn); }\n`;
    expect(scanStylesheet(TOKENS_FILE, injected).map((o) => o.selector), "mutation applied: the injected declaration is flaggable").toContain(".probe");
    // … every stylesheet of the tree is read with that content, and exactly
    // ONE goes unreported: the token file.
    const files = stylesheets(SRC_ROOT).map((f) => f.replace(/^\/+/, ""));
    expect(files, "the walker still lists the token file").toContain(TOKENS_FILE);
    const reported = new Set(scanTree(() => injected).map((o) => o.file));
    expect(files.filter((f) => !reported.has(f))).toEqual([TOKENS_FILE]);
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

describe("status text uses the text tokens, not the status mid-tones (host-web/src stylesheets)", () => {
  it("no stylesheet outside styles/tokens.css paints `color` with a bare status mid-tone — and the host ledger is empty", () => {
    const unlisted = unlistedOf(scanHostTree(), HOST_LEDGER);
    expect(unlisted.map(fmt), `${unlisted.length} unlisted status-mid-tone text site(s) under host-web/src`).toEqual([]);
  });

  it("every host ledger entry still matches a live site (migrate a site, delete its entry)", () => {
    const live = new Set(scanHostTree().map((o) => o.key));
    const stale = Object.keys(HOST_LEDGER).filter((k) => !live.has(k));
    expect(stale).toEqual([]);
  });

  it("the host's fills, borders and tints stay on the mid-tones — only `color` is a text site", () => {
    // The label on a solid --warn fill is the page colour (var(--bg)), never
    // the mid-tone; the fill itself is darkened in light scope via
    // --warn-fill. None of these declarations is a `color` of a mid-tone.
    const css = [
      ".needBadge { background: var(--warn-fill); color: var(--bg); }", // solid fill + page-coloured label
      ".nextBtn { border: 1px solid var(--warn); background: var(--warn-fill); color: var(--bg); }", // border + fill
      ".confirmBtn:hover { background: var(--warn-fill); color: var(--bg); }", // hover fill
      ".rowConfirming { background: color-mix(in srgb, var(--warn) 14%, transparent); }", // row tint
      ".delBtn:hover { border-color: var(--warn); }", // hover border
      ".pane:focus-visible { outline-color: var(--warn); }", // focus outline
      "/* amber --warn needs-you badge */ .trayBadge { color: var(--warn-fg); }", // text token; the mention is in a comment
    ].join("\n");
    expect(scanStylesheet("x.css", css)).toEqual([]);
  });

  it("bites: host styles/tokens.css is really excluded — a mid-tone `color` there is never reported, the very same text in any other host stylesheet is", () => {
    // The same pin as the web/src twin above, on the host's own token file:
    // with a flaggable declaration injected into its source (in memory — the
    // real file is never touched) …
    const injected = `${fs.readFileSync(path.join(HOST_SRC_ROOT, HOST_TOKENS_FILE), "utf8")}\n.probe { color: var(--warn); }\n`;
    expect(scanStylesheet(HOST_TOKENS_FILE, injected).map((o) => o.selector), "mutation applied: the injected declaration is flaggable").toContain(".probe");
    // … every stylesheet of the host tree is read with that content, and
    // exactly ONE goes unreported: the host token file.
    const files = stylesheets(HOST_SRC_ROOT).map((f) => f.replace(/^\/+/, ""));
    expect(files.length, "the host tree is really walked").toBeGreaterThan(1);
    expect(files, "the walker still lists the host token file").toContain(HOST_TOKENS_FILE);
    const reported = new Set(scanHostTree(() => injected).map((o) => o.file));
    expect(files.filter((f) => !reported.has(f))).toEqual([HOST_TOKENS_FILE]);
  });

  it("bites: reverting one migrated host site to its mid-tone puts it on the unlisted list", () => {
    const file = "shell/Tabstrip.module.css";
    const src = fs.readFileSync(path.join(HOST_SRC_ROOT, file), "utf8");
    const target = ".trayBadge";
    const rule = new RegExp(`(${target.replace(".", "\\.")}\\s*\\{[^}]*?color:\\s*)var\\(--warn-fg\\)`);
    expect(rule.test(src), "mutation target present (the .trayBadge text token)").toBe(true);
    const mutated = src.replace(rule, "$1var(--warn)");
    const offenders = scanStylesheet(file, mutated).filter((o) => !(o.key in HOST_LEDGER));
    expect(offenders.map(fmt)).toEqual([expect.stringMatching(new RegExp(`${file}:\\d+ ${target} → color: var\\(--warn\\) \\(bare\\)`))]);
  });
});
