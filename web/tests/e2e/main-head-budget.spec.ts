import {
  expect,
  test,
  type APIRequestContext,
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from "@playwright/test";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { demoDir } from "./util";

// header-o5 — O5 Monitor-first header: the main header's budget in BOTH tiers.
//
// At <= 800 CSS px the App publishes `data-head-tier="compact"` on
// `header.main-head` (web/src/layout.ts `compactHead`, ONE matchMedia signal):
// the title is hidden and the Code / Terminal / Servers / Project-processes /
// Settings buttons move behind the "Header actions" overflow, so the row reads
// hamburger · tabs · usage donut · bell · overflow with zero collisions. At
// >= 801 nothing changes: the 1280 facts are pinned against
// main-head-1280.baseline.json, recorded on the build BEFORE the tier existed.
//
// Every cell owns its context (like the S1 probe it ports the rules from) and
// drives the REAL event model — page.touchscreen.tap / page.mouse.click at
// control centres, real Escape, real history back. Nothing calls a handler or
// el.click(). Chromium project only (the Firefox projects are testMatch-scoped
// and playwright.config.ts is out of bounds); Firefox coverage is the probe's.
//
// Collision rules, ported from the S1 probe:
//   (a) two interactive controls intersect by > 1px in BOTH axes
//   (b) the centre of an interactive control hit-tests to itself/descendant
//   (c) a visible tab's edges leave the ⋯ button or the tab wrapper
//   (d) a VISIBLE control leaves the header content box or the viewport
//       (the compact tier hides the title with display:none — 0x0 at 0,0 — so
//       invisible controls are skipped explicitly, never counted as "left")
//   (e) selecting "Changes" through the real pointer model fails

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:8099";
const WIDTHS = [360, 375, 390, 400, 414, 720, 721, 800, 801, 1280] as const;
const SEEDS = ["demo", "rungrp", "stephier"] as const;
const CONTEXTS = ["touch", "desktop"] as const;
type Ctx = (typeof CONTEXTS)[number];
type Pref = [string, unknown];
interface Cell {
  id: string;
  width: number;
  ctx: Ctx;
  seed: string;
  variant: string | null;
  prefs: Pref[];
}

const TOL = 1; // px: sub-pixel rounding tolerance (the probe's)
const COMPACT_MAX = 800; // layout.ts: matchMedia("(max-width: 800px)")
// Plan budget: the wrapper fits both views without the ⋯ button when it is at
// least W(Chat) + GAP(4) + W(Changes) = 121.03 layout px (before build, 12px).
const MIN_WRAPPER = 121.03;
// Compact-tier target floors: every control >= 44 high and >= 36 wide.
const MIN_CONTROL_H = 44;
const MIN_CONTROL_W = 36;

const BASE_PREFS: Pref[] = [["vh.theme.v1", "dark"]];
// The compact usage pill's three accessible names (HeaderUsage.tsx `compactLabel`).
// The lane's demo directory is SHARED and earlier specs add usage to its
// sessions, so a seed's usage data is not a stable fact: the spec asserts the
// vocabulary and that the name agrees with data-usage, and records the actual
// name in the test's `measure` annotation. (Fresh-fixture receipts: demo
// "Usage: no data yet", rungrp "Usage 2%", stephier "Usage 75%".)
const COMPACT_USAGE_NAME = /^(Usage: no data yet|Usage \d+%|Usage [0-9.]+[kM]? tokens)$/;
// The stephier seed exists only when the fixtureserver was booted with
// VH_FIXTURE_STEP_HIERARCHY=1 (the default lane boots without it).
const OPTIONAL_SEEDS = new Set(["stephier"]);
const VARIANTS: Record<string, Pref[]> = {
  eink: [["vh.prefs.einkProfile.v1", true]],
  notes: [["vh.prefs.notesEnabled.v1", true]],
  icons: [["vh.prefs.tabStyle.v1", "icons"]],
  dropdown: [["vh.prefs.tabStyle.v1", "dropdown"]],
  light: [["vh.theme.v1", "light"]],
};

const CELLS: Cell[] = [];
for (const ctx of CONTEXTS) {
  for (const width of WIDTHS) {
    for (const seed of SEEDS) {
      CELLS.push({ id: `${seed}-${width}-${ctx}`, width, ctx, seed, variant: null, prefs: BASE_PREFS });
    }
  }
}
for (const [variant, extra] of Object.entries(VARIANTS)) {
  for (const seed of SEEDS) {
    CELLS.push({ id: `${seed}-390-touch-${variant}`, width: 390, ctx: "touch", seed, variant, prefs: [...BASE_PREFS, ...extra] });
  }
}

const cellById = (id: string): Cell => {
  const cell = CELLS.find((c) => c.id === id);
  if (!cell) throw new Error(`no such cell: ${id}`);
  return cell;
};

// persistedSignal shape (web/src/prefs.ts): JSON { v: 1, data: <value> }.
const prefScript = (prefs: Pref[]) =>
  `(() => { const set = (k, d) => localStorage.setItem(k, JSON.stringify({ v: 1, data: d })); ${
    prefs.map(([k, v]) => `set(${JSON.stringify(k)}, ${JSON.stringify(v)});`).join(" ")
  } })();`;

interface Baseline {
  headTier: string;
  children: { tag: string; classes: string[]; ariaLabel: string | null }[];
  controls: string[];
  titleVisible: boolean;
  tabs: string[];
  moreViews: boolean;
  headerActionsTrigger: boolean;
  // `textPattern` is asserted; `recordedText` is a receipt from the fresh
  // fixture the baseline was recorded on (a session's usage data depends on
  // what earlier specs did to the shared demo directory, so it is not a fact).
  pill: { ariaLabel: string; textPattern: string; recordedText: Record<string, string> };
  gap: string;
  padding: { left: string; right: string };
  iconBtn: { fine: { width: string; height: string }; coarse: { width: string; height: string } };
  collisions: { a: number; b: number; c: number; d: number; e: number };
}
const baseline = JSON.parse(
  readFileSync(new URL("./main-head-1280.baseline.json", import.meta.url), "utf8"),
) as Baseline;

// ---- in-page collector --------------------------------------------------------
// Plain data only (no handles). Rects are getBoundingClientRect viewport px.
type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };
type Item = { id: string; interactive: boolean; visible: boolean; rect: Rect; hit: string };
type Tabbar = {
  style: "row" | "dropdown";
  A: number; // wrapper clientWidth (layout px)
  needAll: number | null; // every view's natural width + gaps (row style only)
  morePresent: boolean;
  tabsVisible: string[];
  tabsTotal: number;
};
type Collected = {
  innerWidth: number;
  innerHeight: number;
  headTier: string | null;
  wTier: string | null;
  contentLeft: number;
  contentRight: number;
  gap: string;
  padLeft: string;
  padRight: string;
  iconBtn: { width: string; height: string } | null;
  items: Item[];
  overlaps: string[];
  hitFails: string[];
  tabEdges: string[];
  outOfBox: string[];
  tabbar: Tabbar | null;
  pill: { text: string | null; label: string | null; dataUsage: string | null };
  titleText: string | null;
  titleVisible: boolean | null;
  children: { tag: string; classes: string[]; ariaLabel: string | null }[];
};

