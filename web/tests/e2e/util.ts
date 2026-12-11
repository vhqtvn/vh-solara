// Shared e2e helpers.

import type { APIRequestContext, Page } from "@playwright/test";

// demoDir is the single consolidated project directory under which ALL real
// fixture sessions live (pkg/fixtures/opencode.go seeds demo/sub/other/slow and
// any opt-in bench session with this directory). The fixture's /session handler
// returns the full real session set for this dir, reproducing the
// everything-visible behavior the suite used to get from the synthetic
// default-project/cwd path. Every session-reliant e2e loads this dir via
// projectUrl() so no test depends on cwd anymore.
//
// It MUST be a real writable path on disk: the attach-upload handler writes to
// <dir>/.vh-solara/sessions/<id>/attachments (pkg/web/attach.go). The
// fixtureserver creates the dir and the Go fixture reports it; this const reads
// the SAME VH_DEMO_DIR playwright.config.ts sets (repo-relative tmp/fixture-demo
// by default) so the ?dir= the tests load matches the dir the fixture writes.
//
// managed.spec.ts is the ONE intentional cwd-stayer: the repo-declared managed
// project (.vh-solara/project.jsonc) is seeded under the fixtureserver's cwd
// (orch.OpenProject("")), so it lives at dir="" and is exercised there — it does
// NOT migrate to demoDir.
export const demoDir = process.env.VH_DEMO_DIR || "/work/demo";

// projectUrl returns the root-relative app URL for the demo project, merging a
// `dir=` query param idempotently into the given path/query. Examples:
//   projectUrl("/")              → "/?dir=%2Fwork%2Fdemo"
//   projectUrl("/?session=demo") → "/?session=demo&dir=%2Fwork%2Fdemo"
// Any existing `dir` param is overwritten (not duplicated). The input is a
// root-relative path beginning with "/". Uses URLSearchParams so the encoding
// matches encodeURIComponent (the app decodes via URLSearchParams, which
// round-trips %2F → / correctly — same form terminal.spec.ts already uses).
export function projectUrl(pathOrQuery: string): string {
  const query = pathOrQuery.startsWith("/?") ? pathOrQuery.slice(2) : "";
  const params = new URLSearchParams(query);
  params.set("dir", demoDir);
  return "/?" + params.toString();
}

// resetPins clears the worker's durable pin doc to initialized+empty via the
// real /vh/pins API (GET to read the current revision, then a CSRF-bearing PUT
// with an empty orderedSessionIds list). The Playwright e2e suite is SERIAL
// (workers:1, fullyParallel:false) over ONE shared fixtureserver process, so
// server-side pin state persists across specs within a suite run — and a pin is
// a SERVER concern now (Phase 4+), not a client-local one. Any spec that pins a
// session MUST bracket itself with beforeEach/afterEach resetPins, otherwise it
// leaks pinned state into sibling specs: a pinned session is hoisted into the
// .tree-pinned group and dedup'd OUT of the tree body, which silently breaks
// tree-body assertions elsewhere (this is exactly what broke tree2-parity test 2
// once pins became server-managed).
//
// Uses the bare `request` fixture because the reset needs no page — NOT because
// `page.request` could not do it. (An earlier note here claimed `page.request`
// would resolve a relative URL against about:blank before the first goto. That
// is wrong for the installed Playwright 1.65.0: `page.request` "returns the
// same instance as browserContext.request on the page's context"
// (playwright-core/types/types.d.ts, `request: APIRequestContext` on Page), and
// request methods resolve relative URLs against the request context's
// `baseURL` "by using the URL() constructor" (same file, `APIRequest.newContext`
// options) — for this instance, the config's `use.baseURL`. Probed in
// beforeEach, page.url() still "about:blank": a relative
// `page.request.get("/manifest.webmanifest")` resolved to
// `${baseURL}/manifest.webmanifest` and returned 200.) The fixture server
// enforces no auth; only the CSRF guard applies, which GET is exempt from and
// PUT satisfies via the X-VH-CSRF header.
//
// Clears to initialized=true/empty rather than to an uninitialized doc so a
// freshly-loaded browser does NOT fire its one-shot legacy migration PUT (which
// would otherwise race the next test's assertions). Retries on 409: a concurrent
// revision advance is unlikely in the serial suite, but a just-closed browser's
// in-flight migration could in principle race a fast reset — re-read and retry
// rather than fail the setup.
export async function resetPins(request: APIRequestContext): Promise<void> {
  const csrf = { "X-VH-CSRF": "1" };
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await request.get("/vh/pins");
    if (!cur.ok()) {
      throw new Error(`resetPins: GET /vh/pins -> ${cur.status()} ${cur.statusText()}`);
    }
    const baseRevision = (await cur.json()).revision as number;
    const put = await request.put("/vh/pins", {
      headers: csrf,
      data: { baseRevision, orderedSessionIds: [] },
    });
    if (put.ok()) return;
    if (put.status() === 409) continue; // revision advanced under us; re-read + retry
    throw new Error(`resetPins: PUT /vh/pins -> ${put.status()} ${put.statusText()}`);
  }
  throw new Error("resetPins: exhausted retries on repeated 409 (revision kept advancing)");
}

