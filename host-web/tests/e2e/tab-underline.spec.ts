import { test, expect, type Page } from "@playwright/test";
import * as H from "./util";

/**
 * FOCUS-CUE PLACEMENT — single-grid-pane workspace vs multi-pane workspace.
 *
 * The host shell places its one glanceable focus cue by pane count (store
 * SINGLE-GRID-PANE, published by HostController as `gridPaneCount() === 1` —
 * trayed/floating panes do not count, a tabbed/stacked group counts as ONE):
 *
 *   - exactly ONE pane on the grid → NO pane-level accent band; the ACTIVE
 *     workspace tab carries a 2px accent underline flush on the tab strip's
 *     bottom border (Tabstrip.module.css `.tabSingle::after`). The
 *     tab↔content divider is then the strip's 1px border + a tab-wide underline.
 *   - ≥2 panes on the grid → the ACTIVE pane carries its 2px accent top band
 *     (pane.css `.pane.is-active::before`); NO tab underline (two cues at once
 *     read as a double signal).
 *
 * Every assertion here reads the VISIBLE outcome — computed `::before` /
 * `::after` styles and geometry — not just the class or the store flag. The
 * layout ops are driven through the DEV bridge (the same HostOps the layout
 * overlay calls); the workspace-tab switch and the tray restore go through
 * REAL clicks (production wiring). Serial like the rest of lane 7
 * (host-web playwright.config.ts: workers:1); each test starts from the seeded
 * multi-pane host (loadHost).
 */

type Cue = {
  /** data-single-grid-pane on the ACTIVE workspace's dockview root. */
  single: string | null;
  /** `.pane.is-active` elements inside the active workspace's root. */
  activePanes: number;
  /** Computed ::before (accent top band) of the active pane. */
  bandDisplay: string | null;
  bandHeight: string | null;
  /** Computed ::after (underline) of the active workspace tab. */
  underline: { content: string; height: string; top: string; background: string } | null;
  /** Workspace ids whose tab currently paints an underline. */
  underlinedTabs: (string | null)[];
};

/** Read the visible focus cue of the ACTIVE workspace (see type Cue). */
async function readCue(page: Page): Promise<Cue> {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('[data-active="1"] .dockview-root');
    const pane = root?.querySelector<HTMLElement>(".pane.is-active") ?? null;
    const band = pane ? window.getComputedStyle(pane, "::before") : null;
    const tabs = Array.from(document.querySelectorAll<HTMLElement>('[data-testid="ws-tab"]'));
    const activeTab =
      document.querySelector<HTMLElement>('[data-testid="ws-tab"][aria-selected="true"]') ?? null;
    const after = activeTab ? window.getComputedStyle(activeTab, "::after") : null;
    return {
      single: root?.getAttribute("data-single-grid-pane") ?? null,
      activePanes: root ? root.querySelectorAll(".pane.is-active").length : -1,
      bandDisplay: band?.display ?? null,
      bandHeight: band?.height ?? null,
      underline: after
        ? { content: after.content, height: after.height, top: after.top, background: after.backgroundColor }
        : null,
      underlinedTabs: tabs
        .filter((t) => window.getComputedStyle(t, "::after").content !== "none")
        .map((t) => t.getAttribute("data-workspace")),
    };
  });
}

/** `data-single-grid-pane` of a SPECIFIC workspace's root (hidden ones included). */
async function rootFlag(page: Page, wsId: string): Promise<string | null> {
  return page.evaluate(
    (id) =>
      document
        .querySelector(`[data-workspace="${id}"] .dockview-root`)
        ?.getAttribute("data-single-grid-pane") ?? null,
    wsId,
  );
}

