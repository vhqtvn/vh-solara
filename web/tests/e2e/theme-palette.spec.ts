import { expect, test, type Page } from "@playwright/test";
import { projectUrl, THEMES } from "./util";

// Runtime palette AGREEMENT — the browser-truth twin of the VALUE half of
// web/tests/unit/themeCatalogParity.test.ts.
//
// The unit guard compares the catalog swatch with the palette BLOCKS, as text
// in two stylesheets. This spec asks the question only a real page can
// answer: after a REAL Settings → ThemePicker click, are the colours the page
// APPLIES — the custom properties computed on <html> — the colours the swatch
// just PREVIEWED? A late refinement rule in another stylesheet, a selector
// typo, a cascade surprise or a stale swatch all show up here and nowhere
// else. (The picker paints its swatch straight from the catalog; the page
// paints from whatever the cascade resolves. Same theme, two sources.)
//
// Matrix: EVERY catalog theme that has a palette block, derived from THEMES —
// no hand list, a theme joins the moment it enters the catalog. `custom` alone
// has no block (it applies inline vars and previews the user's live colors).
//
// Expected values are the catalog's own, normalised THROUGH THE ENGINE: each
// value — the swatch and the computed token alike — is painted on a probe and
// the computed colour read back, so both sides go through the identical
// serialization and no palette value is hardcoded here.

/** Every catalog theme with a palette block — all but the user-built `custom`. */
const PALETTE_THEMES = THEMES.filter((t) => t.id !== "custom");
type Theme = (typeof PALETTE_THEMES)[number];

/** Swatch key → the custom property on <html> that must carry that colour. */
const SWATCH_TOKEN = { bg: "--bg", fg: "--fg", accent: "--accent", accent2: "--accent-2" } as const;
type SwatchKey = keyof typeof SWATCH_TOKEN;
const SWATCH_KEYS: SwatchKey[] = ["bg", "fg", "accent", "accent2"];

/** A swatch colour and what the page applied instead — both engine-normalised. */
interface Drift {
  theme: string;
  token: string;
  swatch: string;
  applied: string;
}

/**
 * KNOWN swatch ↔ runtime drift, pinned exactly on BOTH sides. A ratchet, not
 * a lowered bar: a theme/token pair may disagree only if it is listed here
 * with exactly these two colours, so the drift can neither grow nor hide —
 *   - a pair that is NOT listed disagrees → DRIFT, the test fails;
 *   - a listed pair drifts to any OTHER value → DRIFT, the test fails;
 *   - a listed pair is fixed and agrees again → the entry is STALE, the test
 *     fails until it is deleted (so the strict comparison applies again).
 * EMPTY: the catalog `dark` swatch follows what the page paints. Dark has no
 * block in foundation/tokens.css; it is painted by `:root.theme-dark` in
 * styles/legacy/80-professional-pass.css (imported last: "cooler canvas,
 * brighter text, a calmer indigo accent") and the swatch carries those
 * values, so preview and page agree for every theme. To park a drift here,
 * copy both colours
 * from the `DRIFT …` line the failure prints — and only for a deliberate
 * palette decision.
 */
const KNOWN_DRIFT: Drift[] = [];

/** One theme as the page has it after a pick. */
interface Applied {
  classes: string[];
  colorScheme: string;
  /** Engine-normalised colours per swatch key; null = not a colour the engine accepts. */
  swatch: Record<SwatchKey, string | null>;
  applied: Record<SwatchKey, string | null>;
}

const htmlClasses = (page: Page) => page.evaluate(() => Array.from(document.documentElement.classList));

/** The document's theme-color meta content and the RAW `--bg` <html> computes
 *  (no paint normalisation on either side: the runtime sync copies the
 *  computed token verbatim into the meta). */
const themeColorVsBg = (page: Page) =>
  page.evaluate(() => ({
    meta: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
    bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
  }));

