import { expect, test, type Locator, type Page } from "@playwright/test";
import { projectUrl } from "./util";

// Assistant-run grouping (docs/ai/chat-activity-grouping.md) — the REAL-browser
// proof of the shared Activity toggle. This lane is interaction-touching: the
// unit tests (ChatViewAssistantRun.test.tsx) pin the DOM contract under jsdom,
// but jsdom has no layout — it cannot show that ONE control really collapses
// and expands the activity of BOTH rows of a run, or that the block reads as
// one Assistant block on a phone. Those outcomes are observed here, in
// Chromium driven by Playwright against the real SPA served by the fixtureserver
// over real SSE (trusted click / tap input through the real event model).
//
// The elapsed tail of a Step chip carries the app's own tooltip (`data-tip`,
// invariant ARG-15): only a real pointer can show that a hover on the tail
// reaches the app's delegated tooltip handler and the bubble appears — jsdom
// has no hover, and a touch context cannot show it. That proof is the real
// `hover()` in expectTailTipOnHover, in the default desktop context only.
//
// Fixture: pkg/fixtures/opencode.go session "rungrp" — ONE logical assistant
// turn that OpenCode split into TWO assistant rows:
//
//   aru1  user      "Find where the parser fails on nested comments…"
//   ara1  assistant  parentID aru1 — step-start, reasoning, task, step-finish
//   ara2  assistant  parentID aru1 — step-start, reasoning, compress, step-finish
//   aru2  user      "Thanks — what should I fix first?"
//   ara3  assistant  parentID aru2 — step-start, text, step-finish (single row)
//
// Before the grouping ara1 and ara2 rendered as TWO Assistant heads with TWO
// Activity groups and Step chips around them. Now: one head, one control.
//
// Stable hooks: CSS-module classes are hashed in the built SPA, so the spec
// uses data attributes (`[data-mid]`, `[data-run-pos]`, `[data-activity-head]`,
// `[data-activity]`, `[data-kind]`) and substring class matches
// (`[class*="activity-rows"]`). `.msg`, `.msg-role`, `.chat-content`,
// `.chat-scroll`, `.chat-nav-dot`, `.tool`, `.jump` are global legacy classes.
//
// Read-only w.r.t. the shared fixture backend: no prompts, no pins/labels; the
// disclosure state is page-local component state (a reload resets it).

// (RUN_ROWS itself is a selector LIST — never suffix it with a descendant
// selector: `a, b .x` would parse as `a` OR `b .x`.)
const RUN_ROWS = '.chat-content > .msg[data-mid="ara1"], .chat-content > .msg[data-mid="ara2"]';
const RUN_ROLES =
  '.chat-content > .msg[data-mid="ara1"] .msg-role, .chat-content > .msg[data-mid="ara2"] .msg-role';

async function openRunSession(page: Page) {
  await page.goto(projectUrl("/?session=rungrp"));
  await expect(page.locator(".chat-scroll")).toBeVisible({ timeout: 10000 });
  const a1 = page.locator('.chat-content > .msg[data-mid="ara1"]');
  const a2 = page.locator('.chat-content > .msg[data-mid="ara2"]');
  await expect(a1).toBeVisible();
  await expect(a2).toBeVisible();
  return { a1, a2, control: page.locator("[data-activity-head]") };
}

/** The rendered height of a group's disclosure rows (0 when collapsed — the
 *  grid track is 0fr and the rows wrapper clips). (The `-wrap` outer element
 *  shares the substring, hence the :not.) */
const rowsHeight = (group: Locator) =>
  group
    .locator('[class*="activity-rows"]:not([class*="activity-rows-wrap"])')
    .evaluate((el) => el.getBoundingClientRect().height);

/** A session's persisted read anchor (localStorage "vh.scroll.v2", envelope
 *  {v:1,data:{[sid]:msgId}}) — the same direct read read-position.spec.ts
 *  uses. undefined until the debounced flushReadCursor persisted one. */
