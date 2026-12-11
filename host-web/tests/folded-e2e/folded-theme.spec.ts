import { expect, test, type Page } from "@playwright/test";
import { iframeSrcs, LS_KEY, hostThemeEnvelope } from "../e2e/util";

// =============================================================================
// FOLDED-POSTURE HOST-THEME e2e — closes the dev-posture-only coverage gap
// (review F1): every host-theme behavioral crux previously proven ONLY in the
// dev lane (`tests/e2e/settings.spec.ts`, Vite dev server) is re-proven here
// in the FOLDED PRODUCTION topology the operator actually runs — the REAL
// `local-server` binary serving the host at `/` (both SPAs built +
// materialized, host built with VITE_HOST_FOLDED=1 → base /host/, minified,
// DEV bridges dead-code-eliminated), same-origin `/app` pane iframes, NO Vite
// dev server anywhere.
//
// Why this is not redundant with the dev specs: the folded build is a
// DIFFERENT artifact (minified, hashed entry, folded base, no bridges) and the
// fold is a DIFFERENT topology (host + SPA share ONE origin). The four
// scenarios below are the ones where that difference is load-bearing:
//
//   1. PRE-PAINT ISOLATION (the core gap): the inline head script in
//      index.html must survive `vite build` byte-preserved and carry the
//      persisted theme onto <html> BEFORE the entry bundle runs. In dev the
//      entry is `/src/index.tsx`; here it is the hashed `/host/assets/…`
//      bundle — the route-hold proves the INLINE script's work alone, then
//      the handoff to the minified bundle's applyHostTheme(). Theme-color
//      rides on that same handoff, plus the one leg that exists only on the
//      BUILT document: the value the binary SERVES.
//   2. PICKER SMOKE: the real gear → "Theme…" → light-theme flow in the
//      minified build (menu-first landing per ed1878a, class + light marker
//      + color-scheme + body palette) — and the theme-color meta following
//      the pick, then flipping back on a dark pick.
//   3. CROSS-WINDOW STORAGE SYNC: two host documents on the SAME folded
//      origin tracking each other's picker writes live via the storage
//      listener (zero reloads) — theme classes and theme-color alike.
//   4. SAME-ORIGIN KEY-SPLIT (folded-UNIQUE — physically meaningful ONLY
//      here): host and SPA share one origin, so the storage event for a host
//      theme write fires in the SPA document too. The vh-host:theme:v1 /
//      vh.theme.v1 key split is what keeps the two theme systems independent;
//      the dev posture (cross-origin mock iframe) CANNOT exercise this. The
//      live /app document's own theme-color meta is read here for the same
//      reason: a host write must not move it.
//
// THEME-COLOR — what this spec may and may not claim. The host document's
// <meta name="theme-color"> is kept equal to the `--bg` its <html> computes
// by the tail of applyHostTheme(): the cross-tree-imported, SHARED
// web/src/themeColorMeta.ts. No PR-blocking lane builds the FOLDED host
// bundle, so this spec is where that tail is asserted on in the artifact a
// release ships. In the installed folded PWA this host
// document is the main frame — the document the repo's status-bar premise
// rests on (see web/src/themeColorMeta.ts). Each theme-color crux the dev
// lane pins is re-proven here on its own route: the served static value
// (scenario 1 — fold-only, since only the real binary serves this document),
// the pre-boot static value and the boot handoff (1), the default-dark boot /
// light pick / dark flip-back (2), the storage route in a second window (3),
// and the /app pane's OWN meta staying independent of a host pick (4 —
// fold-only: reaching the pane's document is possible only same-origin).
// The served pin counts every case variant of the meta name and requires the
// one meta to be spelled exactly `theme-color`, like the runtime's lookup.
// Two control tests at the end judge a mutated copy of the real served text
// — a variant beside the real meta, the real meta renamed — and must see
// both fail.
// None of them hard-codes the fallback colour: it is read from the manifest
// the same binary serves. NOT proven here: anything about a status bar.
// Headless browsers do not paint one — the on-device outcome is not
// demonstrable in this lane; these assertions prove the document-side
// contract only.
//
// Production-safe like folded-restore.spec.ts: DOM + localStorage reads and
// raw `request` fetches of what the binary serves (no DEV bridges exist in
// the folded build).
// =============================================================================

