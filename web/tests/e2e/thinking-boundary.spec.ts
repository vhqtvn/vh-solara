import { expect, test, type Locator, type Page } from "@playwright/test";
import { projectUrl } from "./util";

// Thinking block boundary (docs/ai/chat-activity-grouping.md, "Presentation —
// Thinking block boundary") — the REAL-browser assertion for the outline of a
// reasoning ("Thinking") block, and for its bounded body: a block longer than
// the page's bound is clipped by the body's own viewport, and real wheel
// input still reaches the end of it.
//
// Browser-only obligation (docs/ai/test-runtime-budget.md §1): the outline is
// computed style and box geometry — a ::after pseudo-element's content,
// position and offsets, the body's per-side border styles, and the header's
// height and label position compared across toggle states. jsdom has no
// layout and computes no pseudo-element, so none of that exists below this
// seam; nor does it have a scrollport (no layout: scrollHeight and
// clientHeight are both 0, and a wheel event moves nothing), which is what
// the body's bound scenarios measure. The state change is a REAL click on the
// header and the scroll is REAL wheel input over the body (trusted input
// through the browser's event model), never a handler call or a scrollTop
// write.
//
// No font-dependent absolute value and no colour literal appears below: local
// and CI font sets differ, so every font-dependent number — a height, where a
// text run sits, how far a wheel has left to go — is compared only with
// ITSELF (collapsed vs open, before vs after a notch) or with the page's own
// bound (the body's computed max-height), and every colour with the token
// resolved on the page. What is pinned is font-independent — the cap's 1px
// thickness and its 20px inline start (the header's padding, the body's
// margin) — in the three toggle states:
//
//   collapsed    — no cap rule is generated (::after content `none`) and the
//                  wrapper is exactly the header: nothing of the body shows
//   open         — the cap ::after: content "", absolute, 1px tall, starting
//                  at the body's 20px inline edge, ending flush with the
//                  header's right edge and flush on its bottom edge (left
//                  20px, right 0, bottom 0), painted with --border; the
//                  header is its containing block (computed position:
//                  relative while open); the body: no top border, dashed
//                  sides, solid base — 1px wide, painted with --border; the
//                  cap lands on the body's edges; the header box and the
//                  "Thinking" label are IDENTICAL to the collapsed state
//   re-collapsed — the wrapper is the header again (the body stays mounted
//                  behind Part.tsx's `revealed` latch; the 0fr clip hides it,
//                  borders included)
//
// The body's bound — the ADOPTED design (docs/ai/chat-activity-grouping.md,
// "Presentation — Thinking block boundary"): a block's content is clipped by
// the body's own viewport at the page's max-height — natively, a partial last
// line included; there is no fade, no mask and no clean-line guarantee. What
// that must still give a reader (two scenarios, same session):
//
//   fits       — a block shorter than the bound keeps its content height (it
//                is not stretched to the bound), nothing overflows its
//                viewport, and it gets the same outline
//   overflows  — a block longer than the bound is exactly as tall as the
//                bound, its content does overflow, and real wheel input
//                reaches the end of it: the block's last words come into
//                view, leave it one notch up, and come back
//
// Fixture: pkg/fixtures/opencode.go session "demo". The outline scenarios use
// message m6 — the tail turn's reasoning part p10 (a long, settled thinking).
// Its Activity group is open by default (one disclosure state per turn); the
// block itself is COLLAPSED by default, because only the tail PART opens by
// default and the running shell p11 is the tail part. The block is scoped by
// [data-mid], not a positional `.last()`: on a slow first boot the transcript
// hydrates progressively, and a `.last()` resolved mid-arrival points at an
// earlier turn's block. The overflow scenario is the same block; the fits
// scenario is message m2's reasoning part p2r (one sentence). Both blocks are
// mounted at boot, and both sit in a turn whose Activity group is open by
// default. The transcript opens at the TAIL, so m2 is above the chat
// viewport: the fits scenario first brings its header into view with
// Playwright's own `scrollIntoViewIfNeeded` (the actionability scroll its
// click would make anyway — never user wheel input).
//
// Stable hooks: `.reasoning-body`, `.tool-head.reasoning-head`, `.tool-name`
// and `.chat-content` are global classes; the wrapper is the header's parent
// (its scoped class is hashed) and carries the shared `.open` modifier.
//
// Read-only w.r.t. the shared fixture backend: no prompts, no pins/labels.
// Theme, the block's open state and the scroll positions are page-local (an
// init script on this test's fresh context; in-memory stores), so there is
// nothing to restore.
//
// Runtime budget (docs/ai/test-runtime-budget.md §2): ~7 s in Chromium
// (measured 6.8–7.6 s) and ~10 s on the narrow `firefox-thinking-boundary`
// project (measured 10.1–10.8 s) — six tests, each a full app boot plus the
// app's own ~0.2 s disclosure transition (the clip animates open; the track
// is awaited, never slept for). The overflow scenario adds its real wheel
// notches and is the slowest test (~1.9 s Chromium / up to ~2.8 s Firefox);
// no test exceeds ~3 s. The product-level source is the app boot and that
// transition per test, not padding. What the ranges measure: the min–max of
// seven targeted standard-config runs per engine on 2026-12-09 (Playwright
// 1.65.0, Chromium 158 / Firefox headless, one worker). The per-run figures,
// including any later re-run, are recorded in
// docs/ai/chat-activity-grouping.md (ARG-18).

