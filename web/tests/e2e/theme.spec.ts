import { expect, test, type Locator, type Page } from "@playwright/test";
import { projectUrl, THEMES } from "./util";

// Parse "rgb(r, g, b)" / "rgba(...)" to a 0–255 luminance-ish channel sum.
function channelSum(color: string): number {
  const m = color.match(/\d+(\.\d+)?/g);
  if (!m) return 0;
  return Number(m[0]) + Number(m[1]) + Number(m[2]);
}

async function useLightTheme(page: import("@playwright/test").Page) {
  await page.evaluate(() => {
    const el = document.documentElement;
    el.className = el.className.replace(/\btheme-\S+/g, "").trim();
    // Mirror applyTheme(): a light theme sets both its own class and the generic
    // theme-light-scoped marker that the light overrides key off.
    el.classList.add("theme-light");
    el.classList.add("theme-light-scoped");
    el.style.colorScheme = "light";
  });
}

test("every semantic theme variable is defined (no referenced-but-undefined vars)", async ({ page }) => {
  await page.goto(projectUrl("/"));
  // The whole light-theme contrast saga came from vars referenced with hardcoded
  // dark fallbacks but never defined. Guard that they all resolve to a value.
  const VARS = [
    "--bg-input", "--bg-elev", "--fg-strong",
    "--accent-fg", "--danger-fg", "--danger", "--warn", "--ok", "--sel", "--info",
    // Status TEXT tokens (the readable-on-light siblings of the mid-tones);
    // --danger-text is the danger status text one (--danger-fg is
    // destructive-action text and the fill label).
    "--ok-fg", "--warn-fg", "--info-fg", "--danger-text",
    // The SOLID fill under that label (darkened in light scope).
    "--danger-fill",
  ];
  const missing = await page.evaluate((vars: string[]) => {
    const cs = getComputedStyle(document.documentElement);
    return vars.filter((v) => cs.getPropertyValue(v).trim() === "");
  }, VARS);
  expect(missing).toEqual([]);
});

test("light theme defines the surface/emphasis vars that selects & session list use", async ({ page }) => {
  await page.goto(projectUrl("/"));
  await useLightTheme(page);

  // The bug: --bg-input/--bg-elev/--fg-strong were never defined, so controls
  // fell back to hardcoded dark. They must now resolve to the light palette.
  const v = await page.evaluate(() => {
    const cs = getComputedStyle(document.documentElement);
    const get = (n: string) => cs.getPropertyValue(n).trim();
    return {
      bgInput: get("--bg-input"),
      bg: get("--bg"),
      bgElev: get("--bg-elev"),
      bg2: get("--bg-2"),
      fgStrong: get("--fg-strong"),
      fg: get("--fg"),
    };
  });
  expect(v.bgInput).toBe(v.bg); // input surface tracks the (light) page bg
  expect(v.bgElev).toBe(v.bg2); // elevated popups track the (light) raised surface
  expect(v.fgStrong).toBe(v.fg); // running-session title is dark on light, not #fff
});

test("light theme: a select control renders a light background, not dark", async ({ page }) => {
  await page.goto(projectUrl("/"));
  await useLightTheme(page);

  // Open Settings → Appearance, whose density/font selects are .vh-select-btn.
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Appearance" }).click();
  const btn = dialog.locator(".vh-select-btn").first();
  await expect(btn).toBeVisible();

  const bg = await btn.evaluate((el) => getComputedStyle(el).backgroundColor);
  // Light surface => channels near white (sum well above the dark-fallback
  // #0d1117, whose channel sum is ~37).
  expect(channelSum(bg)).toBeGreaterThan(600);
});

test("light theme: accent-filled controls (send button, active tab) use white text", async ({ page }) => {
  await page.goto(projectUrl("/"));
  await useLightTheme(page);
  await page.getByRole("button", { name: /Demo session/ }).click();

  // The active view tab is filled with the (darker, on light) accent, so its
  // text must be white — not the dark navy that suits the dark theme's accent.
  // (.first() — the TabBar keeps a hidden measure-row that duplicates the tabs.)
  const activeTab = page.locator(".tabbar-tab.on").first();
  await expect(activeTab).toBeVisible();
  expect(channelSum(await activeTab.evaluate((el) => getComputedStyle(el).color))).toBeGreaterThan(600);

  // Same for the accent send button (its icon inherits currentColor).
  const send = page.locator(".send-btn").first();
  await expect(send).toBeVisible();
  expect(channelSum(await send.evaluate((el) => getComputedStyle(el).color))).toBeGreaterThan(600);
});

test("light theme: every destructive menu item uses a readable red, not faint pink", async ({ page }) => {
  await page.goto(projectUrl("/"));
  await useLightTheme(page);
  await page.getByRole("button", { name: /Demo session/ }).click();

  // Right-click the chat header title → the session context menu. Delete is no
  // longer a visible menu item (it moved behind a long-press on the Archive
  // button → the irreversible Delete confirm); only Archive… remains as a
  // destructive menu item sharing the .ctxm-item.danger class. Assert readable
  // red on it so an accidental de-styling of the destructive entry is caught.
  await page.locator(".main-title.has-menu").click({ button: "right" });
  const dangers = page.locator(".ctxm-item.danger");
  // The menu renders ONE destructive item (Archive…); assert readable red on it.
  // Auto-retrying wait (replaces the old expect(danger).toBeVisible()): settle
  // the menu's danger items before snapshotting count() / reading colors, so an
  // async mount can't transiently read 0/1 and trip the floor guard.
  await expect(dangers).toHaveCount(1);
  const count = await dangers.count();
  for (let i = 0; i < count; i++) {
    const color = await dangers.nth(i).evaluate((el) => getComputedStyle(el).color);
    const [r, g, b] = color.match(/\d+(\.\d+)?/g)!.map(Number);
    // A saturated dark red reads on white; the old light pink (#ffb4ba ≈
    // 255,180,186) would fail the green/blue ceilings.
    expect(r).toBeGreaterThan(150);
    expect(g).toBeLessThan(120);
    expect(b).toBeLessThan(120);
  }
});

test("markdown code blocks use the light syntax sheet on every light theme (not just `light`)", async ({ page }) => {
  // Boot into Shire (light) — a light theme whose class is `theme-shire-light`,
  // which the old `.theme-light`-only syntax scope missed (code rendered with
  // faint dark-theme colors on the light surface).
  await page.addInitScript(() => {
    localStorage.setItem("vh.theme.v1", JSON.stringify({ v: 1, data: "shire-light" }));
  });
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  // The chroma code block lives in m2 (the first seeded assistant message —
  // the only one carrying a ```go fence). web/src/components/Deferred.tsx
  // occlusion-virtualizes each row's heavy content (markdown/chroma) behind an
  // IntersectionObserver (rootMargin "1200px 0px"): content mounts only when
  // near the viewport. The serial suite shares one mutable fixture backend +
  // an append-only aggregator store, so demo's transcript grows across the run
  // and m2 ends up >1200px from the viewport when the chat opens scrolled to
  // the tail — its chroma block stays deferred. scrollIntoView trips the
  // observer so m2 mounts regardless of the contaminated transcript size.
  await page.locator(".msg.assistant").first().evaluate((el) => el.scrollIntoView());
  const block = page.locator(".md pre.chroma").first();
  await expect(block).toBeVisible({ timeout: 8000 });

  // The generic light marker is applied, so the scoped light syntax sheet
  // (.theme-light-scoped .chroma) takes effect even for shire-light.
  await expect(page.locator("html")).toHaveClass(/theme-light-scoped/);

  // A highlighted keyword is dark (readable) on the light code surface, not the
  // faint light-on-light dark-theme color.
  const token = block.locator(".k, .kd, .kr").first();
  await expect(token).toBeVisible();
  expect(channelSum(await token.evaluate((el) => getComputedStyle(el).color))).toBeLessThan(500);

  // Regression guard for the light-theme whiteout: the code block's BASE text
  // color (the .chroma element itself, not a token) must be dark/readable on the
  // light surface. The chroma light sheet sets only background on .chroma, so
  // without an explicit base color the unscoped dark sheet's near-white
  // foreground (#e6edf3) leaks in and renders untokenized code invisible.
  const baseColor = await block.evaluate((el) => getComputedStyle(el).color);
  expect(channelSum(baseColor)).toBeLessThan(500);
});