const SPA_THEME_KEY = "vh.theme.v1";
const SPA_CUSTOM_THEME_KEY = "vh.theme.custom.v1";
/** Real persisted envelope setHostTheme writes (host-web/src/theme.ts). */
const LIGHT_ENVELOPE = hostThemeEnvelope("solarized-light");
/** solarized-light body bg (#fdf6e3) — the same palette value the dev lane
 * asserts; proves the theme block shipped inside the folded CSS bundle. */
const LIGHT_BG = "rgb(253, 246, 227)";
/** The same canvas as the RAW `--bg` token — the form the runtime sync copies
 *  VERBATIM into the theme-color meta (the dev lane's
 *  THEME_COLOR_SOLARIZED_LIGHT). Not a shortenable hex, so every engine
 *  serialises the computed token as exactly this literal. */
const LIGHT_BG_TOKEN = "#fdf6e3";

/** The host document's theme-color meta content and the RAW `--bg` its <html>
 *  computes, read in ONE evaluate so the pair can never straddle an apply.
 *  The runtime tail of applyHostTheme() copies the computed token verbatim,
 *  so both sides are read raw — no paint normalisation. */
const themeColorVsBg = (page: Page) =>
  page.evaluate(() => ({
    meta: document.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
    bg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
  }));

/** Poll until the document's theme-color meta AND its computed `--bg` both
 *  read `expected` (auto-retrying: a pick applies synchronously, a storage
 *  event lands a tick later). One call pins both halves of the contract —
 *  the meta follows the cascade, and it follows it to the expected canvas. */
function expectThemeColor(page: Page, expected: string, message: string) {
  return expect
    .poll(() => themeColorVsBg(page), { message })
    .toEqual({ meta: expected, bg: expected });
}

/** `theme_color` of the manifest the REAL binary serves at the origin root
 *  (the host shell links it root-absolutely — folded-manifest.spec.ts). The
 *  static fallback's ONLY oracle in this file, never a hand-synced literal:
 *  index.html ships exactly this colour as the pre-boot meta. */
async function servedManifestThemeColor(page: Page): Promise<string> {
  const m = await page.request.get("/manifest.webmanifest");
  expect(m.status(), "GET /manifest.webmanifest → 200").toBe(200);
  return (await m.json()).theme_color as string;
}

/** What the served theme-color check found wrong. */
type ServedThemeColorFault = "missing" | "duplicate" | "lone-case-variant" | "value";

type ServedThemeColorVerdict =
  | { ok: true }
  | { ok: false; fault: ServedThemeColorFault; reason: string };

/** The served theme-color check — a PURE function of the document TEXT and
 *  the expected colour (the static fallback, read from the served manifest):
 *  the same call judges the real markup and a mutated copy of it, so the
 *  rule is exercised without any route hack. The same rule as the lane-6
 *  helper in web/tests/e2e/pwa.spec.ts.
 *
 *  The markup is read by the browser's own HTML parser (DOMParser) into a
 *  Document separate from the page's; per MDN its `<script>` elements are
 *  marked non-executable and it fires no events, so the result is the
 *  binary's markup and nothing the entry bundle could write. It is not fully
 *  inert — MDN: the document can download resources named by `<iframe>` and
 *  `<img>` elements — but that cannot alter a meta's attributes, all this
 *  reads.
 *
 *  THE RULE. `variants` = every meta whose `name` is a case variant of
 *  theme-color (compared lower-cased); `exact` = those spelled exactly
 *  `theme-color`. The check passes only when there is exactly ONE variant,
 *  it is the exact one, and its content is the expected colour. The runtime
 *  lookup (`querySelector('meta[name="theme-color"]')`, a case-sensitive
 *  attribute-value match in web/src/themeColorMeta.ts) would not find a
 *  case variant and would ADD a second meta beside it, so neither shape may
 *  pass:
 *    - LONE variant — the right count, the wrong spelling. Counting exact
 *      matches alone would report it as "no meta", which hides what is
 *      wrong; the count is taken case-insensitively so it is named instead.
 *    - variant BESIDE the real one — two variants. An exact-only count sees
 *      one and passes, and the authored guard
 *      (web/tests/unit/themeColorFallbackParity.test.ts) cannot catch it
 *      either: it scans the source, and the build could inject the tag into
 *      the built document only.
 *  The value is still required of the exact meta — the one the runtime will
 *  find. */
