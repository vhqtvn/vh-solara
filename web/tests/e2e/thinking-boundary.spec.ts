import { gzipSync, gunzipSync } from "node:zlib";
import { expect, test, type CDPSession, type Locator, type Page } from "@playwright/test";
import { projectUrl } from "./util";

// Thinking block boundary (docs/ai/chat-activity-grouping.md, "Presentation —
// Thinking block boundary") — the REAL-browser assertion for the outline of a
// reasoning ("Thinking") block, for its bounded body (a block longer than the
// page's bound is clipped by the body's own viewport, and real input still
// reaches the end of it — a mouse wheel, and a touch drag on Chromium), and
// for the mount every scenario starts from: a block far above the viewport
// still mounts, through the app's own deferred mechanism.
//
// Browser-only obligation (docs/ai/test-runtime-budget.md §1): the outline is
// computed style and box geometry — a ::after pseudo-element's content,
// position and offsets, the body's per-side border styles, and the header's
// height and label position compared across toggle states. jsdom has no
// layout and computes no pseudo-element, so none of that exists below this
// seam; nor does it have a scrollport (no layout: scrollHeight and
// clientHeight are both 0, and a wheel event moves nothing), which is what
// the body's bound scenarios measure. The state change is a REAL click on the
// header and the scroll is REAL input over the body (trusted input through
// the browser's event model — a mouse wheel everywhere, a touch drag where a
// trusted touch route exists), never a handler call, a synthetic TouchEvent
// or a scrollTop write. The mount scenarios shape what the page's own
// EventSource receives and lean on the app's lazy IntersectionObserver mount:
// jsdom has neither a stream connection nor layout to observe, so they are
// browser-only too.
//
// No font-dependent absolute value and no colour literal appears below: local
// and CI font sets differ, so every font-dependent number — a height, where a
// text run sits, how far a wheel notch or a touch drag has left to go — is
// compared only with ITSELF (collapsed vs open, before vs after a gesture) or
// with the page's own bound (the body's computed max-height), and every
// colour with the token resolved on the page. What is pinned is
// font-independent — the cap's 1px thickness and its 20px inline start (the
// header's padding, the body's margin) — in the three toggle states:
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
// that must still give a reader (three scenarios, same session):
//
//   fits       — a block shorter than the bound keeps its content height (it
//                is not stretched to the bound), nothing overflows its
//                viewport, and it gets the same outline
//   overflows  — a block longer than the bound is exactly as tall as the
//                bound, its content does overflow, and real wheel input
//                reaches the end of it: the block's last words come into
//                view, leave it one notch up, and come back
//   touch      — the same overflow, scrolled by a REAL touch drag instead of
//                the wheel: the last words come into view, leave by one
//                drag, and come back. Chromium only — a trusted touch drag
//                needs the CDP touch route, which no other engine offers
//                here; there the scenario is skipped, by name
//
// The mount every scenario starts from (same session, both engines) —
// `mountThinking` scrolls a row into the transcript viewport and waits for
// its parts:
//
//   deferred   — on a transcript the SPEC grows (see "Growing the transcript"
//                below), a Thinking block far above the viewport has NO
//                header at rest; the helper's scroll-and-wait loop mounts it
//   named cause — a row with no reasoning part at all fails the same helper
//                with its named cause, instead of a locator timeout
//
// Fixture: pkg/fixtures/opencode.go session "demo". The outline scenarios use
// message m6 — the tail turn's reasoning part p10 (a long, settled thinking).
// Its Activity group is open by default (one disclosure state per turn); the
// block itself is COLLAPSED by default, because only the tail PART opens by
// default and the running shell p11 is the tail part. The block is scoped by
// [data-mid], not a positional `.last()`: on a slow first boot the transcript
// hydrates progressively, and a `.last()` resolved mid-arrival points at an
// earlier turn's block. The overflow scenarios are the same block; the fits
// scenario is message m2's reasoning part p2r (one sentence). Both blocks sit
// in a turn whose Activity group is open by default — but neither can be
// assumed MOUNTED: a row mounts its parts lazily (Deferred.tsx — the eager
// tail of the transcript at boot, an earlier row only once it is within the
// observer's margin), and the serial lane's shared backend grows `demo`
// while the suite runs. So every scenario mounts its block first through the
// app's own mechanism — `mountThinking` scrolls the ROW into the transcript
// viewport and waits for the parts, in a bounded loop that fails with the
// cause (the named-cause scenario does the same, by hand, for a row that has
// no block to mount) — and the transcript opens at the TAIL, so the fits
// scenario then brings its header into view; the touch scenario, before every
// drag, centres the block in the chat viewport (the app's floating ↓ Latest
// button sits over the bottom of the viewport and would otherwise cover the
// block's last line). All are transcript scrolls — setup, never the input
// under test.
//
// Growing the transcript (the deferred scenario only; page-local, nothing
// persisted — `page.route`, create-certainty.spec.ts's idiom): the SPA has no
// REST "list messages" call. A session's messages arrive on the session's
// EventSource in one of two forms — `messages.batch` (gzip64) after a bare
// `snapshot` when the server has not loaded the session yet, or inside the
// `snapshot` itself when it has. The scenario boots `demo` once with an
// init-script tape on `EventSource.prototype` (it records what the app's own
// listeners receive — alters nothing), takes whichever event carried the
// transcript, splices text-only synthetic turns in BELOW m2 (clones of m1 and
// of m2's text part, with their own ids and times — never a tool or a
// reasoning part), re-encodes it in the form it came, and reloads with the
// stream's FIRST request answered by `route.fulfill` carrying the rebuilt
// burst. The real messages pass through untouched — their ids, times and
// parts are what the fixture sent — and reconnects fall through to the real
// stream, which resumes past the delivered cursor and leaves the rows alone.
//
// Stable hooks: `.reasoning-body`, `.tool-head.reasoning-head`, `.tool-name`
// and `.chat-content` are global classes; the wrapper is the header's parent
// (its scoped class is hashed) and carries the shared `.open` modifier. The
// session stream is matched by its path and its `sessions` parameter
// (`/vh/stream?sessions=demo`), the transcript by the `snapshot` /
// `messages.batch` / `messages.loaded` event names (web/src/sync/
// session-stream.ts, decode.ts).
//
// Read-only w.r.t. the shared fixture backend: no prompts, no pins/labels.
// Theme, the block's open state, the scroll positions and the shaped session
// stream are page-local (an init script and a route on this test's fresh
// page; in-memory stores), so there is nothing to restore.
//
// Runtime budget (docs/ai/test-runtime-budget.md §2): ~18 s in Chromium
// (measured 16.8–18.4 s; one run in fifteen reported 21.8 s — its test
// bodies summed to ≈17 s as in every other run, the rest was start-up
// outside them) and ~17 s on the narrow `firefox-thinking-boundary`
// project (measured 16.2–17.6 s) — nine tests, one of them the touch
// scenario, which Firefox skips. Seven of them are a full app boot plus the
// app's own ~0.2 s disclosure transition (the clip animates open; the track
// is awaited, never slept for). The two mount-precondition tests open no
// block: the deferred one pays two app boots (the tape boot and the shaped
// reload) and stays under 1 s; the named-cause one pays one boot, a scroll
// that mounts its row's parts, and the helper's bounded wait. Two tests take
// ≈5 s each, by design and not as padding: the touch scenario (its real
// drags are made slowly enough not to fling, and at phone width the block
// overflows its viewport several times over, so reaching the end takes
// several gestures) and the named-cause scenario (the mount helper under
// test waits its full bounded loop — three scrolls, each with its own wait —
// before it names the cause; shortening that wait would test a different
// helper). The wheel scenario follows (~2 s Chromium / 2–3 s Firefox); nothing
// else exceeds ~2.1 s. The product-level source is the app boot, that
// transition and — per scenario — the distance a finger has to cover or the
// helper's bounded wait. The Chromium range holds for fourteen of fifteen
// targeted standard-config runs, the Firefox range for all fifteen — all
// taken while this comment was written (2026-12-09, Playwright 1.65.0,
// Chromium 158 / Firefox headless, one worker).