type Theme = "dark" | "light";
const THEMES: readonly Theme[] = ["dark", "light"];

const HEAD = '.chat-content > .msg[data-mid="m6"] button.tool-head.reasoning-head';
/** Message m2's reasoning part p2r — the block that fits (head comment). */
const HEAD_SHORT = '.chat-content > .msg[data-mid="m2"] button.tool-head.reasoning-head';

/** The shared `.open` modifier on the wrapper's (hashed) class list — a whole
 *  word, so a hashed class can never satisfy it. */
const OPEN = /\bopen\b/;
/** Whole-class matches on <html>: `theme-light` is not `theme-light-scoped`,
 *  `ready` is not part of a longer class (pwa.spec.ts's idiom). */
const themeClass = (theme: Theme) => new RegExp(`(?:^|\\s)theme-${theme}(?:\\s|$)`);
const READY = /(?:^|\s)ready(?:\s|$)/;

/** The block's wrapper is the header's parent (Part.tsx: the scoped `.reasoning`
 *  div that carries the global `.open` modifier — its own class is hashed). */
const wrapper = (head: Locator) => head.locator("xpath=..");
/** The block's bounded body (a global class), scoped to its own wrapper. */
const bodyOf = (head: Locator) => wrapper(head).locator(".reasoning-body");

/** Hundredths of a CSS px. Two boxes that share an edge — or one box measured
 *  in two states — may still differ in the last bits of a fractional height
 *  (a 28.140625px header; adjacent float32 values from Gecko); centi-pixel
 *  precision tells "the same box" from "a border or a body showing" (≥ 1px)
 *  without ever naming an absolute size. */
const px100 = (px: number) => Math.round(px * 100);

interface Cap {
  content: string;
  position: string;
  left: string;
  right: string;
  bottom: string;
  height: string;
  backgroundColor: string;
}

/** The header's ::after, as the engine computes it (`content: none` when no
 *  pseudo-element is generated). */
const readCap = (head: Locator): Promise<Cap> =>
  head.evaluate((el) => {
    const s = getComputedStyle(el, "::after");
    return {
      content: s.content,
      position: s.position,
      left: s.left,
      right: s.right,
      bottom: s.bottom,
      height: s.height,
      backgroundColor: s.backgroundColor,
    };
  });

/** The header's own `position`. The cap's offsets are measured from its
 *  containing block: while the block is open, that is the header itself. */
const readPosition = (head: Locator): Promise<string> =>
  head.evaluate((el) => getComputedStyle(el).position);