function readAnchor(page: Page, sid: string): Promise<string | undefined> {
  return page.evaluate((id) => {
    try {
      const raw = localStorage.getItem("vh.scroll.v2");
      if (!raw) return undefined;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.v === 1 && parsed.data && typeof parsed.data === "object") {
        return (parsed.data as Record<string, string>)[id] ?? undefined;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }, sid);
}

/** Distance (px) between the scroll port's bottom edge and the content end —
 *  0 when the reader is at the latest. */
const tailGap = (page: Page) =>
  page.locator(".chat-scroll").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

/** Wait for the disclosure transition (grid-template-rows, .22s) to FINISH
 *  before a receipt screenshot: a capture taken right after the toggle shows a
 *  mid-animation frame (the rows wrapper is still growing). Settled = two
 *  equal consecutive height samples at the expected state. */
async function settleRows(group: Locator, open: boolean) {
  let prev = -1;
  for (let i = 0; i < 25; i++) {
    const h = await rowsHeight(group);
    if (h === prev && (open ? h > 20 : h === 0)) return;
    prev = h;
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`activity rows never settled (open=${open}, last height ${prev})`);
}

const stepChip = (row: Locator, kind: "step-start" | "step-finish") =>
  row.locator(`[data-kind="${kind}"]`);

/** A Step chip's label is fully READABLE: its content fits the label box (no
 *  clipping by the generic marker ellipsis — a real-browser-only failure the
 *  jsdom unit tests cannot see; found in the first run of this lane). */
async function expectChipReadable(chip: Locator) {
  await expect(chip).toBeVisible();
  const overflow = await chip
    .locator('[class*="part-marker-label"]')
    .evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow, "step chip label is clipped").toBeLessThanOrEqual(1);
}

/** One label column (docs/ai/chat-activity-grouping.md, ARG-16): inside an
 *  Activity group the Thinking label, the tool label and the Step labels all
 *  start at the same x. Real layout only — jsdom has none — and measured as
 *  viewport `left`, so it holds in the desktop and the 390px phone context
 *  alike. The Step labels are the boxless bookends: they are located by the
 *  same substring class match expectChipReadable uses. Tolerance 1px: glyph
 *  origins can round differently on fractional device pixels. */
async function expectOneLabelColumn(group: Locator) {
  const lefts = await group.evaluate((el) => {
    const left = (n: Element) => Math.round(n.getBoundingClientRect().left * 100) / 100;
    let thinking: number | null = null;
    let tool: number | null = null;
    for (const name of Array.from(el.querySelectorAll(".tool-head .tool-name"))) {
      const isThinking = name.closest(".tool-head")!.classList.contains("reasoning-head");
      if (isThinking && thinking === null) thinking = left(name);
      if (!isThinking && tool === null) tool = left(name);
    }
    const steps = Array.from(el.querySelectorAll('[data-kind^="step-"] [class*="part-marker-label"]')).map(left);
    return { thinking, tool, steps };
  });
  expect(lefts.thinking, "the group has a Thinking label").not.toBeNull();
  expect(lefts.tool, "the group has a tool label").not.toBeNull();
  expect(lefts.steps.length, "the group has Step labels").toBeGreaterThan(0);
  const all = [lefts.thinking!, lefts.tool!, ...lefts.steps];
  const spread = Math.max(...all) - Math.min(...all);
  const shown = `thinking ${lefts.thinking}, tool ${lefts.tool}, steps ${lefts.steps.join("/")}`;
  expect(spread, `labels share one column (${shown})`).toBeLessThanOrEqual(1);
}

/** The elapsed tail of a Step chip — the carrier's OWN span inside the label,
 *  the only wrapped part of a chip (ARG-15, operator decision D1: the visible
 *  text is unchanged and the scope word is the tail's TOOLTIP). The span
 *  carries no class by design, so it is located structurally: the label's
 *  only child element. A marker without a tail has no such span. */
const stepTail = (chip: Locator) => chip.locator('[class*="part-marker-label"] > span');