function collectInPage(): Collected {
  const TOL = 1;
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const header = document.querySelector("header.main-head");
  if (!header) throw new Error("no header.main-head");
  const rectOf = (el: Element): Rect => {
    const r = el.getBoundingClientRect();
    return { left: r2(r.left), right: r2(r.right), top: r2(r.top), bottom: r2(r.bottom), width: r2(r.width), height: r2(r.height) };
  };
  const isVisible = (el: Element) => {
    const c = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return c.display !== "none" && c.visibility !== "hidden" && r.width > 0 && r.height > 0;
  };
  const hitRelation = (el: Element) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (!hit) return "offscreen";
    if (hit === el) return "self";
    if (el.contains(hit)) return "descendant";
    return "other";
  };
  const label = (el: Element) => el.getAttribute("aria-label");

  const hcs = getComputedStyle(header);
  const hr = header.getBoundingClientRect();
  const contentLeft = hr.left + parseFloat(hcs.paddingLeft);
  const contentRight = hr.right - parseFloat(hcs.paddingRight);

  const items: Item[] = [];
  const els = new Map<string, Element>();
  const seen = new Set<Element>();
  const add = (id: string, el: Element | null, interactive = true) => {
    if (!el || seen.has(el)) return;
    seen.add(el);
    const visible = isVisible(el);
    items.push({ id, interactive, visible, rect: rectOf(el), hit: visible && interactive ? hitRelation(el) : "" });
    els.set(id, el);
  };

  add("nav-toggle", header.querySelector(":scope > button.nav-toggle"));
  const title = header.querySelector(":scope > .main-title");
  add("title", title, title?.classList.contains("has-menu") ?? false);

  const root = header.querySelector(":scope > .main-title + div");
  let tabbar: Tabbar | null = null;
  let more: Item | null = null;
  if (root) {
    add("tabbar", root, false);
    const rows = Array.from(root.querySelectorAll(":scope > .seg"));
    const vrow = rows.find((e) => e.getAttribute("aria-hidden") !== "true") ?? null;
    const mrow = rows.find((e) => e.getAttribute("aria-hidden") === "true") ?? null;
    const vtabs = vrow ? Array.from(vrow.querySelectorAll(":scope > button.tabbar-tab")) : [];
    add("tabbar-row", vrow, false);
    for (const t of vtabs) add(`tab:${label(t)}`, t);
    add("more", root.querySelector(':scope button[aria-label="More views"]'));
    add("tabbar-overflow", root.querySelector(':scope button[aria-label="More views"]')?.parentElement ?? null, false);
    const selBtn = root.querySelector(':scope button.vh-select-btn[aria-label="View"]');
    add("view-select", selBtn);
    const natural = mrow ? Array.from(mrow.querySelectorAll(":scope > button.tabbar-tab")) : [];
    const sum = natural.reduce((s, t) => s + t.getBoundingClientRect().width, 0);
    tabbar = {
      style: selBtn ? "dropdown" : "row",
      A: r2(root.clientWidth),
      needAll: natural.length ? r2(sum + 4 * (natural.length - 1)) : null,
      morePresent: !!root.querySelector(':scope button[aria-label="More views"]'),
      tabsVisible: vtabs.map((t) => label(t) ?? ""),
      tabsTotal: natural.length,
    };
    more = items.find((i) => i.id === "more") ?? null;
  }

  add("usage-box", header.querySelector(":scope > .usage"), false);
  const pill = header.querySelector("button.usage-pill");
  add("usage-pill", pill);
  add("usage-donut", header.querySelector("svg.usage-donut"), false);
  add("usage-pct", header.querySelector(".usage-pct"), false);

  add("head-actions", header.querySelector(':scope button[aria-label^="Header actions"]'));
  for (const b of Array.from(header.querySelectorAll(":scope button.icon-btn"))) add(`icon:${label(b)}`, b);
  add("status-btn", header.querySelector(".status-btn"));
  add("notif-bell", header.querySelector(".notif-bell"));
  for (const el of Array.from(header.querySelectorAll("button, [role='button'], a[href], input, select"))) {
    add(`other:${el.tagName.toLowerCase()}${label(el) ? `[${label(el)}]` : ""}`, el);
  }

  const inter = items.filter((i) => i.interactive && i.visible);
  // (a)
  const overlaps: string[] = [];
  for (let i = 0; i < inter.length; i++) {
    for (let j = i + 1; j < inter.length; j++) {
      const a = inter[i];
      const b = inter[j];
      const ea = els.get(a.id)!;
      const eb = els.get(b.id)!;
      if (ea.contains(eb) || eb.contains(ea)) continue;
      const iw = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
      const ih = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
      if (iw > TOL && ih > TOL) overlaps.push(`${a.id} × ${b.id} (${r2(iw)}×${r2(ih)})`);
    }
  }
  // (b)
  const hitFails = inter.filter((i) => i.hit !== "self" && i.hit !== "descendant").map((i) => `${i.id} → ${i.hit}`);
  // (c)
  const tabEdges: string[] = [];
  const rootRect = root ? rectOf(root) : null;
  for (const t of inter.filter((i) => i.id.startsWith("tab:"))) {
    if (more && t.rect.right > more.rect.left - TOL) tabEdges.push(`${t.id}: right > ⋯ left`);
    if (rootRect && t.rect.right > rootRect.right + TOL) tabEdges.push(`${t.id}: right > wrapper right`);
    if (rootRect && t.rect.left < rootRect.left - TOL) tabEdges.push(`${t.id}: left < wrapper left`);
  }
  const row = items.find((i) => i.id === "tabbar-row");
  if (rootRect && row) {
    if (row.rect.right > rootRect.right + TOL) tabEdges.push("tabbar-row: right > wrapper right");
    if (row.rect.left < rootRect.left - TOL) tabEdges.push("tabbar-row: left < wrapper left");
  }
  // (d) — visible controls only (see the rule list at the top)
  const outOfBox: string[] = [];
  for (const i of inter) {
    if (i.rect.left < contentLeft - TOL) outOfBox.push(`${i.id}: left of the header content box`);
    if (i.rect.right > contentRight + TOL) outOfBox.push(`${i.id}: right of the header content box`);
    if (i.rect.left < -TOL) outOfBox.push(`${i.id}: left of the viewport`);
    if (i.rect.right > window.innerWidth + TOL) outOfBox.push(`${i.id}: right of the viewport`);
  }

  // Legacy (non-CSS-module) class names only: module hashes differ per build.
  const legacyClasses = (el: Element) =>
    (el.getAttribute("class") || "")
      .split(/\s+/)
      .filter((c) => c && !/^_[a-z0-9]+_[a-z0-9]+_\d+$/i.test(c));
  const firstIcon = header.querySelector(":scope button.icon-btn");
  const pct = header.querySelector(".usage-pct");
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    headTier: header.getAttribute("data-head-tier"),
    wTier: document.querySelector(".app")?.getAttribute("data-w-tier") ?? null,
    contentLeft: r2(contentLeft),
    contentRight: r2(contentRight),
    gap: hcs.gap,
    padLeft: hcs.paddingLeft,
    padRight: hcs.paddingRight,
    iconBtn: firstIcon ? { width: getComputedStyle(firstIcon).width, height: getComputedStyle(firstIcon).height } : null,
    items,
    overlaps,
    hitFails,
    tabEdges,
    outOfBox,
    tabbar,
    pill: { text: pct?.textContent?.trim() ?? null, label: pill?.getAttribute("aria-label") ?? null, dataUsage: pill?.getAttribute("data-usage") ?? null },
    titleText: title?.textContent?.trim() ?? null,
    titleVisible: title ? isVisible(title) : null,
    children: Array.from(header.children).map((c) => ({ tag: c.tagName.toLowerCase(), classes: legacyClasses(c), ariaLabel: c.getAttribute("aria-label") })),
  };
}