function expectSingleCue(cue: Cue, wsId: string, label: string): void {
  expect(cue.single, `${label}: root flags single grid pane`).toBe("1");
  expect(cue.activePanes, `${label}: exactly one active pane`).toBe(1);
  expect(cue.bandDisplay, `${label}: pane-level band hidden`).toBe("none");
  expect(cue.underline?.content, `${label}: active tab paints an underline`).not.toBe("none");
  expect(cue.underline?.height, `${label}: 2px underline`).toBe("2px");
  // Resolved `calc(100% + 3.5px)`: the tab's 24px padding box + 3.5px.
  expect(cue.underline?.top, `${label}: underline offset from the tab's padding box`).toBe("27.5px");
  expect(cue.underline?.background, `${label}: underline painted`).not.toBe("rgba(0, 0, 0, 0)");
  expect(cue.underlinedTabs, `${label}: only the active workspace's tab is underlined`).toEqual([wsId]);
}

/** `data-pane-id` of the `.pane.is-active` inside the active workspace's root. */
async function activePaneId(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-active="1"] .dockview-root .pane.is-active')?.dataset
        .paneId ?? null,
  );
}

/** Computed `::before` (accent top band) of a SPECIFIC pane: `content` (a box is
 *  generated only for `.pane.is-active`) and `display` (the single-grid-pane
 *  hide rule sets `none` on an ACTIVE pane's band). */
async function bandOf(page: Page, paneId: string): Promise<{ content: string; display: string }> {
  return page.locator(`.pane[data-pane-id="${paneId}"]`).evaluate((el) => {
    const s = window.getComputedStyle(el, "::before");
    return { content: s.content, display: s.display };
  });
}

function expectMultiCue(cue: Cue, label: string): void {
  expect(cue.single, `${label}: root flags multi grid panes`).toBe("0");
  expect(cue.activePanes, `${label}: exactly one active pane`).toBe(1);
  expect(cue.bandDisplay, `${label}: active pane shows its band`).toBe("block");
  expect(cue.bandHeight, `${label}: 2px band`).toBe("2px");
  expect(cue.underline?.content, `${label}: no tab underline`).toBe("none");
  expect(cue.underlinedTabs, `${label}: no tab is underlined`).toEqual([]);
}

/** Leave exactly `keep` on the grid: focus it, close every other pane. */
async function closeOthers(page: Page, ids: string[], keep: string): Promise<void> {
  await H.focusPane(page, keep);
  for (const id of ids) {
    if (id !== keep) await H.closePane(page, id);
  }
  await expect.poll(async () => H.gridPaneCount(page)).toBe(1);
  await H.waitForLayoutSettled(page);
}

test.beforeEach(async ({ page }) => {
  await H.loadHost(page);
});

test("single → underline + no band; split → band + no underline; close → underline restored", async ({ page }) => {
  const ids = await H.panes(page);
  const ws = await H.activeWorkspace(page);
  expect(ws, "active workspace").not.toBeNull();
  const keep = ids[0];

  // Seeded host is multi-pane: the per-pane band is the cue.
  await H.focusPane(page, keep);
  expectMultiCue(await readCue(page), "seeded multi-pane");

  await closeOthers(page, ids, keep);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  expectSingleCue(await readCue(page), ws!, "after closing down to one pane");

  // The underline geometry: 2px sitting flush on the strip's bottom border.
  // (26px tab flex-centred in the 35px strip content → padding-box bottom
  // 29.5; + 3.5 → rows 33–34; the strip border is row 35.)
  const geo = await page.evaluate(() => {
    const tab = document.querySelector<HTMLElement>('[data-testid="ws-tab"][aria-selected="true"]')!;
    const strip = tab.closest('[data-testid="ws-tabs"]')!.parentElement!;
    const t = tab.getBoundingClientRect();
    const s = strip.getBoundingClientRect();
    const border = parseFloat(window.getComputedStyle(strip).borderBottomWidth);
    return { underlineTop: t.top + tab.clientTop + tab.clientHeight + 3.5, borderRowTop: s.bottom - border };
  });
  expect(Math.abs(geo.underlineTop - (geo.borderRowTop - 2)), "underline flush on the border").toBeLessThan(0.01);

  // Split (production HostOps path the layout overlay uses) → multi-pane cue.
  const added = await H.split(page, keep, "right");
  expect(added, "split created a pane").not.toBeNull();
  await expect.poll(async () => (await readCue(page)).single).toBe("0");
  await H.waitForLayoutSettled(page);
  expectMultiCue(await readCue(page), "after split");

  // Back to single: the band hides and the underline returns.
  await H.closePane(page, added!);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  await H.waitForLayoutSettled(page);
  expectSingleCue(await readCue(page), ws!, "after closing the split pane");
});