/** ARG-15 in a real browser — the STRUCTURE: the chip's visible text is
 *  exactly `text`, its one tail span shows `tail` and carries the tooltip on
 *  the app's own carrier (`data-tip` = `tip`), its native `title` is present
 *  and EMPTY (the parent-title block: without it the marker's own tooltip
 *  would show over the app's bubble when the tail is hovered), and the
 *  marker's own `title` is still the WHOLE label (INV-7). Whether a browser
 *  really suppresses its native tooltip is browser UI, not observable here. */
async function expectTailTooltip(chip: Locator, text: string, tail: string, tip: string) {
  await expect(chip).toHaveText(text);
  await expect(chip).toHaveAttribute("title", text);
  await expect(stepTail(chip)).toHaveCount(1);
  await expect(stepTail(chip)).toHaveText(tail);
  await expect(stepTail(chip)).toHaveAttribute("data-tip", tip);
  await expect(stepTail(chip)).toHaveAttribute("title", "");
}

/** The app's own tooltip bubble (web/src/components/Tooltip.tsx): ONE
 *  `.tooltip` element mounted at the app root, present in the DOM only while
 *  a tip is shown. The real selector the sibling specs use (tooltip.spec.ts,
 *  features2.spec.ts, zoom-placement.spec.ts) — no test hook. */
const tipBubble = (page: Page) => page.locator(".tooltip");

/** ARG-15's INTERACTION proof — DEFAULT DESKTOP CONTEXT ONLY. The unit tests
 *  and expectTailTooltip pin the attributes; only a real pointer can show
 *  that a hover on the elapsed tail actually reaches the app's delegated
 *  tooltip handler and the bubble appears. jsdom has no hover, and the
 *  390×844 touch context cannot show it either — the app's tooltip is
 *  hover-gated by `(hover: hover) and (pointer: fine)` (web/src/tooltip.ts) —
 *  so the mobile describe below carries no hover assertion. `locator.hover()`
 *  is a real trusted pointer move through the browser's event model; nothing
 *  is synthesized, and no test hook is involved.
 *
 *  The arm can legitimately come to nothing: the app's tooltip waits 450 ms
 *  before it shows, and any scroll during that window cancels the pending arm
 *  (Tooltip.tsx's document-level capture `scroll` listener) with nothing
 *  re-arming while the pointer rests. So re-arm the way a reader would — off
 *  to the tip-free composer, back onto the tail — at most four attempts, every
 *  attempt a real pointer move (the bounded re-hover this suite adopted in
 *  zoom-placement.spec.ts). A bubble that never appears is a FAILURE: the
 *  final assertions run after the loop, so no retry can turn it into a pass. */
async function expectTailTipOnHover(page: Page, chip: Locator, tip: string) {
  const tail = stepTail(chip);
  const bubble = tipBubble(page);
  let armed = false;
  for (let attempt = 0; attempt < 4 && !armed; attempt++) {
    await tail.hover();
    armed = await bubble.waitFor({ state: "visible", timeout: 1200 }).then(
      () => true,
      () => false,
    );
    if (!armed) {
      await page.getByPlaceholder(/Message/).hover();
      await page.waitForTimeout(120);
    }
  }
  await expect(bubble).toBeVisible({ timeout: 5000 });
  await expect(bubble).toHaveText(tip);
  // The bubble is anchored at THIS tail — the app centres it on the anchor,
  // 6 px below it, or flipped above when it would not fit (placeTooltip) — so
  // it is the hovered tail's tip, not another carrier's (every carrier of the
  // session says the same thing). Same centre tolerance as tooltip.spec.ts.
  const tailBox = await tail.boundingBox();
  const tipBox = await bubble.boundingBox();
  expect(tailBox, "the hovered tail is laid out").not.toBeNull();
  expect(tipBox, "the tooltip bubble is laid out").not.toBeNull();
  const tailCentre = tailBox!.x + tailBox!.width / 2;
  const tipCentre = tipBox!.x + tipBox!.width / 2;
  expect(Math.abs(tipCentre - tailCentre), "bubble centred on the hovered tail").toBeLessThanOrEqual(2);
  const gapBelow = tipBox!.y - (tailBox!.y + tailBox!.height);
  const gapAbove = tailBox!.y - (tipBox!.y + tipBox!.height);
  const gap = Math.min(Math.abs(gapBelow - 6), Math.abs(gapAbove - 6));
  expect(gap, "bubble sits 6 px off the tail (below it, or flipped above)").toBeLessThanOrEqual(2);
  // Pointer-out unmounts the bubble: it was the hover that showed it.
  await page.getByPlaceholder(/Message/).hover();
  await expect(bubble).toHaveCount(0);
}