type Theme = "dark" | "light";
const THEMES: readonly Theme[] = ["dark", "light"];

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

/** How many times `mountThinking` scrolls a row into view before it gives
 *  up, and how long it waits for the parts to appear after each scroll. */
const MOUNT_SCROLLS = 3;
const MOUNT_WAIT = 1500;

/** The `Thinking` header of message `mid` of the demo transcript — MOUNTED.
 *
 * A row mounts its parts lazily (Deferred.tsx): at boot only the eager tail
 * of the transcript renders, and an earlier row mounts once its placeholder
 * is within the observer's margin of the transcript viewport — then stays
 * mounted. The serial lane shares one fixture backend and an append-only
 * store, so `demo` grows while the suite runs and m2 / m6 can drop out of the
 * eager tail. The ROW itself always exists: scrolling it into view (a
 * Playwright transcript scroll — setup, not the input under test) trips the
 * observer, which is the app's own way of mounting a row.
 *
 * Bounded on purpose: when the row does not mount — the transcript grew past
 * both the tail and the margin, or the row lost its reasoning part — this
 * fails fast and names the cause instead of timing out on a locator. */
async function mountThinking(page: Page, mid: string): Promise<Locator> {
  const row = page.locator(`.chat-content > .msg[data-mid="${mid}"]`);
  await expect(row, `message ${mid}: the demo transcript has no such row (fixture changed?)`).toHaveCount(1);
  const head = row.locator("button.tool-head.reasoning-head");
  for (let scrolls = 0; ; scrolls++) {
    if ((await head.count()) === 1) return head;
    if (scrolls === MOUNT_SCROLLS) {
      throw new Error(
        `the Thinking block of message ${mid} is not mounted after ${scrolls} scrolls of its row into the ` +
          "transcript viewport: a row mounts its parts only inside the eager tail or within the deferred " +
          "observer's margin (Deferred.tsx), so the demo transcript grew past both — or the row lost its " +
          "reasoning part",
      );
    }
    await row.scrollIntoViewIfNeeded();
    await head.waitFor({ state: "attached", timeout: MOUNT_WAIT }).catch(() => undefined);
  }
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
  const head = await mountThinking(page, "m6");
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
// One theme throughout: the outline itself is covered per theme and viewport
// above, and a scrollport depends on neither. Viewports: the lane's default
// for the wheel scenarios; the phone touch context for the touch scenario (a
// touch drag needs a touch-enabled context).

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
 *  scrollTop is only ever READ here — the scrolling itself is real input. */
const remaining = (body: Locator, edge: "top" | "end"): Promise<number> =>
  body.evaluate((el, e) => {
    const b = el as HTMLElement;
    return e === "top" ? b.scrollTop : b.scrollHeight - b.clientHeight - b.scrollTop;
  }, edge);

/** Wait until a scroll gesture has LANDED: the offset toward `edge` moved
 *  (from `before`), and then held still across two reads. (Smooth scroll and
 *  touch momentum animate a gesture over 100–300 ms; a gesture issued
 *  mid-animation would be measured against a moving target.) */
async function landed(body: Locator, edge: "top" | "end", before: number, gesture: "wheel notch" | "touch drag") {
  let last = before;
  let held = 0;
  await expect
    .poll(
      async () => {
        const now = await remaining(body, edge);
        held = now < before && Math.abs(now - last) <= 0.01 ? held + 1 : 0;
        last = now;
        return held >= 2;
      },
      { message: `the ${gesture} towards the ${edge} landed`, intervals: [40, 50, 60, 80] },
    )
    .toBe(true);
}

/** One real wheel notch over the body, then a wait until it has landed. The
 *  pointer is re-placed on the body before EVERY notch, the way a reader
 *  keeps it there. */
async function wheelNotch(page: Page, body: Locator, edge: "top" | "end", dy: number) {
  await body.hover();
  const before = await remaining(body, edge);
  await page.mouse.wheel(0, dy);
  await landed(body, edge, before, "wheel notch");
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
    // m2 is an EARLY row: mount it through the app's own mechanism first (a
    // grown transcript defers it — mountThinking fails with the cause if it
    // does not mount), then bring its header into view: the transcript opens
    // at the tail. Playwright's own transcript scrolls — setup, not the input
    // under test.
    const head = await mountThinking(page, "m2");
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
    const head = await mountThinking(page, "m6");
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

// ---- Touch reachability (head comment, `touch`) -----------------------------
//
// A trusted touch drag needs a touch-enabled context and the CDP touch route
// (read-position.spec.ts's technique): `Input.dispatchTouchEvent` drives the
// browser's own touch handling — nothing here dispatches a synthetic
// TouchEvent or writes scrollTop. hasTouch WITHOUT isMobile, the "P4 Rule B"
// context scroll-follow.spec.ts established (isMobile is Chromium-only).

/** One drag's recipe — input SYNTHESIS, not evidence. Chromium starts a fling
 *  when a finger lifts while it is still moving, and a fling overshoots the
 *  body's limit into the transcript; so the finger moves in small steps a
 *  frame apart, rests one sample, HOLDS still, and only then lifts: the
 *  scroll lands with the gesture. (The cadence and the hold are what a
 *  careful hand does — the outcome is always read back from the page, never
 *  assumed from the timing.) */
const DRAG_STEPS = 9;
const DRAG_CADENCE = 16;
const DRAG_HOLD = 120;
/** Where the finger goes down, inset from the body's edge it travels AWAY
 *  from — and keeps clear of the viewport's edge. */
const DRAG_INSET = 12;
/** The least one drag travels (px): below the touch slop a drag moves
 *  nothing. */
const MIN_DRAG = 60;
/** A hang guard, not a budget (same as MAX_NOTCHES). */
const MAX_DRAGS = 32;

/** Transcript SETUP, never the input under test: centre the body in the chat
 *  viewport, instantly. The finger then has room above (or below) it, and the
 *  app's floating "↓ Latest" button — shown at the bottom of the viewport
 *  whenever the reader is parked away from the tail, as on a grown transcript
 *  — cannot cover the block's last line. (A scroll that merely fits the body
 *  in leaves its bottom edge flush with the viewport's, right under that
 *  button.) */
const frame = (body: Locator) =>
  body.evaluate(
    (el) => (el as HTMLElement).scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }),
  );