async function servedThemeColorCheck(
  page: Page,
  html: string,
  expected: string,
): Promise<ServedThemeColorVerdict> {
  // The browser only PARSES; the rule below is plain code.
  const variants = await page.evaluate((src) => {
    const doc = new DOMParser().parseFromString(src, "text/html");
    return Array.from(doc.querySelectorAll("meta"))
      .map((meta) => ({
        name: meta.getAttribute("name") ?? "",
        content: meta.getAttribute("content") ?? "",
      }))
      .filter((meta) => meta.name.toLowerCase() === "theme-color");
  }, html);
  const exact = variants.filter((meta) => meta.name === "theme-color");
  if (variants.length === 0) {
    return {
      ok: false,
      fault: "missing",
      reason: "served document: no theme-color meta (exact or case variant)",
    };
  }
  if (variants.length > 1) {
    return {
      ok: false,
      fault: "duplicate",
      reason: `served document: ${variants.length} theme-color metas counting case variants (${exact.length} exact), exactly one required`,
    };
  }
  const [only] = variants;
  if (exact.length === 0) {
    return {
      ok: false,
      fault: "lone-case-variant",
      reason: `served document: its one theme-color meta is spelled "${only.name}" — a case variant the runtime's exact lookup would not find`,
    };
  }
  if (only.content !== expected) {
    return {
      ok: false,
      fault: "value",
      reason: `served theme-color meta "${only.content}" != served manifest theme_color "${expected}"`,
    };
  }
  return { ok: true };
}

/** The folded host document the REAL binary serves at `/`, as raw text, with
 *  the static fallback colour — what the two control tests at the end judge. */
async function servedHostDocument(page: Page): Promise<{ html: string; staticColor: string }> {
  const res = await page.request.get("/");
  expect(res.status(), "folded host shell served at /").toBe(200);
  return { html: await res.text(), staticColor: await servedManifestThemeColor(page) };
}

/** The real meta's tag in the served text, whatever its attribute order or
 *  quote style. The served pin has already proved there is exactly one exact
 *  meta, so the first case-insensitive match is that one. */