interface Side {
  style: string;
  width: string;
  color: string;
}
interface Borders {
  top: string;
  left: Side;
  right: Side;
  bottom: Side;
}

const readBorders = (body: Locator): Promise<Borders> =>
  body.evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      top: s.borderTopStyle,
      left: { style: s.borderLeftStyle, width: s.borderLeftWidth, color: s.borderLeftColor },
      right: { style: s.borderRightStyle, width: s.borderRightWidth, color: s.borderRightColor },
      bottom: { style: s.borderBottomStyle, width: s.borderBottomWidth, color: s.borderBottomColor },
    };
  });

interface Box {
  wrapHeight: number;
  headHeight: number;
  headLeft: number;
  headRight: number;
  headBottom: number;
  /** The label's inline start relative to the WRAPPER — its place in the
   *  block, whatever the chat scroller or the page did. */
  labelLeft: number;
  body: { left: number; right: number; top: number } | null;
}

/** Viewport geometry of the block (the body's own box does not move while the
 *  0fr→1fr disclosure track animates — only the wrapper's height does). */
const readBox = (head: Locator): Promise<Box> =>
  head.evaluate((el) => {
    const h = el as HTMLElement;
    const wrap = h.parentElement as HTMLElement;
    const label = h.querySelector(".tool-name") as HTMLElement;
    const body = wrap.querySelector(".reasoning-body") as HTMLElement | null;
    const wr = wrap.getBoundingClientRect();
    const hr = h.getBoundingClientRect();
    const br = body ? body.getBoundingClientRect() : null;
    return {
      wrapHeight: wr.height,
      headHeight: hr.height,
      headLeft: hr.left,
      headRight: hr.right,
      headBottom: hr.bottom,
      labelLeft: label.getBoundingClientRect().left - wr.left,
      body: br ? { left: br.left, right: br.right, top: br.top } : null,
    };
  });

/** How much of the body's own box the wrapper does not show yet — positive
 *  while the 0fr→1fr disclosure track is still opening. The body's box never
 *  moves during that transition; the wrapper's height grows to hold it. */
const clipped = (head: Locator): Promise<number> =>
  head.evaluate((el) => {
    const h = el as HTMLElement;
    const wrap = h.parentElement as HTMLElement;
    const body = wrap.querySelector(".reasoning-body") as HTMLElement | null;
    if (!body) return Number.POSITIVE_INFINITY;
    const shown = wrap.getBoundingClientRect().height - h.getBoundingClientRect().height;
    return body.getBoundingClientRect().height - shown;
  });

/** Wait for the app's own disclosure transition to finish: the wrapper shows
 *  the whole body. */
const trackOpen = async (head: Locator): Promise<void> => {
  await expect
    .poll(() => clipped(head), { message: "open: the disclosure track shows the whole body" })
    .toBeLessThanOrEqual(0);
};

/** The colour a token paints on this page — theme.spec.ts's probeTextColor
 *  idiom: a throwaway probe painted with `var(--token)`, read back
 *  engine-normalised (`rgb(…)`), removed. Lets a computed colour be compared
 *  with its token without hardcoding a palette value. */
const paintedToken = (page: Page, token: string): Promise<string> =>
  page.evaluate((t) => {
    const el = document.createElement("div");
    el.style.cssText = `background-color: var(${t});position:fixed;left:-9999px;top:-9999px;`;
    document.body.appendChild(el);
    const v = getComputedStyle(el).backgroundColor;
    el.remove();
    return v;
  }, token);

async function openDemo(page: Page, theme: Theme) {
  // Theme is per-context client state (pwa.spec.ts's idiom): the init script
  // runs before any app script on THIS test's fresh context.
  await page.addInitScript((t) => {
    localStorage.setItem("vh.theme.v1", JSON.stringify({ v: 1, data: t }));
  }, theme);
  await page.goto(projectUrl("/?session=demo"));
  // The theme really booted — a "light" run cannot be a dark frame.
  await expect(page.locator("html")).toHaveClass(themeClass(theme));
  // The app's own "transcript fully delivered" gate (ChatView's `revealed`):
  // .chat-content stays opacity:0 until it is set.
  await expect(page.locator(".chat-content")).toHaveClass(READY);
}