// ---- helpers -------------------------------------------------------------------
const settle = (page: Page, ms = 250) =>
  page.evaluate((ms) => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, ms)))), ms);

// Session ids the fixtureserver serves for a directory: GET /oc/session, scoped
// by the x-opencode-directory header the SPA stamps on every request (the
// create-certainty.spec.ts `sessionIds` pattern). Cached per directory.
const servedCache = new Map<string, Promise<Set<string>>>();
function servedSessionIds(request: APIRequestContext, dir: string): Promise<Set<string>> {
  let p = servedCache.get(dir);
  if (!p) {
    p = (async () => {
      const res = await request.get("/oc/session", { headers: { "x-opencode-directory": dir } });
      if (!res.ok()) throw new Error(`GET /oc/session -> ${res.status()}`);
      const j = await res.json();
      const arr: Array<{ id?: string }> = Array.isArray(j) ? j : Array.isArray(j.sessions) ? j.sessions : [];
      return new Set(arr.map((s) => s.id ?? "").filter(Boolean));
    })().catch((e) => {
      servedCache.delete(dir);
      throw e;
    });
    servedCache.set(dir, p);
  }
  return p;
}

// Own context per cell, exactly as the probe: chromium's isMobile honours the
// viewport meta (the uiScale path), so touch cells carry it.
//
// `defaultProject` opens the fixture's DEFAULT project (no `dir=`): the
// repo-declared managed project tools/fixtureserver seeds under VH_STATE_DIR
// and makes its cwd (managed.spec.ts takes the same route). It carries none of
// the demo sessions, so no seed is set.
async function boot(browser: Browser, cell: Pick<Cell, "width" | "ctx" | "prefs">, opts: { seed?: string; dir?: string; defaultProject?: boolean } = {}) {
  const contextOpts: BrowserContextOptions = {
    baseURL: BASE_URL,
    viewport: { width: cell.width, height: cell.ctx === "touch" ? 844 : 800 },
  };
  if (cell.ctx === "touch") Object.assign(contextOpts, { isMobile: true, hasTouch: true, deviceScaleFactor: 3 });
  else contextOpts.deviceScaleFactor = 1;
  const context = await browser.newContext(contextOpts);
  await context.addInitScript({ content: prefScript(cell.prefs) });
  const page = await context.newPage();
  const query = new URLSearchParams();
  if (opts.seed) query.set("session", opts.seed);
  if (!opts.defaultProject) query.set("dir", opts.dir ?? demoDir);
  await page.goto(query.toString() ? `/?${query.toString()}` : "/", { waitUntil: "load" });
  await page.waitForSelector("header.main-head[data-head-tier]", { timeout: 20_000 });
  await page.waitForSelector("header.main-head .seg[aria-hidden='true'], header.main-head button.vh-select-btn", {
    state: "attached",
    timeout: 20_000,
  });
  if (opts.seed) await page.waitForSelector(".msg", { timeout: 20_000 });
  await page.evaluate(() => document.fonts?.ready.then(() => true));
  await settle(page, 300);
  return { context, page };
}

