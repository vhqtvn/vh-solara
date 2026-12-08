import { expect, test } from "@playwright/test";
import { projectUrl } from "./util";

test("PWA: manifest, icon and service worker are served and linked", async ({ page, baseURL }) => {
  await page.goto(projectUrl("/"));

  // The manifest is linked from the document head. The theme-color meta reads
  // #0a0c10 here because the fixture boots on the default `dark` theme, whose
  // `--bg` IS #0a0c10 — the value is NOT static: index.html ships it as the
  // pre-boot / splash fallback and src/themeColorMeta.ts keeps the meta in
  // step with the ACTIVE theme (the pin below still holds for the default
  // boot; the manifest agreement check further down relies on it).
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "/manifest.webmanifest");
  const themeColorMeta = page.locator('meta[name="theme-color"]');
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