const THEME_COLOR_TAG = /<meta\b[^>]*\bname\s*=\s*(["'])theme-color\1[^>]*>/i;

/** themeColorVsBg of the same-origin /app pane's OWN document (reaching into
 *  contentDocument is possible only in this posture — as scenario 4 already
 *  does for the SPA's <html> class). */
const paneThemeColorVsBg = (page: Page) =>
  page.evaluate(() => {
    const doc = (
      document.querySelector("iframe.pane-iframe") as HTMLIFrameElement | null
    )?.contentDocument;
    return {
      meta: doc?.querySelector('meta[name="theme-color"]')?.getAttribute("content") ?? null,
      bg: doc ? getComputedStyle(doc.documentElement).getPropertyValue("--bg").trim() : "",
    };
  });

/** Open Settings (gear) and wait for the popover — landing on the MENU view
 * (the on-open view reset, ed1878a): a menu-only item is visible, the theme
 * picker is not. */
async function openSettingsOnMenu(page: Page): Promise<void> {
  await page.locator('[data-testid="settings-btn"]').click();
  await expect(page.locator('[data-testid="settings-popover"]')).toBeVisible();
  await expect(page.locator('[data-testid="settings-reload"]')).toBeVisible();
  await expect(page.locator('[data-testid="theme-grid"]')).toHaveCount(0);
}

/** Open the theme picker through the real menu item ("Theme…"). */
async function openThemePicker(page: Page): Promise<void> {
  await openSettingsOnMenu(page);
  await page.locator('[data-testid="settings-theme"]').click();
  await expect(page.locator('[data-testid="theme-grid"]')).toBeVisible();
}

test.describe.serial("folded-posture host theme", () => {
  test("folded pre-paint: the inline head script carries the theme before the entry bundle runs", async ({
    page,
  }) => {
    // Fetch the HTML the REAL binary serves at `/` and locate the built entry
    // module script (a hashed asset under the folded base /host/ — also a
    // posture tripwire: a dev-server HTML would serve /src/index.tsx).
    const res = await page.request.get("/");
    expect(res.status(), "folded host shell served at /").toBe(200);
    const html = await res.text();

    // THEME-COLOR, SERVED AND STATIC — the fold-only leg. Only the real
    // binary serves the BUILT host document (`vite build` with
    // VITE_HOST_FOLDED=1, whose head transform injects tags), and in the
    // installed folded PWA THIS is the main-frame document. Exactly one meta
    // — counting case variants — spelled exactly `theme-color`, equal to the
    // manifest the same binary serves: what a cold client has before the
    // entry bundle runs. A failed verdict carries the reason — which of the
    // four shapes was hit. (The AUTHORED file is the unit guard's pin; this
    // is the served artifact.)
    const staticColor = await servedManifestThemeColor(page);
    expect(await servedThemeColorCheck(page, html, staticColor)).toEqual({ ok: true });

    const m =
      /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html) ??
      /<script[^>]*src="([^"]+)"[^>]*type="module"/.exec(html);
    expect(m, "built entry module script found in the served HTML").toBeTruthy();
    const entryPath = m![1];
    expect(
      entryPath,
      "entry is a hashed asset under the folded base (posture tripwire)",
    ).toMatch(/^\/host\/assets\/[^/]+\.js$/);
    const entryUrl = new URL(entryPath, new URL(res.url()).origin).href;

    // Seed persistence BEFORE load with the real key + envelope (direct
    // localStorage write — the picker→storage WRITE path is covered by the
    // dev lane and scenario 2 below; this isolates the boot READ path). The
    // init script runs before ANY page script, including the inline head
    // script — and, because this context has never booted a page, there is
    // no service worker yet, so the held request below hits the network
    // layer where Playwright routing lives.
    await page.addInitScript((args) => {
      localStorage.setItem(args.key, args.envelope);
    }, { key: LS_KEY, envelope: LIGHT_ENVELOPE });

    // Route-hold EXACTLY the entry request. Module scripts are deferred: the
    // browser FETCHES when the parser reaches the tag but EXECUTES after
    // parsing — so when this request fires, head parsing has necessarily
    // passed the inline script (which runs synchronously at parse), and NO
    // module has executed yet. Whatever is on <html> now is the INLINE
    // script's work alone. (Same argument as the dev lane's
    // /src/index.tsx hold, against the built hashed bundle.)
    let releaseEntry: () => void = () => {};
    let signalRequested!: () => void;
    const entryRequested = new Promise<void>((r) => {
      signalRequested = r;
    });
    await page.route(
      (url) => url.href === entryUrl,
      async (route) => {
        signalRequested();
        await new Promise<void>((r) => {
          releaseEntry = r;
        });
        await route.continue();
      },
    );
    const nav = page.goto("/");
    // No unhandled rejection if a failed assert below closes the page
    // mid-hold; the happy path still awaits `nav` explicitly.
    void nav.catch(() => {});
    await entryRequested;

    // CRUX — held (no module JS has run): theme class + light marker from
    // the inline script alone. This is also the proof the inline script
    // survived `vite build` byte-preserved in the folded artifact.
    const cls = await page.evaluate(() => document.documentElement.className);
    expect(cls, "inline-script theme class (pre-entry-bundle)").toContain("theme-solarized-light");
    expect(cls, "inline-script light marker (pre-entry-bundle)").toContain("host-theme-light");
    // …while theme-color is STILL the served static value, under a persisted
    // LIGHT theme: the inline script runs before the stylesheet loads, so it
    // cannot read `--bg`. The handoff belongs to the entry bundle — pinned
    // right after the release.
    expect(
      (await themeColorVsBg(page)).meta,
      "held (no module JS has run): theme-color is still the static fallback",
    ).toBe(staticColor);

    // Release: the entry bundle boots and applyHostTheme() re-applies
    // idempotently — the classes survive the handoff (no flash back to
    // dark). host-app-root visible proves the app (and thus
    // applyHostTheme(), which runs before render) has actually executed.
    releaseEntry();
    await nav;
    await expect(page.locator('[data-testid="host-app-root"]')).toBeVisible();
    await expect(page.locator("html")).toHaveClass(/theme-solarized-light/);
    await expect(page.locator("html")).toHaveClass(/host-theme-light/);
    // …and the same apply handed theme-color off the static fallback to the
    // persisted theme's canvas: the cross-tree-imported syncThemeColorMeta()
    // tail of applyHostTheme() is present in the minified folded bundle and
    // runs at boot (the relaunch of an installed PWA).
    await expectThemeColor(page, LIGHT_BG_TOKEN, "theme-color after the entry bundle ran");
  });

  test("folded picker smoke: Settings lands on the menu; a LIGHT theme applies the real palette", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator('[data-testid="host-app-root"]')).toBeVisible();
    const html = page.locator("html");
    // Fresh context → empty storage → default dark, which IS the :root
    // palette: no theme- class on <html>.
    await expect(html).not.toHaveClass(/theme-/);
    // The static fallback, read from the manifest the binary serves — the
    // oracle for every "moved off" / "back to" below.
    const staticColor = await servedManifestThemeColor(page);
    // Default-dark boot: meta === computed `--bg` === the fallback (the boot
    // applyHostTheme() re-affirms the served value).
    await expectThemeColor(page, staticColor, "theme-color at the default-dark boot");
    // …and the canvas the meta must move to is NOT that fallback — otherwise
    // "moved off" below could not tell a move from a standstill.
    expect(LIGHT_BG_TOKEN, "light canvas differs from the static fallback").not.toBe(
      staticColor,
    );

    // gear → MENU first (the on-open view reset, ed1878a) → "Theme…" → grid.
    await openThemePicker(page);

    // Pick a LIGHT theme: class + light marker + color-scheme flip + the
    // body painting from the theme palette (the folded CSS bundle carries
    // the full theme block).
    await page.locator('[data-testid="theme-solarized-light"]').click();
    await expect(html).toHaveClass(/theme-solarized-light/);
    await expect(html).toHaveClass(/host-theme-light/);
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme))
      .toBe("light");
    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe(LIGHT_BG);
    // The theme-color meta FOLLOWED the pick: exactly the `--bg` <html>
    // computes — the light canvas, no longer the static dark fallback (else a
    // standalone PWA keeps a dark status bar over a light theme).
    await expectThemeColor(page, LIGHT_BG_TOKEN, "theme-color follows the LIGHT theme");

    // …and a DARK pick flips it BACK: dark IS :root, so the meta returns to
    // the exact value that was served. The same real picker, still open.
    await page.locator('[data-testid="theme-dark"]').click();
    await expect(html).not.toHaveClass(/theme-/);
    await expect(html).not.toHaveClass(/host-theme-light/);
    await expectThemeColor(page, staticColor, "theme-color flips back to the dark canvas");
  });

  test("folded cross-window sync: page B tracks page A's picker sequence live (zero reloads)", async ({
    page,
    context,
  }) => {
    // The witness loads FIRST at default dark (a page booted after the write
    // would read the stored theme at init, not through the storage
    // listener). Storage events fire only in OTHER same-origin documents —
    // both pages live on the SAME folded origin here.
    const pageB = await context.newPage();
    try {
      await pageB.goto("/");
      await expect(pageB.locator('[data-testid="host-app-root"]')).toBeVisible();
      const htmlB = pageB.locator("html");
      await expect(htmlB, "page B booted at default dark").not.toHaveClass(/theme-/);
      // Reload sentinel: if B were reloaded by any step below, this flag
      // would vanish (a fresh document never sets it).
      await pageB.evaluate(() => {
        (window as unknown as { __themeSyncNoReload?: boolean }).__themeSyncNoReload = true;
      });

      // B's theme-color meta tracks the SAME storage route (the listener calls
      // applyHostTheme, which owns the sync tail): B's meta and `--bg` come to
      // equal A's for the theme A has just picked — no colour literal needed,
      // and each pick below lands on a different canvas, so a B that stood
      // still cannot pass.
      const expectBTracks = async (what: string) => {
        const a = await themeColorVsBg(page); // A applied synchronously on click
        expect(a.meta, `A: theme-color for ${what}`).toBe(a.bg);
        await expect
          .poll(() => themeColorVsBg(pageB), { message: `B: theme-color tracks ${what}` })
          .toEqual(a);
      };

      // Page A boots and drives the REAL picker: dark(dracula) → LIGHT →
      // default dark — B must track every transition without reloading.
      await page.goto("/");
      await expect(page.locator('[data-testid="host-app-root"]')).toBeVisible();
      await openThemePicker(page);

      await page.locator('[data-testid="theme-dracula"]').click();
      await expect(page.locator("html")).toHaveClass(/theme-dracula/);
      await expect(htmlB, "B tracks the dark theme via the storage listener").toHaveClass(
        /theme-dracula/,
      );
      await expectBTracks("the dark theme");

      await page.locator('[data-testid="theme-solarized-light"]').click();
      await expect(htmlB, "B tracks the light theme").toHaveClass(/theme-solarized-light/);
      await expect(htmlB, "B flips the light marker too").toHaveClass(/host-theme-light/);
      await expectBTracks("the light theme");

      await page.locator('[data-testid="theme-dark"]').click();
      await expect(htmlB, "dark IS :root — every theme class clears in B").not.toHaveClass(
        /theme-/,
      );
      await expect(htmlB).not.toHaveClass(/host-theme-light/);
      await expectBTracks("the default dark canvas");

      // No reload ever happened in B (sentinel intact) — the classes moved
      // through the storage listener, live.
      expect(
        await pageB.evaluate(
          () => (window as unknown as { __themeSyncNoReload?: boolean }).__themeSyncNoReload,
        ),
        "page B was never reloaded",
      ).toBe(true);
    } finally {
      await pageB.close();
    }
  });

  test("folded same-origin key-split: host write lands under vh-host:theme:v1; the SPA keys never appear", async ({
    page,
  }) => {
    // Folded-UNIQUE: only in this posture do the host document and the
    // embedded /app SPA share ONE origin, so this is the only place the
    // storage-key split is a real, physical collision test. Fresh context
    // (Playwright gives each test its own); this drives its own picker write
    // — the same real path scenario 2 exercises.
    await page.goto("/");
    await expect(page.locator('[data-testid="host-app-root"]')).toBeVisible();
    const staticColor = await servedManifestThemeColor(page);

    // Wait for the folded self-seed /app pane to be LIVE: src assigned and
    // the SPA document fully loaded (module scripts, including its theme
    // module's key-filtered storage listener, run before the load event).
    const origin = new URL(page.url()).origin;
    await expect
      .poll(async () => (await iframeSrcs(page)).some((s) => s.startsWith(`${origin}/app`)), {
        timeout: 20000,
      })
      .toBe(true);
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const f = document.querySelector("iframe.pane-iframe") as HTMLIFrameElement | null;
            return !!f?.contentDocument && f.contentDocument.readyState === "complete";
          }),
        { timeout: 20000 },
      )
      .toBe(true);

    // The picker write (real UI path).
    await openThemePicker(page);
    await page.locator('[data-testid="theme-solarized-light"]').click();
    await expect(page.locator("html")).toHaveClass(/theme-solarized-light/);

    // Give the same-origin storage event every chance to (wrongly) reach
    // the SPA document before the negative asserts.
    await page.waitForTimeout(400);

    // The host key carries the write, under the real versioned envelope…
    expect(await page.evaluate((k) => localStorage.getItem(k), LS_KEY)).toBe(
      LIGHT_ENVELOPE,
    );
    // …and the SPA's theme keys are ABSENT — the SPA's persistedSignal never
    // writes at boot (hydration is a pure read) and nothing in the host
    // write path may touch the SPA's keys.
    expect(
      await page.evaluate((k) => localStorage.getItem(k), SPA_THEME_KEY),
      "SPA theme key absent on the shared folded origin",
    ).toBeNull();
    expect(
      await page.evaluate((k) => localStorage.getItem(k), SPA_CUSTOM_THEME_KEY),
      "SPA custom-theme key absent too",
    ).toBeNull();

    // And the live same-origin /app SPA document did NOT react to the host
    // write: the storage event fired in it as well (storage events reach
    // ALL same-origin documents), but its key-filtered listener must ignore
    // vh-host:theme:v1 — the host's theme class never appears on the SPA's
    // <html>. Reaching into contentDocument is only possible same-origin —
    // the dev posture cannot assert this at all.
    const spaHtmlClass = await page.evaluate(() => {
      const f = document.querySelector("iframe.pane-iframe") as HTMLIFrameElement | null;
      return f?.contentDocument?.documentElement.className ?? null;
    });
    expect(spaHtmlClass, "same-origin /app iframe document is reachable (folded-only)").toBeTruthy();
    expect(spaHtmlClass, "the host theme must not leak into the SPA document").not.toContain(
      "theme-solarized-light",
    );

    // …nor may the host write reach the pane's OWN theme-color meta. The sync
    // helper is ONE piece of shared code in both bundles
    // (web/src/themeColorMeta.ts) that only ever touches the document it is
    // CALLED on: after the host's light pick the /app document's meta is
    // still in step with ITS canvas — default dark, i.e. the static fallback
    // — while the host's has moved to the light canvas. What this proves is
    // the pane's independence from the HOST; the SPA moving its own meta off
    // the fallback is the web lane's pin (pwa.spec.ts — the same `npm run
    // build` of web/), not this posture's.
    const pane = await paneThemeColorVsBg(page);
    expect(pane, "the pane's theme-color still follows the SPA's own theme").toEqual({
      meta: staticColor,
      bg: staticColor,
    });
    await expectThemeColor(page, LIGHT_BG_TOKEN, "…while the host's own meta moved");
  });
});