async function expectOneBlock(page: Page) {
  const { a1, a2, control } = await openRunSession(page);
  // Every row keeps its own identity and stays a direct .chat-content child.
  await expect(page.locator(".chat-content > .msg[data-mid]")).toHaveCount(5);
  await expect(a1).toHaveAttribute("data-run-pos", "head");
  await expect(a2).toHaveAttribute("data-run-pos", "continuation");
  // ONE Assistant head: the continuation row drops only the redundant chrome.
  await expect(page.locator(RUN_ROLES)).toHaveCount(1);
  await expect(page.locator(RUN_ROLES)).toHaveText("Assistant");
  await expect(a1.locator(".msg-head")).toHaveCount(1);
  await expect(a2.locator(".msg-head")).toHaveCount(0);
  // ONE shared Activity control, hosted by the head row, expanded by default.
  await expect(control).toHaveCount(1);
  await expect(a1.locator("[data-activity-head]")).toHaveCount(1);
  await expect(control).toHaveAttribute("aria-expanded", "true");
  await expect(a2.locator("[data-activity-head]")).toHaveCount(0);
  // Both rows keep their own group; neither renders a second control.
  await expect(a1.locator("[data-activity]")).toHaveCount(1);
  await expect(a2.locator("[data-activity]")).toHaveCount(1);
  return { a1, a2, control };
}

test("one Assistant block with ONE shared control for the two same-parentID rows", async ({ page }, testInfo) => {
  const { a1, a2, control } = await expectOneBlock(page);
  // The control's badge counts activity rows across the WHOLE run
  // (2 thinking + 2 tools); the Step chips are bookkeeping markers.
  await expect(control).toHaveText("Activity4");
  // Step chips: explicit token buckets + the ROW elapsed — visible `elapsed X`
  // (ONE wording for every row shape), never a sum/total — and fully readable
  // (no ellipsis hiding the trailing buckets). The scope word is the tail's
  // TOOLTIP on the app's own carrier (`data-tip`), never the text (ARG-15,
  // operator decision D1).
  await expect(stepChip(a1, "step-start")).toHaveText("Step 1");
  // The non-carrier (the row's step-start) has no tail span.
  await expect(stepTail(stepChip(a1, "step-start"))).toHaveCount(0);
  await expectTailTooltip(
    stepChip(a1, "step-finish"),
    "Step 1 · in 1.2k · out 340 · reasoning 56 · cache read 900k · cache write 48k · elapsed 5s",
    "elapsed 5s",
    "message elapsed",
  );
  await expectChipReadable(stepChip(a1, "step-finish"));
  await expect(stepChip(a2, "step-start")).toHaveText("Step 2");
  await expectTailTooltip(
    stepChip(a2, "step-finish"),
    "Step 2 · in 900 · out 120 · cache read 1.0k · elapsed 1s",
    "elapsed 1s",
    "message elapsed",
  );
  await expectChipReadable(stepChip(a2, "step-finish"));
  // One label column (ARG-16): Thinking, the tool and the Step labels of EACH
  // row's activity group start at the same x — real layout, which jsdom has
  // none of.
  await expectOneLabelColumn(a1.locator("[data-activity]"));
  await expectOneLabelColumn(a2.locator("[data-activity]"));
  const runText = (await page.locator(RUN_ROWS).allTextContents()).join(" ");
  for (const banned of ["951,260", "949,630", "3,040", "2,020"]) expect(runText).not.toContain(banned);
  // The header token basis is untouched and NOT unified with the chip's.
  await expect(a1.locator(".msg-cost")).toHaveText("$0.0121 · 1.6k tok");
  // The single-row answer keeps the pre-grouping inline shape: chips around
  // the prose, its own head, elapsed once.
  const a3 = page.locator('.chat-content > .msg[data-mid="ara3"]');
  await expect(a3).toHaveAttribute("data-run-pos", "head");
  await expect(a3.locator(".msg-role")).toHaveText("Assistant");
  await expect(a3.locator("[data-activity]")).toHaveCount(0);
  await expectTailTooltip(
    stepChip(a3, "step-finish"),
    "Step 1 · in 2.1k · out 64 · reasoning 12 · cache write 8.2k · elapsed 1s",
    "elapsed 1s",
    "message elapsed",
  );
  await expectChipReadable(stepChip(a3, "step-finish"));
  // Both rows' activity is laid out under the single control.
  const openH1 = await rowsHeight(a1.locator("[data-activity]"));
  const openH2 = await rowsHeight(a2.locator("[data-activity]"));
  expect(openH1).toBeGreaterThan(20);
  expect(openH2).toBeGreaterThan(20);
  await a1.scrollIntoViewIfNeeded();
  await settleRows(a1.locator("[data-activity]"), true);
  await settleRows(a2.locator("[data-activity]"), true);
  await page.screenshot({ path: testInfo.outputPath("run-expanded.png"), fullPage: false });
  // ARG-15's interaction proof, last so the pointer leaves the earlier
  // assertions and receipt frames untouched: a real pointer resting on the
  // elapsed tail shows the app's own tooltip (default desktop context — the
  // mobile describe has no hover assertion; see expectTailTipOnHover).
  await expectTailTipOnHover(page, stepChip(a1, "step-finish"), "message elapsed");
});

