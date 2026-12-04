import { expect, test } from "@playwright/test";
import { projectUrl } from "./util";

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
    "--accent-fg", "--danger-fg", "--danger", "--warn", "--ok", "--sel",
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

test("markdown code block background follows the theme's --code-bg in light themes (no fixed white slab)", async ({ page }) => {
  // The bug: the light syntax sheet's block rule (.theme-light-scoped .chroma,
  // specificity 0,2,0) outranked the theme-driven `.md pre { background:
  // var(--code-bg) }` (0,1,1), so EVERY light theme painted its chat code
  // blocks #ffffff — a white slab on cream/paper themes. Dark themes were
  // token-driven all along (the dark sheet's `.chroma` rule is unscoped and
  // loses), which is the mechanism light must match.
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

  // LIGHT matrix — switched LIVE through the real ThemePicker (no reload; the
  // already-rendered block must restyle in place). Covers a neutral light
  // theme, the cream/paper family, and e-ink (a light theme that carries the
  // light marker too).
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await expect(dialog).toBeVisible();
  const LIGHT_THEMES = ["Light", "Shire (light)", "Paper", "Paper Color", "Rosé Pine Dawn", "Flexoki Light", "Gruvbox Material Light", "E Ink"];
  for (const name of LIGHT_THEMES) {
    await dialog.locator(`[role="option"][title="${name}"]`).click();
    await expect(page.locator("html")).toHaveClass(/theme-light-scoped/);

    // Token-driven (the mechanism) …
    const bg = await assertBlockFollowsCodeBg(name);
    // … and the token is a readable LIGHT surface: the light syntax sheet's
    // token colors are dark, so a dark --code-bg (e.g. a light theme that
    // never declared one inheriting the dark base default) would render
    // unreadable code. Sum > 600 rules out the dark base default (#161b22 ≈ 81).
    expect(channelSum(bg), `${name}: --code-bg must be a light surface`).toBeGreaterThan(600);
    const token = block.locator(".k, .kd, .kr").first();
    expect(channelSum(await token.evaluate((el) => getComputedStyle(el).color)), `${name}: keyword readable`).toBeLessThan(500);
  }

  // Back to dark: still token-driven (dark rendering is unchanged by the fix).
  await dialog.locator('[role="option"][title="Dark"]').click();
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

test("--code-surface resolves to a light surface in every light theme (diff/tool surfaces are not dark slabs)", async ({ page }) => {
  // The bug — the --code-surface sibling of the test above. --code-surface's
  // base :root default is the DARK surface, and the light themes that declare
  // no --code-surface of their own (rose-pine-dawn, solarized-light,
  // catppuccin-latte, custom light themes) inherited it: every
  // var(--code-surface) consumer (tool output/edit parts, .vh-diff, the logs /
  // update / health surfaces) painted a near-black slab under the light
  // themes' dark text. Dark themes were token-driven all along and must not
  // change.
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

  const htmlClasses = () => page.evaluate(() => Array.from(document.documentElement.classList));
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
  await dialog.locator('[role="option"][title="Ayu Mirage"]').click();
  await expect.poll(htmlClasses, { message: "Ayu Mirage: html classes" }).toContain("theme-ayu");
  expect(await htmlClasses()).not.toContain("theme-light-scoped");
  await assertSurface("Ayu Mirage (declares no --code-surface)", "ayu", false);

  // LIGHT matrix — switched LIVE through the real ThemePicker (no reload; the
  // already-rendered surface must restyle in place). The first three declare
  // no --code-surface: they are the bug. The controls declare it — `Light`
  // pins it to its --bg-2 value (NOT the light-scoped default's --bg
  // relation, so it proves the explicit value wins), Flexoki Light and E Ink
  // pin it to their page surface.
  const LIGHT_THEMES: [string, string][] = [
    ["Rosé Pine Dawn", "rose-pine-dawn"],
    ["Solarized (light)", "solarized-light"],
    ["Catppuccin Latte", "catppuccin-latte"],
    ["Light", "light"],
    ["Flexoki Light", "flexoki-light"],
    ["E Ink", "eink"],
  ];
  for (const [name, id] of LIGHT_THEMES) {
    await dialog.locator(`[role="option"][title="${name}"]`).click();
    await expect.poll(htmlClasses, { message: `${name}: html classes` }).toContain(`theme-${id}`);
    await expect.poll(htmlClasses, { message: `${name}: light marker` }).toContain("theme-light-scoped");
    await assertSurface(name, id, true);
  }

  // Back to dark: still token-driven with the theme's own value (dark
  // rendering is unchanged by the fix).
  await dialog.locator('[role="option"][title="Dark"]').click();
  await expect.poll(htmlClasses, { message: "dark (restored): html classes" }).toContain("theme-dark");
  expect(await htmlClasses()).not.toContain("theme-light-scoped");
  await assertSurface("dark (restored)", "dark", false);
});