/** One real touch drag over the body: a finger comes down ON the body and
 *  travels `travel` px toward `edge` — never more than the screen allows —
 *  then lifts; the scroll is awaited exactly like a wheel notch. The finger
 *  is RE-AIMED before every drag: the transcript may have moved under it (a
 *  drag that STARTS with the body already at its limit chains into the
 *  transcript), so the start point is chosen by hit-testing the body itself. */
async function touchDrag(page: Page, cdp: CDPSession, body: Locator, edge: "top" | "end", travel: number) {
  await frame(body);
  const from = await body.evaluate((el, a) => {
    const b = el as HTMLElement;
    const r = b.getBoundingClientRect();
    const x = r.left + r.width / 2;
    // Toward the END the finger travels UP, so it starts at the body's
    // bottom; toward the TOP it travels DOWN, from the body's top. The centre
    // is the fallback when that edge is covered.
    const edgeY = a.edge === "end" ? r.bottom - a.inset : r.top + a.inset;
    const inside = (y: number) => {
      const hit = document.elementFromPoint(x, y);
      return hit !== null && b.contains(hit);
    };
    const y = inside(edgeY) ? edgeY : r.top + r.height / 2;
    return {
      x,
      y,
      ok: inside(y),
      // How far the finger can travel before it leaves the viewport.
      room: a.edge === "end" ? y - a.inset : window.innerHeight - a.inset - y,
    };
  }, { edge, inset: DRAG_INSET });
  if (!from.ok) {
    throw new Error(`touchDrag(${edge}): no point of the body is touchable — it is off screen or covered`);
  }
  const distance = Math.min(travel, from.room);
  const toward = edge === "end" ? -1 : 1;
  const point = (dy: number) => [{ x: from.x, y: from.y + dy, id: 1 }];
  const before = await remaining(body, edge);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: point(0) });
  for (let i = 1; i <= DRAG_STEPS; i++) {
    await page.waitForTimeout(DRAG_CADENCE);
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: point((toward * distance * i) / DRAG_STEPS),
    });
  }
  // The finger rests one sample, then holds still, before it lifts.
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: point(toward * distance) });
  await page.waitForTimeout(DRAG_HOLD);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await landed(body, edge, before, "touch drag");
}