// Probe: the engine-serialized background a given declaration computes to on
// this page (the theme-tokens.spec.ts idiom) — both sides of the assertion go
// through the identical var → computed serialization, so an exact string
// comparison is valid and no palette value is hardcoded here.
async function probeBackground(page: import("@playwright/test").Page, decl: string): Promise<string> {
  return page.evaluate((d) => {
    const el = document.createElement("div");
    el.style.cssText = `${d};position:fixed;left:-9999px;top:-9999px;`;
    document.body.appendChild(el);
    const v = getComputedStyle(el).backgroundColor;
    el.remove();
    return v;
  }, decl);
}

// Probe: the engine-serialized BORDER colour a given border-color expression
// computes to on this page — probeBackground's idiom, for a ring.
async function probeBorder(page: import("@playwright/test").Page, decl: string): Promise<string> {
  return page.evaluate((d) => {
    const el = document.createElement("div");
    el.style.cssText = `border:1px solid;${d};position:fixed;left:-9999px;top:-9999px;`;
    document.body.appendChild(el);
    const v = getComputedStyle(el).borderTopColor;
    el.remove();
    return v;
  }, decl);
}

// ---------------------------------------------------------------------------
// Shared light-theme matrix helpers.
// ---------------------------------------------------------------------------

const htmlClasses = (page: Page) =>
  page.evaluate(() => Array.from(document.documentElement.classList));

// Every light theme in the catalog, in catalog order — the SAME list the real
// ThemePicker renders. Derived, never hand-copied: a light theme joins every
// matrix below the moment it enters the catalog.
const LIGHT_THEMES = THEMES.filter((t) => t.light).map((t) => ({ id: t.id, name: t.name }));

// The custom theme's picker entry (its display name carries an ellipsis).
const CUSTOM = THEMES.find((t) => t.id === "custom")!;
const DARK = THEMES.find((t) => t.id === "dark")!;

type MatrixTheme = { id: string; name: string; light?: boolean; custom?: boolean };

// Every catalog light theme, then the custom theme in LIGHT mode.
const LIGHT_MATRIX: MatrixTheme[] = [
  ...LIGHT_THEMES,
  { id: CUSTOM.id, name: CUSTOM.name, custom: true },
];

// Pick a theme through the REAL ThemePicker and wait until <html> carries its
// class — and, for a light theme, the generic light marker applyTheme() sets.
async function pickTheme(page: Page, dialog: Locator, theme: MatrixTheme) {
  await dialog.locator(`[role="option"][title="${theme.name}"]`).click();
  await expect
    .poll(() => htmlClasses(page), { message: `${theme.name}: html classes` })
    .toContain(`theme-${theme.id}`);
  if (theme.light) {
    await expect
      .poll(() => htmlClasses(page), { message: `${theme.name}: light marker` })
      .toContain("theme-light-scoped");
  }
}

// The custom theme in LIGHT mode, entered through the app's real mechanism:
// with the custom entry selected, Settings → Theme renders the custom-theme
// editor right under the picker (seven color inputs + the light-mode
// checkbox). The custom theme has NO stylesheet block — applyTheme() writes
// these seven vars inline — so it relies on the light-scoped defaults for
// everything else (--code-bg, --code-surface, the status text tokens).
const CUSTOM_LIGHT_FIELDS: Record<string, string> = {
  Background: "#ffffff",
  Surface: "#f6f8fa",
  Border: "#d0d7de",
  Text: "#1f2328",
  "Dim text": "#656d76",
  Accent: "#0969da",
  "Accent 2": "#8250df",
};
const CUSTOM_LIGHT_MODE = "Light mode (syntax + diff colors)";

// `overrides` replaces whole fields by label — the mid-grey probe in the
// fill-text test swaps Background.
async function useCustomLightTheme(page: Page, dialog: Locator, overrides: Record<string, string> = {}) {
  await pickTheme(page, dialog, { id: CUSTOM.id, name: CUSTOM.name });
  // Exact-text match: "Text" must not also hit "Dim text", "Accent" not "Accent 2".
  const field = (label: string) =>
    dialog.locator("label").filter({ has: page.getByText(label, { exact: true }) });
  await expect(field(CUSTOM_LIGHT_MODE)).toBeVisible();
  for (const [label, hex] of Object.entries({ ...CUSTOM_LIGHT_FIELDS, ...overrides })) {
    await field(label).locator("input[type=color]").fill(hex);
  }
  await field(CUSTOM_LIGHT_MODE).locator("input[type=checkbox]").check();
  await expect(page.locator("html")).toHaveClass(/theme-light-scoped/);
}

// The matrix step shared by the three theme matrices: pick the theme through
// the real picker — the custom theme via its real editor.
async function useMatrixTheme(page: Page, dialog: Locator, theme: MatrixTheme) {
  if (theme.custom) await useCustomLightTheme(page, dialog);
  else await pickTheme(page, dialog, theme);
}

test("markdown code block background follows the theme's --code-bg in every light theme, custom light included (no fixed white slab)", async ({ page }) => {
  // The bug: the light syntax sheet's block rule (.theme-light-scoped .chroma,
  // specificity 0,2,0) outranked the theme-driven `.md pre { background:
  // var(--code-bg) }` (0,1,1), so EVERY light theme painted its chat code
  // blocks #ffffff — a white slab on cream/paper themes. Dark themes were
  // token-driven all along (the dark sheet's `.chroma` rule is unscoped and
  // loses), which is the mechanism light must match.
  // 16 live theme switches on the serial shared backend: budget the matrix.
  test.setTimeout(120_000);
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  // See the test above: Deferred occlusion-virtualizes rows, so surface m2
  // (the message carrying the ```go fence) before reading its block.
  await page.locator(".msg.assistant").first().evaluate((el) => el.scrollIntoView());
  const block = page.locator(".md pre.chroma").first();
  await expect(block).toBeVisible({ timeout: 8000 });

  // The contract, per theme: the settled daemon-rendered block paints EXACTLY
  // what `background: var(--code-bg)` computes to on this page — the block
  // follows the theme's code-surface token, never the stylesheet's own color.
  const assertBlockFollowsCodeBg = async (label: string) => {
    const expected = await probeBackground(page, "background: var(--code-bg)");
    await expect
      .poll(() => block.evaluate((el) => getComputedStyle(el).backgroundColor), { timeout: 4000, message: `${label}: block background` })
      .toBe(expected);
    return expected;
  };

  // DARK (default boot): the mechanism light must match.
  await assertBlockFollowsCodeBg("dark");

  // LIGHT matrix — EVERY light theme in the catalog (derived: LIGHT_THEMES)
  // plus the custom theme in light mode (its real editor), switched LIVE
  // through the real ThemePicker (no reload; the already-rendered block must
  // restyle in place). Neutral, cream/paper, e-ink and custom alike: the
  // custom theme declares no --code-bg, so it resolves the light-scoped
  // default — the case a hand-picked theme list used to skip.
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  for (const theme of LIGHT_MATRIX) {
    await useMatrixTheme(page, dialog, theme);

    // Token-driven (the mechanism) …
    const bg = await assertBlockFollowsCodeBg(theme.name);
    // … and the token is a readable LIGHT surface: the light syntax sheet's
    // token colors are dark, so a dark --code-bg (e.g. a light theme that
    // never declared one inheriting the dark base default) would render
    // unreadable code. Sum > 600 rules out the dark base default (#161b22 ≈ 81).
    expect(channelSum(bg), `${theme.name}: --code-bg must be a light surface`).toBeGreaterThan(600);
    const token = block.locator(".k, .kd, .kr").first();
    expect(
      channelSum(await token.evaluate((el) => getComputedStyle(el).color)),
      `${theme.name}: keyword readable`,
    ).toBeLessThan(500);
  }

  // Back to dark: still token-driven (dark rendering is unchanged by the fix).
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
  await expect(page.locator("html")).not.toHaveClass(/theme-light-scoped/);
  await assertBlockFollowsCodeBg("dark (restored)");
});

