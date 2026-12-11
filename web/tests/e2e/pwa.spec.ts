import { expect, test, type Page } from "@playwright/test";
import { projectUrl } from "./util";

// ── theme-color — what the tests at the top of this file pin ───────────────
// The AUTHORED source leg (both index.html files against
// web/public/manifest.webmanifest) belongs to tests/unit/
// themeColorFallbackParity.test.ts. Here, on the BUILT and SERVED app, the
// two other legs:
//
//   STATIC, AS SERVED (pre-boot / splash): the document the server hands out
//   carries exactly one theme-color meta, equal to the served manifest's
//   theme_color — the colour a cold client has before any script runs. It is
//   read from the response TEXT, never from the booted DOM, and compared
//   with the served manifest alone: this leg has no hand-synced colour
//   literal. A post-boot read could not tell "the fallback was served" from
//   "the boot repaired a missing one": on the default dark boot the runtime
//   sync leaves that very colour in place (it skips the write when the value
//   is unchanged), and it CREATES the meta when it finds none. "Exactly one"
//   counts every case variant of the name, and the one meta must be spelled
//   exactly `theme-color` — the runtime's lookup is exact. The authored guard
//   cannot see a variant that a build step injects into the BUILT document
//   only, so the two control tests below judge a mutated copy of the real
//   served text — a variant beside the real meta, and the real meta renamed.
//   Both must fail.
//
//   RUNTIME (post-boot): src/themeColorMeta.ts keeps the meta equal to the
//   `--bg` <html> computes for the ACTIVE theme — still the fallback colour
//   on a default dark boot, the light canvas after a persisted light boot.
//   The runtime tests do keep hand-synced literals, only to prove WHICH
//   theme booted; each pin is an agreement, of the meta with `--bg` or with
//   the manifest. (The manifest-agreement check in the first runtime test
//   leans on the default-dark boot, where the two legs coincide.)
//
// Headless browsers do not paint an OS status bar: the on-device outcome is
// not demonstrable here. These prove the document-side contract only.

/** What the served theme-color check found wrong. */
type ServedThemeColorFault = "missing" | "duplicate" | "lone-case-variant" | "value";

type ServedThemeColorVerdict =
  | { ok: true }
  | { ok: false; fault: ServedThemeColorFault; reason: string };

/** The served theme-color check — a PURE function of the document TEXT and
 *  the expected colour (the served manifest's theme_color): the same call
 *  judges the real markup and a mutated copy of it, so the rule is exercised
 *  without any route hack.
 *
 *  The markup is read by the browser's own HTML parser (DOMParser) into a
 *  Document separate from the page's; per MDN its `<script>` elements are
 *  marked non-executable and it fires no events, so no app boot can have
 *  written into it. It is not fully inert — MDN: the document can download
 *  resources named by `<iframe>` and `<img>` elements — but that cannot alter
 *  a meta's attributes, all this reads.
 *
 *  THE RULE. `variants` = every meta whose `name` is a case variant of
 *  theme-color (compared lower-cased); `exact` = those spelled exactly
 *  `theme-color`. The check passes only when there is exactly ONE variant,
 *  it is the exact one, and its content is the expected colour. The runtime
 *  lookup (`querySelector('meta[name="theme-color"]')`, a case-sensitive
 *  attribute-value match) would not find a case variant and would ADD a
 *  second meta beside it, so neither shape may pass:
 *    - LONE variant — the right count, the wrong spelling. Counting exact
 *      matches alone would report it as "no meta", which hides what is wrong;
 *      the count is taken case-insensitively so it is named instead.
 *    - variant BESIDE the real one — two variants. An exact-only count sees
 *      one and passes, and the authored guard cannot catch it either: it
 *      scans the source, and a build step could inject the tag into the
 *      built document only.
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

/** The app document and the manifest as the fixture server serves them: the
 *  same URL the runtime tests boot from, fetched as raw text before the page
 *  has navigated anywhere. */