test("the single control collapses and expands BOTH rows' activity (real click)", async ({ page }, testInfo) => {
  const { a1, a2, control } = await expectOneBlock(page);
  const g1 = a1.locator("[data-activity]");
  const g2 = a2.locator("[data-activity]");
  const openTotal = (await rowsHeight(g1)) + (await rowsHeight(g2));
  expect(openTotal).toBeGreaterThan(60);
  // Bring the whole run block (head + continuation) into the viewport so the
  // screenshots below show the user-visible outcome in full (settled layout).
  await a1.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport();
  await settleRows(g1, true);
  await settleRows(g2, true);
  await page.screenshot({ path: testInfo.outputPath("run-expanded.png"), fullPage: false });

  // ---- Real click on the shared control.
  await control.click();
  await expect(control).toHaveAttribute("aria-expanded", "false");
  // Outcome (layout, not a class): BOTH rows' activity lists collapse to 0
  // height under the one control — including the continuation row's.
  await expect.poll(() => rowsHeight(g1)).toBe(0);
  await expect.poll(() => rowsHeight(g2)).toBe(0);
  // The one control stays put and the block keeps ONE head + both rows.
  await expect(control).toBeVisible();
  await expect(page.locator("[data-activity-head]")).toHaveCount(1);
  await expect(page.locator(RUN_ROLES)).toHaveCount(1);
  await expect(a2).toHaveAttribute("data-run-pos", "continuation");
  const collapsedBlock = (await a1.boundingBox())!.height + (await a2.boundingBox())!.height;
  expect(collapsedBlock).toBeLessThan(openTotal / 2);
  await settleRows(g1, false);
  await settleRows(g2, false);
  await page.screenshot({ path: testInfo.outputPath("run-collapsed.png"), fullPage: false });

  // ---- Real click again: BOTH rows' activity expands under the same control.
  await control.click();
  await expect(control).toHaveAttribute("aria-expanded", "true");
  await expect.poll(() => rowsHeight(g1)).toBeGreaterThan(20);
  await expect.poll(() => rowsHeight(g2)).toBeGreaterThan(20);
  await settleRows(g1, true);
  await settleRows(g2, true);
  await page.screenshot({ path: testInfo.outputPath("run-reexpanded.png"), fullPage: false });
});