// The value a theme's OWN stylesheet block declares for a token — "" when no
// block declares it (the theme then resolves the base :root default, or the
// light-scoped default). Read from the LOADED stylesheets, so "a theme's
// explicit declaration still wins" is asserted without hardcoding a palette
// value here.
async function declaredToken(page: import("@playwright/test").Page, themeId: string, token: string): Promise<string> {
  return page.evaluate(
    ({ themeId, token }) => {
      const want = `:root.theme-${themeId}`;
      const scan = (rules: CSSRuleList): string => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSStyleRule && rule.selectorText.split(",").some((s) => s.trim() === want)) {
            const v = rule.style.getPropertyValue(token).trim();
            if (v) return v;
          }
          // Grouping rules (@media / @supports / @layer) and nested rules.
          const nested = (rule as CSSRule & { cssRules?: CSSRuleList }).cssRules;
          if (nested) {
            const v = scan(nested);
            if (v) return v;
          }
        }
        return "";
      };
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          const v = scan(sheet.cssRules);
          if (v) return v;
        } catch {
          /* cross-origin sheet without cssRules access — not ours */
        }
      }
      return "";
    },
    { themeId, token },
  );
}

test("--code-surface resolves to a light surface in every light theme, custom light included (diff/tool surfaces are not dark slabs)", async ({ page }) => {
  // The bug — the --code-surface sibling of the test above. --code-surface's
  // base :root default is the DARK surface, and the light themes that declare
  // no --code-surface of their own (rose-pine-dawn, solarized-light,
  // catppuccin-latte, custom light themes) inherited it: every
  // var(--code-surface) consumer (tool output/edit parts, .vh-diff, the logs /
  // update / health surfaces) painted a near-black slab under the light
  // themes' dark text. Dark themes were token-driven all along and must not
  // change.
  // 16 live theme switches on the serial shared backend: budget the matrix.
  test.setTimeout(120_000);
  await page.goto(projectUrl("/"));
  // Real consumer: the Changes view's diff container (.vh-diff — the chat-diff
  // / git-pane surface, legacy/70-composer-diff-git.css:
  // `background: var(--code-surface)`). Server-rendered diff, no disclosure
  // state to reset on a re-render, and read-only w.r.t. the shared fixture
  // backend (theme is per-context client state).
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.getByText("parser.go").click();
  const diff = page.locator(".vh-diff").first();
  await expect(diff).toBeVisible();

  // The contract, per theme:
  //   (a) the resolved --code-surface is LIGHT on light themes (and dark on
  //       dark ones) — channels near white; the dark base default (#0b0f14)
  //       sums to ~46, light pages and their surfaces sum well above 600;
  //   (b) the real consumer paints EXACTLY that token value (token-driven) —
  //       measured on the element itself, the user-visible surface;
  //   and where the theme's own block declares the token, that declaration is
  //   what resolves (an explicit per-theme value beats the light-scoped
  //   default).
  const assertSurface = async (name: string, themeId: string, light: boolean) => {
    const token = await probeBackground(page, "background: var(--code-surface)");
    await expect
      .poll(() => diff.evaluate((el) => getComputedStyle(el).backgroundColor), { timeout: 4000, message: `${name}: .vh-diff background` })
      .toBe(token);
    const painted = await diff.evaluate((el) => getComputedStyle(el).backgroundColor);
    if (light) {
      expect(channelSum(token), `${name}: --code-surface must be a light surface`).toBeGreaterThan(600);
      expect(channelSum(painted), `${name}: .vh-diff must paint a light surface`).toBeGreaterThan(600);
    } else {
      expect(channelSum(token), `${name}: dark themes keep a dark code surface`).toBeLessThan(600);
    }
    const declared = await declaredToken(page, themeId, "--code-surface");
    if (declared) {
      expect(token, `${name}: explicit --code-surface wins over the light-scoped default`).toBe(
        await probeBackground(page, `background: ${declared}`),
      );
    }
  };

  // DARK (default boot): token-driven, and equal to the theme block's own value.
  await assertSurface("dark", "dark", false);

  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();

  // DARK sanity through the picker: a dark theme that declares NO
  // --code-surface still resolves the dark base default — the light-scoped
  // default must not leak into dark themes (they never carry the marker).
  const AYU = THEMES.find((t) => t.id === "ayu")!;
  await dialog.locator(`[role="option"][title="${AYU.name}"]`).click();
  await expect.poll(() => htmlClasses(page), { message: `${AYU.name}: html classes` }).toContain(`theme-${AYU.id}`);
  expect(await htmlClasses(page)).not.toContain("theme-light-scoped");
  await assertSurface(`${AYU.name} (declares no --code-surface)`, "ayu", false);

  // LIGHT matrix — EVERY light theme in the catalog (derived: LIGHT_THEMES)
  // plus the custom theme in light mode (its real editor), switched LIVE
  // through the real ThemePicker (no reload; the already-rendered surface must
  // restyle in place). The three that declare no --code-surface (Rosé Pine
  // Dawn, Solarized, Latte) were the bug; the custom theme is the case a
  // hand-picked list never reached — no stylesheet block, so it resolves the
  // light-scoped default. The controls declare it: `Light` pins it to its
  // --bg-2 value (NOT the light-scoped default's --bg relation, so it proves
  // the explicit value wins), Flexoki Light and E Ink pin it to their page
  // surface.
  for (const theme of LIGHT_MATRIX) {
    await useMatrixTheme(page, dialog, theme);
    await assertSurface(theme.name, theme.id, true);
  }

  // Back to dark: still token-driven with the theme's own value (dark
  // rendering is unchanged by the fix).
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
  expect(await htmlClasses(page)).not.toContain("theme-light-scoped");
  await assertSurface("dark (restored)", "dark", false);
});

// ---------------------------------------------------------------------------
// Contrast floors (WCAG 2.x) for text painted on --code-surface in light themes
// ---------------------------------------------------------------------------

// The status TEXT tokens — the readable siblings of the mid-tones (--ok,
// --warn, --info, --danger are dots, badges, fills and borders; text uses the
// -fg forms, as --danger-fg already did). --danger-text is the danger TEXT
// token: it follows --danger-fg in light scope and aliases --danger in dark
// themes, where --danger-fg is the light pink of destructive-action text and
// of the label on solid danger fills (several flat consumers paint it there
// too), so it is not the ink for danger status text.
const STATUS_TEXT_TOKENS = ["--ok-fg", "--warn-fg", "--info-fg", "--danger-fg", "--danger-text"];

// WCAG 2.x contrast ratio of a real element's text against the background it
// actually paints on: its own background, else the nearest ancestor's (first
// non-transparent). Computed colors are sRGB `rgb()` / `rgba()` — or
// `color(srgb …)` for color-mix() results. Ratios are computed IN-PAGE from
// computed styles; no palette value is hardcoded here.
async function textContrast(page: Page, selector: string): Promise<{ color: string; background: string; ratio: number }> {
  return page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error(`textContrast: no element matches ${sel}`);
    const channels = (c: string): number[] => {
      const m = c.match(/[\d.]+/g) || [];
      // color(srgb r g b) reports fractions; rgb()/rgba() report 0–255.
      return m.slice(0, 3).map((v) => (/^color\(srgb/i.test(c) ? Number(v) * 255 : Number(v)));
    };
    const luminance = (rgb: number[]) => {
      const f = (v: number) => {
        v /= 255;
        return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
    };
    let background = "rgb(255, 255, 255)"; // canvas fallback
    for (let e: Element | null = el; e; e = e.parentElement) {
      const c = getComputedStyle(e).backgroundColor;
      if (c !== "transparent" && !/rgba\([^)]*,\s*0\s*\)$/.test(c)) {
        background = c;
        break;
      }
    }
    const color = getComputedStyle(el).color;
    const [hi, lo] = [luminance(channels(color)), luminance(channels(background))].sort((a, b) => b - a);
    return { color, background, ratio: (hi + 0.05) / (lo + 0.05) };
  }, selector);
}