// One REAL user action at a viewport point: a touch tap in touch cells, a mouse
// click in desktop cells.
async function act(page: Page, touch: boolean, x: number, y: number) {
  if (touch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
}
async function actOn(page: Page, touch: boolean, target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error(`no box for ${target.toString()}`);
  await act(page, touch, box.x + box.width / 2, box.y + box.height / 2);
}

// Inside the viewport on BOTH axes — the phone sense of "on screen": a surface
// hanging below the fold is not on screen either.
async function insideViewport(page: Page, target: Locator, what: string) {
  const vp = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const box = await target.boundingBox();
  expect(box, `${what} has a box`).not.toBeNull();
  expect(box!.x, `${what}: left edge`).toBeGreaterThanOrEqual(-TOL);
  expect(box!.y, `${what}: top edge`).toBeGreaterThanOrEqual(-TOL);
  expect(box!.x + box!.width, `${what}: right edge`).toBeLessThanOrEqual(vp.w + TOL);
  expect(box!.y + box!.height, `${what}: bottom edge`).toBeLessThanOrEqual(vp.h + TOL);
}

// What a surface must present to the hit-test oracle: an explicit, positive
// population of ENABLED, LAID-OUT buttons.
//   { count }     — a literal, read off the component's source.
//   { processes } — ManagedPanel.tsx, whose buttons follow SHARED LANE state:
//                   THIS file sorts before managed.spec.ts (Playwright orders spec
//                   files by name), so a solo run and today's full lane both open
//                   the trust card: 2 (approve + "Not now"). The trusted-row counts
//                   cover any earlier spec that leaves the project trusted. A trusted
//                   row presents Expand + Logs + Start (stopped/failed) or Stop +
//                   Restart (starting/ready/unhealthy). The fixture declares ONE
//                   process, so a trusted panel is exactly one row.
type Population = { count: number } | { processes: true };
type HitResult =
  | { missing: true }
  | { missing: false; settled: boolean; expected: { n: number; why: string }; examined: { label: string; covered: boolean }[] };
const SETTLE_MS = 3_000; // bound on the geometry wait — an unsettled surface FAILS
const STABLE_PAIRS = 2; // consecutive equal frame pairs: at least three equal frames

// The enabled, laid-out buttons of a surface whose centre is covered by
// something else — a NON-VACUOUS oracle. `population` is required, and the
// buttons actually examined are counted against it: a selector that matches
// nothing, a surface that presents zero buttons and a population that
// differs from the expectation all FAIL here. The earlier shape mapped over
// `root?.querySelectorAll(...) ?? []` and compared nothing: a wrong selector
// or an empty surface returned [] and passed as "nothing is covered", and a
// shrunken population went unnoticed.
//
// Geometry must settle first: the surface is snapshotted per frame until two
// consecutive frames carry equal rects AND the expected population — it is
// never assumed that an entrance animation has finished (the app's
// overlay/dialog entrances run 0.12–0.16 s) or that a probe-fed button (the
// admin menu's Update) is already enabled.
//
// Returns the labels of the covered buttons; records the examined population
// as a test annotation (the receipt that the oracle examined anything).
async function coveredButtons(page: Page, surface: string, population: Population, what: string): Promise<string[]> {
  if ("count" in population) expect(population.count, `${what}: the expected population must be positive`).toBeGreaterThan(0);
  const hit = await page.evaluate(
    async ({ sel, count, settleMs, stablePairs }): Promise<HitResult> => {
      // One frame of the surface: its enabled, laid-out buttons, and the
      // panel-state facts the `processes` rule reads off that same frame.
      type Snap = { buttons: { el: HTMLButtonElement; label: string; rect: number[] }[]; trustCard: boolean; statuses: string[] };
      const r64 = (n: number) => Math.round(n * 64) / 64;
      const snap = (): Snap | null => {
        const root = document.querySelector(sel);
        if (!root) return null;
        const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("button")).filter((b) => !b.disabled && b.getBoundingClientRect().width > 0);
        return {
          buttons: buttons.map((b) => {
            const r = b.getBoundingClientRect();
            return { el: b, label: b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "", rect: [r.left, r.top, r.width, r.height].map(r64) };
          }),
          trustCard: root.querySelector(".managed-trust") !== null,
          statuses: Array.from(root.querySelectorAll(".managed-proc .managed-status")).map((s) => s.textContent?.trim() ?? ""),
        };
      };
      // The population a frame must present; `why` names the state it was
      // read from. -1: no state the oracle knows, so nothing can settle.
      const expectedFor = (s: Snap): { n: number; why: string } => {
        if (count !== null) return { n: count, why: "declared at the call site" };
        if (s.trustCard) return { n: 2, why: "trust card: approve + Not now" };
        const st = s.statuses[0];
        if (s.statuses.length === 1 && (st === "stopped" || st === "failed")) return { n: 3, why: `one trusted row, ${st}: Expand + Logs + Start` };
        if (s.statuses.length === 1 && (st === "starting" || st === "ready" || st === "unhealthy"))
          return { n: 4, why: `one trusted row, ${st}: Expand + Logs + Stop + Restart` };
        return { n: -1, why: `no state the oracle knows (trust card ${s.trustCard}; row statuses ${JSON.stringify(s.statuses)})` };
      };
      // Everything the oracle depends on, as one comparable value: a label
      // flip, a button becoming enabled, a status change and any rect move
      // all count as motion.
      const shape = (s: Snap) => JSON.stringify([s.trustCard, s.statuses, s.buttons.map((b) => [b.label, b.rect])]);
      const frame = () => new Promise<void>((ok) => requestAnimationFrame(() => ok()));
      const deadline = performance.now() + settleMs;
      let prev = snap();
      if (!prev) return { missing: true };
      let pairs = 0;
      let settled = false;
      while (!settled && performance.now() < deadline) {
        // A page that does not paint would stall the wait: the timeout keeps
        // the bound honest.
        await Promise.race([frame(), new Promise<void>((ok) => setTimeout(ok, 250))]);
        const next = snap();
        if (!next) return { missing: true };
        pairs = shape(prev) === shape(next) ? pairs + 1 : 0;
        prev = next;
        settled = pairs >= stablePairs && expectedFor(next).n === next.buttons.length;
      }
      // Same task as the last snapshot: no frame can move a button between
      // the population that was counted and the centres that are hit-tested.
      const expected = expectedFor(prev);
      const examined = prev.buttons.map((b) => {
        const r = b.el.getBoundingClientRect();
        const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { label: b.label, covered: el !== b.el && !b.el.contains(el) };
      });
      return { missing: false, settled, expected, examined };
    },
    { sel: surface, count: "count" in population ? population.count : null, settleMs: SETTLE_MS, stablePairs: STABLE_PAIRS },
  );
  if (hit.missing) throw new Error(`${what}: no element matches ${surface}`);
  const labels = hit.examined.map((b) => b.label).join(" | ") || "(none)";
  const want = hit.expected.n > 0 ? `${hit.expected.n} expected (${hit.expected.why})` : hit.expected.why;
  expect(hit.settled, `${what}: no settled frame with the expected population within ${SETTLE_MS} ms — last frame examined ${hit.examined.length}, ${want}: ${labels}`).toBe(true);
  expect(hit.expected.n, `${what}: the expected population must be positive`).toBeGreaterThan(0);
  expect(hit.examined.length, `${what}: examined ${hit.examined.length} enabled laid-out buttons, ${want}`).toBe(hit.expected.n);
  test.info().annotations.push({ type: "coveredButtons", description: `${what}: ${hit.examined.length} examined = ${want}: ${labels}` });
  return hit.examined.filter((b) => b.covered).map((b) => b.label);
}