/** The applied palette of the CURRENT theme, read off <html>. */
const readApplied = (page: Page, theme: Theme): Promise<Applied> =>
  page.evaluate(({ tokens, swatch }): Applied => {
    const root = document.documentElement;
    const cs = getComputedStyle(root);
    // A probe under <body> (it inherits <html>'s custom properties). A value
    // is normalised by PAINTING it and reading the computed colour back, so
    // any colour form the engine accepts — hex case, shorthand, rgb(), a
    // var() reference — compares equal regardless of how it was written.
    const probe = document.createElement("div");
    probe.style.cssText = "position:fixed;left:-9999px;top:-9999px;";
    document.body.appendChild(probe);
    const paint = (value: string): string | null => {
      probe.style.color = "";
      probe.style.color = value;
      if (probe.style.color === "") return null; // rejected by the CSS parser: not a colour
      return getComputedStyle(probe).color;
    };
    try {
      const swatchNorm = {} as Record<SwatchKey, string | null>;
      const appliedNorm = {} as Record<SwatchKey, string | null>;
      for (const key of Object.keys(tokens) as SwatchKey[]) {
        swatchNorm[key] = paint(swatch[key]);
        const raw = cs.getPropertyValue(tokens[key]).trim();
        // "" = <html> computes no value for the token at all.
        appliedNorm[key] = raw === "" ? null : paint(raw);
      }
      return { classes: Array.from(root.classList), colorScheme: cs.colorScheme, swatch: swatchNorm, applied: appliedNorm };
    } finally {
      probe.remove();
    }
    },
    { tokens: SWATCH_TOKEN, swatch: theme.swatch },
  );

test("every catalog theme applies the palette its picker swatch previews (bg, fg, accent, accent-2), and its light flag matches the page", async ({ page }) => {
  // ~48 live theme switches on the serial shared backend: budget the matrix.
  test.setTimeout(90_000);
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();

  for (const theme of PALETTE_THEMES) {
    // The REAL user path: Settings → Theme section (the default) → ThemePicker
    // option click → setThemeId() → applyTheme(), which rewrites the html
    // classes live (no reload).
    await dialog.locator(`[role="option"][title="${theme.name}"]`).click();
    await expect
      .poll(() => htmlClasses(page), { message: `${theme.name}: html classes after the pick` })
      .toContain(`theme-${theme.id}`);
    const got = await readApplied(page, theme);

    // Soft assertions: one run reports EVERY offending theme and token, not
    // just the first.
    // (1) The catalog's light flag is what the page honours: the generic light
    //     marker applyTheme() toggles, and the color-scheme it sets.
    const light = Boolean(theme.light);
    expect.soft(got.classes.includes("theme-light-scoped"), `${theme.name}: light marker class`).toBe(light);
    expect.soft(got.colorScheme, `${theme.name}: computed color-scheme`).toBe(light ? "light" : "dark");

    // (1b) The document's theme-color meta follows the pick: it carries exactly
    //      the `--bg` <html> now computes (src/themeColorMeta.ts, fanned out
    //      by every applyTheme()). Android Chrome paints a standalone PWA's
    //      status bar from the main-frame meta, so a stale meta = a status bar
    //      in the previous theme's colour. Synchronous with the class flip
    //      above (same applyTheme() call), so a plain read is not racy.
    const tc = await themeColorVsBg(page);
    expect.soft(tc.bg, `${theme.name}: --bg computes on <html>`).not.toBe("");
    expect.soft(
      tc.meta,
      `${theme.name}: theme-color meta carries the computed --bg (meta ${JSON.stringify(tc.meta)}, --bg ${JSON.stringify(tc.bg)})`,
    ).toBe(tc.bg);

    // (2) The applied palette is the previewed swatch — or exactly the
    //     ledgered drift.
    for (const key of SWATCH_KEYS) {
      const token = SWATCH_TOKEN[key];
      const label = `${theme.name} ${token}`;
      const swatch = got.swatch[key];
      const applied = got.applied[key];
      if (swatch === null || applied === null) {
        // Not a drift but a broken surface: a token <html> does not define, or
        // a catalog value that is not a colour.
        expect.soft(applied, `${label}: resolves to a colour on <html> (catalog swatch: ${theme.swatch[key]})`).not.toBe(null);
        expect.soft(swatch, `${label}: the catalog swatch is a colour the engine accepts`).not.toBe(null);
        continue;
      }
      const known = KNOWN_DRIFT.find((k) => k.theme === theme.id && k.token === token);
      if (swatch === applied) {
        expect.soft(known, `${label}: swatch and page agree (${applied}) — delete the stale ledger entry`).toBeUndefined();
      } else {
        expect.soft(known, `DRIFT ${label}: swatch previews ${swatch}, page applies ${applied}`).toEqual({
          theme: theme.id,
          token,
          swatch,
          applied,
        });
      }
    }
  }
});