// The value each custom property resolves to on <html> (computed = specified,
// var()-substituted); "" when the cascade defines nothing for it.
const resolveTokens = (page: Page, tokens: string[]) =>
  page.evaluate((ts) => {
    const cs = getComputedStyle(document.documentElement);
    return Object.fromEntries(ts.map((t) => [t, cs.getPropertyValue(t).trim()]));
  }, tokens);

// Probe: the computed `color` a token resolves to on this page (the
// probeBackground idiom) — lets a consumer's computed color be compared with
// its token's without hardcoding a palette value.
const probeTextColor = (page: Page, token: string) =>
  page.evaluate((t) => {
    const el = document.createElement("div");
    el.style.cssText = `color: var(${t});position:fixed;left:-9999px;top:-9999px;`;
    document.body.appendChild(el);
    const v = getComputedStyle(el).color;
    el.remove();
    return v;
  }, token);

// Drives the REAL two-state restart flow — Settings ⋮ → Server admin →
// Restart → Restart OpenCode — and returns the ok / err result-line
// contrasts. Its dialog is modal, so Settings must be closed before this
// runs. The POST is intercepted (`status.code` is read per request): the
// shared fixture backend must never really be restarted. 200 renders the ok
// line, 501 the .err line; the "Restart OpenCode…" entry button re-opens the
// confirm step for the second state.
async function restartResultContrasts(page: Page, status: { code: number }) {
  await page.getByRole("button", { name: "Settings" }).click({ button: "right" });
  const admin = page.getByRole("dialog", { name: "Server admin" });
  await admin.getByRole("button", { name: /^Restart$/ }).click();
  const dlg = page.getByRole("dialog", { name: "Restart OpenCode" });
  await expect(dlg).toBeVisible();

  status.code = 200;
  await dlg.getByRole("button", { name: "Restart OpenCode", exact: true }).click();
  await expect(page.locator(".ocu-restart-result:not(.err)")).toBeVisible();
  const ok = await textContrast(page, ".ocu-restart-result:not(.err)");

  status.code = 501;
  await dlg.getByRole("button", { name: /Restart OpenCode…/ }).click();
  await dlg.getByRole("button", { name: "Restart OpenCode", exact: true }).click();
  await expect(page.locator(".ocu-restart-result.err")).toBeVisible();
  const err = await textContrast(page, ".ocu-restart-result.err");

  await dlg.getByRole("button", { name: "Close" }).click();
  await expect(dlg).toBeHidden();
  return { ok, err };
}

test("--code-surface text contrast: status text ≥ 4.5:1 in every light theme (custom light included), dim text ≥ 3:1 in every catalog light theme — no ledger, no exceptions", async ({ page }) => {
  // The bug: `.ocu-restart-result` colored its status line with the status
  // MID-TONES (--ok / --danger) and `.msg-inspect` used --fg-dim. Light themes
  // inherited the dark-mode mid-tones (≈2.1–3.4:1 on their light surfaces)
  // and four themes declared a --fg-dim that measured ≈2.5–2.8:1 (Solarized
  // Light, Catppuccin Latte, One Light, Ayu Light). The fix: dedicated status
  // text tokens with light defaults, and a palette-faithful --fg-dim in those
  // four themes.
  //
  // Floors, measured on the REAL elements after a REAL picker click:
  //   .ocu-restart-result (ok and err) ≥ 4.5:1 in every light theme and in a
  //     representative custom light theme;
  //   .msg-inspect ≥ 3:1 in EVERY catalog light theme — no ledger, no
  //     exceptions. The custom theme's dim color is user-chosen: no floor
  //     there, only the structural check that its status text tokens resolve
  //     to the light defaults, not the dark ones.
  //
  // 16 themes × (a Settings pick + the two-state restart flow) on the serial
  // shared backend: budget the whole matrix, not the 30s per-test default.
  test.setTimeout(240_000);

  // The restart POST is intercepted — the shared fixture backend must never
  // really be restarted: 200 renders the ok line, 501 the .err line.
  const restartStatus = { code: 200 };
  await page.route("**/vh/restart-opencode", (route) =>
    route.fulfill({ status: restartStatus.code, contentType: "text/plain", body: "" }),
  );

  // The real .msg-inspect consumer: Inspect on the first assistant message
  // (the idiom features2.spec.ts uses).
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  const firstMsg = page.locator(".msg.assistant").first();
  await firstMsg.evaluate((el) => el.scrollIntoView());
  await firstMsg.hover();
  await firstMsg.getByRole("button", { name: "Inspect" }).click();
  const inspect = page.locator(".msg-inspect").first();
  await expect(inspect).toBeAttached();

  // DARK (default boot): the new status text tokens ARE the dark mid-tones
  // (no light default leaks into a dark theme), and --danger-fg is defined.
  // Soft, like the matrix assertions below: one run reports every offender.
  const darkText = await resolveTokens(page, STATUS_TEXT_TOKENS);
  const darkStatus = await resolveTokens(page, ["--ok", "--warn", "--info"]);
  expect.soft([darkText["--ok-fg"], darkText["--warn-fg"], darkText["--info-fg"]]).toEqual(Object.values(darkStatus));
  expect.soft(darkText["--danger-fg"]).not.toBe("");

  // The real .ocu-restart-result consumer (restartResultContrasts above).
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();

  // Soft assertions: one run reports EVERY offending theme, not just the first.
  let lightDefaults: Record<string, string> | null = null;
  for (const theme of LIGHT_MATRIX) {
    await useMatrixTheme(page, dialog, theme);
    // The inheriting catalog light theme the custom theme is compared against.
    if (theme.id === "light") lightDefaults = await resolveTokens(page, STATUS_TEXT_TOKENS);

    // (1) `.msg-inspect` — dim text on --code-surface. The chat stays mounted
    // behind the Settings dialog, so the real element is measurable here.
    // Every catalog light theme clears the 3:1 floor — no ledger, no
    // exceptions. (The custom theme's dim color is user-chosen: no floor.)
    if (!theme.custom) {
      const dim = await textContrast(page, ".msg-inspect");
      expect.soft(dim.ratio, `${theme.name}: .msg-inspect contrast (${dim.color} on ${dim.background})`).toBeGreaterThanOrEqual(3);
    }

    // (2) `.ocu-restart-result` — status text on --code-surface, both states.
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    const restart = await restartResultContrasts(page, restartStatus);
    for (const [state, c] of [["ok", restart.ok], ["err", restart.err]] as const) {
      expect.soft(
        c.ratio,
        `${theme.name}: .ocu-restart-result (${state}) contrast (${c.color} on ${c.background})`,
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Custom light: STRUCTURAL guarantee for the tokens — they resolve to the
    // light defaults (what the inheriting catalog light theme resolves), not
    // to the dark values captured at boot.
    if (theme.custom) {
      const customText = await resolveTokens(page, STATUS_TEXT_TOKENS);
      expect(lightDefaults, "the catalog light theme was visited before the custom one").not.toBeNull();
      expect.soft(customText).toEqual(lightDefaults);
      for (const [token, dark] of Object.entries(darkText)) {
        expect.soft(customText[token], `${theme.name} (light): ${token} must not resolve to the dark value`).not.toBe(dark);
      }
    }

    await page.getByRole("button", { name: "Settings" }).click();
    await expect(dialog).toBeVisible();
  }

  // Back to dark: the status text tokens are the dark mid-tones again.
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
  expect(await resolveTokens(page, STATUS_TEXT_TOKENS)).toEqual(darkText);
});

// The representative dark set the fix must leave untouched: the default theme
// (a late `:root.theme-dark` refinement recolors it), OLED black, Ayu, Tokyo
// Night and the high-contrast theme.
const DARK_REPRESENTATIVE = ["dark", "oled", "ayu", "tokyonight", "hc"];

test("dark themes keep their mid-tone status text on --code-surface (the status text tokens change light themes only)", async ({ page }) => {
  // The counterpart of the light matrix above. Dark themes never carry the
  // light marker, so the status text tokens resolve to their base defaults —
  // the mid-tones — and `.ocu-restart-result` must keep painting the exact
  // --ok / --danger colors it painted before the tokens existed. The light
  // matrix cannot see a regression here: switching the err line to --danger-fg
  // unconditionally passes every light floor and recolors every dark theme
  // (its dark default is a light pink, not --danger).
  test.setTimeout(120_000);
  const restartStatus = { code: 200 };
  await page.route("**/vh/restart-opencode", (route) =>
    route.fulfill({ status: restartStatus.code, contentType: "text/plain", body: "" }),
  );

  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();

  for (const id of DARK_REPRESENTATIVE) {
    const theme = THEMES.find((t) => t.id === id)!;
    await pickTheme(page, dialog, { id, name: theme.name });
    expect(await htmlClasses(page), `${theme.name}: no light marker`).not.toContain("theme-light-scoped");

    // Tokens: the text forms ARE the mid-tones in a dark theme (--danger-text
    // included: danger text is the mid-tone, not the on-fill pink).
    const mid = await resolveTokens(page, ["--ok", "--warn", "--info", "--danger"]);
    const text = await resolveTokens(page, ["--ok-fg", "--warn-fg", "--info-fg", "--danger-text"]);
    expect.soft([text["--ok-fg"], text["--warn-fg"], text["--info-fg"], text["--danger-text"]], `${theme.name}: status text tokens`).toEqual(Object.values(mid));

    // Consumer: both result states keep the mid-tone, on --code-surface.
    const [okMid, dangerMid] = [await probeTextColor(page, "--ok"), await probeTextColor(page, "--danger")];
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    const restart = await restartResultContrasts(page, restartStatus);
    expect.soft(restart.ok.color, `${theme.name}: .ocu-restart-result (ok) keeps the --ok mid-tone`).toBe(okMid);
    expect.soft(restart.err.color, `${theme.name}: .ocu-restart-result (err) keeps the --danger mid-tone`).toBe(dangerMid);

    await page.getByRole("button", { name: "Settings" }).click();
    await expect(dialog).toBeVisible();
  }
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
});

// ---------------------------------------------------------------------------
// Status-coloured text — real consumers, and text on SOLID danger fills — in
// every light theme.
// ---------------------------------------------------------------------------

// Mount a SYNTHETIC probe carrying the EXACT production class names, either
// inside a real host (`inside`) or beside it in the same parent, measure it,
// and remove it again.
async function withSynthetic<T>(
  page: Page,
  host: { sel: string; inside: boolean },
  html: string,
  measure: () => Promise<T>,
): Promise<T> {
  await page.evaluate(
    ({ host, html }) => {
      const anchor = document.querySelector(host.sel);
      if (!anchor) throw new Error(`withSynthetic: no element matches ${host.sel}`);
      const parent = host.inside ? anchor : anchor.parentElement;
      if (!parent) throw new Error(`withSynthetic: ${host.sel} has no parent`);
      const tpl = document.createElement("template");
      tpl.innerHTML = html.trim();
      const el = tpl.content.firstElementChild;
      if (!el) throw new Error(`withSynthetic: empty probe markup`);
      el.setAttribute("data-vh-probe", "1");
      parent.appendChild(el);
    },
    { host, html },
  );
  try {
    return await measure();
  } finally {
    await page.evaluate(() => document.querySelectorAll("[data-vh-probe]").forEach((el) => el.remove()));
  }
}

type Contrast = Awaited<ReturnType<typeof textContrast>>;

// Wait until no finite CSS transition or animation is running. A theme switch
// restyles in place; a colour read mid-transition would be measured wrong.
// Infinite animations (spinners, caret blinks) never settle and are ignored,
// and the wait is bounded so a stuck animation cannot hang the test.
async function settleStyles(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let frames = 0;
        const tick = () => {
          const busy = document
            .getAnimations()
            .some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity);
          if (!busy || ++frames > 240) resolve();
          else requestAnimationFrame(tick);
        };
        tick();
      }),
  );
}