// resetLabels clears the worker-wide labels doc to empty via the real
// /vh/labels CAS API (GET to read the current revision, then a CSRF-bearing PUT
// with empty groups/tags/tagIdsByRootSessionId). Mirrors resetPins exactly: the
// serial Playwright suite shares ONE fixtureserver process, so server-side
// label state persists across specs within a suite run — any spec that creates
// a group/tag/assignment MUST bracket itself with beforeEach/afterEach
// resetLabels, otherwise it leaks state into sibling specs (a grouped root
// renders under a GroupHeader and OUT of the ungrouped list, silently breaking
// tree-body / section assertions elsewhere — the same cross-spec failure mode
// resetPins exists for).
//
// Uses the bare `request` fixture (NOT page.request): in beforeEach the page has
// not navigated yet. The fixture server enforces no auth; only the CSRF guard
// applies (GET exempt, PUT satisfied via X-VH-CSRF). Retries on 409: a concurrent
// revision advance is unlikely in the serial suite, but a just-closed browser's
// in-flight mutation could race a fast reset — re-read and retry rather than fail
// setup.
export async function resetLabels(request: APIRequestContext): Promise<void> {
  // Mirror the SPA: stamp x-opencode-directory so reqDir resolves to the demo
  // project key (the same one the SPA's installCsrf stamps on every request).
  // Without this the raw `request` GET/PUT resolves to the daemon cwd project
  // (the fixtureserver's managed-project cwd, distinct from VH_DEMO_DIR), so
  // PUT writes one store while the bootstrap snapshot reads another (empty) →
  // [data-group-id] never renders.
  const csrf = { "X-VH-CSRF": "1", "x-opencode-directory": demoDir };
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await request.get("/vh/labels", { headers: csrf });
    if (!cur.ok()) {
      throw new Error(`resetLabels: GET /vh/labels -> ${cur.status()} ${cur.statusText()}`);
    }
    const baseRevision = (await cur.json()).revision as number;
    const put = await request.put("/vh/labels", {
      headers: csrf,
      data: {
        baseRevision,
        groups: [],
        tags: [],
        tagIdsByRootSessionId: {},
      },
    });
    if (put.ok()) return;
    if (put.status() === 409) continue; // revision advanced under us; re-read + retry
    throw new Error(`resetLabels: PUT /vh/labels -> ${put.status()} ${put.statusText()}`);
  }
  throw new Error("resetLabels: exhausted retries on repeated 409 (revision kept advancing)");
}