async function servedAppDocument(page: Page, baseURL: string | undefined) {
  const doc = await page.request.get(`${baseURL}${projectUrl("/")}`);
  expect(doc.ok(), "app document served").toBeTruthy();
  expect(doc.headers()["content-type"] ?? "").toContain("text/html");
  const m = await page.request.get(`${baseURL}/manifest.webmanifest`);
  expect(m.ok()).toBeTruthy();
  const manifestThemeColor: string = (await m.json()).theme_color;
  return { html: await doc.text(), manifestThemeColor };
}

/** The real meta's tag in the served text, whatever its attribute order or
 *  quote style. The served pin has already proved there is exactly one exact
 *  meta, so the first case-insensitive match is that one. */
const THEME_COLOR_TAG = /<meta\b[^>]*\bname\s*=\s*(["'])theme-color\1[^>]*>/i;

test("PWA: the served document carries exactly one theme-color meta, equal to the served manifest's theme_color (the static pre-boot / splash fallback)", async ({
  page,
  baseURL,
}) => {
  const { html, manifestThemeColor } = await servedAppDocument(page, baseURL);

  // Exactly one theme-color meta counting case variants, spelled exactly
  // `theme-color`, carrying the served manifest's theme_color. A failed
  // verdict carries the reason — which of the four shapes was hit.
  expect(await servedThemeColorCheck(page, html, manifestThemeColor)).toEqual({
    ok: true,
  });
});

// REGRESSION CONTROLS for the served pin's case-variant rule. Each judges a
// MUTATED COPY of the real served text — the document is never re-served and
// the fixture is untouched — and can only pass while the rule is live:
// disable the variant check in servedThemeColorCheck and both go red.
test("PWA: control — the served theme-color pin rejects a case-variant meta beside the real one (a build-time-only duplicate)", async ({
  page,
  baseURL,
}) => {
  const { html, manifestThemeColor } = await servedAppDocument(page, baseURL);
  // The shape no authored guard can see: a build step adds a case-variant
  // copy to the BUILT document only. It carries the right colour, so only
  // the count can fail it.
  const withVariant = html.replace(
    THEME_COLOR_TAG,
    `$&<meta name="Theme-Color" content="${manifestThemeColor}">`,
  );
  expect(withVariant, "control setup: the real meta tag was found").not.toBe(html);
  expect(
    await servedThemeColorCheck(page, withVariant, manifestThemeColor),
  ).toMatchObject({ ok: false, fault: "duplicate" });
});

test("PWA: control — the served theme-color pin rejects a lone case-variant spelling of the meta name", async ({
  page,
  baseURL,
}) => {
  const { html, manifestThemeColor } = await servedAppDocument(page, baseURL);
  // ONLY the real meta's name is renamed: right count, wrong spelling — the
  // runtime's exact lookup would miss it and add a second meta.
  const loneVariant = html.replace(THEME_COLOR_TAG, (tag) =>
    tag.replace(/\bname\s*=\s*(["'])theme-color\1/i, "name=$1Theme-Color$1"),
  );
  expect(loneVariant, "control setup: the real meta's name was renamed").not.toBe(html);
  expect(
    await servedThemeColorCheck(page, loneVariant, manifestThemeColor),
  ).toMatchObject({ ok: false, fault: "lone-case-variant" });
});

test("PWA: manifest, icon and service worker are served and linked", async ({ page, baseURL }) => {
  await page.goto(projectUrl("/"));

  // The manifest is linked from the document head. RUNTIME leg: this meta is
  // read AFTER boot, when src/themeColorMeta.ts has made it equal to the
  // computed `--bg` of the ACTIVE theme. It reads #0a0c10 here only because
  // the fixture boots on the default `dark` theme, whose `--bg` IS #0a0c10:
  // on this boot the runtime value and index.html's static pre-boot / splash
  // fallback coincide, and the sync leaves the served meta untouched. (The
  // fallback itself is pinned AS SERVED by the test above and off the
  // fallback by the persisted-light boot below; the manifest agreement check
  // further down relies on this default boot.)
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  const themeColorMeta = page.locator('meta[name="theme-color"]');
  // Still exactly ONE after boot — the sync found the served meta through this
  // same case-sensitive selector and added no second one; on this default-dark
  // boot it then skipped the write, the value being unchanged.
  await expect(themeColorMeta).toHaveCount(1);
  await expect(themeColorMeta).toHaveAttribute("content", "#0a0c10");
  const metaThemeColor = await themeColorMeta.getAttribute("content");
  // Runtime agreement, through the REAL cascade: the meta carries exactly what
  // <html> computes for `--bg` (the boot sync ran — on a default-dark boot
  // the resolved value and the static fallback coincide).
  const computedBg = await page.evaluate(() =>
    getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
  );
  expect(computedBg).toBe(metaThemeColor);

  // Manifest is reachable and declares an installable standalone app.
  const m = await page.request.get(`${baseURL}/manifest.webmanifest`);
  expect(m.ok()).toBeTruthy();
  expect(m.headers()["content-type"]).toContain("manifest");
  const manifest = await m.json();
  expect(manifest.name).toBe("VHSolara");
  expect(manifest.display).toBe("standalone");
  expect(manifest.icons.length).toBeGreaterThan(0);

  // Splash background and browser UI colour agree with the document's theme-color.
  expect(manifest.background_color).toBe(metaThemeColor);
  expect(manifest.theme_color).toBe(metaThemeColor);

  // Service worker + icon are served.
  const sw = await page.request.get(`${baseURL}/sw.js`);
  expect(sw.ok()).toBeTruthy();
  expect(sw.headers()["content-type"]).toContain("javascript");
  const icon = await page.request.get(`${baseURL}/icon.svg`);
  expect(icon.ok()).toBeTruthy();
  expect(icon.headers()["content-type"]).toContain("svg");
});

// The runtime half of the theme-color contract: index.html's static value is
// only the pre-boot / splash fallback (src/themeColorMeta.ts, wired in
// src/index.tsx). Boot into a PERSISTED light theme and the meta must carry
// that theme's canvas — Android Chrome paints a standalone PWA's status bar
// from the main-frame meta, so a meta left at the static Dark value would put
// a dark status bar over a light app. Theme is per-context client state, so
// planting the key via an init script (it runs before any app script, on this
// test's fresh context) leaves the shared fixture backend untouched. The
// expected value is read from the page (the computed `--bg` of <html>) so the
// pin is the AGREEMENT between meta and cascade; the literal only proves the
// boot really landed on `light` and that the meta moved off the fallback.
// (Headless browsers do not paint an OS status bar — the on-device outcome is
// not demonstrable here; this proves the document-side contract only.)
test("PWA: theme-color follows the persisted theme at boot (the static value is only the fallback)", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("vh.theme.v1", JSON.stringify({ v: 1, data: "light" }));
  });
  await page.goto(projectUrl("/"));

  // `theme-light` as a whole class (NOT a prefix of `theme-light-scoped`).
  await expect(page.locator("html")).toHaveClass(/(?:^|\s)theme-light(?:\s|$)/);
  // The raw computed token (exactly what the sync copies into the meta) and
  // the same value PAINTED on a probe and read back (engine-normalised).
  // Chromium serialises the computed custom property as the shortest hex —
  // "#fff" for the authored #ffffff — so the literal is pinned on the painted
  // form only; the meta is pinned against the raw form it mirrors.
  const { rawBg, paintedBg } = await page.evaluate(() => {
    const raw = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
    const probe = document.createElement("div");
    probe.style.color = raw;
    document.body.appendChild(probe);
    const painted = getComputedStyle(probe).color;
    probe.remove();
    return { rawBg: raw, paintedBg: painted };
  });
  expect(paintedBg).toBe("rgb(255, 255, 255)"); // #ffffff — foundation/tokens.css :root.theme-light
  expect(rawBg).not.toBe("#0a0c10"); // the meta moved off the static Dark fallback
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", rawBg);
});

test("PWA: raster icons, screenshots and protocol handler are declared and served", async ({ page, baseURL }) => {
  // Manifest is reachable and declares the new PWA-critical surfaces.
  const m = await page.request.get(`${baseURL}/manifest.webmanifest`);
  expect(m.ok()).toBeTruthy();
  const manifest = await m.json();

  // Four raster PNG icons (192/512, any/maskable) — clears Chrome's
  // "no square PNG icons" diagnostic. iOS apple-touch-icon also points here.
  const pngIcons = (manifest.icons || []).filter(
    (i: { type?: string; sizes?: string }) => i.type === "image/png",
  );
  expect(pngIcons.length).toBeGreaterThanOrEqual(4);
  const sizePurpose = new Set(pngIcons.map((i: { sizes?: string; purpose?: string }) => `${i.sizes}|${i.purpose}`));
  expect(sizePurpose.has("192x192|any")).toBeTruthy();
  expect(sizePurpose.has("512x512|any")).toBeTruthy();
  expect(sizePurpose.has("192x192|maskable")).toBeTruthy();
  expect(sizePurpose.has("512x512|maskable")).toBeTruthy();

  // The existing SVG entries are still declared (favicon + scalable maskable).
  const svgIcons = (manifest.icons || []).filter(
    (i: { type?: string }) => i.type === "image/svg+xml",
  );
  expect(svgIcons.length).toBe(2);

  // Each PNG icon is actually served as image/png (200) — guards against a
  // broken/clobbered asset on the deployed host. (A 404 at the deployed host
  // caused by nginx auth is out of scope; the assets themselves must exist.)
  for (const name of ["icon-192.png", "icon-512.png", "icon-maskable-192.png", "icon-maskable-512.png"]) {
    const r = await page.request.get(`${baseURL}/${name}`);
    expect(r.ok(), `${name} should be served`).toBeTruthy();
    expect(r.headers()["content-type"]).toContain("image/png");
  }

  // Screenshots: >=1 wide (desktop store tile) and >=1 with no form_factor
  // (mobile store tile) — clears Chrome's "no screenshots" diagnostics.
  const shots = manifest.screenshots || [];
  expect(shots.length).toBeGreaterThanOrEqual(2);
  const wide = shots.filter((s: { form_factor?: string }) => s.form_factor === "wide");
  const nonWide = shots.filter((s: { form_factor?: string }) => !s.form_factor);
  expect(wide.length).toBeGreaterThanOrEqual(1);
  expect(nonWide.length).toBeGreaterThanOrEqual(1);

  // Protocol handler: web+vhsolara is registered, with the %s launch placeholder.
  const handlers = manifest.protocol_handlers || [];
  const vhs = handlers.find((h: { protocol?: string }) => h.protocol === "web+vhsolara");
  expect(vhs, "manifest must register the web+vhsolara protocol handler").toBeTruthy();
  expect(vhs.url).toContain("%s");
});

test("PWA: the service worker registers and controls the page", async ({ page }) => {
  await page.goto(projectUrl("/"));
  const ready = await page.evaluate(async () => {
    if (!("serviceWorker" in navigator)) return false;
    const reg = await navigator.serviceWorker.ready;
    return !!reg.active;
  });
  expect(ready).toBeTruthy();
});

// Protocol boot flow: a launched `/?proto=` URL is parsed on boot and surfaced
// to the user-confirmation prompt (ProtocolConfirm) — the confirm-before-act
// contract protocol.ts guarantees today. Cancel drops the payload without
// acting. The `?proto=` value is the percent-encoded form Chrome substitutes
// for `%s` (web+vhsolara:session/abc → web%2Bvhsolara%3Asession%2Fabc).
test("Protocol: boot URL ?proto= surfaces ProtocolConfirm; Cancel dismisses it", async ({ page }) => {
  await page.goto(projectUrl("/?proto=web%2Bvhsolara%3Asession%2Fabc"));

  // The confirm dialog renders with the decoded payload verbatim.
  const payload = page.locator('[data-testid="proto-payload"]');
  await expect(payload).toBeVisible();
  await expect(payload).toContainText("web+vhsolara:session/abc");
  await expect(page.getByText("Incoming link")).toBeVisible();

  // Cancel drops the payload (confirm-before-act: no action taken).
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(payload).toBeHidden();
});