// One measured text-on-SOLID-danger-fill state: `id` names the probe in the
// tripwire below, `label` the failure message. The confirm button alone
// carries a fourth field, `ring`: its own computed border colour.
type FillProbe = [id: string, label: string, c: Contrast, ring?: string];

const FILL_LABELS = {
  stop: "Stop button (.send-btn.stop)",
  badge: "notification badge (.notif-badge)",
  confirm: "danger confirm button (.confirm-go)",
  confirmHover: "danger confirm button under the pointer (.confirm-go:hover)",
  mayAffect: "“may affect you” chip (.mayAffect, OpenCode update dialog)",
  gitfileDeleted: "deleted-file status chip (.gitfile-status.deleted)",
};

// The chat-view text-on-SOLID-danger-fill consumers, measured in the current
// theme (a Demo session selected). Two of them need a state the fixture never
// shows — the Stop button a streaming session, the badge an unread
// notification — so they are SYNTHETIC elements (withSynthetic above) mounted
// in their real parents, the composer's send cluster and the bell button, so
// the production cascade applies to them. The danger confirm button is REAL:
// the irreversible Delete confirm (.dialog.confirm.danger) is opened by
// holding the Archive… item past the 450ms hold threshold and CANCELLED —
// never confirmed: a real delete would mutate the shared fixture backend for
// every downstream spec — and measured twice: at rest (its own border colour,
// the ring, is read alongside), then under the pointer (its :hover fill mixes
// the fill toward the page). `dialog` is the open Settings dialog, closed here
// first because the menu needs every other dialog closed. Leaves the chat
// view with no dialog open.
async function fillTextContrasts(page: Page, dialog: Locator): Promise<FillProbe[]> {
  const probe = () => textContrast(page, "[data-vh-probe]");
  const fills: FillProbe[] = [
    [
      "stop",
      FILL_LABELS.stop,
      await withSynthetic(page, { sel: ".send-btn", inside: false }, '<button type="button" class="send-btn stop">probe</button>', probe),
    ],
    ["badge", FILL_LABELS.badge, await withSynthetic(page, { sel: ".notif-bell", inside: true }, '<span class="notif-badge">3</span>', probe)],
  ];
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();

  await page.locator(".main-title.has-menu").click({ button: "right" });
  const menu = page.locator(".ctxm-menu");
  await expect(menu).toBeVisible();
  // A 500ms delay between pointerdown and the click is past HOLD_THRESHOLD_MS
  // (450ms), so the item opens the Delete confirm instead of Archive's (the
  // session-archive-hold.spec.ts gesture).
  await menu.getByText("Archive…").click({ delay: 500 });
  const confirm = page.getByRole("dialog", { name: "Confirm delete" });
  await expect(confirm).toBeVisible();
  fills.push([
    "confirm",
    FILL_LABELS.confirm,
    await textContrast(page, ".dialog.confirm.danger .confirm-go"),
    await confirm.locator(".confirm-go").evaluate((el) => getComputedStyle(el).borderTopColor),
  ]);
  await confirm.locator(".confirm-go").hover();
  await settleStyles(page);
  fills.push(["confirmHover", FILL_LABELS.confirmHover, await textContrast(page, ".dialog.confirm.danger .confirm-go")]);
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toHaveCount(0);
  return fills;
}