/** COLLAPSED — the default for a non-tail reasoning part: nothing of the
 *  outline exists and nothing of the body shows. Returns the header's box in
 *  this state, the reference the open state is compared with. */
async function assertCollapsed(head: Locator): Promise<Box> {
  await expect(wrapper(head)).not.toHaveClass(OPEN);
  expect((await readCap(head)).content, "collapsed: no cap rule is generated").toBe("none");
  const collapsed = await readBox(head);
  expect(
    px100(collapsed.wrapHeight),
    "collapsed: the wrapper is exactly the header, so nothing of the body shows",
  ).toBe(px100(collapsed.headHeight));
  return collapsed;
}

/** OPEN — the outline, reached by a real click on the header. The cap, the
 *  body's sides and base, and the header that did not move. */
async function assertOutline(page: Page, head: Locator, collapsed: Box) {
  const wrap = wrapper(head);
  const body = bodyOf(head);
  await expect(wrap).toHaveClass(OPEN);
  await expect(body).toHaveCount(1);

  const border = await paintedToken(page, "--border");

  const cap = await readCap(head);
  expect(cap.content, "open: the cap rule is generated").toBe('""');
  expect(cap.position, "open: the cap takes no flow space").toBe("absolute");
  expect(cap.height).toBe("1px");
  expect(cap.left, "open: the cap starts at the body's inline edge").toBe("20px");
  // The cap is anchored on BOTH of the header's edges that it joins the body
  // to: its offsets are 0 from the right edge (the body's right dashed side
  // ends there) and 0 from the bottom one (the body starts there). Neither
  // value shows in a rectangle comparison of body and header — a cap pushed
  // in 40px from the right, or lifted 8px off the bottom, leaves both of
  // those boxes identical.
  expect(cap.right, "open: the cap ends flush with the header's right edge").toBe("0px");
  expect(cap.bottom, "open: the cap sits flush on the header's bottom edge").toBe("0px");
  expect(cap.backgroundColor, "open: the cap is painted with the resolved --border").toBe(border);
  // … and those offsets are measured from THIS header: while open, it is the
  // cap's containing block. Static again, and the cap would position itself
  // against an ancestor's box — the same computed left/right/bottom, but
  // from the wrong box.
  expect(await readPosition(head), "open: the header is the cap's containing block").toBe("relative");

  const sides = await readBorders(body);
  expect(sides.top, "open: no border on the body's top — the header is the cap").toBe("none");
  for (const side of ["left", "right"] as const) {
    expect(sides[side].style, `open: the ${side} side is dashed`).toBe("dashed");
    expect(sides[side].width, `open: the ${side} side is 1px wide`).toBe("1px");
    expect(sides[side].color, `open: the ${side} side is painted with the resolved --border`).toBe(border);
  }
  expect(sides.bottom.style, "open: the base is solid").toBe("solid");
  expect(sides.bottom.width, "open: the base is 1px wide").toBe("1px");
  expect(sides.bottom.color, "open: the base is painted with the resolved --border").toBe(border);

  const open = await readBox(head);
  // EQUALITY of the two measured values, at centi-pixel precision: a real box
  // change is at least one layout unit (1/60 px in Gecko, 1/64 px in
  // Chromium) and always moves the hundredths digit, whereas the same box
  // can come back on adjacent float32 values from two layout passes (Gecko:
  // 28.149994 collapsed vs 28.150009 open — 1/65536 px, not a layout change),
  // which a strict float compare would flake on.
  expect(px100(open.headHeight), "open: the header box is the collapsed one").toBe(px100(collapsed.headHeight));
  expect(px100(open.labelLeft), "open: the Thinking label is where it was collapsed").toBe(px100(collapsed.labelLeft));

  // The cap lands on the body: it starts on the left dashed side, ends on the
  // right one, and the body begins flush under it.
  const box = open.body;
  if (!box) throw new Error("open: the body is not mounted");
  const capLeft = Number.parseFloat(cap.left);
  expect(box.left, "open: the cap starts on the body's left edge").toBeCloseTo(open.headLeft + capLeft, 2);
  expect(box.right, "open: the cap ends on the body's right edge").toBeCloseTo(open.headRight, 2);
  expect(box.top, "open: the body starts flush under the cap").toBeCloseTo(open.headBottom, 2);
}