// The back-stack token on the current history entry ("tag#seq"), or null —
// the ghost check of back-navigation.spec.ts (history.length does not shrink
// on back, so it is no evidence either way).
const backToken = (page: Page) =>
  page.evaluate(() => (history.state as Record<string, unknown> | null)?.vhBack ?? null);

// A real tap on the overflow trigger, then a real tap on one of its items.
async function tapOverflowItem(page: Page, name: string | RegExp) {
  await actOn(page, true, page.locator('header.main-head button[aria-label^="Header actions"]'));
  const dialog = page.getByRole("dialog", { name: "Header actions" });
  await expect(dialog).toBeVisible();
  await actOn(page, true, dialog.getByRole("button", { name, exact: typeof name === "string" }));
}

// (e) Select the "Changes" view through the real pointer model, by whichever
// control the current tab style exposes. The compact tier hides the title
// (display:none — textContent still reads), so the outcome is ALSO read from
// the selected tab of the visible row.
async function selectChanges(page: Page, touch: boolean): Promise<{ path: string; ok: boolean; why?: string }> {
  const active = () =>
    page.evaluate(() => ({
      title: document.querySelector("header.main-head .main-title")?.textContent?.trim() ?? null,
      tab: document
        .querySelector("header.main-head .seg:not([aria-hidden='true'])")
        ?.querySelector(":scope > button.tabbar-tab.on")
        ?.getAttribute("aria-label"),
    }));
  const found = (sel: string) =>
    page.evaluate((sel) => {
      const el = document.querySelector(sel);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, self: hit === el || el.contains(hit) };
    }, sel);
  const tab = await found('header.main-head .seg:not([aria-hidden=\'true\']) > button.tabbar-tab[aria-label="Changes"]');
  const path = tab ? "tab" : (await found('header.main-head button[aria-label="More views"]')) ? "menu" : "select";
  if (tab) {
    await act(page, touch, tab.x, tab.y);
  } else {
    const moreBtn = await found('header.main-head button[aria-label="More views"]');
    if (moreBtn) {
      await act(page, touch, moreBtn.x, moreBtn.y);
      await settle(page, 250);
      const item = await found('header.main-head [class*="tabbar-menu"] button[aria-label="Changes"]');
      if (!item) return { path, ok: false, why: "no Changes item in the ⋯ menu" };
      await act(page, touch, item.x, item.y);
    } else {
      const select = await found('header.main-head button.vh-select-btn[aria-label="View"]');
      if (!select) return { path: "none", ok: false, why: "no Changes control in any tab style" };
      await act(page, touch, select.x, select.y);
      await settle(page, 300);
      const option = await page.evaluate(() => {
        const el = Array.from(document.querySelectorAll("button.vh-select-opt")).find((x) => x.textContent?.trim() === "Changes");
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      if (!option) return { path, ok: false, why: "no Changes option in the View dropdown" };
      await act(page, touch, option.x, option.y);
    }
  }
  const deadline = Date.now() + 2_500;
  let a = await active();
  while (Date.now() < deadline && a.title !== "Changes" && a.tab !== "Changes") {
    await settle(page, 100);
    a = await active();
  }
  const ok = a.title === "Changes" || a.tab === "Changes";
  return ok ? { path, ok } : { path, ok, why: `after the tap: title=${JSON.stringify(a.title)} tab=${JSON.stringify(a.tab)}` };
}

// The compact tier's overflow: open it with a real tap at the trigger's centre,
// hit-test every item's centre, close with a REAL Escape, then prove history
// back closes it too (the `headactions#` back token). Returns problems.
async function headerActionsFlow(page: Page, touch: boolean): Promise<string[]> {
  const problems: string[] = [];
  const trigger = page.locator('header.main-head button[aria-label^="Header actions"]');
  const dialog = page.getByRole("dialog", { name: "Header actions" });
  const open = async () => {
    await actOn(page, touch, trigger);
    await expect(dialog).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
  };
  await open();
  const facts = await page.evaluate(() => {
    const dlg = document.querySelector('header.main-head [role="dialog"][aria-label="Header actions"]');
    if (!dlg) return null;
    const inVp = (r: DOMRect) => r.left >= -1 && r.right <= innerWidth + 1 && r.top >= -1 && r.bottom <= innerHeight + 1;
    const items = Array.from(dlg.querySelectorAll("button, [role='menuitem'], a[href]")).map((el) => {
      const r = el.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return {
        label: el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "",
        h: r.height,
        hitSelf: hit === el || el.contains(hit),
        inVp: inVp(r),
      };
    });
    return { items, menuInVp: inVp(dlg.getBoundingClientRect()), popoverIconBtns: document.querySelectorAll("header.main-head [role='dialog'] .icon-btn").length };
  });
  if (!facts) throw new Error("Header actions dialog left the DOM while open");
  if (facts.items.length < 4) problems.push(`only ${facts.items.length} overflow items`);
  for (const it of facts.items) {
    if (!it.hitSelf) problems.push(`overflow item "${it.label}": its centre is covered`);
    if (it.h < MIN_CONTROL_H - TOL) problems.push(`overflow item "${it.label}": ${it.h}px high`);
    if (!it.inVp) problems.push(`overflow item "${it.label}": leaves the viewport`);
  }
  if (!facts.menuInVp) problems.push("the overflow menu leaves the viewport");
  // The compact `.icon-btn` rule is a descendant selector: nothing inside a
  // header-hosted dialog may carry the shared primitive (it would be re-sized).
  if (facts.popoverIconBtns !== 0) problems.push(`${facts.popoverIconBtns} .icon-btn inside a header-hosted dialog`);
  // The `dismiss` listeners arm on a 0 ms timer after the dialog mounts
  // (web/src/lib/a11y.ts), and a busy main thread can run an input event ahead
  // of that timer: a real user cannot press Escape inside one task, the test
  // must not either — wait two frames before the key.
  await settle(page, 80);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  // Let the back-stack's own release (history.back) land before reopening.
  await settle(page, 200);
  await open();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  if (!page.url().startsWith(BASE_URL)) problems.push(`history back left the app: ${page.url()}`);
  return problems;
}

const visibleControls = (m: Collected) => m.items.filter((i) => i.interactive && i.visible).map((i) => i.id);

test.describe("main-head budget", () => {
  test.setTimeout(90_000);

  for (const cell of CELLS) {
    test(`main-head budget: ${cell.id}`, async ({ browser, request }) => {
      // An optional seed that this fixture does not serve is SKIPPED with the
      // reason below (never a 20 s wait, never a silent pass).
      if (OPTIONAL_SEEDS.has(cell.seed) && !(await servedSessionIds(request, demoDir)).has(cell.seed)) {
        test.skip(true, `the fixture does not serve the "${cell.seed}" seed (boot it with VH_FIXTURE_STEP_HIERARCHY=1 to run this cell)`);
      }
      const touch = cell.ctx === "touch";
      const compact = cell.width <= COMPACT_MAX;
      const problems: string[] = [];
      const chk = (ok: boolean, message: string) => {
        if (!ok) problems.push(message);
      };
      const { context, page } = await boot(browser, cell, { seed: cell.seed });
      try {
        const m = await page.evaluate(collectInPage);
        const controls = visibleControls(m);
        const receipt = {
          headTier: m.headTier,
          wTier: m.wTier,
          innerWidth: m.innerWidth,
          A: m.tabbar?.A ?? null,
          needAll: m.tabbar?.needAll ?? null,
          tabsVisible: m.tabbar?.tabsVisible ?? null,
          more: m.tabbar?.morePresent ?? null,
          pill: m.pill,
          controls,
          a: m.overlaps.length,
          b: m.hitFails.length,
          c: m.tabEdges.length,
          d: m.outOfBox.length,
        };
        test.info().annotations.push({ type: "measure", description: JSON.stringify(receipt) });

        // ---- tier ----
        const wantTier = compact ? "compact" : "full";
        chk(m.headTier === wantTier, `data-head-tier is ${JSON.stringify(m.headTier)}, expected "${wantTier}"`);
        chk(m.innerWidth === cell.width, `layout viewport is ${m.innerWidth} CSS px, expected ${cell.width}`);
        const has = (id: string) => controls.includes(id);
        if (compact) {
          // 560–720 visual px is the sidebar's pre-existing RAIL band
          // ([data-w-tier="rail"]: the sidebar is always visible, so its toggle
          // is hidden at HEAD too). Everywhere else the toggle stays reachable.
          if (m.wTier === "rail") {
            chk(!has("nav-toggle"), "the sidebar toggle is shown in the rail band");
          } else {
            chk(has("nav-toggle"), "no visible sidebar toggle");
          }
          chk(has("usage-pill"), "no visible usage donut");
          chk(has("icon:Notifications"), "no visible notifications bell");
          chk(has("head-actions"), "no visible Header actions trigger");
          chk(m.titleVisible === false, "the title is visible in the compact tier");
          for (const gone of ["icon:Code", "icon:Terminal", "icon:Servers", "icon:Settings"]) {
            chk(!has(gone), `${gone} is still in the compact header`);
          }
          chk(m.tabbar !== null && (m.tabbar.tabsVisible.length > 0 || m.tabbar.style === "dropdown"), "no view control");
          // Target floors (plan §3): every compact control >= 44 high, >= 36 wide.
          for (const i of m.items.filter((x) => x.interactive && x.visible)) {
            chk(i.rect.height >= MIN_CONTROL_H - TOL, `${i.id} is ${i.rect.height}px high (< ${MIN_CONTROL_H})`);
            chk(i.rect.width >= MIN_CONTROL_W - TOL, `${i.id} is ${i.rect.width}px wide (< ${MIN_CONTROL_W})`);
          }
          // The compact pill carries its own accessible name and tells "no data"
          // apart from a measured value. The exact strings are pinned in
          // web/tests/unit/HeaderUsage.test.tsx; here the name must be one of
          // the three and agree with the pill's data-usage marker.
          chk(m.pill.label !== "Usage", "the compact usage pill kept the bare label");
          chk(COMPACT_USAGE_NAME.test(m.pill.label ?? ""), `compact usage name is ${JSON.stringify(m.pill.label)}, not one of the three names`);
          chk(
            (m.pill.dataUsage === "unknown") === (m.pill.label === "Usage: no data yet"),
            `data-usage ${JSON.stringify(m.pill.dataUsage)} disagrees with the name ${JSON.stringify(m.pill.label)}`,
          );
          problems.push(...(await headerActionsFlow(page, touch)));
        } else {
          chk(has("nav-toggle") && has("usage-pill") && has("icon:Notifications"), "a full-tier control is missing");
          chk(has("icon:Code") && has("icon:Terminal") && has("icon:Servers") && has("icon:Settings"), "a full-tier button is missing");
          chk(m.titleVisible === true, "the title is hidden in the full tier");
          chk(!has("head-actions"), "the Header actions trigger is mounted in the full tier");
        }
        if (cell.width === 1280) {
          // ---- the full tier is exactly the before build ----
          const b = baseline;
          chk(JSON.stringify(m.children) === JSON.stringify(b.children), `header children changed: ${JSON.stringify(m.children)}`);
          chk(JSON.stringify(controls) === JSON.stringify(b.controls), `control list changed: ${JSON.stringify(controls)}`);
          chk(JSON.stringify(m.tabbar?.tabsVisible ?? null) === JSON.stringify(b.tabs), `tabs: ${JSON.stringify(m.tabbar?.tabsVisible)}`);
          chk(m.tabbar?.morePresent === b.moreViews, "the ⋯ (More views) button is present at 1280");
          chk(m.pill.label === b.pill.ariaLabel, `pill aria-label is ${JSON.stringify(m.pill.label)}`);
          // The pill text is session DATA (the shared demo directory accrues
          // usage), so only its full-tier format is a baseline fact.
          chk(new RegExp(b.pill.textPattern).test(m.pill.text ?? ""), `pill text is ${JSON.stringify(m.pill.text)}, expected /${b.pill.textPattern}/`);
          chk(m.gap === b.gap, `header gap is ${m.gap}`);
          chk(m.padLeft === b.padding.left && m.padRight === b.padding.right, `header padding is ${m.padLeft} / ${m.padRight}`);
          const wantBtn = touch ? b.iconBtn.coarse : b.iconBtn.fine;
          chk(m.iconBtn?.width === wantBtn.width && m.iconBtn?.height === wantBtn.height, `.icon-btn is ${m.iconBtn?.width} × ${m.iconBtn?.height}`);
        }
        if (compact && m.tabbar?.style === "row") {
          // ---- the plan budget: the wrapper clears both views' natural width ----
          chk(m.tabbar.A >= MIN_WRAPPER - TOL, `tab wrapper is ${m.tabbar.A}px (< ${MIN_WRAPPER})`);
        }

        // ---- collisions (a)-(d) ----
        for (const o of m.overlaps) problems.push(`(a) overlap ${o}`);
        for (const h of m.hitFails) problems.push(`(b) covered control ${h}`);
        for (const e of m.tabEdges) problems.push(`(c) ${e}`);
        for (const o of m.outOfBox) problems.push(`(d) ${o}`);

        // ---- (e) every view reached by a real tap / click ----
        const sel = await selectChanges(page, touch);
        chk(sel.ok, `(e) selecting Changes failed via ${sel.path}: ${sel.why ?? "the active view did not change"}`);

        // ---- the usage popover stays on screen at 390 (real tap) ----
        if (compact && cell.width === 390 && touch && cell.variant === null) {
          await actOn(page, touch, page.locator("header.main-head button.usage-pill"));
          const usage = page.getByRole("dialog", { name: "Usage" });
          await expect(usage).toBeVisible();
          const box = await usage.boundingBox();
          chk(!!box && box.x >= -TOL && box.x + box.width <= m.innerWidth + TOL, `usage popover is off-screen: ${JSON.stringify(box)}`);
          await settle(page, 80); // the dismiss listener arms a timer tick after mount
          await page.keyboard.press("Escape");
          await expect(usage).toHaveCount(0);
        }
        expect(problems, cell.id).toEqual([]);
      } finally {
        await context.close();
      }
    });
  }

  test("main-head budget: Header actions items open their surfaces (390 touch)", async ({ browser }) => {
    const cell = cellById("demo-390-touch");
    const { context, page } = await boot(browser, cell, { seed: cell.seed });
    try {
      const trigger = page.locator('header.main-head button[aria-label^="Header actions"]');
      const dialog = page.getByRole("dialog", { name: "Header actions" });
      const tapItem = async (name: string) => {
        await actOn(page, true, trigger);
        await expect(dialog).toBeVisible();
        await actOn(page, true, dialog.getByRole("button", { name, exact: true }));
      };
      const onScreen = async (target: Locator, what: string) => {
        const box = await target.boundingBox();
        const width = await page.evaluate(() => window.innerWidth);
        expect(box, `${what} has a box`).not.toBeNull();
        expect(box!.x, `${what} inside the viewport`).toBeGreaterThanOrEqual(-TOL);
        expect(box!.x + box!.width, `${what} inside the viewport`).toBeLessThanOrEqual(width + TOL);
      };

      // Settings opens the Settings dialog; the overflow is gone; Escape closes.
      await tapItem("Settings");
      const settings = page.getByRole("dialog", { name: "Settings" });
      await expect(settings).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await settle(page, 80); // the dismiss listener arms a timer tick after mount
      await page.keyboard.press("Escape");
      await expect(settings).toHaveCount(0);

      // Servers opens the Servers dialog, which the compact tier hosts under the
      // header (its anchor is parked below the row): on screen, no re-sized
      // .icon-btn inside, Escape closes.
      await tapItem("Servers");
      const servers = page.getByRole("dialog", { name: "Servers" });
      await expect(servers).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await onScreen(servers, "Servers dialog");
      expect(await page.locator("header.main-head [role='dialog'] .icon-btn").count()).toBe(0);
      await settle(page, 80); // the dismiss listener arms a timer tick after mount
      await page.keyboard.press("Escape");
      await expect(servers).toHaveCount(0);

      // Terminal opens the dock. On the repo checkout, like terminal.spec /
      // eink-surfaces: its PTY is served by the real daemon; nothing is typed
      // into it.
      const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
      await page.goto(`/?dir=${encodeURIComponent(repoRoot)}`, { waitUntil: "load" });
      await page.waitForSelector("header.main-head[data-head-tier='compact']", { timeout: 20_000 });
      await tapItem("Terminal");
      await expect(page.locator(".term-host")).toBeVisible({ timeout: 15_000 });
      // Below 721 CSS px the terminal is the pre-existing FULL-SCREEN overlay
      // (TerminalDock.css `.term-dock.full`: `inset: 0` over `.main`, header
      // included), so nothing in the header is reachable while it is open —
      // it closes through its own button, and the header is back afterwards.
      await actOn(page, true, page.getByRole("button", { name: "Close terminal" }));
      await expect(page.locator(".term-host")).toBeHidden();
      await expect(trigger).toBeVisible();
      await context.close();

      // Where the terminal opens DOCKED inside the compact tier (721–800 CSS
      // px: desktop sidebar, compact header) the trigger stays reachable, and
      // the item reports and toggles the state.
      const docked = await boot(browser, { width: 760, ctx: "touch", prefs: BASE_PREFS }, { dir: repoRoot });
      try {
        const page2 = docked.page;
        const trigger2 = page2.locator('header.main-head button[aria-label^="Header actions"]');
        const dialog2 = page2.getByRole("dialog", { name: "Header actions" });
        const item2 = () => dialog2.getByRole("button", { name: "Terminal", exact: true });
        await actOn(page2, true, trigger2);
        await expect(dialog2).toBeVisible();
        await expect(item2()).toHaveAttribute("aria-pressed", "false");
        await actOn(page2, true, item2());
        await expect(page2.locator(".term-host")).toBeVisible({ timeout: 15_000 });
        await expect(trigger2).toBeVisible();
        await actOn(page2, true, trigger2);
        await expect(dialog2).toBeVisible();
        await expect(item2()).toHaveAttribute("aria-pressed", "true");
        await actOn(page2, true, item2());
        await expect(page2.locator(".term-host")).toBeHidden();
      } finally {
        await docked.context.close();
      }
    } finally {
      await context.close();
    }
  });

  test("main-head budget: Header actions → Server administration opens the admin menu (390 touch)", async ({ browser }) => {
    const cell = cellById("demo-390-touch");
    const { context, page } = await boot(browser, cell, { seed: cell.seed });
    const trigger = page.locator('header.main-head button[aria-label^="Header actions"]');
    const overflow = page.getByRole("dialog", { name: "Header actions" });
    const admin = page.getByRole("dialog", { name: "Server admin" });
    const adminSel = 'header.main-head [role="dialog"][aria-label="Server admin"]';
    try {
      const url = page.url();
      // A real tap on the trigger, a real tap on the item: the admin menu is
      // open and wholly on screen, and the overflow is gone
      // (close-before-callback).
      await tapOverflowItem(page, "Server administration");
      await expect(admin).toBeVisible();
      await expect(overflow).toHaveCount(0);
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      await insideViewport(page, admin, "Server admin menu");
      // Ten enabled buttons once the version probe resolves (AdminMenu.tsx;
      // "Performance" is opt-in and off here): Update · Restart · Rebuild
      // state · Restart server · Fleet status · Push notifications · OpenCode
      // logs · Diagnostic log · Reset local storage · Force reload.
      expect(await coveredButtons(page, adminSel, { count: 10 }, "Server admin menu"), "admin buttons whose centre is covered").toEqual([]);

      // Actionable: "Reset local storage" swaps into its inline confirm —
      // client-side state only, nothing is sent or reset — and Cancel brings
      // the button back. No other admin entry is tapped: every one of them
      // acts on the server (rebuild, restart, reload) or opens a further
      // dialog.
      await actOn(page, true, admin.getByRole("button", { name: "Reset local storage", exact: true }));
      const confirm = admin.locator(".admin-confirm");
      await expect(confirm).toBeVisible();
      await insideViewport(page, confirm, "the reset confirm");
      await actOn(page, true, confirm.getByRole("button", { name: "Cancel", exact: true }));
      await expect(confirm).toHaveCount(0);
      await expect(admin.getByRole("button", { name: "Reset local storage", exact: true })).toBeVisible();

      // Escape closes exactly the admin menu; the page is where it was.
      await settle(page, 80); // the dismiss listener arms a timer tick after mount
      await page.keyboard.press("Escape");
      await expect(admin).toHaveCount(0);
      expect(page.url(), "Escape moved the page").toBe(url);
      await expect(trigger).toBeVisible();

      // Browser back closes it too — ONE surface per gesture. The admin menu
      // owns a real back token; the overflow's own token, released when the
      // item was tapped, is buried underneath it as an orphan entry. One back
      // must unwind that orphan silently, close just the admin menu, and
      // strand no ghost (a stranded one would make the NEXT back a no-op).
      await tapOverflowItem(page, "Server administration");
      await expect(admin).toBeVisible();
      await expect.poll(() => backToken(page)).toBeTruthy();
      await page.goBack();
      await expect(admin).toHaveCount(0);
      await expect.poll(() => backToken(page)).toBeNull();
      expect(page.url(), "history back left the page").toBe(url);
      await expect(trigger).toBeVisible();
    } finally {
      await context.close();
    }
  });

  // The two Project-processes cells share one setup: the fixture's DEFAULT
  // project (no `dir=`) is the repo-declared managed project
  // tools/fixtureserver seeds UNCONDITIONALLY, so the item is in the overflow
  // with no flag and no Go fixture change. Its trust state is shared lane
  // state (managed.spec.ts owns the gate flow), so the item is found by
  // prefix — "Project processes", or "Project processes — needs review" while
  // the config awaits trust — and only the panel's BUTTON POPULATION is
  // asserted (against that state, see `coveredButtons`), nothing else of its
  // content. Nothing here trusts, starts, stops or restarts anything.
  const PANEL_SEL = '[role="dialog"][aria-label="Project processes"]';
  async function openProcesses(page: Page) {
    const item = page.getByRole("dialog", { name: "Header actions" }).getByRole("button", { name: /^Project processes/ });
    await actOn(page, true, page.locator('header.main-head button[aria-label^="Header actions"]'));
    await expect(item, "the fixture did not serve a managed project at /").toHaveCount(1);
    await actOn(page, true, item);
    await expect(page.getByRole("dialog", { name: "Header actions" })).toHaveCount(0);
    await expect(page.locator(PANEL_SEL)).toBeVisible();
    await insideViewport(page, page.locator(PANEL_SEL), "Project processes panel");
    expect(await coveredButtons(page, PANEL_SEL, { processes: true }, "Project processes panel"), "panel buttons whose centre is covered").toEqual([]);
  }

  test("main-head budget: Header actions → Project processes opens the panel (390 touch)", async ({ browser }) => {
    const { context, page } = await boot(browser, cellById("demo-390-touch"), { defaultProject: true });
    const trigger = page.locator('header.main-head button[aria-label^="Header actions"]');
    try {
      const url = page.url();
      await openProcesses(page);
      await expect(trigger).toHaveAttribute("aria-expanded", "false");
      // Below 721 CSS px the panel is its pre-existing mobile posture: a
      // centered modal with no Escape route of its own (ManagedPanel's
      // !isDesktop() fallback — the overlay, "Not now" and browser back close
      // it), so the dismissal route asserted here is the back gesture: ONE
      // surface, no ghost.
      await expect.poll(() => backToken(page)).toBeTruthy();
      await page.goBack();
      await expect(page.locator(PANEL_SEL)).toHaveCount(0);
      await expect.poll(() => backToken(page)).toBeNull();
      expect(page.url(), "history back left the page").toBe(url);
      await expect(trigger).toBeVisible();
    } finally {
      await context.close();
    }
  });

  test("main-head budget: Header actions → Project processes opens the dropdown (760 touch)", async ({ browser }) => {
    // 721–800 CSS px: the compact header AND isDesktop(), so the panel is the
    // header-anchored dropdown — the posture that does answer Escape.
    const { context, page } = await boot(browser, { width: 760, ctx: "touch", prefs: BASE_PREFS }, { defaultProject: true });
    const trigger = page.locator('header.main-head button[aria-label^="Header actions"]');
    try {
      const url = page.url();
      await openProcesses(page);
      await expect(page.locator("header.main-head .admin-menu.managed-panel")).toBeVisible();
      await expect(trigger).toHaveAttribute("aria-expanded", "false");

      await settle(page, 80); // the dismiss listener arms a timer tick after mount
      await page.keyboard.press("Escape");
      await expect(page.locator(PANEL_SEL)).toHaveCount(0);
      expect(page.url(), "Escape moved the page").toBe(url);

      await openProcesses(page);
      await expect.poll(() => backToken(page)).toBeTruthy();
      await page.goBack();
      await expect(page.locator(PANEL_SEL)).toHaveCount(0);
      await expect.poll(() => backToken(page)).toBeNull();
      expect(page.url(), "history back left the page").toBe(url);
      await expect(trigger).toBeVisible();
    } finally {
      await context.close();
    }
  });
});