// The REAL "⚠ may affect you" chip of the OpenCode update dialog, in the
// current theme. Its class is a CSS Module hash, so no selector can name it
// and withSynthetic cannot fake it: the chip is TAGGED in place (the attribute
// only — the element is the app's and stays), measured, and untagged again.
// The real path, driven as an operator would: Settings ⋮ → Server admin →
// Update → "Update OpenCode" → the "What's new" panel (the fixture's canned
// changelog carries one may-affect item, and it reports 0.1.0 → 0.2.0, so the
// admin entry reads "Update"). Nothing is installed or restarted. Starts and
// ends in the chat view with no dialog open: the admin popup outlives its
// dialog, so a left click on Settings dismisses it and opens the Settings
// dialog (the restartResultContrasts idiom), which is closed again.
async function mayAffectContrast(page: Page): Promise<FillProbe> {
  await page.getByRole("button", { name: "Settings" }).click({ button: "right" });
  const admin = page.getByRole("dialog", { name: "Server admin" });
  await admin.getByRole("button", { name: /Update/ }).click();
  const update = page.getByRole("dialog", { name: "Update OpenCode" });
  await update.getByRole("button", { name: /What’s new/ }).click();
  const chip = update.getByText("⚠ may affect you");
  await expect(chip).toBeVisible();
  await chip.evaluate((el) => el.setAttribute("data-vh-probe", "1"));
  let c: Contrast;
  try {
    c = await textContrast(page, "[data-vh-probe]");
  } finally {
    await chip.evaluate((el) => el.removeAttribute("data-vh-probe"));
  }
  await update.locator(".ocu-foot").getByRole("button", { name: "Close" }).click();
  await expect(update).toBeHidden();
  await page.getByRole("button", { name: "Settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();
  await settings.getByRole("button", { name: "Close" }).click();
  await expect(settings).toBeHidden();
  return ["mayAffect", FILL_LABELS.mayAffect, c];
}

// The deleted-file status chip, in the Changes view (the caller switches
// there). The fixture's fake OpenCode answers the diff with ONE modified file
// (parser.go), so no deleted file can reach the view without editing the
// fixture: the chip is measured as a SYNTHETIC probe with the production
// class inside a real file row. A real `.gitfile-status.deleted` is measured
// instead whenever one is present (a fixture that grows one needs no change
// here).
async function gitfileDeletedContrast(page: Page): Promise<FillProbe> {
  if (await page.locator(".gitfile-status.deleted").count()) {
    return ["gitfileDeleted", FILL_LABELS.gitfileDeleted, await textContrast(page, ".gitfile-status.deleted")];
  }
  const c = await withSynthetic(page, { sel: ".gitfile-head", inside: true }, '<span class="gitfile-status deleted">D</span>', () =>
    textContrast(page, "[data-vh-probe]"),
  );
  return ["gitfileDeleted", `${FILL_LABELS.gitfileDeleted}, synthetic`, c];
}

// White is the label on every solid danger fill in light scope — a fixed
// white, never var(--bg): every inheriting light theme has an off-white or
// cream page background, so white reads at least as well (the background gave
// 2.79–3.35:1), and the label does not follow a user-chosen custom background
// (a mid-grey one dropped it to ≈1.2:1).
const ON_FILL_WHITE = "rgb(255, 255, 255)";
// …and the FILL under it must let that label clear 4.5:1. A theme that
// inherits the base mid-tone used to measure 3.35:1 (white on #f85149) — the
// same in every inheriting catalog theme and in the custom theme whatever its
// page background; those themes now paint --danger-fill, the darkened light
// default, where a theme with a --danger of its own keeps its own fill.
const ON_FILL_FLOOR = 4.5;

// The ONE exception, and it is a variant that must not change: Paper Color's
// .mayAffect chip paints the page background (#eceae2) on its own muted
// danger (#a8503f) — 4.49:1 — and the danger confirm button's :hover mix of
// that same fill lightens it to ≈4.22:1. Both sat there before the fill token
// and are kept exactly as they are, so exactly these (theme, probe) pairs get
// a tripwire under the measured value; every other probe in every other
// light theme must clear 4.5.
const FILL_TRIPWIRE: Record<string, Record<string, number>> = {
  // 4.1, not 4.2: confirmHover measures 4.212–4.219, and a 0.012–0.019 margin
  // is small enough for an engine rounding change to erase (the chip keeps 0.09).
  "paper-color": { mayAffect: 4.4, confirmHover: 4.1 },
};

// The danger confirm button's RING — its own border, a 70% mix with --border
// — follows the fill: mixed from the bright mid-tone it sat as a light salmon
// halo around the darkened button. Where --danger-fill is the --danger alias
// (dark themes, paper / e-ink) the mix is what it always was, and E Ink /
// E Ink Color pin the button's border in their variant-scoped rules
// (tokens.css, the monochrome danger-semantics block) — so the light contract
// asserts the ring exactly where the fill is not the mid-tone.
const RING_FILL_MIX = "border-color: color-mix(in srgb, var(--danger-fill) 70%, var(--border))";
// The declaration the ring replaced — what every dark theme still paints.
const RING_DANGER_MIX = "border-color: color-mix(in srgb, var(--danger) 70%, var(--border))";

// The light contract, per probe: the label is white (the .mayAffect chip keeps
// the page background on a variant's own fill — its module's light rule
// excludes the paper / e-ink variants, which must not change), the fill is
// --danger-fill (the rest states; the hover mix derives from it), the label
// reads at least the floor for that (theme, probe) — and where that fill is
// not the mid-tone, the confirm button's ring follows it.
async function expectLightFill(page: Page, theme: MatrixTheme, probes: FillProbe[]) {
  const fill = await probeBackground(page, "background: var(--danger-fill)");
  const ownDanger = (await declaredToken(page, theme.id, "--danger")) !== "";
  const darkened = fill !== (await probeBackground(page, "background: var(--danger)"));
  const ring = await probeBorder(page, RING_FILL_MIX);
  for (const [id, label, c, buttonRing] of probes) {
    expect.soft(c.color, `${theme.name}: ${label} text colour`).toBe(id === "mayAffect" && ownDanger ? await probeTextColor(page, "--bg") : ON_FILL_WHITE);
    if (id !== "confirmHover") expect.soft(c.background, `${theme.name}: ${label} paints --danger-fill`).toBe(fill);
    if (id === "confirm" && darkened) {
      expect.soft(buttonRing, `${theme.name}: ${label} ring follows the fill`).toBe(ring);
    }
    const floor = FILL_TRIPWIRE[theme.id]?.[id] ?? ON_FILL_FLOOR;
    expect.soft(c.ratio, `${theme.name}: ${label} contrast (${c.color} on ${c.background})`).toBeGreaterThanOrEqual(floor);
  }
}

// One light theme declares a status TEXT token as an alias of its own status
// mid-tone BY DESIGN: Paper pins --ok-fg to its --ok (#6b6b6b). On the --bg-2
// surface the Changes view paints it on, that measures 4.38:1 — just under
// 4.5, and IDENTICAL before and after the text-token migration (Paper never
// carried the base mid-tone). That is a theme-token decision, not a consumer
// defect, so exactly this (theme, consumer) pair gets a tripwire at the
// measured value instead of the 4.5 floor; every other consumer in every
// other light theme — E Ink Color's aliased --warn-fg included, which reads
// ≥ 4.5:1 on the Usage surface — must clear 4.5.
const TEXT_TOKEN_TRIPWIRE: Record<string, Record<string, number>> = {
  paper: { ".gitfile-counts .adds": 4.3 },
};

test("status text carries its text token in every light theme, custom light included (≥ 4.5:1 outside one documented theme token) — white text reads ≥ 4.5:1 on the solid danger fills, outside two tripwired Paper Color states", async ({ page }) => {
  // The bug: status-coloured text used the status MID-TONES (--ok / --warn /
  // --danger), ≈1.6–3.4:1 on light surfaces; and text on solid danger fills
  // (the Stop button, the notification badge, the danger confirm button)
  // carried the light --danger-fg, a dark red on the red fill (1.91:1). The
  // label became white, but on the bright mid-tone fill that white read only
  // 3.35:1 in every theme inheriting it (the custom theme included), and the
  // update dialog's "may affect you" chip and the deleted-file status chip
  // still sat unreadably on the same fill.
  //
  // Guarded, on REAL consumers after a REAL picker click:
  //   +N / −N git counts (Changes) and the quota pace labels (Usage) paint
  //     with their status text token (--ok-fg / --warn-fg / --danger-text) in
  //     every light theme and in the representative custom light theme, and
  //     read ≥ 4.5:1 — save the one theme-token tripwire above;
  //   every solid danger fill paints --danger-fill and its white label reads
  //     ≥ 4.5:1 in every light theme — the Stop button, the notification
  //     badge, the danger confirm button (at rest and hovered), the real
  //     "may affect you" chip and the deleted-file status chip — save the two
  //     tripwired Paper Color states above (a variant that must not change);
  //     and where the fill is darkened, the confirm button's ring follows it.
  //
  // 16 themes × (a Settings pick, the Delete-confirm gesture, the update
  // dialog, two view switches and a reload back to the chat) on the serial
  // shared backend: budget the whole matrix.
  test.setTimeout(300_000);

  // The chat view with the Settings dialog open on top of it — the chat stays
  // mounted behind the dialog, so the Stop button's real parent is there.
  const openChatAndSettings = async () => {
    await page.goto(projectUrl("/"));
    await page.getByRole("button", { name: /Demo session/ }).click();
    await expect(page.locator(".send-btn").first()).toBeAttached();
    await page.getByRole("button", { name: "Settings" }).click();
    await expect(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  };
  await openChatAndSettings();
  const dialog = page.getByRole("dialog", { name: "Settings" });

  // Soft assertions: one run reports EVERY offending theme, not just the first.
  for (const theme of LIGHT_MATRIX) {
    await useMatrixTheme(page, dialog, theme);
    await settleStyles(page);

    // (1) Text on solid danger fills (expectLightFill): white on
    // --danger-fill, ≥ 4.5:1. The chat-view consumers first — the Stop button
    // and the notification badge (synthetic, in their real hosts), the danger
    // confirm button at rest and under the pointer (real) — then the real
    // "may affect you" chip of the update dialog.
    await expectLightFill(page, theme, [...(await fillTextContrasts(page, dialog)), await mayAffectContrast(page)]);

    // (2) Real status-text consumers: each one paints with its text token
    // (the structural half — this is what a revert to the mid-tone breaks)
    // and reads at or above the floor for that token in that theme.
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect(page.locator(".gitfile-counts .adds").first()).toBeAttached();
    // The deleted-file status chip lives here: the fifth solid danger fill.
    await expectLightFill(page, theme, [await gitfileDeletedContrast(page)]);
    const texts: [string, string, string, Contrast][] = [
      [".gitfile-counts .adds", "+N git count (.gitfile-counts .adds)", "--ok-fg", await textContrast(page, ".gitfile-counts .adds")],
      [".gitfile-counts .dels", "−N git count (.gitfile-counts .dels)", "--danger-text", await textContrast(page, ".gitfile-counts .dels")],
    ];
    await page.getByRole("button", { name: "Usage", exact: true }).click();
    await expect(page.locator(".quota-pace.warn").first()).toBeAttached();
    texts.push(
      [".quota-pace.ok", "quota pace ok (.quota-pace.ok)", "--ok-fg", await textContrast(page, ".quota-pace.ok")],
      [".quota-pace.warn", "quota pace warn (.quota-pace.warn)", "--warn-fg", await textContrast(page, ".quota-pace.warn")],
    );
    for (const [sel, label, token, c] of texts) {
      const tokenColor = await probeTextColor(page, token);
      expect.soft(c.color, `${theme.name}: ${label} paints with its text token ${token}`).toBe(tokenColor);
      const floor = TEXT_TOKEN_TRIPWIRE[theme.id]?.[sel] ?? 4.5;
      expect.soft(c.ratio, `${theme.name}: ${label} contrast (${c.color} on ${c.background})`).toBeGreaterThanOrEqual(floor);
    }

    await openChatAndSettings();
  }

  // Back to dark: the fill text is the on-fill pink again, at rest and hovered.
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
  await settleStyles(page);
  const dangerFg = await probeTextColor(page, "--danger-fg");
  expect((await fillTextContrasts(page, dialog)).map(([, , c]) => c.color)).toEqual([dangerFg, dangerFg, dangerFg, dangerFg]);
});

test("custom light with a mid-grey background keeps white labels on the solid danger fills, and they read ≥ 4.5:1 (fill and fill text never follow the page background)", async ({ page }) => {
  // The regression: the light fill-text rule used to paint var(--bg) on the
  // solid danger fills. A custom theme follows the user's colours, so a
  // mid-grey page background dragged the Stop / badge / confirm labels onto
  // the fill's own luminance — ≈1.2:1 on #999999, unreadable. The label is
  // a fixed white now, on the light default fill (--danger-fill is not one of
  // the seven custom colours): only the page around it follows the custom
  // colour, and the white label clears 4.5:1 on every solid danger fill —
  // the "may affect you" chip included, which painted the grey page
  // background on the bright mid-tone here (≈1.2:1) until the fill token.
  test.setTimeout(120_000);
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  await expect(page.locator(".send-btn").first()).toBeAttached();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  await useCustomLightTheme(page, dialog, { Background: "#999999" });
  await settleStyles(page);
  // The page really is mid-grey, in light scope.
  await expect(page.locator("html")).toHaveClass(/theme-light-scoped/);
  expect(await probeTextColor(page, "--bg")).toBe("rgb(153, 153, 153)");
  const probes: FillProbe[] = [...(await fillTextContrasts(page, dialog)), await mayAffectContrast(page)];
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await expect(page.locator(".gitfile-head").first()).toBeAttached();
  probes.push(await gitfileDeletedContrast(page));
  await expectLightFill(page, { id: CUSTOM.id, name: "custom light on #999999" }, probes);
});

test("dark themes keep --danger-fg text on the solid danger fills, and --danger as the fill and the ring (the light fill rules change light themes only)", async ({ page }) => {
  // The counterpart of the light matrix above: dark themes never carry the
  // light marker, so the Stop button, the notification badge and the danger
  // confirm button keep the exact --danger-fg text they painted before — on
  // the exact --danger fill, because --danger-fill is its alias there (the
  // light matrix cannot see a dark regression: a fill hue moved into the base
  // default passes every light floor and recolors every dark theme's fills).
  // For the same reason the danger confirm button's ring keeps the mid-tone
  // mix it always painted. The two consumers that never followed --danger-fg
  // keep what they painted: the "may affect you" chip its var(--bg) text, the
  // deleted-file chip its hard-coded white.
  test.setTimeout(120_000);
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  await expect(page.locator(".send-btn").first()).toBeAttached();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();

  for (const id of DARK_REPRESENTATIVE) {
    const theme = THEMES.find((t) => t.id === id)!;
    await pickTheme(page, dialog, { id, name: theme.name });
    await settleStyles(page);
    const dangerFg = await probeTextColor(page, "--danger-fg");
    const bgText = await probeTextColor(page, "--bg");
    // Token: --danger-fill is the mid-tone's alias in a dark theme.
    const tok = await resolveTokens(page, ["--danger", "--danger-fill"]);
    expect.soft(tok["--danger-fill"], `${theme.name}: --danger-fill is --danger`).toBe(tok["--danger"]);
    // Fill: every solid danger consumer paints the exact --danger (the
    // alias) — both sides through the identical var → computed serialization.
    const danger = await probeBackground(page, "background: var(--danger)");
    // Ring: the confirm button's own border is the mid-tone mix it always was.
    const ring = await probeBorder(page, RING_DANGER_MIX);
    for (const [probeId, label, c, buttonRing] of [...(await fillTextContrasts(page, dialog)), await mayAffectContrast(page)]) {
      expect.soft(c.color, `${theme.name}: ${label} keeps its text`).toBe(probeId === "mayAffect" ? bgText : dangerFg);
      // (The hovered confirm button paints its :hover mix of the fill.)
      if (probeId !== "confirmHover") expect.soft(c.background, `${theme.name}: ${label} keeps --danger as the fill`).toBe(danger);
      if (probeId === "confirm") expect.soft(buttonRing, `${theme.name}: ${label} keeps its ring`).toBe(ring);
    }
    await page.getByRole("button", { name: "Changes", exact: true }).click();
    await expect(page.locator(".gitfile-head").first()).toBeAttached();
    const [, , deleted] = await gitfileDeletedContrast(page);
    expect.soft(deleted.color, `${theme.name}: ${FILL_LABELS.gitfileDeleted} keeps its white text`).toBe(ON_FILL_WHITE);
    expect.soft(deleted.background, `${theme.name}: ${FILL_LABELS.gitfileDeleted} keeps --danger as the fill`).toBe(danger);
    // Back to the chat: the next theme's fill probes need the composer.
    await page.getByRole("button", { name: /Demo session/ }).click();
    await expect(page.locator(".send-btn").first()).toBeAttached();

    await page.getByRole("button", { name: "Settings" }).click();
    await expect(dialog).toBeVisible();
  }
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
});

// ---------------------------------------------------------------------------
// The never-started notice (.msg-never) — status text on its OWN warn tint.
// The one ledgered status-text site whose light-theme fix is a light twin of a
// derived mid-tone mix, not a text token (statusTextTokens.test.ts keeps it).
// ---------------------------------------------------------------------------

// The light twin's selector, verbatim (legacy/50-chat-overlays.css).
const NEVER_TWIN_SELECTOR = ":root.theme-light-scoped:not(.theme-paper):not(.theme-eink):not(.theme-eink-color) .msg-never";
// The LIGHT themes the twin deliberately excludes: their --warn-fg aliases
// their own muted mid-tone, which on this tint reads WORSE than the base mix
// (E Ink Color 7.34 → 4.39:1, per the rule's own comment in
// legacy/50-chat-overlays.css), so they keep the base rule.
const NEVER_TWIN_EXCLUDED = ["paper", "eink", "eink-color"];
// The base rule's text colour: the mid-tone pulled 70/30 toward the theme ink.
const NEVER_BASE_MIX = "color-mix(in srgb, var(--warn) 70%, var(--fg))";

// Probe: the computed `color` a whole colour EXPRESSION resolves to on this
// page (probeTextColor's idiom for an expression rather than one token —
// here a color-mix), so a consumer's computed color is compared with what its
// own stylesheet expression computes to, never with a hardcoded palette value.
const probeColorExpr = (page: Page, expr: string) =>
  page.evaluate((e) => {
    const el = document.createElement("div");
    el.style.cssText = `color: ${e};position:fixed;left:-9999px;top:-9999px;`;
    document.body.appendChild(el);
    const v = getComputedStyle(el).color;
    el.remove();
    return v;
  }, expr);

// Mount the notice and measure its text against its own tinted background.
// No fixture state produces a never-started message (an abort within 100 ms,
// zero parts, zero tokens), so — like the notification badge above — it is a
// SYNTHETIC element carrying the production class, mounted inside a real
// assistant row so the production cascade paints it.
const measureNotice = (page: Page) =>
  withSynthetic(page, { sel: ".msg.assistant", inside: true }, '<div class="msg-never">probe</div>', () =>
    textContrast(page, "[data-vh-probe]"),
  );

// The chat with the Settings dialog open on top of it (the chat stays mounted
// behind the dialog, so the host row the notice mounts in is there).
async function openChatWithSettings(page: Page) {
  await page.goto(projectUrl("/"));
  await page.getByRole("button", { name: /Demo session/ }).click();
  await expect(page.locator(".msg.assistant").first()).toBeAttached();
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test(".msg-never notice text reads ≥ 4.5:1 on its own warn tint in every light theme, custom light included (the light-scoped --warn-fg twin); dark themes keep the base mix", async ({ page }) => {
  // The pin for the .msg-never light twin (legacy/50-chat-overlays.css). The
  // base rule is UNSCOPED and paints a color-mix of --warn toward the ink:
  // right for the dark themes (5.91–10.12:1 on the five the dark matrix
  // covers), under the 4.5:1 status-text floor in every theme the twin
  // covers (measured 2.66–4.49:1 with the twin removed — the "bites" test
  // below). The twin repaints the text with --warn-fg there (5.27–6.51:1).
  // Until this test the twin had none: deleting it left every test green.
  //
  // Browser-only obligation: what is pinned is the real cascade's OUTCOME —
  // a color-mix text colour composited on a color-mix tint, per theme, as a
  // WCAG ratio of computed colours. No lower seam can show it: the unit
  // contrast guard resolves token palettes against --code-surface, not this
  // consumer's own tint, and the static guard ledger this site sits on cannot
  // evaluate the twin's specificity or its :not() exclusions.
  //
  // Per theme, after a REAL picker click (the custom theme via its editor):
  //   every light theme + custom light — ≥ 4.5:1 against the notice's OWN
  //     background, no ledger, no exceptions (the three the twin excludes
  //     clear it on the base mix alone: 8.54 / 12.30 / 7.34:1);
  //   and it paints what the design says: --warn-fg where the twin applies,
  //     the base mix where it does not;
  //   dark themes — the base mix, NOT --warn-fg resolved directly.
  //
  // Runtime budget: ~8 s in Chromium (measured 8.2–8.7 s) — 22 live theme
  // switches on the serial shared backend (the 16 light entries through the
  // real picker / editor, 5 dark, 1 restore), each a real click plus a poll
  // for the html class. The matrix IS the obligation here; it is not padded.
  test.setTimeout(120_000);
  const dialog = await openChatWithSettings(page);
  const baseMix = () => probeColorExpr(page, NEVER_BASE_MIX);
  const warnFg = () => probeTextColor(page, "--warn-fg");

  // Soft assertions: one run reports EVERY offending theme, not just the first.
  for (const theme of LIGHT_MATRIX) {
    await useMatrixTheme(page, dialog, theme);
    await settleStyles(page);
    const c = await measureNotice(page);
    expect.soft(c.ratio, `${theme.name}: .msg-never contrast (${c.color} on ${c.background})`).toBeGreaterThanOrEqual(4.5);
    const excluded = NEVER_TWIN_EXCLUDED.includes(theme.id);
    const expected = await (excluded ? baseMix() : warnFg());
    expect.soft(c.color, `${theme.name}: .msg-never text is ${excluded ? "the base mix (the twin excludes this theme)" : "--warn-fg (the light twin)"}`).toBe(expected);
  }

  for (const id of DARK_REPRESENTATIVE) {
    const theme = THEMES.find((t) => t.id === id)!;
    await pickTheme(page, dialog, { id, name: theme.name });
    await settleStyles(page);
    const c = await measureNotice(page);
    expect.soft(c.color, `${theme.name}: .msg-never keeps the base color-mix`).toBe(await baseMix());
    expect.soft(c.color, `${theme.name}: .msg-never is not --warn-fg resolved directly`).not.toBe(await warnFg());
  }
  await pickTheme(page, dialog, { id: DARK.id, name: DARK.name });
});

// Serve the built stylesheet WITHOUT the .msg-never light twin — in memory,
// by rewriting the CSS asset on its way to the page; the source is untouched.
// Returns the number of selectors rewritten, for the caller to assert the
// mutation really landed (a minifier that rewrites the selector must fail
// the bites test below LOUDLY, not let it pass on an unmutated page).
async function serveWithoutNeverTwin(page: Page): Promise<() => number> {
  // A dead class of the SAME length as `.msg-never` keeps the asset's byte
  // count unchanged, so a forwarded Content-Length stays honest.
  const dead = `${NEVER_TWIN_SELECTOR.slice(0, -".msg-never".length)}.msg-neve0`;
  let rewritten = 0;
  await page.route(
    (url) => url.pathname.endsWith(".css"),
    async (route) => {
      const res = await route.fetch();
      const css = await res.text();
      const parts = css.split(NEVER_TWIN_SELECTOR);
      rewritten += parts.length - 1;
      await route.fulfill({ response: res, body: parts.join(dead) });
    },
  );
  return () => rewritten;
}

test("bites: without the light twin the .msg-never notice falls under 4.5:1 (the contrast pin above measures that rule)", async ({ page }) => {
  // The proof the pin above is not vacuous — the twin used to be deletable
  // with every test green. With the twin removed from the SERVED stylesheet,
  // the `light` theme (which the twin covers) paints the base mix and reads
  // under the floor; the identical measurement passes with it in place.
  // Browser-only obligation: the same as the pin's — the outcome of the real
  // cascade with one rule removed. One page load and one picker click.
  const rewritten = await serveWithoutNeverTwin(page);
  const dialog = await openChatWithSettings(page);
  // The page boots in `dark`; pick `light` through the real picker, exactly
  // as the matrix does.
  const LIGHT = THEMES.find((t) => t.id === "light")!;
  await pickTheme(page, dialog, { id: LIGHT.id, name: LIGHT.name });
  await settleStyles(page);
  expect(rewritten(), "the twin selector was removed from the served stylesheet").toBeGreaterThan(0);
  const c = await measureNotice(page);
  expect(c.color, "light theme: the notice paints the base mix").toBe(await probeColorExpr(page, NEVER_BASE_MIX));
  expect(c.color, "light theme: the notice is not --warn-fg").not.toBe(await probeTextColor(page, "--warn-fg"));
  expect(c.ratio, `light theme: .msg-never contrast (${c.color} on ${c.background})`).toBeLessThan(4.5);
});