/** The boundary contract, in the three toggle states reached by real clicks
 *  on the header. */
async function assertBoundary(page: Page, theme: Theme) {
  await openDemo(page, theme);
  const head = page.locator(HEAD);
  const wrap = wrapper(head);
  const body = bodyOf(head);
  await expect(head).toBeVisible();

  // ---- COLLAPSED (the default for a non-tail reasoning part) ----
  const collapsed = await assertCollapsed(head);

  // ---- OPEN (a real click on the header) ----
  await head.click();
  await assertOutline(page, head, collapsed);

  // ---- RE-COLLAPSED (a second real click) ----
  // The body STAYS mounted now (Part.tsx keeps it once revealed, so the close
  // animation has content): the 0fr clip must hide it, borders included.
  await head.click();
  await expect(wrap).not.toHaveClass(OPEN);
  expect((await readCap(head)).content, "re-collapsed: no cap rule is generated").toBe("none");
  await expect(body).toHaveCount(1);
  await expect
    .poll(async () => px100((await readBox(head)).wrapHeight), {
      message: "re-collapsed: the wrapper is the header again",
    })
    .toBe(px100(collapsed.headHeight));
}

const title = (theme: Theme) =>
  `${theme} theme: the outline shows only while open, and the header box and the Thinking label do not move`;

for (const theme of THEMES) {
  test(`${title(theme)} (the lane's default 1280×720)`, async ({ page }) => {
    await assertBoundary(page, theme);
  });
}

// hasTouch WITHOUT isMobile — scroll-follow.spec.ts's "P4 Rule B" context: a
// touch-capable, phone-sized viewport that Firefox accepts too (isMobile is
// Chromium-only).
test.describe("phone viewport, touch (390×844)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  for (const theme of THEMES) {
    test(title(theme), async ({ page }) => {
      await assertBoundary(page, theme);
    });
  }
});

// ---- The body's bound (head comment) ---------------------------------------
//
// One theme and the lane's default viewport: the outline itself is covered
// per theme and viewport above, and a scrollport depends on neither.

/** The body's box against the page's own bound, all read from the element. */
interface Bound {
  /** The border box the page lays out. */
  boxHeight: number;
  /** The page's bound, as the engine resolved it. */
  maxHeight: number;
  clientHeight: number;
  scrollHeight: number;
}

const readBound = (body: Locator): Promise<Bound> =>
  body.evaluate((el) => {
    const b = el as HTMLElement;
    return {
      boxHeight: b.getBoundingClientRect().height,
      maxHeight: Number.parseFloat(getComputedStyle(b).maxHeight),
      clientHeight: b.clientHeight,
      scrollHeight: b.scrollHeight,
    };
  });

/** A wheel notch, in CSS px — and the most one notch ever travels: it is
 *  capped at the distance still to go, so a notch never overshoots the body's
 *  limit (past it, the browser chains the scroll to the transcript scroller,
 *  and the body moves out from under the pointer). */
const NOTCH = 100;
/** "At the limit", in px. Chromium snaps scrollTop to whole pixels; Gecko
 *  keeps the fraction and stops a fraction of a pixel short of — or past —
 *  the integer extent, so the last notch is judged to within a pixel. */
const AT_LIMIT = 1;
/** A hang guard, not a budget: the body's scrollable extent is a few hundred
 *  px, and 32 notches is thousands. Reaching it means wheel input stopped
 *  moving the body. */
const MAX_NOTCHES = 32;

/** How much of the body's overflow is still to be scrolled toward `edge`.
 *  scrollTop is only ever READ here — the scrolling itself is wheel input. */