test.describe("overflowing viewport (1280×560)", () => {
  test.use({ viewport: { width: 1280, height: 560 } });

  test("read position: a real scroll-up persists an ORIGINAL message id; ↓ Latest lands back at the tail with the run toggled", async ({ page }) => {
    const { a1, a2, control } = await expectOneBlock(page);
    const g1 = a1.locator("[data-activity]");
    const g2 = a2.locator("[data-activity]");
    // The transcript overflows this scroll port: the reader starts at the
    // latest, with no "↓ Latest" affordance.
    await expect.poll(() => tailGap(page)).toBeLessThan(2);
    await expect(page.locator(".jump")).toHaveCount(0);
    // A real wheel scroll-up (reader intent) parks the reader on the run.
    const port = (await page.locator(".chat-scroll").boundingBox())!;
    await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
    await page.mouse.wheel(0, -400);
    await expect(page.locator(".jump")).toHaveCount(1);
    // The debounced read cursor persists a REAL message id of this transcript
    // — the run introduced no synthetic wrapper id, and its rows kept theirs.
    await expect.poll(() => readAnchor(page, "rungrp"), { timeout: 6000 }).toMatch(/^(aru1|ara1|ara2|aru2|ara3)$/);
    // The control is in view where the reader parked: a real click toggles
    // the run (no auto-scroll needed — the click is a pure layout change).
    await expect(control).toBeInViewport();
    await control.click();
    await expect(control).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rowsHeight(g1)).toBe(0);
    await expect.poll(() => rowsHeight(g2)).toBe(0);
    // "↓ Latest" still lands at the tail with the collapsed run in place.
    if (await page.locator(".jump").count()) {
      await page.locator(".jump").click();
    }
    await expect(page.locator(".jump")).toHaveCount(0);
    await expect.poll(() => tailGap(page)).toBeLessThan(2);
    await expect(page.locator("[data-activity-head]")).toHaveCount(1);
    await expect(control).toHaveAttribute("aria-expanded", "false");
  });
});

test("navigation keeps per-turn semantics: one dot per USER turn, a jump lands on the turn's own row", async ({ page }) => {
  await expectOneBlock(page);
  // Desktop viewport + two user turns → the turn navigator renders. The
  // two-row assistant run is ONE turn: exactly two dots, labelled by the user
  // prompts (original message ids / user-turn semantics unchanged).
  const dots = page.locator(".chat-nav-dot");
  await expect(dots).toHaveCount(2);
  await expect(dots.nth(0)).toHaveAttribute("aria-label", /nested comments/);
  await expect(dots.nth(1)).toHaveAttribute("aria-label", /what should I fix first/);
  // A dot jumps to the turn's USER row (original id) via a SMOOTH scroll —
  // wait for the animation to land before reading geometry.
  await dots.nth(0).click();
  const rowOffset = (id: string) =>
    page.evaluate((mid) => {
      const top = document.querySelector(".chat-scroll")!.getBoundingClientRect().top;
      const el = document.querySelector(`.chat-content > .msg[data-mid="${mid}"]`);
      return el ? el.getBoundingClientRect().top - top : NaN;
    }, id);
  await expect.poll(() => rowOffset("aru1")).toBeGreaterThanOrEqual(-1);
  // The whole run block — head + continuation — sits right below the user
  // row, inside the scroll viewport.
  const geo = await page.evaluate((ids: string[]) => {
    const s = document.querySelector(".chat-scroll")!.getBoundingClientRect();
    const rows = ids.map((id) => {
      const el = document.querySelector(`.chat-content > .msg[data-mid="${id}"]`);
      return { id, rect: el ? el.getBoundingClientRect().toJSON() : null };
    });
    return { scroller: { top: s.top, bottom: s.bottom }, rows };
  }, ["aru1", "ara1", "ara2"]);
  for (const { id, rect } of geo.rows) {
    expect(rect, `${id} must be laid out`).not.toBeNull();
    expect(rect!.top, `${id} top inside the scroll port`).toBeGreaterThanOrEqual(geo.scroller.top - 1);
    expect(rect!.bottom, `${id} bottom inside the scroll port`).toBeLessThanOrEqual(geo.scroller.bottom + 1);
  }
  // The user row is directly followed by the run's head, then the continuation.
  expect(geo.rows[1].rect!.top).toBeGreaterThanOrEqual(geo.rows[0].rect!.bottom - 1);
  expect(geo.rows[2].rect!.top).toBeGreaterThanOrEqual(geo.rows[1].rect!.bottom - 1);
  // The run's rows still carry their ORIGINAL ids after navigation: each row
  // remains its own read-position / jump target (no synthetic wrapper).
  await expect(page.locator(RUN_ROLES)).toHaveCount(1);
});