test("per-workspace state: a new single-pane workspace gets its own underline; a REAL tab click switches cues without reloading", async ({ page }) => {
  const ids = await H.panes(page);
  const ws1 = await H.activeWorkspace(page);
  const keep = ids[0];
  await closeOthers(page, ids, keep);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  const before = await H.waitForReady(page, keep);

  // A second workspace starts EMPTY (not single: no pane), then gets one pane.
  const ws2 = await H.addWorkspace(page, "Second");
  expect(ws2, "workspace added").not.toBeNull();
  await expect.poll(async () => H.activeWorkspace(page)).toBe(ws2);
  expect(await rootFlag(page, ws2!), "empty workspace is not single").toBe("0");
  expect((await readCue(page)).underlinedTabs, "no underline while empty").toEqual([]);

  const p2 = await H.addServer(page, H.serverUrl("ws2-server"), "ws2");
  expect(p2, "pane added to the new workspace").not.toBeNull();
  await H.waitForReady(page, p2!);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  expectSingleCue(await readCue(page), ws2!, "new single-pane workspace");
  // The hidden workspace keeps its own state and its tab carries no cue.
  expect(await rootFlag(page, ws1!), "hidden workspace keeps its flag").toBe("1");

  // REAL workspace-tab click (production store.setActiveWorkspace).
  await page.locator(`[data-testid="ws-tab"][data-workspace="${ws1}"]`).click();
  await expect.poll(async () => H.activeWorkspace(page)).toBe(ws1);
  await H.waitForLayoutSettled(page);
  expectSingleCue(await readCue(page), ws1!, "after the real tab click");
  expect(await rootFlag(page, ws2!), "other workspace still flagged single").toBe("1");
  // Survival: the switch was CSS-only (no iframe reload ⇒ no flicker).
  await H.assertSurvived(page, keep, before, "ws1 pane across the tab switch");
});

test("tray: one grid pane + trayed panes is still single; a REAL tray-chip click restores to multi", async ({ page }) => {
  const ids = await H.panes(page);
  const ws = await H.activeWorkspace(page);
  const keep = ids[0];
  await H.focusPane(page, keep);
  for (const id of ids) {
    if (id !== keep) await H.collapse(page, id);
  }
  await expect.poll(async () => H.gridPaneCount(page)).toBe(1);
  await expect.poll(async () => (await H.trayIds(page)).length).toBe(ids.length - 1);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  await H.waitForLayoutSettled(page);

  // Collapsing the neighbours can leave focus on a TRAYED pane — re-focus the
  // grid pane so the cue is read on the GRID pane, and prove which pane is read.
  await H.focusPane(page, keep);
  expect(await activePaneId(page), "grid pane is the active pane").toBe(keep);
  expectSingleCue(await readCue(page), ws!, "one grid pane + tray");

  // Deliberate (store SINGLE-GRID-PANE / pane.css): the hide rule is
  // workspace-scoped, so an ACTIVE TRAYED pane has NO band either — the
  // floating window's own chrome is its cue — and the tab underline stays.
  const activeTrayed = (await H.trayIds(page))[0];
  await H.focusPane(page, activeTrayed);
  expect(await activePaneId(page), "trayed pane is the active pane").toBe(activeTrayed);
  const trayedBand = await bandOf(page, activeTrayed);
  expect(trayedBand.content, "active trayed pane: band box is generated").not.toBe("none");
  expect(trayedBand.display, "active trayed pane: band hidden").toBe("none");
  // The grid pane is inactive now: no band box at all (not `.is-active`).
  expect((await bandOf(page, keep)).content, "inactive grid pane: no band").toBe("none");
  expectSingleCue(await readCue(page), ws!, "active trayed pane in a single-grid-pane workspace");

  // REAL tray-chip click (production hostOps().restore) → two grid panes.
  const trayed = (await H.trayIds(page))[0];
  await page.locator(`[data-testid="tray-chip"][data-pane="${trayed}"]`).click();
  await expect.poll(async () => H.gridPaneCount(page)).toBe(2);
  await expect.poll(async () => (await readCue(page)).single).toBe("0");
  await H.waitForLayoutSettled(page);
  expectMultiCue(await readCue(page), "after the real tray restore");
});

