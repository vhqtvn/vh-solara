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
//   is unchanged), and it CREATES the meta when it finds none.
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

/** `content` of every theme-color meta in an HTML document AS SERVED, in
 *  document order. Parsed by the browser's own HTML parser (DOMParser) into a
 *  Document separate from the page's; per MDN its `<script>` elements are
 *  marked non-executable and it fires no events, so no app boot can have
 *  written into it. It is not fully inert — MDN: the document can download
 *  resources named by `<iframe>` and `<img>` elements — but that cannot alter
 *  a meta's attributes, all this reads. `name` is matched EXACTLY, like the
 *  runtime lookup (`querySelector('meta[name="theme-color"]')`, a
 *  case-sensitive attribute-value match): a case-variant spelling is not
 *  counted, so a lone one fails the pin as "no meta" — which is what the
 *  runtime would see too. A case-variant DUPLICATE is left to the authored
 *  guard, tests/unit/themeColorFallbackParity.test.ts, which scans lower-cased. */
async function servedThemeColorMetaContents(page: Page, html: string): Promise<string[]> {
  return page.evaluate((src) => {
    const doc = new DOMParser().parseFromString(src, "text/html");
    return Array.from(doc.querySelectorAll("meta"))
      .filter((meta) => meta.getAttribute("name") === "theme-color")
      .map((meta) => meta.getAttribute("content") ?? "");
  }, html);
}

test("PWA: the served document carries exactly one theme-color meta, equal to the served manifest's theme_color (the static pre-boot / splash fallback)", async ({
  page,
  baseURL,
}) => {
  // Same server and same URL as the runtime leg below boots from, fetched as
  // raw text before this page has navigated anywhere.
  const doc = await page.request.get(`${baseURL}${projectUrl("/")}`);
  expect(doc.ok(), "app document served").toBeTruthy();
  expect(doc.headers()["content-type"] ?? "").toContain("text/html");
  const html = await doc.text();

  const m = await page.request.get(`${baseURL}/manifest.webmanifest`);
  expect(m.ok()).toBeTruthy();
  const manifestThemeColor: string = (await m.json()).theme_color;

  const metas = await servedThemeColorMetaContents(page, html);
  expect(metas.length, "served document: exactly one theme-color meta").toBe(1);
  expect(metas[0], "served theme-color meta === served manifest theme_color").toBe(
    manifestThemeColor,
  );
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
