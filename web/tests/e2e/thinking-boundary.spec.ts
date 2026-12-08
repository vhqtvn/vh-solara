import { expect, test, type Locator, type Page } from "@playwright/test";
import { projectUrl } from "./util";

// Thinking block boundary (docs/ai/chat-activity-grouping.md, "Presentation —
// Thinking block boundary") — the REAL-browser assertion for the outline of a
// reasoning ("Thinking") block.
//
// Browser-only obligation (docs/ai/test-runtime-budget.md §1): the outline is
// computed style and box geometry — a ::after pseudo-element's content,
// position and offsets, the body's per-side border styles, and the header's
// height and label position compared across toggle states. jsdom has no
// layout and computes no pseudo-element, so none of that exists below this
// seam. The state change is a REAL click on the header (trusted input through
// the browser's event model), never a handler call.
//
// No absolute pixel value and no colour literal appears below: local and CI
// font sets differ, so every font-dependent number is compared only with
// ITSELF (collapsed vs open), and every colour with the token resolved on the
// page. What is pinned, in the three toggle states:
//
//   collapsed    — no cap rule is generated (::after content `none`) and the
//                  wrapper is exactly the header: nothing of the body shows
//   open         — the cap ::after: content "", absolute, 1px tall, starting
//                  at the body's 20px inline edge, painted with --border; the
//                  body: no top border, dashed sides, solid base — 1px wide,
//                  painted with --border; the cap lands on the body's edges;
//                  the header box and the "Thinking" label are IDENTICAL to
//                  the collapsed state
//   re-collapsed — the wrapper is the header again (the body stays mounted
//                  behind Part.tsx's `revealed` latch; the 0fr clip hides it,
//                  borders included)
//
// Fixture: pkg/fixtures/opencode.go session "demo", message m6 — the tail
// turn's reasoning part p10 (a long, settled thinking). Its Activity group is
// open by default (one disclosure state per turn); the block itself is
// COLLAPSED by default, because only the tail PART opens by default and the
// running shell p11 is the tail part. The block is scoped by [data-mid], not
// a positional `.last()`: on a slow first boot the transcript hydrates
// progressively, and a `.last()` resolved mid-arrival points at an earlier
// turn's block.
//
// Stable hooks: `.reasoning-body`, `.tool-head.reasoning-head`, `.tool-name`
// and `.chat-content` are global classes; the wrapper is the header's parent
// (its scoped class is hashed) and carries the shared `.open` modifier.
//
// Read-only w.r.t. the shared fixture backend: no prompts, no pins/labels.
// Theme and the block's open state are page-local (an init script on this
// test's fresh context; an in-memory store), so there is nothing to restore.

type Theme = "dark" | "light";
const THEMES: readonly Theme[] = ["dark", "light"];

const HEAD = '.chat-content > .msg[data-mid="m6"] button.tool-head.reasoning-head';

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
      height: s.height,
      backgroundColor: s.backgroundColor,
    };
  });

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

/** The boundary contract, in the three toggle states reached by real clicks
 *  on the header. */
async function assertBoundary(page: Page, theme: Theme) {
  await openDemo(page, theme);
  const head = page.locator(HEAD);
  const wrap = wrapper(head);
  const body = wrap.locator(".reasoning-body");
  await expect(head).toBeVisible();

  // ---- COLLAPSED (the default for a non-tail reasoning part) ----
  await expect(wrap).not.toHaveClass(OPEN);
  expect((await readCap(head)).content, "collapsed: no cap rule is generated").toBe("none");
  const collapsed = await readBox(head);
  expect(
    px100(collapsed.wrapHeight),
    "collapsed: the wrapper is exactly the header, so nothing of the body shows",
  ).toBe(px100(collapsed.headHeight));

  // ---- OPEN (a real click on the header) ----
  await head.click();
  await expect(wrap).toHaveClass(OPEN);
  await expect(body).toHaveCount(1);

  const border = await paintedToken(page, "--border");

  const cap = await readCap(head);
  expect(cap.content, "open: the cap rule is generated").toBe('""');
  expect(cap.position, "open: the cap takes no flow space").toBe("absolute");
  expect(cap.height).toBe("1px");
  expect(cap.left, "open: the cap starts at the body's inline edge").toBe("20px");
  expect(cap.backgroundColor, "open: the cap is painted with the resolved --border").toBe(border);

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