/** Scroll the body to `edge` with real touch drags, each no longer than the
 *  screen allows. Resolves once the body is at its limit. (The next drag is
 *  only issued when something is still left, so no drag ever STARTS at the
 *  limit — which is what chains into the transcript. Whether the unused tail
 *  of a drag that reaches the limit mid-gesture chains is not relied on
 *  either way: every drag re-frames the body and re-aims.) */
async function touchTo(page: Page, cdp: CDPSession, body: Locator, edge: "top" | "end") {
  for (let drags = 0; ; drags++) {
    const left = await remaining(body, edge);
    if (left <= AT_LIMIT) return;
    if (drags === MAX_DRAGS) {
      throw new Error(`touchTo(${edge}): the body is still ${left}px from its limit after ${drags} drags`);
    }
    await touchDrag(page, cdp, body, edge, Math.max(MIN_DRAG, left));
  }
}

// hasTouch WITHOUT isMobile — scroll-follow.spec.ts's "P4 Rule B" context: a
// touch-capable, phone-sized viewport that Firefox accepts too (isMobile is
// Chromium-only).
test.describe("the body's bound — touch (390×844)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("a block that overflows is scrolled to its end — and back — by real touch drags", async ({ page, browserName }) => {
    // Engine coverage, stated: a trusted touch drag needs the CDP touch
    // route, which is Chromium's. Elsewhere this scenario is SKIPPED, never
    // faked with synthetic events — the wheel scenario carries the claim
    // there.
    test.skip(
      browserName !== "chromium",
      "no trusted touch-drag route on this engine: Playwright 1.65.0 answers newCDPSession with " +
        '"CDP session is only available in Chromium", and page.touchscreen offers only tap',
    );
    const cdp = await page.context().newCDPSession(page);
    await openDemo(page, "dark");
    const head = await mountThinking(page, "m6");
    const body = bodyOf(head);

    const collapsed = await assertCollapsed(head);

    await head.click();
    await trackOpen(head);
    await assertOutline(page, head, collapsed);

    const bound = await readBound(body);
    expect(px100(bound.boxHeight), "overflows (touch): the body's border box is exactly the bound").toBe(
      px100(bound.maxHeight),
    );
    expect(bound.scrollHeight, "overflows (touch): there is content beyond the body's viewport").toBeGreaterThan(
      bound.clientHeight,
    );

    // Start from a known end, as the wheel scenario does.
    await touchTo(page, cdp, body, "top");
    let tail = await glyphs(body, "last");
    expect(tail.text, "at the top: the content's last words are identified").toBe(TAIL);
    expect(tail.place, "at the top: the last words are below the viewport — not yet seen").toBe("below");
    expect((await glyphs(body, "first")).place, "at the top: the first words are in view").toBe("in");

    await touchTo(page, cdp, body, "end");
    tail = await glyphs(body, "last");
    expect(tail.place, "at the end: the last words are inside the viewport").toBe("in");
    expect(tail.onScreen, "at the end: the last words are on screen, not clipped away").toBe(true);
    expect((await glyphs(body, "first")).place, "at the end: the first words have scrolled out above").toBe("above");

    // Leave the end by one drag — the wheel scenario's notch distance — and
    // come back.
    await touchDrag(page, cdp, body, "top", NOTCH);
    tail = await glyphs(body, "last");
    expect(tail.place, "one drag down from the end: the last words are out of view again").toBe("below");
    expect(tail.onScreen, "one drag down from the end: the last words are not on screen").toBe(false);

    await touchTo(page, cdp, body, "end");
    tail = await glyphs(body, "last");
    expect(tail.place, "back at the end: the last words are in view again").toBe("in");
    expect(tail.onScreen, "back at the end: the last words are on screen again").toBe(true);
  });
});