const remaining = (body: Locator, edge: "top" | "end"): Promise<number> =>
  body.evaluate((el, e) => {
    const b = el as HTMLElement;
    return e === "top" ? b.scrollTop : b.scrollHeight - b.clientHeight - b.scrollTop;
  }, edge);

/** One real wheel notch over the body, then a wait until it has LANDED: the
 *  offset moved, and then held still across two reads. (Smooth scroll animates
 *  a notch over 100–270 ms; a notch issued mid-animation would be measured
 *  against a moving target.) The pointer is re-placed on the body before
 *  EVERY notch, the way a reader keeps it there. */
async function wheelNotch(page: Page, body: Locator, edge: "top" | "end", dy: number) {
  await body.hover();
  const before = await remaining(body, edge);
  let last = before;
  let held = 0;
  await page.mouse.wheel(0, dy);
  await expect
    .poll(
      async () => {
        const now = await remaining(body, edge);
        held = now < before && Math.abs(now - last) <= 0.01 ? held + 1 : 0;
        last = now;
        return held >= 2;
      },
      { message: `the wheel notch towards the ${edge} landed`, intervals: [40, 50, 60, 80] },
    )
    .toBe(true);
}

/** Scroll the body to `edge` with real wheel notches, each capped at the
 *  distance still to go. Resolves once the body is at its limit. */
async function wheelTo(page: Page, body: Locator, edge: "top" | "end") {
  const toward = edge === "top" ? -1 : 1;
  for (let notches = 0; ; notches++) {
    const left = await remaining(body, edge);
    if (left <= AT_LIMIT) return;
    if (notches === MAX_NOTCHES) {
      throw new Error(`wheelTo(${edge}): the body is still ${left}px from its limit after ${notches} notches`);
    }
    await wheelNotch(page, body, edge, toward * Math.min(NOTCH, left));
  }
}

interface Glyphs {
  /** The characters measured: the content's first / last words. */
  text: string;
  /** Where their box sits relative to the body's scrollport. */
  place: "in" | "above" | "below" | "straddling";
  /** The centre of their box hit-tests INSIDE the body: nothing clips or
   *  covers them (the block's disclosure track is open, the spot is on
   *  screen). */
  onScreen: boolean;
}

/** The body's first or last words — a Range over up to 12 characters of the
 *  first / last non-blank text run — and where their box sits relative to the
 *  body's SCROLLPORT (the border box minus the base border: what a reader
 *  sees). Real glyphs, not a wrapper rect: a content box taller than the
 *  viewport has no single "visible" position. */
const glyphs = (body: Locator, which: "first" | "last"): Promise<Glyphs> =>
  body.evaluate((el, w) => {
    const b = el as HTMLElement;
    const doc = b.ownerDocument;
    const walker = doc.createTreeWalker(b, NodeFilter.SHOW_TEXT);
    const runs: Text[] = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const t = n as Text;
      if (t.nodeValue && t.nodeValue.trim()) runs.push(t);
    }
    const run = w === "first" ? runs[0] : runs[runs.length - 1];
    if (!run) throw new Error("the reasoning body has no text");
    const s = run.nodeValue ?? "";
    const isSpace = (i: number) => /\s/.test(s[i]);
    // Markdown leaves trailing whitespace in the run: trim the outer edge
    // that is being measured, then take up to 12 characters.
    let start = 0;
    let end = s.length;
    while (end > start && isSpace(end - 1)) end--;
    while (start < end && isSpace(start)) start++;
    if (w === "last") start = Math.max(start, end - 12);
    else end = Math.min(end, start + 12);

    const range = doc.createRange();
    range.setStart(run, start);
    range.setEnd(run, end);
    const r = range.getBoundingClientRect();
    const box = b.getBoundingClientRect();
    const style = getComputedStyle(b);
    const portTop = box.top + Number.parseFloat(style.borderTopWidth);
    const portBottom = box.bottom - Number.parseFloat(style.borderBottomWidth);
    // A text run's rect is the glyphs' own box, whether or not it is
    // clipped: "where it sits" is meaningful for a scrolled-out run too.
    const place =
      r.top >= portTop - 0.5 && r.bottom <= portBottom + 0.5
        ? "in"
        : r.top >= portBottom - 0.5
          ? "below"
          : r.bottom <= portTop + 0.5
            ? "above"
            : "straddling";
    const hit = doc.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { text: range.toString(), place, onScreen: hit !== null && b.contains(hit) };
  }, which);

