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
 */
const KNOWN_DRIFT: Drift[] = [
  // Found the first time this spec ran, and the reason this spec exists. The
  // catalog's `dark` swatch — like the SPA's base `:root` in
  // foundation/tokens.css — describes the STOCK dark palette, but the page
  // PAINTS the default theme from a later refinement: `:root.theme-dark` in
  // styles/legacy/80-professional-pass.css ("cooler canvas, brighter text, a
  // calmer indigo accent") re-declares --bg / --fg / --accent and wins on
  // specificity. So the picker's Dark swatch previews the stock palette while
  // the page paints the refined one. --accent-2 is not refined and agrees.
  // Fixing it is a palette decision (edit the swatch, or the refinement) —
  // not a test edit; delete these entries when it lands.
  { theme: "dark", token: "--bg", swatch: "rgb(13, 17, 23)", applied: "rgb(10, 12, 16)" },
  { theme: "dark", token: "--fg", swatch: "rgb(201, 209, 217)", applied: "rgb(231, 233, 238)" },
  { theme: "dark", token: "--accent", swatch: "rgb(88, 166, 255)", applied: "rgb(122, 162, 255)" },
];

/** One theme as the page has it after a pick. */
interface Applied {
  classes: string[];
  colorScheme: string;
  /** Engine-normalised colours per swatch key; null = not a colour the engine accepts. */
  swatch: Record<SwatchKey, string | null>;
  applied: Record<SwatchKey, string | null>;
}

const htmlClasses = (page: Page) => page.evaluate(() => Array.from(document.documentElement.classList));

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