test("tabbed group: two panels in ONE group count as one → single cue; breaking the group out → multi cue", async ({ page }) => {
  const ids = await H.panes(page);
  const ws = await H.activeWorkspace(page);
  const a = ids[0];
  const b = ids[1];
  await closeOthers(page, ids, a);
  // Re-add a second grid pane (closeOthers leaves one).
  const c = await H.split(page, a, "right");
  expect(c, "second pane").not.toBeNull();
  await H.waitForLayoutSettled(page);
  await expect.poll(async () => (await readCue(page)).single).toBe("0");
  expectMultiCue(await readCue(page), "two grid panes");

  // Test-only arrangement (no shell op creates a tabbed group): dock c into
  // a's group. The native Dockview strip now shows the active panel.
  await H.dockAsTab(page, c!, a);
  await expect.poll(async () => H.sameGroup(page, a, c!)).toBe(true);
  await expect.poll(async () => H.gridPaneCount(page)).toBe(1);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  await H.waitForLayoutSettled(page);
  expectSingleCue(await readCue(page), ws!, "tabbed group counts as one");

  // Production setLayoutMode (the layout overlay's op) breaks the group out.
  await H.setLayoutModeBridge(page, a, "split-h");
  await expect.poll(async () => H.gridPaneCount(page)).toBe(2);
  await expect.poll(async () => (await readCue(page)).single).toBe("0");
  await H.waitForLayoutSettled(page);
  expectMultiCue(await readCue(page), "after split-h broke the group out");
});

test("maximize keeps the cue state in both single and multi layouts", async ({ page }) => {
  const ids = await H.panes(page);
  const ws = await H.activeWorkspace(page);
  const keep = ids[0];
  await closeOthers(page, ids, keep);
  await expect.poll(async () => (await readCue(page)).single).toBe("1");
  await H.maximize(page, keep);
  await expect.poll(async () => H.isMaximized(page)).toBe(true);
  await H.waitForLayoutSettled(page);
  expectSingleCue(await readCue(page), ws!, "single, maximized");
  await H.exitMaximized(page);
  await expect.poll(async () => H.isMaximized(page)).toBe(false);
  await H.waitForLayoutSettled(page);
  expectSingleCue(await readCue(page), ws!, "single, after exit-maximized");

  const added = await H.split(page, keep, "right");
  expect(added, "split created a pane").not.toBeNull();
  await expect.poll(async () => (await readCue(page)).single).toBe("0");
  await H.waitForLayoutSettled(page);
  await H.maximize(page, keep);
  await expect.poll(async () => H.isMaximized(page)).toBe(true);
  await H.waitForLayoutSettled(page);
  expectMultiCue(await readCue(page), "multi, maximized");
  await H.exitMaximized(page);
  await expect.poll(async () => H.isMaximized(page)).toBe(false);
  await H.waitForLayoutSettled(page);
  expectMultiCue(await readCue(page), "multi, after exit-maximized");
});

test.describe("phone width (390×844)", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("single-pane underline is painted at phone width", async ({ page }) => {
    const ids = await H.panes(page);
    const ws = await H.activeWorkspace(page);
    await closeOthers(page, ids, ids[0]);
    await expect.poll(async () => (await readCue(page)).single).toBe("1");
    expectSingleCue(await readCue(page), ws!, "phone, single");
  });
});