// ---- The mount precondition (head comment, `deferred` / `named cause`) -----
//
// Every scenario above starts from `mountThinking`; two tests prove that
// trust, on both engines this spec runs on, with no fixture change and
// nothing persisted. Only the deferred one needs a GROWN transcript, which
// the SPEC grows itself: the demo transcript is short (every row inside the
// eager tail), and the serial lane's shared backend does grow it, but by how
// much depends on which specs ran first — so the growth is produced there,
// deterministically (head comment, "Growing the transcript"). The
// named-cause test runs on the plain six-row demo session, as the fixture
// sends it.

/** MessageRow.tsx: the last EAGER_TAIL rows mount their parts at boot. */
const EAGER_TAIL_ROWS = 30;
/** Deferred.tsx: the observer's rootMargin — how far outside the transcript
 *  viewport a row's placeholder still mounts. */
const DEFERRED_MARGIN_PX = 1200;
/** Synthetic turns spliced in BELOW m2 — a user and an assistant row each.
 *  More rows below the block than the eager tail mounts, and (each
 *  not-yet-mounted row is at least its placeholder's min-height) several
 *  times further above the viewport than the observer's margin reaches. */
const GROWN_TURNS = 36;

/** The demo session's own stream (the global one has an empty `sessions`). */
const isDemoStream = (url: URL) =>
  url.pathname === "/vh/stream" && url.searchParams.get("sessions") === "demo";

/** One SSE event exactly as an app listener received it. */
interface SseEvent {
  /** The EventSource it arrived on. */
  url: string;
  type: string;
  /** `lastEventId` — the stream's cursor; replayed with the burst. */
  id: string;
  data: string;
}

/** What one message of a `messages.batch` carries, as far as this spec reads
 *  or rewrites it (web/src/sync/decode.ts: the payload is
 *  base64(gzip(JSON `{ messages }`)); the `window` meta travels BESIDE the
 *  data, never inside it). */
interface BatchItem {
  info: { id: string; role?: string; time?: { created?: number; completed?: number } };
  parts: { id: string; messageID: string; type: string; text?: string }[];
}
interface Batch {
  sessionID: string;
  encoding?: string;
  window?: unknown;
  data: string;
}