/** How p10's text ends (the fixture repeats one sentence) — the last piece
 *  of content the overflow scenario brings into view. */
const TAIL = "across runs.";

test.describe("the body's bound", () => {
  test("a block that fits keeps its content height, does not overflow, and gets the outline", async ({ page }) => {
    await openDemo(page, "dark");
    const head = page.locator(HEAD_SHORT);
    // The transcript opens at the tail, so m2 is above the chat viewport: one
    // scroll of the transcript brings its header into view (Playwright's own
    // `scrollIntoViewIfNeeded`, not user wheel input). Nothing else is
    // touched.
    await head.scrollIntoViewIfNeeded();

    const collapsed = await assertCollapsed(head);

    await head.click();
    await trackOpen(head);
    await assertOutline(page, head, collapsed);

    const bound = await readBound(bodyOf(head));
    expect(
      px100(bound.boxHeight),
      "fits: the body is as tall as its content — it is not stretched to the bound",
    ).toBeLessThan(px100(bound.maxHeight));
    expect(bound.scrollHeight, "fits: nothing overflows the body's viewport").toBeLessThanOrEqual(
      bound.clientHeight,
    );
  });

  test("a block that overflows is as tall as the bound, and real wheel input reaches its end — and returns", async ({
    page,
  }) => {
    await openDemo(page, "dark");
    const head = page.locator(HEAD);
    const body = bodyOf(head);

    const collapsed = await assertCollapsed(head);

    await head.click();
    await trackOpen(head);
    await assertOutline(page, head, collapsed);

    // The page's own numbers, read from the element: a horizontal scrollbar
    // or a fractional line would make any hardcoded "max-height minus one" a
    // different box.
    const bound = await readBound(body);
    expect(px100(bound.boxHeight), "overflows: the body's border box is exactly the bound").toBe(
      px100(bound.maxHeight),
    );
    expect(bound.scrollHeight, "overflows: there is content beyond the body's viewport").toBeGreaterThan(
      bound.clientHeight,
    );

    // Start from a known end. Which end the app anchors a freshly opened
    // block to is the app's own call; this scenario is about what a reader can
    // REACH, so the first trip wheels to the top whether or not there is
    // anything to scroll.
    await wheelTo(page, body, "top");
    let tail = await glyphs(body, "last");
    expect(tail.text, "at the top: the content's last words are identified").toBe(TAIL);
    expect(tail.place, "at the top: the last words are below the viewport — not yet seen").toBe("below");
    expect((await glyphs(body, "first")).place, "at the top: the first words are in view").toBe("in");

    await wheelTo(page, body, "end");
    tail = await glyphs(body, "last");
    expect(tail.place, "at the end: the last words are inside the viewport").toBe("in");
    expect(tail.onScreen, "at the end: the last words are on screen, not clipped away").toBe(true);
    expect((await glyphs(body, "first")).place, "at the end: the first words have scrolled out above").toBe("above");

    // Leave the end by one notch, and come back.
    await wheelNotch(page, body, "top", -NOTCH);
    tail = await glyphs(body, "last");
    expect(tail.place, "one notch up from the end: the last words are out of view again").toBe("below");
    expect(tail.onScreen, "one notch up from the end: the last words are not on screen").toBe(false);

    await wheelTo(page, body, "end");
    tail = await glyphs(body, "last");
    expect(tail.place, "back at the end: the last words are in view again").toBe("in");
    expect(tail.onScreen, "back at the end: the last words are on screen again").toBe(true);
  });
});