// REGRESSION CONTROLS for scenario 1's served pin and its case-variant rule.
// Deliberately OUTSIDE the serial group above: they depend on none of the
// scenarios (each fetches the document itself) and a red one must not stop
// the other — disable the variant check in servedThemeColorCheck and BOTH go
// red in one run. Each judges a MUTATED COPY of the text the REAL binary
// serves — the binary is never altered, and no extra server is needed.
test.describe("folded-posture host theme: served-pin regression controls", () => {
  test("folded control: the served theme-color pin rejects a case-variant meta beside the real one (a build-time-only duplicate)", async ({
    page,
  }) => {
    const { html, staticColor } = await servedHostDocument(page);
    // The shape no authored guard can see: the build adds a case-variant
    // copy to the BUILT document only. It carries the right colour, so only
    // the count can fail it.
    const withVariant = html.replace(
      THEME_COLOR_TAG,
      `$&<meta name="Theme-Color" content="${staticColor}">`,
    );
    expect(withVariant, "control setup: the real meta tag was found").not.toBe(html);
    expect(
      await servedThemeColorCheck(page, withVariant, staticColor),
    ).toMatchObject({ ok: false, fault: "duplicate" });
  });

  test("folded control: the served theme-color pin rejects a lone case-variant spelling of the meta name", async ({
    page,
  }) => {
    const { html, staticColor } = await servedHostDocument(page);
    // ONLY the real meta's name is renamed: right count, wrong spelling —
    // the runtime's exact lookup would miss it and add a second meta.
    const loneVariant = html.replace(THEME_COLOR_TAG, (tag) =>
      tag.replace(/\bname\s*=\s*(["'])theme-color\1/i, "name=$1Theme-Color$1"),
    );
    expect(loneVariant, "control setup: the real meta's name was renamed").not.toBe(html);
    expect(
      await servedThemeColorCheck(page, loneVariant, staticColor),
    ).toMatchObject({ ok: false, fault: "lone-case-variant" });
  });
});