/** Record what the app's own listeners receive — an init-script tape on
 *  `EventSource.prototype.addEventListener`, written BEFORE each listener
 *  runs. Nothing is altered: the app hears exactly what the server sent. */
async function installTape(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __sseTape: SseEvent[] };
    w.__sseTape = [];
    const proto = EventSource.prototype;
    const add = proto.addEventListener as (
      this: EventSource,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: AddEventListenerOptions | boolean,
    ) => void;
    proto.addEventListener = function (
      this: EventSource,
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: AddEventListenerOptions | boolean,
    ) {
      if (typeof listener !== "function") return add.call(this, type, listener, options);
      const source = this;
      const app = listener as EventListener;
      return add.call(
        this,
        type,
        (event: Event) => {
          const e = event as MessageEvent;
          w.__sseTape.push({ url: source.url, type, id: e.lastEventId, data: e.data });
          app.call(source, event);
        },
        options,
      );
    } as typeof proto.addEventListener;
  });
}

/** A `snapshot` event's payload as far as this spec reads it: `messages` per
 *  session id. It is raw JSON, or `{ encoding, data }` with gzip64 data
 *  (web/src/sync/decode.ts). */
interface Snapshot {
  messages?: Record<string, BatchItem[] | undefined>;
  [key: string]: unknown;
}

/** Decode a `snapshot` event — its envelope (null when raw) and its content.
 *  Fails with the cause on any other encoding. */
function decodeSnapshot(data: string): { envelope: Record<string, unknown> | null; snap: Snapshot } {
  const parsed = JSON.parse(data) as Record<string, unknown>;
  if (typeof parsed.encoding !== "string") return { envelope: null, snap: parsed as Snapshot };
  if (parsed.encoding !== "gzip64") {
    throw new Error(`growDemo: the session snapshot is ${parsed.encoding}, not gzip64 — decode.ts changed`);
  }
  const text = gunzipSync(Buffer.from(String(parsed.data), "base64")).toString("utf8");
  return { envelope: parsed, snap: JSON.parse(text) as Snapshot };
}

/** The demo stream's events, as recorded so far. */
async function demoTape(page: Page): Promise<SseEvent[]> {
  const tape = await page.evaluate(() => (window as unknown as { __sseTape: SseEvent[] }).__sseTape);
  return (tape ?? []).filter((e) => isDemoStream(new URL(e.url, "http://tape.invalid")));
}