test.describe("short turn at the tail (1280×900 — everything fits)", () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test("toggling the shared control in view never raises the ↓ Latest affordance", async ({ page }) => {
    const { control, a1, a2 } = await expectOneBlock(page);
    const g1 = a1.locator("[data-activity]");
    const g2 = a2.locator("[data-activity]");
    // The whole transcript fits: the control is in view while the reader is
    // at latest, so the click is a pure app-driven layout change.
    await expect(control).toBeInViewport();
    await expect.poll(() => tailGap(page)).toBeLessThan(2);
    for (const want of ["false", "true"]) {
      await control.click();
      await expect(control).toHaveAttribute("aria-expanded", want);
    }
    await expect.poll(() => rowsHeight(g1)).toBeGreaterThan(20);
    await expect.poll(() => rowsHeight(g2)).toBeGreaterThan(20);
    // Not misread as a scroll-away: no "↓ Latest" button, still at latest.
    await expect(page.locator(".jump")).toHaveCount(0);
    await expect.poll(() => tailGap(page)).toBeLessThan(2);
  });
});

test.describe("mobile layout (390×844, touch)", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  test("the run reads as one block and the shared control is tappable", async ({ page }, testInfo) => {
    const { a1, a2, control } = await expectOneBlock(page);
    // The block fits the phone width: the control and both rows stay inside
    // the viewport's content box (no horizontal overflow).
    const viewportWidth = page.viewportSize()!.width;
    for (const loc of [control, a1, a2]) {
      const box = (await loc.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewportWidth + 1);
    }
    // Per-message actions stay reachable on touch (always visible — the
    // hover-only hiding applies to fine pointers): each row has its own.
    for (const row of [a1, a2]) {
      const actions = row.locator(".msg-actions");
      await expect(actions).toHaveCount(1);
      await expect(actions).toBeVisible();
      await expect(actions).toHaveCSS("opacity", "1");
      await expect(row.locator("button.msg-copy")).toHaveCount(1);
    }
    // One label column at 390 px too (ARG-16) — before the real tap below.
    await expectOneLabelColumn(a1.locator("[data-activity]"));
    await expectOneLabelColumn(a2.locator("[data-activity]"));
    // Real tap on the shared control: both rows' activity collapses.
    const g1 = a1.locator("[data-activity]");
    const g2 = a2.locator("[data-activity]");
    await settleRows(g1, true);
    await settleRows(g2, true);
    await page.screenshot({ path: testInfo.outputPath("run-mobile-expanded.png"), fullPage: false });
    await control.tap();
    await expect(control).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => rowsHeight(g1)).toBe(0);
    await expect.poll(() => rowsHeight(g2)).toBe(0);
    await settleRows(g1, false);
    await settleRows(g2, false);
    await page.screenshot({ path: testInfo.outputPath("run-mobile-collapsed.png"), fullPage: false });
    await control.tap();
    await expect(control).toHaveAttribute("aria-expanded", "true");
    await expect.poll(() => rowsHeight(g1)).toBeGreaterThan(20);
    await expect.poll(() => rowsHeight(g2)).toBeGreaterThan(20);
    await settleRows(g1, true);
    await settleRows(g2, true);
    await page.screenshot({ path: testInfo.outputPath("run-mobile-reexpanded.png"), fullPage: false });
  });
});