// First pure-integer line visible in the terminal (.xterm-rows innerText) — a
// scroll marker that needs no font metrics: the e2e `seq 1 250` ladders are
// pure-int lines, and any prompt/echo noise above them is skipped identically
// in every consumer. Hoisted here from zoom-placement.spec.ts, where it (plus
// its settling wrapper below) was defined twice — in the wheel-parity and the
// escaped-selection-drag describes — with identical bodies.
export function topLineNumber(page: Page): Promise<number | null> {
  return page.locator(".xterm-rows").evaluate((el) => {
    for (const line of (el as HTMLElement).innerText.split("\n")) {
      if (/^\d+$/.test(line.trim())) return Number.parseInt(line, 10);
    }
    return null;
  });
}

// Poll topLineNumber until it is STABLE across two samples. The seq burst AND
// the returning shell prompt stream in asynchronously, so a single read can
// race the terminal's final autoscroll; measuring geometry or gesturing
// before the ladder settles moves the row grid mid-gesture (the observed
// anchor/release row drift this prevents is documented in
// zoom-placement.spec.ts's escaped-drag describe). xterm v6
// smoothScrollDuration defaults to 0 (immediate) — only the async byte
// stream needs waiting out, hence the bounded 40×150ms poll.
export async function settledTopLineNumber(page: Page): Promise<number> {
  let prev: number | null = null;
  for (let i = 0; i < 40; i++) {
    const cur = await topLineNumber(page);
    if (cur !== null && cur === prev) return cur;
    prev = cur;
    await page.waitForTimeout(150);
  }
  throw new Error(`terminal scroll marker never settled (last: ${prev})`);
}

// The theme catalog (web/src/themeCatalog.ts — pure data, no imports): the ONE
// list the real ThemePicker renders. Specs derive "every light theme" from it
// instead of hand-copying ids, so a theme matrix cannot silently fall behind
// the catalog. Specs do not import from src/ directly (repo e2e convention);
// this util is the bridge, the same way host-web/tests/e2e/util.ts re-exports
// LS_KEY from ../../src/theme.
export { THEMES } from "../../src/themeCatalog";

// Press a main-header action at ANY viewport (header-o5). At <= 800 CSS px the
// header publishes `data-head-tier="compact"`: the Code / Terminal / Servers /
// Project-processes / Settings buttons are unmounted and live behind the
// "Header actions" overflow trigger, so a direct `page.getByRole("button", …)`
// click can no longer reach them. This helper routes through the overflow in
// the compact tier and performs the pre-existing direct click in the full
// tier, so a spec stays correct after `setViewportSize` to a narrow width.
//
// `name` is the control's accessible name in BOTH tiers (the overflow items
// carry the same explicit aria-labels as the desktop buttons); `opts.exact`
// is forwarded to both lookups exactly like a direct `getByRole` call.
//
// It never passes vacuously: when neither tier exposes the named control, the
// final click times out instead of returning silently.
export async function headerAction(
  page: Page,
  name: string,
  opts: { exact?: boolean } = {},
): Promise<void> {
  const header = page.locator("header.main-head");
  // The tier is ONE matchMedia("(max-width: 800px)") signal published as
  // data-head-tier, and the attribute and the tier's DOM land in ONE Solid
  // render. After a viewport resize WITHOUT a navigation the matchMedia `change`
  // event lands asynchronously, so wait until the published tier agrees with the
  // layout viewport — never a bare isVisible() probe (it can observe the
  // previous tier) and never a race between the attribute read and the DOM.
  await page.waitForFunction((max) => {
    const el = document.querySelector("header.main-head[data-head-tier]");
    return !!el && el.getAttribute("data-head-tier") === (window.innerWidth <= max ? "compact" : "full");
  }, 800);
  const tier = await header.getAttribute("data-head-tier");
  if (tier === "compact") {
    await header.locator('button[aria-label^="Header actions"]').click();
    await page
      .getByRole("dialog", { name: "Header actions" })
      .getByRole("button", { name, exact: opts.exact })
      .click();
    return;
  }
  await header.getByRole("button", { name, exact: opts.exact }).click();
}