/** Whether a `snapshot` event's payload carries `demo`'s messages. */
function carriesDemo(data: string): boolean {
  try {
    return (decodeSnapshot(data).snap.messages?.demo?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

/** The demo stream's cold burst — its events up to and including the one that
 *  delivered the transcript — or `null` while the tape holds no such event.
 *  The stream delivers a transcript two ways: a session the aggregator has not
 *  loaded yet gets a bare `snapshot` and then `messages.batch` followed by
 *  `messages.loaded`; a resident one gets its messages inside the `snapshot`
 *  itself, and nothing after it. */
async function coldBurst(page: Page): Promise<SseEvent[] | null> {
  const tape = await demoTape(page);
  const loadedAt = tape.findIndex((e) => e.type === "messages.loaded");
  if (loadedAt !== -1) return tape.slice(0, loadedAt + 1);
  const residentAt = tape.findIndex((e) => e.type === "snapshot" && carriesDemo(e.data));
  return residentAt === -1 ? null : tape.slice(0, residentAt + 1);
}

/** `burst` rebuilt as a text/event-stream body with `GROWN_TURNS` synthetic
 *  turns spliced in BELOW m2 — into whichever event carried the transcript
 *  (`messages.batch`, or a resident `snapshot`), in the same form it came.
 *  Every real message passes through untouched; a synthetic turn is a clone of
 *  m1 (the question) and of m2's text part (the answer) under ids and times of
 *  their own. Fails with the cause when the stream no longer looks like what
 *  this function splices into. */
function grownBody(burst: SseEvent[]): string {
  const batchAt = burst.findIndex((e) => e.type === "messages.batch");
  const residentAt = burst.findIndex((e) => e.type === "snapshot" && carriesDemo(e.data));
  let at: number;
  let messages: BatchItem[];
  let rewrap: (grown: BatchItem[]) => string;
  if (batchAt !== -1) {
    const batch = JSON.parse(burst[batchAt].data) as Batch;
    if (batch.encoding !== "gzip64") {
      throw new Error(`growDemo: messages.batch is ${batch.encoding ?? "unencoded"}, not gzip64 — decode.ts changed`);
    }
    at = batchAt;
    messages = (JSON.parse(gunzipSync(Buffer.from(batch.data, "base64")).toString("utf8")) as { messages: BatchItem[] })
      .messages;
    rewrap = (grown) =>
      JSON.stringify({
        ...batch,
        data: gzipSync(Buffer.from(JSON.stringify({ messages: grown }), "utf8")).toString("base64"),
      });
  } else if (residentAt !== -1) {
    const { envelope, snap } = decodeSnapshot(burst[residentAt].data);
    at = residentAt;
    messages = snap.messages?.demo ?? [];
    rewrap = (grown) => {
      const text = JSON.stringify({ ...snap, messages: { ...snap.messages, demo: grown } });
      return envelope === null
        ? text
        : JSON.stringify({ ...envelope, data: gzipSync(Buffer.from(text, "utf8")).toString("base64") });
    };
  } else {
    throw new Error(
      "growDemo: the session stream's cold burst carries neither a messages.batch nor a snapshot with demo's messages — the app changed how it delivers a transcript",
    );
  }
  const question = messages.find((m) => m.info.id === "m1");
  const answer = messages.find((m) => m.info.id === "m2");
  const nextAt = messages.findIndex((m) => m.info.id === "m3");
  const questionPart = question?.parts[0];
  const answerPart = answer?.parts.find((p) => p.type === "text");
  if (!question || !questionPart || !answer || !answerPart || nextAt === -1) {
    throw new Error(
      "growDemo: the demo transcript lost the shape this scenario splices into — m1 with a part, m2 with a text part, then m3 (fixture changed?)",
    );
  }
  function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
  }
  const anchor = answer.info.time?.created ?? 0;
  const gap = (messages[nextAt].info.time?.created ?? anchor) - anchor;
  // Rising times while the real messages leave room between m2 and m3 (they
  // do today); otherwise every synthetic message ties with m2, and the
  // store's stable created-order keeps this array order.
  const step = gap > 2 * GROWN_TURNS ? Math.floor(gap / (2 * GROWN_TURNS + 1)) : 0;
  const reborn = (info: BatchItem["info"], id: string, k: number): BatchItem["info"] => {
    const copy = clone(info);
    copy.id = id;
    copy.time = { ...copy.time, created: anchor + k * step };
    if (copy.time.completed !== undefined) copy.time.completed = anchor + k * step;
    return copy;
  };
  const grown: BatchItem[] = [];
  for (let turn = 1; turn <= GROWN_TURNS; turn++) {
    const n = String(turn).padStart(2, "0");
    const q = clone(questionPart);
    q.id = `syn-u-${n}-p1`;
    q.messageID = `syn-u-${n}`;
    q.text = `Synthetic question ${n}.`;
    const a = clone(answerPart);
    a.id = `syn-a-${n}-p1`;
    a.messageID = `syn-a-${n}`;
    a.text = `Synthetic answer ${n}.`;
    grown.push(
      { info: reborn(question.info, `syn-u-${n}`, 2 * turn - 1), parts: [q] },
      { info: reborn(answer.info, `syn-a-${n}`, 2 * turn), parts: [a] },
    );
  }
  const spliced = [...messages.slice(0, nextAt), ...grown, ...messages.slice(nextAt)];
  const shaped = burst.map((e, i) => (i === at ? { ...e, data: rewrap(spliced) } : e));
  return shaped
    .map((e) => `${e.id ? `id: ${e.id}\n` : ""}event: ${e.type}\n${e.data.split("\n").map((line) => `data: ${line}`).join("\n")}\n\n`)
    .join("");
}

/** Boot `demo` on a transcript grown by `GROWN_TURNS` synthetic turns. The
 *  first boot is only there to RECORD what the real stream sends; the second
 * one gets the rebuilt burst on the session stream's first request, and the
 * real stream on any reconnect (which resumes past the delivered cursor). */
async function openGrownDemo(page: Page) {
  await installTape(page);
  await openDemo(page, "dark");
  // The tape is written before the app's own listeners run, but
  // `.chat-content` can be READY on the stream's first `snapshot` alone —
  // before the transcript's carrier arrives. Wait for that carrier (either
  // delivery), then read it once more.
  await expect
    .poll(async () => (await coldBurst(page)) !== null, {
      message:
        "the session stream delivered the transcript (messages.batch + messages.loaded, or a snapshot carrying the messages)",
    })
    .toBe(true);
  const burst = await coldBurst(page);
  if (!burst) {
    throw new Error("growDemo: the session stream's cold burst is not on the tape — nothing was delivered to shape");
  }
  const body = grownBody(burst);

  let served = 0;
  await page.route(isDemoStream, async (route) => {
    served += 1;
    if (served === 1) {
      await route.fulfill({
        status: 200,
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
        body,
      });
    } else {
      await route.continue();
    }
  });
  await page.reload();
  await expect(page.locator("html")).toHaveClass(themeClass("dark"));
  await expect(page.locator(".chat-content")).toHaveClass(READY);
}

/** Where message `mid` sits at rest, before any scroll: how many rows sit
 *  below it, how far its bottom is ABOVE the transcript viewport, and
 *  whether its parts have mounted. */
const restState = (page: Page, mid: string) =>
  page.evaluate((m) => {
    const chat = document.querySelector(".chat-scroll") as HTMLElement;
    const rows = Array.from(document.querySelectorAll(".chat-content > .msg"));
    const row = document.querySelector(`.chat-content > .msg[data-mid="${m}"]`) as HTMLElement | null;
    if (!row) throw new Error(`message ${m}: the demo transcript has no such row`);
    return {
      below: rows.length - 1 - rows.indexOf(row),
      above: Math.round(chat.getBoundingClientRect().top - row.getBoundingClientRect().bottom),
      parts: row.querySelector(".msg-parts")?.children.length ?? -1,
      heads: row.querySelectorAll("button.tool-head.reasoning-head").length,
    };
  }, mid);

test.describe("the mount precondition", () => {
  test("a Thinking block far above the viewport is not mounted at rest — and mounts through the app's own deferred mechanism", async ({ page }) => {
    await openGrownDemo(page);

    // PRECONDITION first, so the proof cannot be vacuous: the shaped rows
    // rendered, and the target sits beyond BOTH lazy-mount ranges with none
    // of it mounted. A route that did not take effect fails right here.
    await expect(
      page.locator('.chat-content > .msg[data-mid="syn-u-01"]'),
      "grown transcript: the synthetic turns rendered",
    ).toHaveCount(1);
    const atRest = await restState(page, "m2");
    expect(atRest.below, "precondition: more rows sit below the block than the eager tail mounts at boot").toBeGreaterThan(
      EAGER_TAIL_ROWS,
    );
    expect(
      atRest.above,
      "precondition: the block's row is further above the viewport than the deferred observer's margin reaches",
    ).toBeGreaterThan(DEFERRED_MARGIN_PX);
    expect(atRest.parts, "precondition: the row is still a bare placeholder — none of its parts mounted").toBe(0);
    expect(atRest.heads, "precondition: the block's header is ABSENT before any scroll").toBe(0);

    const head = await mountThinking(page, "m2");
    await expect(head, "the helper's scroll-and-wait loop mounted the block").toHaveCount(1);
    await expect(head).toBeVisible();
  });

  test("a row with no reasoning part fails the mount with its named cause", async ({ page }) => {
    await openDemo(page, "dark");

    // m4's parts mount lazily like every row's (Deferred.tsx): by the time
    // this test runs, the serial lane may have grown `demo` past the eager
    // tail, and a bare placeholder has no parts to reason about. So bring
    // them in through the app's own deferred mechanism FIRST — the row
    // scrolled into the transcript viewport, then a bounded wait for its
    // parts to attach (the poll's own timeout) that names the cause if they
    // never do. The scroll is transcript setup, never the input under test.
    const row = page.locator('.chat-content > .msg[data-mid="m4"]');
    await expect(row).toHaveCount(1);
    await row.scrollIntoViewIfNeeded();
    await expect
      .poll(() => row.locator(".msg-parts > :first-child").count(), {
        message: "m4's parts did not mount after its row was scrolled into the transcript viewport (Deferred.tsx)",
      })
      .toBe(1);

    // PRECONDITION: m4 is a real row whose parts ARE mounted and which has
    // no reasoning part — so the loop is not waiting on a lazy row; it is
    // waiting for something that cannot come.
    await expect(row.locator(".msg-parts > :first-child"), "precondition: m4's parts are mounted").toBeAttached();
    await expect(row.locator("button.tool-head.reasoning-head")).toHaveCount(0);

    await expect(mountThinking(page, "m4")).rejects.toThrowError(
      new RegExp(
        `^the Thinking block of message m4 is not mounted after ${MOUNT_SCROLLS} scrolls of its row into the ` +
          "transcript viewport: .*\\(Deferred\\.tsx\\).*reasoning part$",
      ),
    );
  });
});
